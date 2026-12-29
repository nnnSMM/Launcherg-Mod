"""Train/evaluate 2x luminance residual filters and export D3D11 constant buffers."""
import argparse
import math
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F


class Filter(nn.Module):
    def __init__(self, width, depth):
        super().__init__()
        channels = [1] + [width] * depth + [4]
        self.layers = nn.ModuleList(nn.Conv2d(i, o, 3, padding=1, bias=False)
                                    for i, o in zip(channels, channels[1:]))

    def weights(self):
        # A spatially constant input must have zero residual on all four subpixels.
        w = self.layers[0].weight
        return [w - w.mean((2, 3), keepdim=True)] + [m.weight for m in self.layers[1:]]

    def forward(self, x):
        weights = self.weights()
        for w in weights[:-1]:
            x = F.leaky_relu(F.conv2d(x, w, padding=1), 0.1)
        return F.pixel_shuffle(F.conv2d(x, weights[-1], padding=1), 2)

    @torch.no_grad()
    def export(self, dest):
        # Layer, kernel Y/X, input, output. Groups of 4 outputs form an HLSL float4.
        with dest.open("wb") as out:
            for w in self.weights():
                w.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(out)


def read(folder, prefix):
    files = sorted(folder.glob(prefix + "-*.npy"))
    return [torch.from_numpy(np.load(f, allow_pickle=False)).unsqueeze(1).cuda() for f in files]


def degrade(hr, mode):
    if mode == "box":
        return F.avg_pool2d(hr, 2)
    return F.interpolate(hr, scale_factor=0.5, mode=mode, align_corners=False,
                         antialias=True).clamp(0, 1)


def resize(lr, mode="bilinear"):
    return F.interpolate(lr, scale_factor=2, mode=mode, align_corners=False)


def crop(x):
    # Reduce border influence. Deeper filters can still reach the patch edge.
    return x[:, :, 12:-12, 12:-12]


def metrics(pred, target):
    x, y = crop(pred.clamp(0, 1)), crop(target)
    diff = (x - y).abs()
    mask = torch.maximum(torch.diff(y, dim=2).abs()[:, :, :, :-1],
                         torch.diff(y, dim=3).abs()[:, :, :-1]) >= 0.1
    pool = lambda a: F.avg_pool2d(a, 11, stride=2)
    a, b = pool(x), pool(y)
    ssim = ((2*a*b + 0.01**2) * (2*(pool(x*y) - a*b) + 0.03**2) /
            ((a*a + b*b + 0.01**2) * (pool(x*x + y*y) - a*a - b*b + 0.03**2)))
    return torch.stack([diff.square().sum(), torch.ones_like(diff).sum(), ssim.sum(),
                        torch.ones_like(ssim).sum(), (diff[:, :, :-1, :-1]*mask).sum(), mask.sum()])


@torch.no_grad()
def evaluate(model, data, verbose=False):
    scores = []
    for mode in ("box", "bicubic", "bilinear"):
        sums = {}
        for hr in data.split(128):
            hr = hr.float() / 255
            lr = degrade(hr, mode)
            base = resize(lr)
            results = {"cnn": base + model(lr)}
            if verbose:
                results.update(linear=base, cubic=resize(lr, "bicubic"))
            for name, pred in results.items():
                sums[name] = sums.get(name, 0) + metrics(pred, hr)
        for name, total in sums.items():
            mse, n, ssim, windows, err, pixels = total.tolist()
            psnr = -10 * math.log10(mse / n)
            if name == "cnn":
                scores.append(psnr)
            if verbose:
                print(f"{mode:8} {name:6} PSNR={psnr:.4f} SSIM={ssim/windows:.5f} edgeMAE={255*err/pixels:.4f}")
    return sum(scores) / len(scores)


def train(args, model, dest):
    groups = read(args.patches, "memos") + read(args.patches, "extra")
    train_set = torch.cat(groups)
    # Each group's total sampling weight grows with sqrt(size), not frame count.
    weights = torch.cat([torch.full((len(g),), len(g)**-0.5) for g in groups])
    samples = torch.multinomial(weights, args.steps * 48, replacement=True).view(-1, 48).cuda()
    val, = read(args.patches, "validation")
    opt = torch.optim.AdamW(model.parameters(), lr=0.002, fused=True)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.steps, eta_min=0.00004)
    best = -math.inf
    start = time.monotonic()
    for step, idx in enumerate(samples, 1):
        hr = train_set.index_select(0, idx).float() / 255
        if step & 1:
            hr = hr.flip(2)
        if step & 2:
            hr = hr.flip(3)
        if step & 4:
            hr = hr.transpose(2, 3).contiguous()
        lr = degrade(hr, ("box", "bicubic", "bilinear")[step % 3])
        opt.zero_grad(set_to_none=True)
        with torch.autocast("cuda", dtype=torch.bfloat16):
            residual = model(lr)
        error = crop(resize(lr) + residual.float() - hr)
        loss = (error.abs() + 4*error.square()).mean()
        loss = loss + 0.15 * (error.diff(dim=2).abs().mean() + error.diff(dim=3).abs().mean())
        loss.backward()
        opt.step()
        scheduler.step()
        if step % 2000 == 0 or step == args.steps:
            score = evaluate(model, val)
            print(f"step={step} validation={score:.4f} dB elapsed={time.monotonic()-start:.1f}s", flush=True)
            if score > best:
                best = score
                torch.save(model.state_dict(), dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("patches", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--width", type=int, default=16)
    parser.add_argument("--depth", type=int, default=3)
    parser.add_argument("--steps", type=int, default=16000)
    parser.add_argument("--test", action="store_true", help="Evaluate previously selected weights once")
    args = parser.parse_args()
    torch.manual_seed(7201)
    torch.backends.cudnn.allow_tf32 = False
    model = Filter(args.width, args.depth).cuda().to(memory_format=torch.channels_last)
    dest = args.output.with_suffix(".pt")
    if not args.test:
        train(args, model, dest)
    model.load_state_dict(torch.load(dest, weights_only=True))
    model.export(args.output)
    split = "test" if args.test else "validation"
    print(split, evaluate(model, read(args.patches, split)[0], verbose=True))
