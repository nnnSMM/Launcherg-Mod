"""Compile the user's verified 12x32 export and sparse correction for Launcherg.

All output stays local. No Python or external compiler is used during play.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np

from refine import final_pass, flat_pass, reference, vec, weights

DEFAULT = Path(__file__).with_name("sparse12.npz")
EXTRA = {
    "flat.weight": (16, 3, 3, 3),
    "offset": (1, 16, 1, 1),
    "proj.weight": (12, 16, 1, 1),
    "delta": (320, 32, 1, 1),
}

# D3D11 layout shared by the reference and candidate paths.
PRELUDE = """
#define V4 min16float4
#define M4 min16float4x4
#define O(t, x, y) t.SampleLevel(SP, pos + float2(x, y) * pt, 0)
cbuffer Size : register(b0) { uint2 sourceDims; float2 pt0; }
uint2 GetInputSize() { return sourceDims; }
uint2 GetOutputSize() { return sourceDims * 2; }
float2 GetInputPt() { return pt0; }
float2 GetOutputPt() { return pt0 * 0.5; }
uint2 Rmp8x8(uint n) { return uint2(n >> 1 & 7, ((n >> 3) & 6) | (n & 1)); }
V4 MulAdd(V4 x, M4 m, V4 acc) {
    [unroll] for(int j = 0; j < 4; j++) acc = mad(x[j], m[j], acc);
    return acc;
}
SamplerState SP : register(s0);
SamplerState SL : register(s1);
"""


def flat_decoder(data):
    """Small RGB estimator for skipped pixels. Pass 13 corrects both branches."""
    kernel = data["flat.weight"].copy()
    kernel -= kernel.mean((2, 3), keepdims=True)
    lines = ["    [branch] if (active[gxy]==0) {"]

    def emit(line):
        lines.append("        " + line)

    def acc(name, src, w):
        for c in range(w.shape[1]):
            for j, row in enumerate(w.reshape(-1, 4, w.shape[1])):
                emit(f"{name}{j} = mad({src}[{c}], {vec(row[:, c])}, {name}{j});")

    for j in range(4):
        emit(f"V4 f{j}=0;")
    for y, x in np.ndindex(3, 3):
        emit(f"V4 u{y}{x}=INPUT[clamp(int2(gxy)+int2({x-1},{y-1}),0,int2(sz)-1)];")
        acc("f", f"u{y}{x}", kernel[:, :, y, x])
    for j in range(3):
        emit(f"V4 s{j}=0;")
    for j, b in enumerate(data["offset"].reshape(4, 4)):
        emit(f"f{j} += {vec(b)};")
        emit(f"f{j} = max(f{j}, 0.1*f{j}) - {vec(np.maximum(b, .1*b))};")
        acc("s", f"f{j}", data["proj.weight"][:, 4*j:4*j+4, 0, 0])
    for j in range(3):
        emit(f"R{j}[gxy]=s{j};")
    emit("return;")
    lines.append("    }")
    return "\n".join(lines)


def pass_body(body, layer, data):
    if data is None:
        return body
    if layer == 13:
        return final_pass(data).replace("Pass9(", "Pass13(")
    if layer == 12:
        resources = "Texture2D<float4> INPUT : register(t8); Texture2D<uint> active:register(t9);\n"
        return resources + body.replace("    float2 pos =", flat_decoder(data) + "\n    float2 pos =")

    # Read an ordered list of work slots. A zero entry is padding. The upper
    # bits distinguish the dense filter and the pointwise border update.
    if layer > 1:
        delta = data["delta"].reshape(10, 32, 32)[layer-2]
        body = flat_pass(body, layer, None, delta=delta)
    start, end = body.index("    uint2 gxy ="), body.index("    float2 pos =")
    return "Texture2D<uint> coords:register(t10);\n" + body[:start] + """
    uint codeword = coords[blockStart + Rmp8x8(tid.x)];
    if (codeword == 0) return;
    uint2 gxy = uint2(codeword & 65535, (codeword >> 16) & 16383);
""" + body[end:]


def program(body, layer, data=None):
    def names(label):
        return body.split("//!" + label + " ", 1)[1].split("\n", 1)[0].split(", ")

    declarations = [f"Texture2D<float4> {n} : register(t{i});" for i, n in enumerate(names("IN"))]
    declarations += [f"RWTexture2D<float4> {n} : register(u{i});" for i, n in enumerate(names("OUT"))]
    entry = ("[numthreads(64,1,1)] void main(uint3 bid:SV_GroupID,uint3 lane:SV_GroupThreadID)"
             f"{{ Pass{layer}(bid.xy*{16 if layer == 13 else 8},lane); }}")
    return "\n".join([PRELUDE, *declarations, pass_body(body, layer, data), entry])


def compile_pair(source, params, dest, fxc):
    if dest.exists():
        raise FileExistsError("Choose a new directory for both sets of shaders")
    blocks = reference(source, 12).split("//!PASS ")[1:]
    data = weights(params, EXTRA)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest.parent) as tmp:
        root = Path(tmp)
        out = root / "shaders"
        tasks = {}
        for name, values in (("baseline", None), ("candidate", data)):
            (out / name).mkdir(parents=True)
            for i, block in enumerate(blocks, 1):
                tasks[name, i] = program(block.split("\n", 1)[1], i, values)
        for i, file in ((0, "classify"), (14, "compact")):
            tasks["candidate", i] = Path(__file__).with_name(file+".hlsl").read_text(encoding="utf-8")

        def compile_one(key):
            name, i = key
            path = root / f"{name}{i}.hlsl"
            path.write_text(tasks[key], encoding="utf-8")
            target = out / name / f"art{i}.cso"
            subprocess.run([fxc, "/nologo", "/T", "cs_5_0", "/E", "main", "/O3",
                            "/Fo", target, path], check=True)

        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(compile_one, tasks))
        out.rename(dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, help="Local ArtFlow 12x32 Detail VN Opt HLSL")
    parser.add_argument("output", type=Path, help="New directory for LAUNCHERG_LOCAL_SR")
    parser.add_argument("--weights", type=Path, default=DEFAULT)
    parser.add_argument("--fxc", default="fxc.exe", help="Windows SDK fxc.exe")
    args = parser.parse_args()
    compile_pair(args.source, args.weights, args.output, args.fxc)
