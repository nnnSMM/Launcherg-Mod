"""Fine-tune 2x models on VN images, selecting weights on a separate work."""
import argparse
import copy
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from channel_loop import Fused, highpass
from pixel_loop import PIXEL_MODELS, PixelLoop
from loop import luma, read, up
from loop2 import ROOT, sample
from preview import Preview
from train import crop

MODES = ("box", "bilinear", "bicubic")


def pack(x):
    return (x*511).round().clamp(-512, 511)/511


def local_color(x, detail):
    """Expand four luma phases using one bounded RGB gain per input pixel."""
    p = F.pad(x, (1,)*4, mode="replicate")
    neighbors = torch.stack((p[:, :, 1:-1, :-2], p[:, :, 1:-1, 2:],
                             p[:, :, :-2, 1:-1], p[:, :, 2:, 1:-1]), dim=2)
    delta = neighbors - x.unsqueeze(2)
    y = luma(delta)
    slope = ((delta-y)*y).sum(2) / (0.01 + y.square().sum(2))
    gain = 1 + slope.clamp(-1, 1)
    return (detail.unsqueeze(1)*gain.unsqueeze(2)).flatten(1, 2)


@torch.no_grad()
def load_preview(path):
    model = Preview(16, 5)
    data = torch.from_numpy(np.fromfile(path, dtype="<f4"))

    def load(w):
        nonlocal data
        values, data = data[:w.numel()], data[w.numel():]
        if w.ndim == 4:
            values = values.view(3, 3, w.size(1), w.size(0)).permute(3, 2, 0, 1)
        w.copy_(values.view_as(w))

    for layer, bias in zip(model.convs, model.bias):
        load(layer.weight)
        load(bias)
    load(model.detail.weight)
    load(model.skip)
    if data.numel():
        raise ValueError("Expected preview16 weights")
    return model


class Detail(nn.Module):
    def __init__(self, path):
        super().__init__()
        self.project_luma = False
        data = torch.from_numpy(np.fromfile(path, dtype="<f4"))

        def take(inputs, outputs):
            nonlocal data
            n = inputs*outputs*9
            w, data = data[:n], data[n:]
            return nn.Parameter(w.reshape(3, 3, inputs, outputs).permute(3, 2, 0, 1).contiguous())

        legacy = data.numel() == 432 + 6*2304 + 4*2052
        compact = data.numel() == 432 + 6*2304 + 5*16 + 900
        if not legacy and not compact and data.numel() != 432 + 6*2304 + 5*16 + 2052:
            raise ValueError("Expected a 2x RGB loop or detail buffer")
        self.encoder = take(3, 16)
        self.body = nn.ParameterList([take(16, 16)])
        shifts = torch.zeros(5, 16, 1, 1)
        for b in shifts:
            self.body.append(take(16, 16))
            if not legacy:
                b.copy_(data[:16].view_as(b))
                data = data[16:]
        self.bias = nn.Parameter(shifts)
        if legacy:
            # Only the last RGB decoder runs in the app.
            data = data[3*2052:]
        self.head = take(16, 4 if compact else 12)
        self.skip = take(3, 12)

    def forward(self, x, inference=False):
        def conv(h, w):
            if inference:
                return F.conv2d(F.pad(h, (1,)*4, mode="replicate"), w)
            return F.conv2d(h, w, padding=1)

        def store(h):
            return h.half().float() if inference else h

        def act(v, index):
            b = self.bias[index]
            return store(F.leaky_relu(v.float()+b, 0.1) - F.leaky_relu(b, 0.1))

        # Exported filters are already zero-mean. During training and
        # validation project the current parameters before using them.
        encoder = highpass(self.encoder) if self.training else self.encoder
        skip = highpass(self.skip) if self.training else self.skip
        z = F.conv2d(F.pad(x, (1,)*4, mode="replicate"), encoder)
        anchor = store(conv(F.leaky_relu(store(z), 0.1), self.body[0]))
        h = F.leaky_relu(anchor, 0.1)
        for step in range(2):
            if step:
                h = act(anchor + conv(h, self.body[4]), 3)
            for i in range(3):
                h = act(conv(h, self.body[i+1]), i)
        h = act(conv(h, self.body[5]), 4)
        head = self.head
        if self.project_luma:
            # Train the legacy RGB parameters through the same projection
            # that box.py folds into the compact decoder at export.
            head = luma(head.reshape(1, 3, 4, 16, 3, 3))[0, 0]
        detail = conv(h, head)
        if head.size(0) == 4:
            detail = local_color(x, detail)
        detail = F.pixel_shuffle(detail + conv(x, skip), 2)
        return up(x, 2) + (pack(detail) if inference else detail)

    @torch.no_grad()
    def export(self, dest, gain=1.):
        with dest.open("wb") as f:
            def kernel(w):
                w.permute(2, 3, 1, 0).cpu().numpy().astype("<f4").tofile(f)

            kernel(highpass(self.encoder))
            kernel(self.body[0])
            for w, b in zip(self.body[1:], self.bias):
                kernel(w)
                b.cpu().numpy().astype("<f4").tofile(f)
            kernel(self.head*gain)
            kernel(highpass(self.skip)*gain)


