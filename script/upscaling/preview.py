"""Train the two shorter 2x budget options. No recurrent weights are changed."""
import argparse
from pathlib import Path
import time

import torch
from torch import nn
import torch.nn.functional as F

from loop import read, up, luma
from loop2 import sample
from train import crop


def highpass(w):
    return w - w.mean((2, 3), keepdim=True)


class Preview(nn.Module):
    def __init__(self, width, depth):
        super().__init__()
        self.convs = nn.ModuleList(nn.Conv2d(1 if i == 0 else width, width, 5 if width == 8 and i == 0 else 3, bias=False)
                                   for i in range(depth))
        self.bias = nn.Parameter(torch.zeros(depth, width, 1, 1))
        self.detail = nn.Conv2d(width, 4, 3, bias=False)
        self.skip = nn.Parameter(torch.zeros(4, 1, 3, 3))

    def forward(self, x, inference=False):
        h = luma(x)
        for i, layer in enumerate(self.convs):
            w = highpass(layer.weight) if i == 0 else layer.weight
            h = F.conv2d(F.pad(h, (w.size(2)//2,)*4, mode="replicate"), w)
            bias = self.bias[i]
            h = F.leaky_relu(h.float()+bias, 0.1) - F.leaky_relu(bias, 0.1)
            if inference:
                h = h.half().float()
        y = self.detail(F.pad(h, (1, 1, 1, 1), mode="replicate"))
        rgb = F.conv2d(F.pad(x, (1, 1, 1, 1), mode="replicate"),
                       highpass(self.skip).repeat(3, 1, 1, 1), groups=3)
        z = F.pixel_shuffle(y.repeat(1, 3, 1, 1) + rgb, 2)
        return up(x, 2) + ((z*511).round().clamp(-512, 511)/511 if inference else z)

    @torch.no_grad()
    def export(self, path):
        with path.open("wb") as f:
            for i, layer in enumerate(self.convs):
                w = highpass(layer.weight) if i == 0 else layer.weight
                w.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)
                self.bias[i].cpu().numpy().astype("<f4").tofile(f)
            for w in (self.detail.weight, highpass(self.skip)):
                w.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)


@torch.no_grad()
def validate(net, val):
    sums = 0
    for i, batch in enumerate(val.split(96)):
        hr, lr = sample(batch, ("box", "bilinear", "bicubic")[i % 3])
        pred = (net(lr, True).clamp(0, 1)*255).round()/255
        sums = sums + crop(pred-hr).square().sum()
    return (-10*torch.log10(sums/(len(val)*3*48*48))).item()


def train(args):
    torch.manual_seed(7205)
    torch.backends.cudnn.allow_tf32 = False
    small = args.width == 8
    steps = 96000 if small else 52000
    rate = 0.00175 if small else 0.002
    net = Preview(args.width, 4 if small else 5).cuda()
    groups = read(args.rgb, "memos") + read(args.rgb, "extra")
    weights = torch.cat([torch.full((len(g),), len(g)**-0.5) for g in groups])
    data = torch.cat(groups)
    del groups
    indices = torch.multinomial(weights, steps*32, replacement=True).view(-1, 32).cuda()
    val, = read(args.rgb, "validation")
    lr = torch.tensor(rate, device="cuda")
    opt = torch.optim.AdamW(net.parameters(), lr=lr, fused=True, capturable=True)
    schedule = 0.000025 + (rate-0.000025)*(1+torch.linspace(0, torch.pi, steps).cos())/2
    schedule = schedule.cuda()
    batch = torch.empty_like(data[:32])

    def step(mode, flips):
        x = batch
        if flips & 1:
            x = x.flip(1)
        if flips & 2:
            x = x.flip(2)
        if flips & 4:
            x = x.transpose(1, 2)
        target, source = sample(x, mode)
        opt.zero_grad(set_to_none=True)
        with torch.autocast("cuda", dtype=torch.bfloat16):
            pred = net(source)
        diff = crop(pred-target)
        loss = (diff.abs() + 12*diff.square()).mean()
        loss += 0.10*(diff.diff(dim=2).abs().mean() + diff.diff(dim=3).abs().mean())
        loss.backward()
        opt.step()

    modes = ("box", "bilinear", "bicubic")
    best = -float("inf")
    start = time.monotonic()
    graphs = []
    for i, idx in enumerate(indices):
        lr.copy_(schedule[i])
        torch.index_select(data, 0, idx, out=batch)
        if i < 12:
            step(modes[i % 3], i)
        else:
            if len(graphs) < 24:
                graph = torch.cuda.CUDAGraph()
                with torch.cuda.graph(graph):
                    step(modes[i % 3], i)
                graphs.append(graph)
            graphs[(i-12) % 24].replay()
        if (i + 1) % 2000 == 0 or i == 199 or i + 1 == steps:
            score = validate(net, val)
            print(i + 1, round(score, 5), round(time.monotonic()-start, 2), flush=True)
            if score > best:
                best = score
                net.export(args.output)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("rgb", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--width", type=int, choices=(8, 16), required=True)
    with torch.cuda.stream(torch.cuda.Stream()):
        train(p.parse_args())
