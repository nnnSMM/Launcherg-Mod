"""2x models with shared 1x1 convolutions evaluated inside one D3D11 pass."""
import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from loop import luma, up


def highpass(w):
    return w - w.mean((2, 3), keepdim=True)


def activate(x, bias, slope=None):
    if slope is not None:
        # Shifted PReLU with the response to zero removed, even when slope > 1.
        x = x.float()
        return x + (slope-1)*((x+bias).clamp_max(0)-bias.clamp_max(0))
    return F.leaky_relu(x.float()+bias, 0.1) - F.leaky_relu(bias, 0.1)


def reconstruct(x, y, skip, inference, color=None):
    rgb = F.conv2d(F.pad(x, (1,)*4, mode="replicate"),
                   highpass(skip).repeat(3, 1, 1, 1), groups=3)
    detail = color(x, y) if color else y.repeat(1, 3, 1, 1)
    z = F.pixel_shuffle(detail + rgb, 2)
    return up(x, 2) + ((z*511).round().clamp(-512, 511)/511 if inference else z)


def write(f, w):
    w.contiguous().cpu().numpy().astype("<f4").tofile(f)


def kernel(f, w):
    write(f, w.permute(2, 3, 1, 0))


class Fused(nn.Module):
    def __init__(self, expand=False, color=None):
        super().__init__()
        self.color = color
        width = 16 if expand else 8
        self.pre = nn.Conv2d(1, width, 5, bias=False)
        self.threshold = nn.Parameter(torch.zeros(width, 1, 1))
        self.project = self.slope = self.pre_slope = self.project_slope = None
        if expand:
            self.project = nn.Conv2d(width, 8, 1, bias=False)
            self.project_bias = nn.Parameter(torch.zeros(8, 1, 1))
            self.slope = nn.Parameter(torch.full((5, 8, 1, 1), 0.1))
        self.guide = None
        self.encoder = nn.Conv2d(8, 8, 3, bias=False)
        self.core = nn.ModuleList(nn.Conv2d(8, 8, 1, bias=False) for _ in range(2))
        self.bias = nn.Parameter(torch.zeros(5, 8, 1, 1))
        self.gain = nn.Parameter(torch.full((2, 8, 1, 1), 0.2))
        self.out = nn.Conv2d(8, 4, 1, bias=False)
        self.skip = nn.Parameter(torch.zeros(4, 1, 3, 3))

    def refine(self):
        # The first training stage learns the projection with fixed slopes.
        self.pre_slope = nn.Parameter(torch.full_like(self.threshold, 0.1))
        self.project_slope = nn.Parameter(torch.full_like(self.project_bias, 0.1))

    @torch.no_grad()
    def add_guide(self, path):
        """Start from project8 or continue from a deployed guide8 buffer."""
        self.load_buffer(path)

    @torch.no_grad()
    def load_buffer(self, path):
        data = torch.from_numpy(np.fromfile(path, dtype="<f4"))

        def take(t, conv=False):
            nonlocal data
            values, data = data[:t.numel()], data[t.numel():]
            if conv:
                values = values.view(*t.shape[2:], t.shape[1], t.shape[0]).permute(3, 2, 0, 1)
            t.copy_(values.view_as(t))

        if self.project is None:
            if data.numel() != 1036:
                raise ValueError("Expected fused8 weights")
        else:
            if data.numel() not in (1444, 1684):
                raise ValueError("Expected project8 or guide8 weights")
            self.refine()
        take(self.pre.weight, True)
        take(self.threshold)
        if self.project is not None:
            take(self.project.weight, True)
            take(self.project_bias)
            take(self.pre_slope)
            take(self.project_slope)
        for op in [self.encoder, *self.core]:
            take(op.weight, True)
        take(self.bias)
        take(self.gain)
        if self.slope is not None:
            take(self.slope)
        take(self.out.weight, True)
        if self.project is None:
            take(self.skip, True)
            return
        self.guide = nn.Conv2d(8, 4, 3, bias=False)
        self.register_buffer("axes", torch.tensor([[0., 1., 0.], [1., 1., 1.], [0., 1., 0.]]))
        self.updates = nn.Conv2d(4, 16, 1, bias=False)
        self.detail = nn.Conv2d(4, 4, 1, bias=False)
        nn.init.zeros_(self.updates.weight)
        nn.init.zeros_(self.detail.weight)
        if data.numel() == self.skip.numel():
            # Undo project8's output gain before learning the new paths.
            self.out.weight.div_(1.10)
            take(self.skip, True)
            self.skip.div_(1.10)
        else:
            self.guide.weight.zero_()
            self.guide.weight.permute(2, 3, 1, 0)[self.axes.bool()] = data[:160].view(5, 8, 4)
            data = data[160:]
            for w in self.updates.weight.chunk(2):
                take(w, True)
            take(self.detail.weight, True)
            take(self.skip, True)

    def forward(self, x, inference=False):
        z = F.conv2d(F.pad(luma(x), (2,)*4, mode="replicate"), highpass(self.pre.weight))
        z = activate(z, self.threshold, self.pre_slope)
        if self.project is not None:
            z = activate(self.project(z), self.project_bias, self.project_slope)
        if inference:
            z = z.half().float()
        patch = F.pad(z, (1,)*4, mode="replicate")
        h = self.encoder(patch)
        if self.guide is not None:
            guide = F.conv2d(patch, self.guide.weight*self.axes).abs()
            updates = self.updates(guide).chunk(2, dim=1)
        slopes = self.slope if self.slope is not None else [None]*5
        anchor = h = activate(h, self.bias[0], slopes[0])
        for i in range(4):
            h = self.core[i % 2](h)
            if i >= 2:
                h = h + self.gain[i-2]*anchor
            elif self.guide is not None:
                h = h + updates[i]
            h = activate(h, self.bias[i+1], slopes[i+1])
        y = self.out(h)
        if self.guide is not None:
            y = y + self.detail(guide)
        return reconstruct(x, y, self.skip, inference, self.color)

    @torch.no_grad()
    def export(self, path, gain):
        # Match the spatial mean reduction order of the guide8 CPU checkpoint.
        pre, skip = self.pre.weight, self.skip
        if self.guide is not None:
            pre, skip = pre.cpu(), skip.cpu()
        with path.open("wb") as f:
            kernel(f, highpass(pre))
            write(f, self.threshold)
            if self.project is not None:
                kernel(f, self.project.weight)
                write(f, self.project_bias)
                write(f, self.pre_slope)
                write(f, self.project_slope)
            for layer in [self.encoder, *self.core]:
                kernel(f, layer.weight)
            # Keep the step dimension first for per-step vectors.
            write(f, self.bias)
            write(f, self.gain)
            if self.slope is not None:
                write(f, self.slope)
            kernel(f, self.out.weight*gain)
            if self.guide is not None:
                # Pack the five occupied offsets in raster order.
                write(f, self.guide.weight.permute(2, 3, 1, 0)[self.axes.bool()])
                for w in self.updates.weight.chunk(2, dim=0):
                    kernel(f, w)
                kernel(f, self.detail.weight*gain)
            kernel(f, highpass(skip)*gain)