@torch.no_grad()
def validate(model, val, sampler=sample):
    sums = []
    for mode in MODES:
        total = 0
        for batch in val.split(128):
            target, lr = sampler(batch, mode)
            pred = (model(lr, True).clamp(0, 1)*255).round()/255
            total = total + crop(pred-target).square().sum()
        sums.append(total / (len(val)*3*48*48))
    errors = torch.stack(sums)
    return (-10*torch.log10(torch.cat((errors.mean().view(1), errors)))).cpu().tolist()


def art_options(args):
    return bool(args.teacher or args.reparam or args.art_loss or args.ema or args.phase or args.glyph_font)


def training_model(args):
    if args.model == "refine16":
        from refine import Refinement
        return Refinement(args.initial)
    if args.model == "deep48":
        from deep_loop import DeepLoop
        return DeepLoop()
    if args.model in PIXEL_MODELS:
        return PixelLoop(*PIXEL_MODELS[args.model], color=local_color)
    if args.model == "fused8":
        net = Fused(color=local_color)
        net.load_buffer(args.initial)
    elif args.model == "guide8":
        net = Fused(expand=True, color=local_color if art_options(args) else None)
        net.add_guide(args.initial)
    elif args.model == "preview16":
        net = load_preview(args.initial)
    else:
        net = Detail(args.initial)
    if args.reparam:
        from art_training import RepKernel, branch_kernels
        if isinstance(net, Fused):
            nn.utils.parametrize.register_parametrization(net.encoder, "weight", RepKernel(net.encoder.weight))
        else:
            branch_kernels(net.body)
    return net


