"""Spatial pruning of the trained hybrid12 model, with the same 1x1 recurrence."""
import numpy as np
import torch

from channel_loop import Hybrid, write


# Raster order at 3x3 offsets. Each group is a contiguous float4.
SITES = (
    (0, 2), (1, 0), (1, 1), (2, 2),
    (3, 0), (3, 1), (4, 0), (4, 1), (4, 2), (5, 0), (5, 1),
    (6, 2), (7, 0), (7, 1), (8, 2),
)


class Directional(Hybrid):
    def __init__(self):
        super().__init__()
        self.register_buffer("mix", torch.zeros(()))
        mask = torch.zeros(12, 3, 3)
        for k, group in SITES:
            mask[group*4:group*4+4, k//3, k%3] = 1
        self.register_buffer("mask", mask)

    @torch.no_grad()
    def initialize(self, path):
        params = torch.from_numpy(np.fromfile(path, dtype="<f4"))

        def take(t, conv=False):
            nonlocal params
            w, params = params[:t.numel()], params[t.numel():]
            if conv:
                w = w.view(*t.shape[2:], t.shape[1], t.shape[0]).permute(3, 2, 0, 1)
            t.copy_(w.view_as(t))

        for i, layer in enumerate(self.convs):
            take(layer.weight, True)
            take(self.bias[i])
            if i == 2:
                for op in self.body:
                    take(op.weight, True)
                take(self.threshold)
        take(self.detail.weight, True)
        take(self.skip, True)
        # Undo the gain folded into the deployed hybrid12 output.
        self.detail.weight.div_(1.05)
        self.skip.div_(1.05)
        if params.numel():
            raise ValueError("Unexpected hybrid12 weights")

    def spatial_kernel(self, index, weight):
        # Keep every neighbour just before the repeated update.
        if index == 2:
            return weight
        return weight * torch.lerp(self.mask, torch.ones_like(self.mask), self.mix)

    def write_spatial(self, f, index, weight):
        if index == 2:
            return super().write_spatial(f, index, weight)
        if self.mix.item() != 0:
            raise ValueError("Pruning has not finished")
        w = weight.permute(2, 3, 1, 0).reshape(9, 3, 4, 12)
        for k, group in SITES:
            write(f, w[k, group])
