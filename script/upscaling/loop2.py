"""Two passes through a shared four-layer RGB block, initialized from the 2x luma CNN."""
import argparse
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from loop import down, read, up
from train import crop

ROOT = Path(__file__).resolve().parents[2] / "src-tauri/src/infrastructure/windowsimpl/upscale"


def activate(x):
    return F.leaky_relu(x, 0.1)


class Loop2(nn.Module):
    def __init__(self):
        super().__init__()
        self.encoder = nn.Conv2d(3, 16, 3, bias=False)
        self.block = nn.ModuleList(nn.Conv2d(16, 16, 3, padding=1, bias=False) for _ in range(4))
        self.feedback = nn.Conv2d(16, 16, 3, padding=1, bias=False)
        self.detail = nn.Conv2d(16, 16, 3, padding=1, bias=False)
        self.output = nn.Conv2d(16, 12, 3, padding=1, bias=False)
        self.early = nn.ModuleList(nn.Conv2d(16, 12, 1, bias=False) for _ in range(2))

    @torch.no_grad()
    def initialize(self):
        data = torch.from_numpy(np.fromfile(ROOT/"quality.bin", dtype="<f4"))

        def layer(inputs, outputs):
            nonlocal data
            n = inputs*outputs*9
            w, data = data[:n], data[n:]
            return w.reshape(3, 3, inputs, outputs).permute(3, 2, 0, 1)

        y = torch.tensor([0.299, 0.587, 0.114])
        self.encoder.weight.copy_(layer(1, 16)*y[None, :, None, None])
        for m in [*self.block, self.detail]:
            m.weight.copy_(layer(16, 16))
        self.output.weight.copy_(layer(16, 4).repeat(3, 1, 1, 1))
        assert data.numel() == 0
        self.feedback.weight.zero_()
        for m in self.early:
            m.weight.zero_()

    def kernel(self):
        w = self.encoder.weight
        return w - w.mean((2, 3), keepdim=True)

    def forward(self, x):
        z = activate(F.conv2d(F.pad(x, (1, 1, 1, 1), mode="replicate"), self.kernel()))
        anchor = self.block[0](z)
        for loop in range(2):
            h = activate(anchor if loop == 0 else anchor + self.feedback(h))
            if loop == 0:
                yield F.pixel_shuffle(self.early[0](h), 2)
            for i in range(1, 4):
                h = activate(self.block[i](h))
                if loop == 0 and i == 1:
                    yield F.pixel_shuffle(self.early[1](h), 2)
            yield F.pixel_shuffle(self.output(activate(self.detail(h))), 2)

    @torch.no_grad()
    def export(self, path):
        layers = [*self.block, self.feedback, self.detail, self.output, *self.early]
        with path.open("wb") as f:
            for w in [self.kernel(), *(m.weight for m in layers)]:
                w.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)
        assert path.stat().st_size == 65472


def sample(batch, mode):
    hr = batch[:, :72, :72].permute(0, 3, 1, 2).float()/255
    lr = (down(hr, 2, mode)*255).round()/255
    return hr, lr.contiguous(memory_format=torch.channels_last)


@torch.no_grad()
def validate(net, val):
    sums = 0
    for i, batch in enumerate(val.split(96)):
        hr, lr = sample(batch, ("box", "bilinear", "bicubic")[i % 3])
        base = up(lr, 2)
        sums = sums + torch.stack([crop((base+e).clamp(0, 1)-hr).square().sum() for e in net(lr)])
    return (-10*torch.log10(sums/(len(val)*3*48*48))).tolist()


def train(args):
    torch.manual_seed(7203)
    torch.backends.cudnn.allow_tf32 = False
    net = Loop2()
    net.initialize()
    net = net.cuda().to(memory_format=torch.channels_last)
    groups = read(args.rgb, "memos") + read(args.rgb, "extra")
    weights = torch.cat([torch.full((len(g),), len(g)**-0.5) for g in groups])
    data = torch.cat(groups)
    del groups
    indices = torch.multinomial(weights, args.steps*32, replacement=True).view(-1, 32).cuda()
    val, = read(args.rgb, "validation")
    opt = torch.optim.AdamW([
        {"params": [*net.encoder.parameters(), *net.block.parameters(), *net.detail.parameters(),
                    *net.output.parameters()], "lr": 0.00024},
        {"params": net.feedback.parameters(), "lr": 0.0008},
        {"params": net.early.parameters(), "lr": 0.003},
    ], fused=True)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.steps, eta_min=0.000015)
    best = -float("inf")
    start = time.monotonic()
    print("initial", validate(net, val))
    for step, idx in enumerate(indices, 1):
        batch = data.index_select(0, idx)
        if step & 1:
            batch = batch.flip(1)
        if step & 2:
            batch = batch.flip(2)
        if step & 4:
            batch = batch.transpose(1, 2)
        hr, lr = sample(batch, ("box", "bilinear", "bicubic")[step % 3])
        base = up(lr, 2)
        opt.zero_grad(set_to_none=True)
        with torch.autocast("cuda", dtype=torch.bfloat16):
            stages = list(net(lr))
        loss = 0
        for e, weight in zip(stages, (0.04, 0.025, 0.25, 0.685)):
            diff = crop(base + e.float() - hr)
            loss = loss + weight*(diff.abs() + 12*diff.square()).mean()
        loss = loss + 0.1*(diff.diff(dim=2).abs().mean() + diff.diff(dim=3).abs().mean())
        loss.backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 0.5)
        opt.step()
        scheduler.step()
        if step % 1000 == 0 or step == 100 or step == args.steps:
            scores = validate(net, val)
            print(step, [round(x, 4) for x in scores], round(time.monotonic()-start, 1))
            score = scores[3] + 0.25*scores[2]
            if score > best:
                best = score
                net.export(args.output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--steps", type=int, default=20000)
    train(parser.parse_args())
