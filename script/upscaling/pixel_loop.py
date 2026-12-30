"""Looped 2x box models with zero or four channels exchanged between passes."""
import torch
from torch import nn
import torch.nn.functional as F

from channel_loop import activate, highpass, kernel, reconstruct, write
from loop import luma


# Recurrent width, expanded width, and whether to use a four-channel
# FP16 spatial bottleneck before the per-pixel updates.
PIXEL_MODELS = {
    "pixel8": (8, 16, False),
    "pixel12": (12, 24, False),
    "pixel16": (16, 32, False),
    "bridge8": (8, 16, True),
}


class PixelLoop(nn.Module):
    """Project one 5x5 patch, optionally exchange four values, then iterate locally."""

    def __init__(self, width, expand, exchange, color):
        super().__init__()
        self.color = color
        self.pre = nn.Conv2d(1, expand, 5, bias=False)
        self.bridge = None
        if exchange:
            self.bridge = nn.Conv2d(expand, 4, 1, bias=False)
            self.bridge_bias = nn.Parameter(torch.zeros(4, 1, 1))
            self.bridge_slope = nn.Parameter(torch.full_like(self.bridge_bias, .1))
            self.reduce = nn.Conv2d(4, width, 3, bias=False)
        else:
            self.reduce = nn.Conv2d(expand, width, 1, bias=False)
        self.core = nn.ModuleList(nn.Conv2d(width, width, 1, bias=False) for _ in range(2))
        self.bias0 = nn.Parameter(torch.zeros(expand, 1, 1))
        self.slope0 = nn.Parameter(torch.full_like(self.bias0, .10))
        self.bias = nn.Parameter(torch.zeros(5, width, 1, 1))
        self.slope = nn.Parameter(torch.full_like(self.bias, .10))
        self.gain = nn.Parameter(torch.full((4, width, 1, 1), .25))
        self.out = nn.Conv2d(width, 4, 1, bias=False)
        self.skip = nn.Parameter(torch.zeros(4, 1, 3, 3))
        with torch.no_grad():
            for op in [self.pre, self.bridge, self.reduce, *self.core]:
                if op is not None:
                    nn.init.orthogonal_(op.weight, gain=1.35)
            self.out.weight.mul_(.15)
            # Mean of the four bilinear base samples, as in box.specialize.
            k = torch.tensor([1., 6., 1.])/8
            self.skip.copy_(-torch.outer(k, k))
            self.skip[:, :, 1, 1] += 1
            self.register_buffer("base", self.skip[:1].clone())

    def forward(self, x, inference=False):
        patch = F.pad(luma(x), (2,)*4, mode="replicate")
        z = activate(F.conv2d(patch, highpass(self.pre.weight)), self.bias0, self.slope0)
        if self.bridge is not None:
            z = activate(self.bridge(z), self.bridge_bias, self.bridge_slope)
            if inference:
                z = z.half().float()
            z = F.pad(z, (1,)*4, mode="replicate")
        anchor = h = activate(self.reduce(z), self.bias[0], self.slope[0])
        for i in range(4):
            v = self.core[i % 2](h) + self.gain[i]*anchor
            h = activate(v, self.bias[i+1], self.slope[i+1])
        # Remove the shared phase mean before applying the local RGB gains.
        # Both projections are folded into the exported kernels.
        y = self.out(h)
        y = y - y.mean(1, keepdim=True)
        skip = self.skip - self.skip.mean(0, keepdim=True)
        return reconstruct(x, y, skip+self.base, inference, self.color)

    @torch.no_grad()
    def export(self, dest, gain=1.):
        with dest.open("wb") as f:
            kernel(f, highpass(self.pre.weight))
            write(f, self.bias0)
            write(f, self.slope0)
            if self.bridge is not None:
                kernel(f, self.bridge.weight)
                write(f, self.bridge_bias)
                write(f, self.bridge_slope)
            for op in [self.reduce, *self.core]:
                kernel(f, op.weight)
            write(f, self.bias)
            write(f, self.slope)
            write(f, self.gain)
            w = self.out.weight
            kernel(f, (w-w.mean(0, keepdim=True))*gain)
            skip = highpass(self.skip-self.skip.mean(0, keepdim=True)) + self.base
            kernel(f, (skip-self.base)*gain+self.base)