def train(args, model_factory=training_model, extra_loss=None, *, sampler=sample, phase_teacher=None):
    torch.manual_seed(32812)
    torch.backends.cudnn.allow_tf32 = False
    net = model_factory(args).to(device="cuda", memory_format=torch.channels_last)
    groups = read(args.rgb, "memos") + read(args.rgb, "extra")
    weights = torch.cat([torch.full((len(g),), len(g)**-0.5) for g in groups])
    data = torch.cat(groups)
    del groups
    if args.edge_focus:
        # Cheap proxy for edge density. Keep smooth gradients in the mix
        # and cap the influence of a single busy image.
        edge = torch.cat([x[:, ::2, :, 1].float().diff(dim=2).abs().mean((1, 2))
                          for x in data.split(512)])
        weights *= (edge.cpu()/10).clamp(0.25, 3.)
    if args.glyph_font:
        from art_training import mix_glyphs
        text = mix_glyphs(data, args.glyph_font)
        data = torch.cat((data, text))
        weights = torch.cat((weights, torch.full((len(text),), weights.sum().item() / (11*len(text)))))
    if args.art_loss or args.phase:
        from art_training import edge_penalty, phase_loss, png_weights, sobel
        filters = sobel(data.device)
    if args.art_loss:
        complexity = png_weights(data)
        sample_weight = torch.empty(32, device=data.device)
    indices = torch.multinomial(weights, args.steps*32, replacement=True).view(-1, 32).cuda()
    val, = read(args.rgb, "validation")
    batch = torch.empty_like(data[:32])
    rate = torch.tensor(args.lr, device="cuda")
    schedule = (0.000008 + (args.lr-0.000008)*(1+torch.linspace(0, torch.pi, args.steps).cos())/2).cuda()
    optimizer = torch.optim.AdamW(net.parameters(), lr=rate, fused=True, capturable=True)
    mse, gradient = (4, 0.16) if args.edge_focus else (32, 0.14)
    views = 32 if args.edge_focus else 8
    teacher = phase_teacher
    if args.teacher:
        if args.model == "refine16":
            from deep_loop import DeepLoop
            deep = DeepLoop.load(args.teacher).requires_grad_(False)

            def teacher(x):
                # Match training padding for the teacher's inner convolutions.
                return deep(x, inference=False)
        else:
            from artflow import artflow
            teacher = artflow(args.teacher)
        if isinstance(net, Detail):
            net.project_luma = net.head.size(0) == 12
        mse, gradient = 8, 0.10

    shadow = copy.deepcopy(net) if args.ema else None
    if shadow is not None:
        shadow.requires_grad_(False)

    def step(mode, flips):
        x = batch
        if flips & 1:
            x = x.flip(1)
        if flips & 2:
            x = x.flip(2)
        if flips & 4:
            x = x.transpose(1, 2)
        if args.edge_focus:
            # Move the 72x72 crop across all four possible box origins.
            dy, dx = (flips >> 3) & 1, (flips >> 4) & 1
            x = x[:, dy:, dx:]
        if args.mixed:
            # See all three kernels in one update, avoiding a sequence of
            # mutually contradictory gradients on sharp and soft edges.
            pairs = [sample(part, MODES[(mode+j) % 3])
                     for j, part in enumerate(x.split([11, 11, 10]))]
            hr, lr = (torch.cat(tensors) for tensors in zip(*pairs))
        else:
            hr, lr = sampler(x, mode)
        optimizer.zero_grad(set_to_none=True)
        with torch.autocast("cuda", dtype=torch.float16 if teacher or args.phase else torch.bfloat16):
            pred = net(lr)
        diff = crop(pred-hr)
        error = diff.abs()
        target = hr
        if teacher:
            with torch.no_grad(), torch.autocast("cuda", dtype=torch.float16):
                target = teacher(lr)
            if not args.phase:
                error = 0.42*error + 0.58*crop(pred-target).abs()
        if args.phase:
            loss = phase_loss(crop(pred), crop(hr), crop(target))
            if extra_loss is not None:
                loss = loss + extra_loss(crop(pred), crop(hr))
            if args.model in ("refine16", "small"):
                loss = loss + 7*diff.square().mean() + .35*crop(pred-target).abs().mean()
            loss += edge_penalty(pred, hr, filters)
        elif args.art_loss:
            loss = (sample_weight * error.mean((1, 2, 3))).mean()
            loss += edge_penalty(pred, hr, filters)
        else:
            loss = (error + mse*diff.square()).mean()
            loss += gradient*(diff.diff(dim=2).abs().mean() + diff.diff(dim=3).abs().mean())
        if teacher or args.phase:
            # Fixed loss scale keeps the captured FP16 step free of CPU sync.
            (loss*256).backward()
            torch._foreach_mul_([p.grad for p in net.parameters()], 1./256)
        else:
            loss.backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 0.5)
        optimizer.step()
        if shadow is not None:
            with torch.no_grad():
                torch._foreach_lerp_(list(shadow.parameters()), list(net.parameters()), 0.001)

    # The validation set alone selects the weights. No gradients or classifier
    # information about the input resampling method are needed at inference.
    modes = range(3) if args.mixed else (("box",) if args.box else MODES)
    selected = shadow if shadow is not None else net
    start = time.monotonic()
    graphs = []
    best = -float("inf")
    print("initial validation", validate(net, val, sampler), flush=True)
    for i, idx in enumerate(indices):
        rate.copy_(schedule[i])
        torch.index_select(data, 0, idx, out=batch)
        if args.art_loss:
            torch.index_select(complexity, 0, idx, out=sample_weight)
        if i < 12:
            step(modes[i % len(modes)], i)
        else:
            if len(graphs) < views*len(modes):
                graph = torch.cuda.CUDAGraph()
                with torch.cuda.graph(graph, pool=graphs[0].pool() if graphs else None):
                    step(modes[i % len(modes)], i)
                graphs.append(graph)
            graphs[(i-12) % len(graphs)].replay()
        if (i+1) % 2000 == 0 or i == 199 or i+1 == args.steps:
            scores = validate(selected, val, sampler)
            print(i+1, [round(s, 5) for s in scores], round(time.monotonic()-start, 2), flush=True)
            score = scores[1 if args.box else 0]
            if score > best:
                best = score
                selected.export(args.output, args.gain)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--model", choices=("loop2", "guide8", "fused8", "preview16", "deep48", "refine16", *PIXEL_MODELS),
                        default="loop2")
    parser.add_argument("--initial", type=Path)
    parser.add_argument("--steps", type=int, default=24000)
    parser.add_argument("--lr", type=float, default=0.00022)
    parser.add_argument("--gain", type=float, default=1.,
                        help="Fold gain into the export only. Validation during training uses 1.0.")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--box", action="store_true")
    modes.add_argument("--mixed", action="store_true")
    parser.add_argument("--edge-focus", action="store_true",
                        help="Refine box reconstruction on edge-rich patches and all four crop phases")
    parser.add_argument("--teacher", type=Path,
                        help="Local ArtFlow teacher, or deep48.npz for --model refine16")
    parser.add_argument("--reparam", action="store_true", help="Train axial and identity branches, folded on export")
    parser.add_argument("--art-loss", action="store_true", help="Weight patches by PNG size and match Sobel magnitudes")
    parser.add_argument("--ema", action="store_true", help="Validate and export an exponential moving average")
    parser.add_argument("--phase", action="store_true", help="Use blockwise confidence for the teacher's three phase contrasts")
    parser.add_argument("--glyph-font", type=Path, action="append", help="Render extra training glyphs with this font")
    args = parser.parse_args()
    if args.model in (*PIXEL_MODELS, "deep48") and (not args.box or args.initial or args.reparam):
        parser.error("Pixel and deep loops train from scratch with --box, without --initial or --reparam")
    if args.output.resolve() in {Path(__file__).with_name(name).resolve()
                                  for name in ("deep48.npz", "refine16.npz", "refine12.npz", "sparse12.npz",
                                               "small4.npz", "small6.npz", "small12.npz",
                                               "art4.npz", "art8.npz")}:
        parser.error("Keep the tracked weights separate from the training output")
    if args.model == "deep48":
        if args.output.suffix.lower() != ".npz":
            parser.error("Deep loop weights require an .npz output path")
    if args.model == "refine16":
        if not (args.initial and args.phase and args.ema) or args.reparam or args.gain != 1:
            parser.error("refine16 requires --initial <8x32.hlsl> --phase --ema and no reparam or gain")
        if args.output.suffix.lower() != ".npz":
            parser.error("Choose a separate .npz file for the correction")
    if args.phase and (not args.teacher or args.art_loss):
        parser.error("--phase requires --teacher and is separate from --art-loss")
    if art_options(args) and (args.model == "preview16" or not args.box):
        parser.error("ArtFlow training options require --box and a loop model")
    if args.teacher and not args.edge_focus:
        parser.error("--teacher requires --edge-focus --box and a loop model")
    if args.edge_focus and not args.box:
        parser.error("--edge-focus requires --box")
    args.initial = args.initial or ROOT / (args.model + ".bin")
    if args.initial.resolve() == args.output.resolve():
        parser.error("Use a different file for the fine-tuned model")
    if args.teacher and args.teacher.resolve() == args.output.resolve():
        parser.error("Keep the teacher shader separate from the exported weights")
    if any(font.resolve() == args.output.resolve() for font in args.glyph_font or []):
        parser.error("Keep input fonts separate from the exported weights")
    train(args)
