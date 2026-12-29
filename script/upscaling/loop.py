"""Shared spatial recurrence. One state step per dispatch, independent RGB heads for 2x and 3x."""
import argparse
import copy
import math
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from train import crop, degrade


class Loop(nn.Module):
    def __init__(self):
        super().__init__()
        self.encode = nn.ModuleList(nn.Conv2d(3, 16, 3, bias=False) for _ in (2, 3))
        self.update = nn.Conv2d(16, 16, 3, bias=False)
        self.decode = nn.ModuleList(nn.Conv2d(16, 3*s*s, 1, bias=False) for s in (2, 3))

    def encoder(self, scale):
        w = self.encode[scale-2].weight
        return w - w.mean((2, 3), keepdim=True)

    def separate_exits(self):
        # Start from the same two heads. Only the final pointwise projections
        # specialize by depth, so the operation count at display time is unchanged.
        self.decode = nn.ModuleList([copy.deepcopy(m) for _ in range(4) for m in self.decode])

    def forward(self, x, scale, steps=8):
        separate = len(self.decode) > 2
        if separate:
            x = F.pad(x, (1, 1, 1, 1), mode="replicate")
        z = F.conv2d(x, self.encoder(scale), padding=0 if separate else 1)
        h = F.leaky_relu(z, 0.1)
        for i in range(1, steps+1):
            h = 0.25*h + 0.75*F.leaky_relu(z + F.conv2d(h, self.update.weight, padding=1), 0.1)
            if i in (1, 2, 4, 8):
                offset = 2*(i.bit_length()-1) if separate else 0
                yield F.pixel_shuffle(self.decode[offset+scale-2](h), scale)

    @torch.no_grad()
    def export(self, out):
        with out.open("wb") as f:
            for s in (2, 3):
                self.encoder(s).permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)
            self.update.weight.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)
            for i, decoder in enumerate(self.decode):
                # Pack all output colors for a subpixel into a single float4.
                s = 2 + i % 2
                w = decoder.weight.reshape(3, s*s, 16).permute(1, 2, 0)
                F.pad(w, (0, 1)).cpu().numpy().astype("<f4").tofile(f)


def read(folder, prefix):
    return [torch.from_numpy(np.load(f, allow_pickle=False)).cuda() for f in sorted(folder.glob(prefix + "-*.npy"))]


def down(hr, scale, mode):
    if scale == 2:
        return degrade(hr, mode)
    if mode == "box":
        return F.avg_pool2d(hr, scale)
    return F.interpolate(hr, scale_factor=1/scale, mode=mode, align_corners=False, antialias=True).clamp(0, 1)


def up(lr, scale, mode="bilinear"):
    return F.interpolate(lr, scale_factor=scale, mode=mode, align_corners=False)


def luma(x):
    return x[:, :1]*0.299 + x[:, 1:2]*0.587 + x[:, 2:]*0.114


@torch.no_grad()
def validate(model, data):
    scores = []
    for scale in (2, 3):
        sums = 0
        for i, batch in enumerate(data.split(96)):
            hr = batch[:, :72, :72].permute(0, 3, 1, 2).float()/255
            lr = down(hr, scale, ("box", "bilinear", "bicubic")[i % 3])
            sums = sums + torch.stack([crop(up(lr, scale) + e - hr).square().sum()
                                      for e in model(lr, scale)])
        scores += (-10*torch.log10(sums/(len(data)*3*48*48))).tolist()
    return scores


def train(args, model, dest):
    groups = read(args.rgb, "memos") + read(args.rgb, "extra")
    weights = torch.cat([torch.full((len(g),), len(g)**-0.5) for g in groups])
    data = torch.cat(groups)
    del groups
    samples = torch.multinomial(weights, args.steps * 32, replacement=True).view(-1, 32).cuda()
    val, = read(args.rgb, "validation")
    opt = torch.optim.AdamW(model.parameters(), lr=0.0006 if args.resume else 0.002, fused=True)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.steps, eta_min=0.00004)
    start = time.monotonic()
    best = -math.inf
    for step, idx in enumerate(samples, 1):
        scale = 2 + step % 2
        hr = data.index_select(0, idx)[:, :72, :72].permute(0, 3, 1, 2).float() / 255
        if step & 2:
            hr = hr.flip(2)
        if step & 4:
            hr = hr.flip(3)
        if step & 8:
            hr = hr.transpose(2, 3)
        lr = down(hr, scale, ("box", "bilinear", "bicubic")[step % 3])
        base = up(lr, scale)
        opt.zero_grad(set_to_none=True)
        with torch.autocast("cuda", dtype=torch.bfloat16):
            stages = list(model(lr.contiguous(memory_format=torch.channels_last), scale))
        loss = 0
        supervision = (0.25, 0.1, 0.15, 0.5) if args.resume else (0.30, 0.15, 0.20, 0.35)
        if args.separate_exits:
            supervision = (0.4, 0.1, 0.1, 0.4)
        for residual, weight in zip(stages, supervision):
            diff = crop(base + residual.float() - hr)
            loss = loss + weight * (diff.abs() + 4 * diff.square()).mean()
        loss = loss + 0.1*(diff.diff(dim=2).abs().mean() + diff.diff(dim=3).abs().mean())
        if args.resume:
            # Enforce consistency with the exact synthetic degradation used above.
            projection = down(base+stages[-1].float(), scale, ("box", "bilinear", "bicubic")[step % 3])
            loss = loss + 0.15*(projection-lr).abs()[:, :, 4:-4, 4:-4].mean()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
        opt.step()
        scheduler.step()
        if step % 2000 == 0 or step == args.steps or step == 200:
            scores = validate(model, val)
            print(step, [round(x, 3) for x in scores], round(time.monotonic()-start, 1), flush=True)
            score = sum(scores[i] for i in (0, 3, 4, 7))
            if score > best:
                best = score
                torch.save(model.state_dict(), dest)
                model.export(args.output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--steps", type=int, default=20000)
    parser.add_argument("--resume", type=Path)
    parser.add_argument("--separate-exits", action="store_true")
    args = parser.parse_args()
    torch.manual_seed(7201)
    torch.backends.cudnn.allow_tf32 = False
    net = Loop().cuda().to(memory_format=torch.channels_last)
    if args.resume:
        net.load_state_dict(torch.load(args.resume, weights_only=True))
        torch.manual_seed(7202)
    if args.separate_exits:
        net.separate_exits()
    train(args, net, args.output.with_suffix(".pt"))
