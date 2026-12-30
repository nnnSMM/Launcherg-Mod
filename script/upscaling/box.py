"""Constrain the existing 2x decoders to invert a 2x2 box downsample.

This is an offline weight transform. No extra shader pass or texture is needed.
"""
import argparse
from pathlib import Path

import numpy as np


# Float counts before luma folding and the number of inputs to each head.
# The two-pass models have a 1x1 head. Spatial models use a 3x3 head.
LAYOUTS = {
    "fused8": (1036, 8),
    "project8": (1444, 8),
    "guide8": (1684, 8),
    "preview8": (2284, 9*8),
    "direction": (4596, 9*12),
    "hybrid12": (6324, 9*12),
    "preview16": (10052, 9*16),
    "detail": (16388, 9*16),
}


def specialize(name, weights, local_color=False):
    """Return fresh weights. Each group of four outputs is TL, TR, BL, BR."""
    size, inputs = LAYOUTS[name]
    compact = name == "detail" and weights.shape == (size - 2*inputs*4,)
    if (not compact and weights.shape != (size,)) or not np.isfinite(weights).all():
        raise ValueError(f"Invalid {name} weights")
    data = weights.astype(np.float64)

    def remove_mean(w):
        phases = w.reshape(-1, 4)
        phases -= phases.mean(axis=1, keepdims=True)

    channels = 3 if name == "detail" else 1
    end = data.size - 9*channels*channels*4
    skip = data[end:].reshape(9, channels, channels, 4)
    remove_mean(skip)
    if name == "guide8":
        # There is a second head on the four spatial features, separated
        # from the main head by the feature extractor and two updates.
        remove_mean(data[end-16:end])
        end -= 5*8*4 + 2*4*8 + 16
    start = end - inputs * (1 if compact else channels) * 4
    remove_mean(data[start:end])

    # The mean of the four bilinear base samples is a separable blur
    # [1, 6, 1] / 8 on the low resolution image. Cancel just this blur
    # in the existing RGB skip, retaining all learned within-block detail.
    k = np.array([1., 6., 1.]) / 8
    correction = -np.outer(k, k).ravel()
    correction[4] += 1
    for c in range(channels):
        skip[:, c, c] += correction[:, None]
    if name == "detail" and local_color and not compact:
        # One luma prediction per phase. The decoder derives all three
        # colour gains from the input and keeps the RGB skip intact.
        rgb = data[start:end].reshape(inputs, 3, 4)
        y = np.einsum("ick,c->ik", rgb, [.299, .587, .114])
        data = np.concatenate((data[:start], y.ravel(), data[end:]))
    return data.astype("<f4")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, help="Folder of trained 2x buffers")
    parser.add_argument("output", type=Path)
    parser.add_argument("--local-color", action="store_true",
                        help="Fold the original RGB detail head to luma for the local colour decoder")
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("Use a separate output directory")
    args.output.mkdir(exist_ok=True, parents=True)
    for name in LAYOUTS:
        path = args.source / (name + ".bin")
        specialize(name, np.fromfile(path, dtype="<f4"), args.local_color).tofile(args.output / path.name)
