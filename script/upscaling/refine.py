"""Build a local ArtFlow 8x32 variant with a recurrent RGB correction in pass 9."""
import argparse
import hashlib
import re
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from artflow import EXPORTS, artflow
from channel_loop import highpass
from deep_loop import match_mean
from loop import up

DEFAULT = Path(__file__).with_name("refine16.npz")
FLAT_LIMITS = (0, 3, 5, 7)


def reference(path, depth=8):
    text = path.read_text(encoding="utf-8-sig")
    if EXPORTS.get(hashlib.sha256(text.encode()).hexdigest()) != depth:
        raise ValueError(f"Use the supported ArtFlow {depth}x32 Detail VN Opt export")
    return text


class Correction(nn.Module):
    """Shared two-step correction for frozen and jointly trained backbones."""

    def __init__(self):
        super().__init__()
        self.encode = nn.Conv2d(15, 16, 3, bias=False)
        self.core = nn.Conv2d(16, 16, 1, bias=False)
        self.head = nn.Conv2d(16, 12, 1, bias=False)
        self.bias = nn.Parameter(torch.zeros(3, 16, 1, 1))
        self.gain = nn.Parameter(torch.ones(1, 12, 1, 1))
        with torch.no_grad():
            nn.init.orthogonal_(self.core.weight, gain=1.05)
            self.head.weight.mul_(.025)

    def correct(self, x, base, residual):
        def act(y, i):
            b = self.bias[i].to(y.dtype)
            return F.leaky_relu(y+b, .1) - F.leaky_relu(b, .1)

        features = torch.cat((x, residual), 1)
        w = self.encode.weight
        kernel = torch.cat((highpass(w[:, :3]), w[:, 3:]), 1)
        first = act(F.conv2d(F.pad(features, (1,)*4, mode="replicate"), kernel), 0)
        h = act(self.core(first), 1)
        h = act(self.core(h) + first, 2)
        return match_mean(x, base + F.pixel_shuffle(residual*self.gain + self.head(h), 2))

    @torch.no_grad()
    def export(self, dest, gain):
        if gain != 1:
            raise ValueError("Refinement learns the gain for each output channel")
        with dest.open("wb") as out:
            np.savez(out, **{k: v.cpu().numpy() for k, v in self.state_dict().items()})


class Refinement(Correction):
    """Only the residual correction is trainable. Keep the base weights external."""

    def __init__(self, shader, depth=8, base=None):
        super().__init__()
        # Restrict the base to the same export the shader generator accepts.
        reference(shader, depth)
        self.base = base if base is not None else artflow(shader)

    def forward(self, x, inference=False):
        base = up(x, 2)
        with torch.no_grad():
            residual = F.pixel_unshuffle(self.base(x) - base, 2)
        return self.correct(x, base, residual)


def weights(path, extra=None):
    shapes = {
        "encode.weight": (16, 15, 3, 3),
        "core.weight": (16, 16, 1, 1),
        "head.weight": (12, 16, 1, 1),
        "gain": (1, 12, 1, 1),
        "bias": (3, 16, 1, 1),
    }
    if extra:
        shapes.update(extra)
    with np.load(path, allow_pickle=False) as data:
        values = {key: data[key] for key in shapes}
    for name, value in values.items():
        if (value.shape != shapes[name] or value.dtype != np.float32
                or not np.isfinite(value).all()):
            raise ValueError(f"Invalid correction weights for {name}")
    return values


def vec(row):
    return "V4(" + ", ".join(format(v, ".9e") for v in row) + ")"


