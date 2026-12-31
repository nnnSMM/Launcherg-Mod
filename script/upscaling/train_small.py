"""Train a standalone 2x network on exact box reductions with optional supervision."""
import argparse
from pathlib import Path
from types import SimpleNamespace

import torch
from torch import nn
import torch.nn.functional as F

from channel_loop import highpass
from detail import train
from loop import up
from loop2 import sample
from refine import Correction, Refinement, weights
from score_sparse import box_input
from train_sparse import dense_penalty


class Small(Correction):
    def __init__(self, depth):
        super().__init__()
        if depth not in (4, 6, 12):
            raise ValueError("Expected four, six or twelve spatial layers")
        self.layers = nn.ModuleList(nn.Conv2d(3 if i == 0 else 32, 12 if i == depth-1 else 32,
                                              3, bias=False) for i in range(depth))
        with torch.no_grad():
            self.layers[-1].weight.mul_(.1)

    def forward(self, x, inference=False):
        h = x
        for i, layer in enumerate(self.layers):
            w = highpass(layer.weight) if i == 0 else layer.weight
            z = F.conv2d(F.pad(h, (1,)*4, mode="replicate"), w)
            if i == len(self.layers)-1:
                return self.correct(x, up(x, 2), z.float())
            h = F.leaky_relu(h + .5*z if i else z, .1)


def exact_sample(batch, mode):
    if mode != "box":
        return sample(batch, mode)
    hr = batch[:, :72, :72].permute(0, 3, 1, 2).float()/255
    return hr, (box_input(batch)/255).contiguous(memory_format=torch.channels_last)


def fit(rgb, output, depth, steps, shader=None):
    if output.exists() or output.suffix != ".npz" or steps < 1:
        raise ValueError("Supply a new .npz output and positive step count")
    teacher = None
    if shader is not None:
        teacher = Refinement(shader, depth=12)
        params = weights(Path(__file__).with_name("refine12.npz"))
        teacher.load_state_dict({k: torch.from_numpy(v) for k, v in params.items()})
        teacher = teacher.cuda().requires_grad_(False).eval()
    args = SimpleNamespace(model="small", rgb=rgb, output=output, teacher=None,
                           box=True, mixed=False, ema=True, edge_focus=True, phase=True,
                           art_loss=False, glyph_font=None, gain=1., lr=.002, steps=steps)
    train(args, lambda _: Small(depth), dense_penalty, sampler=exact_sample, phase_teacher=teacher)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--depth", type=int, choices=(4, 6, 12), required=True)
    parser.add_argument("--steps", type=int, default=32000)
    parser.add_argument("--teacher", type=Path, help="Optional local 12x32 shader for distillation")
    args = parser.parse_args()
    fit(args.rgb, args.output, args.depth, args.steps, args.teacher)
