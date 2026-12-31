"""Adapt the local ArtFlow 8x32 export to exact 2x box inputs."""
import argparse
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from artflow import read_layers
from detail import train
from loop import up
from refine import Correction, DEFAULT, Refinement, reference, weights
from train_small import Small, exact_sample
from train_sparse import dense_penalty


class Compact(Correction):
    """Retain both projections and the outer residual layers, then tune jointly."""

    def __init__(self, layers):
        super().__init__()
        self.layers = nn.ModuleList()
        for i in (0, 1, 6, 7):
            w, b = layers[i]
            layer = nn.Conv2d(w.size(1), w.size(0), 3, padding=1, padding_mode="replicate")
            layer.load_state_dict({"weight": w, "bias": b})
            self.layers.append(layer)

    def forward(self, x, inference=False):
        h = F.leaky_relu(self.layers[0](x), .1)
        for i in (1, 2):
            h = F.leaky_relu(h + .1*self.layers[i](h), .1)
        return self.correct(x, up(x, 2), self.layers[3](h).float())


def fit(rgb, shader, output, depth, steps, resume=None, distilled=False):
    reference(shader, 8)
    if output.exists() or output.suffix != ".npz" or steps < 1:
        raise ValueError("Supply a new .npz output and positive step count")

    teacher = None
    if distilled:
        if depth != 4 or resume is not None:
            raise ValueError("Distillation starts from the original small4 checkpoint")
        teacher = Refinement(shader)
        params = weights(DEFAULT.with_name("art8.npz"))
        teacher.load_state_dict({k: torch.from_numpy(v) for k, v in params.items()})
        teacher = teacher.cuda().requires_grad_(False).eval()
        resume = DEFAULT.with_name("small4.npz")

    def model(_):
        if distilled:
            net = Small(4)
        elif depth == 8:
            net = Refinement(shader)
        else:
            net = Compact(read_layers(shader, "cpu"))
        if resume:
            with np.load(resume, allow_pickle=False) as data:
                state = {k: torch.from_numpy(data[k]) for k in data.files}
        else:
            state = net.state_dict()
            state.update({k: torch.from_numpy(v) for k, v in weights(DEFAULT).items()})
        net.load_state_dict(state)
        return net

    args = SimpleNamespace(model="refine16", rgb=rgb, output=output,
                           teacher=None if distilled else DEFAULT.with_name("deep48.npz"),
                           box=True, mixed=False, ema=True, edge_focus=True, phase=True,
                           art_loss=False, glyph_font=None, gain=1.,
                           lr=.00065 if depth == 8 or distilled else .0012, steps=steps)
    train(args, model, dense_penalty, sampler=exact_sample, phase_teacher=teacher)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("shader", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--depth", type=int, choices=(4, 8), required=True)
    parser.add_argument("--steps", type=int, required=True)
    parser.add_argument("--resume", type=Path, help="Start a new cosine schedule from a matching checkpoint")
    parser.add_argument("--distilled", action="store_true", help="Adapt small4 with the corrected ArtFlow 8 teacher")
    args = parser.parse_args()
    fit(args.rgb, args.shader, args.output, args.depth, args.steps, args.resume, args.distilled)