def final_pass(w):
    # R0..R2 contain the four subpixels of one color each. The encoder takes
    # three low-resolution channels followed by these twelve residuals.
    encoder = w["encode.weight"].copy()
    encoder[:, :3] -= encoder[:, :3].mean((2, 3), keepdims=True)
    lines = ["""//!PASS 9
//!DESC Recurrent box refinement
//!BLOCK_SIZE 16
//!NUM_THREADS 64
//!IN INPUT, R0, R1, R2
//!OUT OUTPUT
void Pass9(uint2 blockStart, uint3 tid) {
    int2 p = int2(blockStart >> 1) + int2(Rmp8x8(tid.x));
    int2 dims = int2(GetInputSize());
    if (any(p >= dims)) return;
"""]

    def emit(line):
        lines.append("    " + line)

    def multiply(name, pixel, kernel):
        for channel in range(kernel.shape[1]):
            for j, group in enumerate(kernel.reshape(-1, 4, kernel.shape[1])):
                v = vec(group[:, channel])
                emit(f"{name}{j} = mad({pixel}[{channel}], {v}, {name}{j});")

    for j in range(4):
        emit(f"V4 a{j} = 0;")
    inputs = [("INPUT", 0, 3), ("R0", 3, 4), ("R1", 7, 4), ("R2", 11, 4)]
    for y, x in np.ndindex(3, 3):
        emit(f"int2 t{y}{x} = clamp(p + int2({x-1},{y-1}), int2(0,0), dims-1);")
        for texture, offset, count in inputs:
            pixel = f"s{y}{x}_{offset}"
            emit(f"V4 {pixel} = {texture}[t{y}{x}];")
            multiply("a", pixel, encoder[:, offset:offset+count, y, x])

    # Apply the same pointwise convolution twice. Only thresholds differ.
    for i, name in enumerate("abc"):
        if i:
            for j in range(4):
                emit(f"V4 {name}{j} = 0;")
            for j in range(4):
                multiply(name, f"{'ab'[i-1]}{j}", w["core.weight"][:, 4*j:4*j+4, 0, 0])
        for j, bias in enumerate(w["bias"][i].reshape(4, 4)):
            v = f"{name}{j}"
            if i == 2:
                emit(f"{v} += a{j};")
            emit(f"{v} += {vec(bias)};")
            zero = vec(np.maximum(bias, .1*bias))
            emit(f"{v} = max({v} * 0.1, {v}) - {zero};")

    for j, gain in enumerate(w["gain"].reshape(3, 4)):
        emit(f"V4 f{j} = s11_{3+4*j} * {vec(gain)};")
    for j in range(4):
        multiply("f", f"c{j}", w["head.weight"][:, 4*j:4*j+4, 0, 0])

    # Bilinear base at the four subpixel phases, then enforce the measured mean.
    for i in range(4):
        y, x = 2*(i//2), 2*(i%2)
        emit(f"float3 u{i} = float3(f0[{i}], f1[{i}], f2[{i}]) + "
             f"(9.0*float3(s11_0.rgb) + 3.0*(float3(s1{x}_0.rgb) + float3(s{y}1_0.rgb))"
             f" + float3(s{y}{x}_0.rgb))*0.0625;")
    emit("float3 dc = float3(s11_0.rgb) - 0.25*(u0+u1+u2+u3);")
    for i in range(4):
        emit(f"OUTPUT[p*2+int2({i%2},{i//2})] = V4(saturate(u{i}+dc), 1);")
    return "\n".join(lines) + "\n}\n"


def flat_pass(block, layer, limit, *, delta=None):
    """Replace a spatial kernel by its sum on nearly uniform input."""
    prefix, rest = block.split("    V4 v_0_0 =", 1)
    original, tail = rest.split(f"    r0 = L{layer}(", 1)
    header = prefix.split("//!IN ", 1)[1].split("\n", 1)[0]
    inputs = header.split(", ")
    if len(inputs) != 8:
        raise ValueError("Expected eight input textures")
    if limit is not None:
        prefix = prefix.replace(f"//!IN {header}\n", f"//!IN {header}, INPUT\n")
    values = [[float(v) for v in row.split(",")] for row in re.findall(r"M4\(([^)]+)\)", original)]
    # Nine offsets, eight source textures, eight destination textures, 4x4 matrices.
    collapsed = np.asarray(values, np.float64).reshape(9, 8, 8, 16).sum(0)
    if delta is not None:
        # PyTorch stores [output,input]. The shader multiplies row vectors.
        collapsed += delta.reshape(8, 4, 8, 4).transpose(2, 0, 3, 1).reshape(8, 8, 16)
    if limit is None:
        # Launcherg has already classified and compacted the work items.
        lines = [prefix, "    [branch] if ((codeword>>31)==0) {"]
    else:
        lines = [prefix, "    float3 lo = 1, hi = 0;"]
        # A stride-two grid aliases one-pixel stripes and checkerboards to a
        # constant. Check immediate neighbors as well as the four distant corners.
        offsets = [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1),
                   (-2, -2), (2, -2), (-2, 2), (2, 2)]
        for dx, dy in offsets:
            lines.append(f"    {{ float3 c = INPUT.SampleLevel(SP, pos + float2({dx},{dy}) * pt, 0).rgb; "
                         "lo = min(lo, c); hi = max(hi, c); }")
        lines.extend(["    float3 span = hi-lo;",
                      f"    [branch] if (max(max(span.x, span.y), span.z)*255.0 < {limit}.5) {{"])
    for j, texture in enumerate(inputs):
        lines.append(f"        V4 s{j} = L{layer}({texture},0.0,0.0);")
        for k in range(8):
            v = ",".join(format(value, ".8e") for value in collapsed[j, k])
            lines.append(f"        r{k} = MulAdd(s{j}, M4({v}), r{k});")
    lines.extend(["    } else {", "    V4 v_0_0 =" + original, "    }", f"    r0 = L{layer}(" + tail])
    return "\n".join(lines)


def build(text, values, limit=0):
    blocks = text.split("//!PASS ")
    if len(blocks) != 10 or limit not in FLAT_LIMITS:
        raise ValueError("Unexpected source passes or contrast limit")
    blocks[0] = blocks[0].replace(
        "//!SORT_NAME ArtFlow-8x32-Detail-VN-Opt",
        f"//!SORT_NAME ArtFlow-8x32-Detail-VN-Refine16-{limit}")
    if limit:
        for i in range(2, 8):
            blocks[i] = flat_pass(blocks[i], i, limit)
    return "//!PASS ".join(blocks[:9]) + final_pass(values)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--weights", type=Path, default=DEFAULT)
    parser.add_argument("--flat-limit", type=int, default=0, choices=FLAT_LIMITS,
                        help="Experimental shortcut on nearly uniform regions. 0 disables it.")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".hlsl" or args.output.exists():
        parser.error("Choose a new .hlsl file")
    shader = build(reference(args.source), weights(args.weights), args.flat_limit)
    with args.output.open("x", encoding="utf-8", newline="\n") as out:
        out.write(shader)


if __name__ == "__main__":
    main()
