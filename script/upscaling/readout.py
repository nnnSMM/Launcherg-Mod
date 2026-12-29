"""Fit spatial RGB readouts on training features only. No validation images enter the fit."""
import argparse
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from evaluate import double_features
from loop import read, up
from loop2 import sample


@torch.no_grad()
def fit(args):
    torch.manual_seed(7204)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    params = torch.from_numpy(np.fromfile(args.input, dtype="<f4")).cuda()
    assert params.numel() == 16368
    groups = read(args.rgb, "memos") + read(args.rgb, "extra")
    weights = torch.cat([torch.full((len(g),), len(g)**-0.5) for g in groups])
    data = torch.cat(groups)
    del groups
    indices = torch.multinomial(weights, 12288, replacement=True).view(-1, 48).cuda()
    # A 3x3 neighbourhood of 16 hidden channels predicts 4 subpixels x 3 colours.
    n = 171 if args.rgb_skip else 144
    gram = torch.zeros(4, n, n+12, device="cuda", dtype=torch.float64)
    for i, idx in enumerate(indices):
        hr, lr = sample(data.index_select(0, idx), ("box", "bilinear", "bicubic")[i % 3])
        target = F.pixel_unshuffle(hr - up(lr, 2), 2)[:, :, 6:-6, 6:-6]
        y = target.permute(0, 2, 3, 1).reshape(-1, 12)
        if args.rgb_skip:
            raw = F.unfold(lr[:, :, 5:-5, 5:-5], 3).transpose(1, 2).reshape(-1, 3, 9)
            raw = (raw - raw.mean(2, keepdim=True)).reshape(-1, 27)
        for j, h in enumerate(double_features(lr, params)):
            x = F.unfold(h[:, :, 5:-5, 5:-5], 3).transpose(1, 2).reshape(-1, 144)
            if args.rgb_skip:
                x = torch.cat([x, raw], dim=1)
            gram[j] += x.T @ torch.cat((x, y), dim=1)
    xx, xy = gram.cpu().split([n, 12], dim=2)
    ridge = xx.diagonal(dim1=1, dim2=2).mean(1)[:, None, None]*1e-4
    w = torch.linalg.solve(xx + ridge*torch.eye(n), xy)
    heads = w[:, :144].reshape(4, 16, 9, 12).permute(0, 2, 1, 3).reshape(4, -1).float()
    if args.rgb_skip:
        skip = w[:, 144:].reshape(4, 3, 9, 12)
        skip -= skip.mean(2, keepdim=True)
        heads = torch.cat([heads, skip.permute(0, 2, 1, 3).reshape(4, -1).float()], dim=1)
    if args.keep_detail:
        heads[2:] = params[14256:15984].cpu()
    output = torch.cat((params[:14256].cpu(), heads.flatten()))
    assert output.isfinite().all() and output.numel() == 14256+4*12*n
    output.numpy().astype("<f4").tofile(args.output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    variants = parser.add_mutually_exclusive_group()
    variants.add_argument("--keep-detail", action="store_true")
    variants.add_argument("--rgb-skip", action="store_true")
    fit(parser.parse_args())