class Hybrid(nn.Module):
    def __init__(self):
        super().__init__()
        self.convs = nn.ModuleList(nn.Conv2d(12, 12, 3, bias=False) if i
                                   else nn.Conv2d(1, 12, 5, bias=False) for i in range(5))
        self.body = nn.ModuleList(nn.Conv2d(12, 12, 1, bias=False) for _ in range(2))
        self.threshold = nn.Parameter(torch.zeros(2, 12, 1, 1))
        self.bias = nn.Parameter(torch.zeros(5, 12, 1, 1))
        self.detail = nn.Conv2d(12, 4, 3, bias=False)
        self.skip = nn.Parameter(torch.zeros(4, 1, 3, 3))

    def spatial_kernel(self, index, weight):
        return weight

    def write_spatial(self, f, index, weight):
        kernel(f, weight)

    def forward(self, x, inference=False):
        h = luma(x)
        for i, layer in enumerate(self.convs):
            w = self.spatial_kernel(i, layer.weight) if i else highpass(layer.weight)
            z = F.conv2d(F.pad(h, (1 if i else 2,)*4, mode="replicate"), w)
            h = activate(z, self.bias[i])
            if i == 2:
                anchor = h
                for threshold in self.threshold:
                    h = anchor + self.body[1](activate(self.body[0](h), threshold)).float()
            if inference:
                h = h.half().float()
        y = self.detail(F.pad(h, (1,)*4, mode="replicate"))
        return reconstruct(x, y, self.skip, inference)

    @torch.no_grad()
    def export(self, path, gain):
        with path.open("wb") as f:
            for i, layer in enumerate(self.convs):
                if i:
                    self.write_spatial(f, i, layer.weight)
                else:
                    kernel(f, highpass(layer.weight))
                write(f, self.bias[i])
                if i == 2:
                    for op in self.body:
                        kernel(f, op.weight)
                    write(f, self.threshold)
            kernel(f, self.detail.weight*gain)
            kernel(f, highpass(self.skip)*gain)
