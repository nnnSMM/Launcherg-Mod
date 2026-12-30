"""Train the sparse or dense 12x32 correction using only the local shader's numeric weights."""
import argparse
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from artflow import read_layers
from channel_loop import highpass
from detail import train
from loop import luma, up
from refine import Refinement, reference, weights


def conditional_base(shader, limit):
    # The deployment classifier is calibrated separately. Training uses
    # different RGB cutoffs to cover errors on both sides of a boundary.
    reference(shader, 12)
    layers = read_layers(shader)
    folded = [w.sum((2, 3), keepdim=True) for w, _ in layers]

    def apply(x, delta):
        pad = F.pad(x, (2,)*4, mode="replicate")
        lo = hi = x
        for dy, dx in [(1, 0), (-1, 0), (0, -1), (0, 1), (2, 2), (-2, 2), (-2, -2), (2, -2)]:
            a = pad[:, :, 2+dy:2+dy+x.size(2), 2+dx:2+dx+x.size(3)]
            lo, hi = torch.minimum(a, lo), torch.maximum(a, hi)
        gate = (hi-lo).amax(1, keepdim=True)*255 >= limit+.5
        h = x
        for i, (w, b) in enumerate(layers):
            z = F.conv2d(F.pad(h, (1,)*4, mode="replicate"), w, b)
            if 0 < i < 11:
                kernel = folded[i]
                if delta is not None:
                    kernel = kernel + delta[(i-1)*32:i*32]
                approx = F.conv2d(h, kernel, b)
                z = h + .1*torch.where(gate, z, approx)
            h = (F.leaky_relu(z, .1) if i < 11 else z).half().float()
        return h, gate

    return apply


class Sparse(Refinement):
    def __init__(self, shader, initial, learn_border):
        base = conditional_base(shader, 12 if learn_border else 14)
        super().__init__(shader, depth=12, base=base)
        self.flat = nn.Conv2d(3, 16, 3, bias=False)
        self.proj = nn.Conv2d(16, 12, 1, bias=False)
        self.offset = nn.Parameter(torch.zeros(1, 16, 1, 1))
        with torch.no_grad():
            self.proj.weight.mul_(.02)
        with np.load(initial, allow_pickle=False) as data:
            params = {k: torch.from_numpy(data[k]) for k in data.files}
        missing, unexpected = self.load_state_dict(params, strict=False)
        expected = set() if learn_border else {"flat.weight", "proj.weight", "offset"}
        if set(missing) != expected or unexpected:
            raise ValueError("Unexpected parameters in previous stage")
        self.delta = nn.Parameter(torch.zeros(320, 32, 1, 1)) if learn_border else None

    def forward(self, x, inference=False):
        dense, gate = self.base(x, self.delta)
        a = F.conv2d(F.pad(x, (1,)*4, mode="replicate"), highpass(self.flat.weight))
        b = self.offset.to(a.dtype)
        low = self.proj(F.leaky_relu(a+b, .1) - F.leaky_relu(b, .1))
        return self.correct(x, up(x, 2), torch.where(gate, dense, low.float()))


def contrast_penalty(pred, target):
    # Increase the weight of errors in areas with low luminance variance.
    r = luma(target)
    pool = lambda t: F.avg_pool2d(t, 9, stride=3)
    denom = .0009 + 2*(pool(r*r) - pool(r).square()).clamp_min(0)
    return (pool(luma(pred-target).square()) / denom).mean()


def dense_penalty(pred, target):
    # Emphasize large luminance gradients with a soft transition around 0.1.
    a, b = luma(pred), luma(target)
    change = torch.maximum(b.diff(dim=2).abs()[:, :, :, :-1], b.diff(dim=3).abs()[:, :, :-1])
    focus = ((change-.06)*12.5).clamp(0, 1)
    error = (focus*(a-b).abs()[:, :, :-1, :-1]).mean()/(focus.mean()+.01)
    return .65*contrast_penalty(pred, target) + .26*error


def fit(rgb, shader, dest, teacher, steps=None, tensor=False):
    reference(shader, 12)
    dest.mkdir(parents=True, exist_ok=False)
    dense = dest / "dense.npz"
    flat = dest / "flat.npz"
    stages = [(dense, lambda _: Refinement(shader, depth=12), 20000, .0018, None)]
    if tensor:
        def resume_dense(_):
            model = Refinement(shader, depth=12)
            model.load_state_dict({k: torch.from_numpy(v) for k, v in weights(dense).items()})
            return model

        stages.append((dest / "refine12.npz", resume_dense, 10000, .001, dense_penalty))
    else:
        stages.extend([
            (flat, lambda _: Sparse(shader, dense, False), 20000, .00135,
             lambda p, y: .16*contrast_penalty(p, y)),
            (dest / "sparse12.npz", lambda _: Sparse(shader, flat, True), 12000, .00085,
             lambda p, y: .52*contrast_penalty(p, y)),
        ])
    for path, factory, count, rate, penalty in stages:
        args = SimpleNamespace(model="refine16", rgb=rgb, output=path, teacher=teacher,
                               box=True, mixed=False, ema=True, edge_focus=True, phase=True,
                               art_loss=False, glyph_font=None, gain=1., lr=rate, steps=steps or count)
        print(path.name, flush=True)
        train(args, factory, penalty)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("shader", type=Path)
    parser.add_argument("dest", type=Path, help="New directory for checkpoints")
    parser.add_argument("--teacher", type=Path, default=Path(__file__).with_name("deep48.npz"))
    parser.add_argument("--tensor", action="store_true", help="Fine-tune dense correction for tensor.py")
    parser.add_argument("--smoke", action="store_true", help="Check one step per stage")
    args = parser.parse_args()
    fit(args.rgb, args.shader, args.dest, args.teacher, 1 if args.smoke else None, tensor=args.tensor)
