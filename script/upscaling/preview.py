"""Train the short-budget 2x models, including the compact two-pass loop."""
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
        self.repeated = False
        self.convs = nn.ModuleList(nn.Conv2d(1 if i == 0 else width, width, 5 if width == 8 and i == 0 else 3, bias=False)
                                   for i in range(depth))
        self.bias = nn.Parameter(torch.zeros(depth, width, 1, 1))
        self.detail = nn.Conv2d(width, 4, 3, bias=False)
        self.skip = nn.Parameter(torch.zeros(4, 1, 3, 3))

    def forward(self, x, inference=False):
        h = luma(x)
        # The middle pair uses the same kernels on both visits. Only the
        # activation thresholds change on the second visit.
        order = (0, 1, 2, 3, 2, 3, 4) if self.repeated else range(len(self.convs))
        for i, k in enumerate(order):
            layer = self.convs[k]
            w = highpass(layer.weight) if i == 0 else layer.weight
            h = F.conv2d(F.pad(h, (w.size(2)//2,)*4, mode="replicate"), w)
            bias = self.extra[i-4] if self.repeated and i in (4, 5) else self.bias[k]
            h = F.leaky_relu(h.float()+bias, 0.1) - F.leaky_relu(bias, 0.1)
            if inference:
                h = h.half().float()
            elif self.repeated:
                if i == 3:
                    anchor = h
                if i == 5:
                    h = torch.lerp(anchor, h, self.mix)
        y = self.detail(F.pad(h, (1, 1, 1, 1), mode="replicate"))
        rgb = F.conv2d(F.pad(x, (1, 1, 1, 1), mode="replicate"),
                       highpass(self.skip).repeat(3, 1, 1, 1), groups=3)
        z = F.pixel_shuffle(y.repeat(1, 3, 1, 1) + rgb, 2)
        return up(x, 2) + ((z*511).round().clamp(-512, 511)/511 if inference else z)

    @torch.no_grad()
    def export(self, path, gain=1.):
        with path.open("wb") as f:
            for i, layer in enumerate(self.convs):
                w = highpass(layer.weight) if i == 0 else layer.weight
                w.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)
                self.bias[i].cpu().numpy().astype("<f4").tofile(f)
            if self.repeated:
                self.extra.cpu().numpy().astype("<f4").tofile(f)
            for w in (self.detail.weight, highpass(self.skip)):
                (w*gain).permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)


@torch.no_grad()
def validate(net, val):
    sums = 0
    for i, batch in enumerate(val.split(96)):
        hr, lr = sample(batch, ("box", "bilinear", "bicubic")[i % 3])
        pred = (net(lr, True).clamp(0, 1)*255).round()/255
        sums = sums + crop(pred-hr).square().sum()
    return (-10*torch.log10(sums/(len(val)*3*48*48))).item()


def train(args, warm_start=None):
    seed = 7207 if args.distill else 7206
    if args.guide:
        seed = 28734
    elif args.expand:
        seed = 18513
    elif args.directional:
        seed = 6127
    elif args.channel_loop:
        seed = 8233 if args.width == 8 else 8234
    elif args.width != 12:
        seed = 7205
    torch.manual_seed(seed)
    torch.backends.cudnn.allow_tf32 = False
    small = args.width == 8
    steps = 96000 if small else 52000
    rate = 0.00175 if small else 0.002
    mix = None
    if args.guide:
        from channel_loop import Fused
        from evaluate import ROOT
        net = Fused(expand=True)
        net.add_guide(ROOT / "project8.bin")
        net = net.cuda()
        steps, rate = 26000, 0.0009
    elif args.expand:
        from channel_loop import Fused
        net = Fused(expand=True).cuda()
        steps, rate = 48000, 0.002
        if warm_start is not None:
            net.load_state_dict(warm_start)
            net.refine()
            steps, rate = 24000, 0.0007
    elif args.directional:
        from evaluate import ROOT
        from spatial import Directional
        net = Directional().cuda()
        net.initialize(ROOT / "hybrid12.bin")
        steps, rate = 40000, 0.00078
        mix = torch.linspace(1., 0., steps//3, device="cuda")
    elif args.channel_loop:
        from channel_loop import Fused, Hybrid
        net = (Fused() if small else Hybrid()).cuda()
        steps, rate = (80000, 0.002) if small else (68000, 0.00155)
    else:
        net = Preview(args.width, 4 if small else 5).cuda()
    teacher = None
    standard12 = args.width == 12 and not (args.channel_loop or args.directional)
    if standard12:
        steps, rate = 68000, 0.00155
        if args.resume or args.distill:
            if args.resume:
                steps, rate = 46000, 0.0009
                net.load_state_dict(torch.load(args.resume, weights_only=True))
                net.extra = nn.Parameter(net.bias[2:4].clone())
            else:
                from evaluate import preview, weights as read_weights
                steps, rate = 48000, 0.0006
                net.extra = nn.Parameter(net.bias[2:4].clone())
                net.load_state_dict(torch.load(args.distill, weights_only=True))
                net.convs[0].weight = nn.Parameter(F.pad(net.convs[0].weight, (1,)*4))
                teacher = read_weights("preview16")
            net.repeated = True
            # Gradually insert the second pass during training only.
            net.mix = torch.zeros((), device="cuda")
            mix = torch.linspace(0.03 if args.resume else 1., 1., 5000, device="cuda")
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
        mse, edge = (45, 0.05) if teacher is not None else (12, 0.10)
        if args.guide:
            mse, edge = 55, 0.06
        elif args.expand:
            mse, edge = (32, 0.065) if warm_start is None else (90, 0.04)
        elif args.directional:
            mse = 32
        elif args.channel_loop:
            mse = 32 if small else 24
        loss = (diff.abs() + mse*diff.square()).mean()
        loss += edge*(diff.diff(dim=2).abs().mean() + diff.diff(dim=3).abs().mean())
        if teacher is not None:
            with torch.no_grad():
                guide = preview(source, teacher, 16)
            err = crop(pred-guide)
            loss += 0.3*(err.abs() + 16*err.square()).mean()
        loss.backward()
        opt.step()

    modes = ("box", "bilinear", "bicubic")
    checkpoint = None
    best = -float("inf")
    start = time.monotonic()
    graphs = []
    for i, idx in enumerate(indices):
        lr.copy_(schedule[i])
        if mix is not None:
            net.mix.copy_(mix[min(len(mix)-1, i)])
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
            if score > best and (not args.directional or i >= len(mix)):
                best = score
                if args.expand and warm_start is None:
                    checkpoint = {k: v.detach().clone() for k, v in net.state_dict().items()}
                    continue
                # Fold the validation-selected gain into both output paths.
                gain = 1.05 if args.distill or args.channel_loop or args.directional else 1.
                if args.expand or args.guide:
                    gain = 1.10
                net.export(args.output, gain)
                if standard12 and not args.distill:
                    torch.save(net.state_dict(), args.output.with_suffix(".pt"))
    if args.expand and warm_start is None:
        if checkpoint is None:
            raise RuntimeError("Projection warm-up failed to produce a valid checkpoint")
        return checkpoint


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("rgb", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--width", type=int, choices=(8, 12, 16), required=True)
    stage = p.add_mutually_exclusive_group()
    stage.add_argument("--resume", type=Path, help="Insert a second pass into a 12-channel checkpoint")
    stage.add_argument("--distill", type=Path, help="Fine-tune a repeated 12-channel checkpoint")
    stage.add_argument("--channel-loop", action="store_true", help="Use a fused channel loop at width 8 or 12")
    stage.add_argument("--expand", action="store_true", help="Project 16 spatial features to an 8-channel loop")
    stage.add_argument("--guide", action="store_true", help="Reuse four spatial responses in project8")
    stage.add_argument("--directional", action="store_true", help="Prune hybrid12 by spatial direction")
    args = p.parse_args()
    if (args.expand or args.guide) and args.width != 8:
        p.error("Feature projection requires width 8")
    if args.directional and args.width != 12:
        p.error("Spatial pruning requires width 12")
    if args.channel_loop and args.width not in (8, 12):
        p.error("Channel loops require width 8 or 12")
    if (args.resume or args.distill) and args.width != 12:
        p.error("Only the 12-channel model has a repeated block")
    with torch.cuda.stream(torch.cuda.Stream()):
        warm_start = train(args) if args.expand else None
        train(args, warm_start)
