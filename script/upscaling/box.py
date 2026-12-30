"""Constrain the existing 2x decoders to invert a 2x2 box downsample.

This is an offline weight transform. No extra shader pass or texture is needed.
"""
import argparse
from pathlib import Path

import numpy as np


# Float counts in the deployed buffers and the number of inputs to each head.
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


def specialize(name, weights):
    """Return fresh weights. Each group of four outputs is TL, TR, BL, BR."""
    size, inputs = LAYOUTS[name]
    if weights.shape != (size,) or not np.isfinite(weights).all():
        raise ValueError(f"Invalid {name} weights")
    data = weights.astype(np.float64)

    def remove_mean(w):
        phases = w.reshape(-1, 4)
        phases -= phases.mean(axis=1, keepdims=True)

    channels = 3 if name == "detail" else 1
    end = size - 9*channels*channels*4
    skip = data[end:].reshape(9, channels, channels, 4)
    remove_mean(skip)
    if name == "guide8":
        # There is a second head on the four spatial features, separated
        # from the main head by the feature extractor and two updates.
        remove_mean(data[end-16:end])
        end -= 5*8*4 + 2*4*8 + 16
    remove_mean(data[end-inputs*channels*4:end])

    # The mean of the four bilinear base samples is a separable blur
    # [1, 6, 1] / 8 on the low resolution image. Cancel just this blur
    # in the existing RGB skip, retaining all learned within-block detail.
    k = np.array([1., 6., 1.]) / 8
    correction = -np.outer(k, k).ravel()
    correction[4] += 1
    for c in range(channels):
        skip[:, c, c] += correction[:, None]
    return data.astype("<f4")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, help="Folder of trained 2x buffers")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("Use a separate output directory")
    args.output.mkdir(exist_ok=True, parents=True)
    for name in LAYOUTS:
        path = args.source / (name + ".bin")
        specialize(name, np.fromfile(path, dtype="<f4")).tofile(args.output / path.name)
