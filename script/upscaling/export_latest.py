"""Export the same box models for D3D11 and optional CUDA acceleration."""
from pathlib import Path
import argparse

import numpy as np
import torch

from tensor import DEFAULT, compile_cuda, pack_layers, small_layers


def spatial(layers, d):
    # Output channels are contiguous for float4 multiply-adds in latest.hlsl.
    def matrix(w):
        return w.transpose(2, 3, 1, 0).ravel()

    data = []
    for w, b in layers:
        data.extend((matrix(w), b))
    enc = d["encode.weight"].copy()
    enc[:, :3] -= enc[:, :3].mean((2, 3), keepdims=True)
    data.extend((matrix(enc), matrix(d["core.weight"]), matrix(d["head.weight"]),
                 d["bias"].ravel(), d["gain"].ravel()))
    return np.concatenate(data).astype("<f4").tobytes()


def export(dest, depth, layers, d):
    dest.mkdir(parents=True, exist_ok=True)
    (dest / f"spatial{depth}.bin").write_bytes(spatial(layers, d))
    (dest / f"tensor{depth}.bin").write_bytes(pack_layers(layers, d))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("dest", type=Path)
    parser.add_argument("--depth", type=int, choices=(4, 6, 12))
    args = parser.parse_args()
    library = Path(torch.__file__).parent/"lib"/"nvrtc64_120_0.dll"
    kernel = DEFAULT.with_name("tensor.cu").read_text(encoding="utf-8")
    for depth in ([args.depth] if args.depth else (4, 6, 12)):
        export(args.dest, depth, *small_layers(DEFAULT.with_name(f"small{depth}.npz"), depth))
        prefix = "" if depth == 12 else (
            f"#define BODY_LAYERS {depth-2}\n#define front_w96 front_w96_{depth}\n")
        (args.dest/f"sm89_{depth}.cubin").write_bytes(compile_cuda(prefix+kernel, library))
