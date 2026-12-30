"""Compare the user's optimized ArtFlow shader to the actual 2x application buffers.

Read only numeric literals. No shader, checkpoint, or third-party code is executed.
Arithmetic uses FP32 accumulation and binary16 texture boundaries, not Magpie's
device-specific MulAdd instructions or capture path.
"""
import argparse
import hashlib
import math
from pathlib import Path
import re

import torch
import torch.nn.functional as F

from detail import Detail
from evaluate import ROOT, channel_loop, double_recurrent, fixed, fp16, pixel_loop, preview, weights
from lettering import composite, glyph
from loop import down, luma, read, up
from train import crop, metrics


EXPORTS = {
    "e6a3aea0e567a4c17ac83241dab74db2233e8475e6ce8124b56775e09f0d7757": 8,
    "9a825a509030e0e53669ac59c9e6c4d18b11fdf661578d5565291ad97143e35a": 12,
}


def read_layers(path, device="cuda"):
    src = path.read_text(encoding="utf-8-sig")
    # Both checked exports end with a separate pixel-shuffle pass.
    depth = EXPORTS.get(hashlib.sha256(src.encode()).hexdigest())
    if depth is None:
        raise ValueError("Expected the ArtFlow 8x32 or 12x32 Detail-VN-Opt export")
    layers = []
    for i, block in enumerate(src.split("//!PASS ")[1:depth+1]):
        rows = re.findall(r"V4 r\d = V4\(([^)]+)\)", block)
        bias = torch.tensor([float(v) for row in rows for v in row.split(",")])
        mats = re.findall(r"MulAdd\(v_\d_\d, M4\(([^)]+)\)", block)
        # Iteration order in the export is kernel Y,X, input texture, output
        # texture. Each row of a matrix multiplies one input component.
        kernel = torch.tensor([[float(v) for v in row.split(",")] for row in mats])
        kernel = kernel.view(3, 3, 1 if i == 0 else 8, -1, 4, 4)
        kernel = kernel.permute(3, 5, 2, 4, 0, 1).reshape(len(bias), -1, 3, 3)
        if i == 0:
            assert not kernel[:, 3].count_nonzero()
            kernel = kernel[:, :3]
        layers.append((kernel.to(device), bias.to(device)))
    return layers


def artflow(path, device="cuda"):
    layers = read_layers(path, device)
    depth = len(layers)

    def apply(x):
        h = x
        for i, (w, b) in enumerate(layers):
            z = F.conv2d(F.pad(h, (1,)*4, mode="replicate"), w, b)
            if 0 < i < depth-1:
                z = h + 0.1*z
            h = fp16(F.leaky_relu(z, 0.1) if i < depth-1 else z)
        return up(x, 2) + F.pixel_shuffle(h, 2)

    return apply


def models_for(shader, box_weights=ROOT):
    # box.py exports only the 2x students. Keep both reference CNNs fixed.
    q, d = map(weights, ("quality", "loop2"))
    f, g, p = (weights(name, box_weights) for name in ("fused8", "guide8", "preview16"))
    detail = Detail(box_weights / "detail.bin").cuda().eval()
    models = {
        "ArtFlow": artflow(shader),
        "quality": lambda x: fixed(x, 2, q, 16, 6),
        "fused8": lambda x: channel_loop(x, f, 8),
        "guide8": lambda x: channel_loop(x, g, 8, guided=True),
        "preview16": lambda x: preview(x, p, 16),
        "loop8": lambda x: list(double_recurrent(x, d, packed=True))[-1],
        "detail": lambda x: detail(x, True),
    }
    # Older box.py export directories contain only the pre-existing models.
    for name in ("bridge8", "pixel12", "pixel16"):
        if (box_weights / (name + ".bin")).exists():
            data = weights(name, box_weights)
            models[name] = lambda x, w=data, key=name: pixel_loop(x, w, key)
    return models


@torch.no_grad()
def compare(folder, split, models, box=False):
    data, = read(folder, split)
    modes = ("box",) if box else ("box", "bilinear", "bicubic")
    sums = {key: torch.zeros(len(modes), 9, device="cuda", dtype=torch.float64) for key in models}
    delta = torch.zeros((), device="cuda")
    for batch in data.split(64):
        hr = batch[:, :72, :72].permute(0, 3, 1, 2).float()/255
        # The local ArtFlow training script uses bilinear without antialiasing.
        half = F.interpolate(hr, scale_factor=0.5, mode="bilinear", align_corners=False)
        delta = torch.maximum(delta, (half - down(hr, 2, "box")).abs().max())
        for i, mode in enumerate(modes):
            src = (down(hr, 2, mode)*255).round()/255
            for name, run in models.items():
                rgb = (run(src).clamp(0, 1)*255).round()/255
                diff = crop(rgb-hr)
                sums[name][i, :6] += metrics(luma(rgb), luma(hr))
                sums[name][i, 6] += diff.square().sum()
                sums[name][i, 7] += (diff-luma(diff)).abs().sum()
                if box:
                    error = F.avg_pool2d(crop(rgb), 2) - src[:, :, 6:-6, 6:-6]
                    sums[name][i, 8] += error.abs().sum()
    print("max |box - bilinear without AA| before rounding", delta.item())
    print(split, len(data), "RGB Y SSIM edge chroma |", "box-mean-MAE" if box else " ".join(modes))
    for name, data in sums.items():
        mse, n, sim, windows, edge, count, rgb, chroma, error = data.sum(0).tolist()
        psnr = lambda v: -10*math.log10(v)
        tail = (f"{255*error/(3*n/4):.4f}" if box else
                " ".join(f"{psnr(e/n):.4f}" for e in data[:, 6].tolist()))
        print(f"{name:12} {psnr(rgb/(3*n)):.4f} {psnr(mse/n):.4f} {sim/windows:.6f} "
              f"{255*edge/count:.4f} {255*chroma/(3*n):.4f} | {tail}")


@torch.no_grad()
def text_edges(font, models):
    # The same font rendered directly at two sizes may differ in hinting
    # and advance. The larger render is a proxy, not exact ground truth.
    y, x = torch.meshgrid(torch.arange(120, device="cuda"), torch.arange(384, device="cuda"), indexing="ij")
    bg = torch.stack([x/1200+0.15, y/640+0.19, 0.33+0.05*torch.cos(x/14)])[None]
    ink = bg.new_tensor([[0.1, 0.09, 0.14], [0.2, 0.12, 0.34], [1., 0.96, 0.88]])[:, :, None, None]

    def render(scale):
        rows = []
        for size in (10, 12, 16, 22, 26):
            for text in ("ぱぴぷぺぽ", "濁点が残る", "髪と瞳"):
                for layers in (1, 3):
                    rgb = bg if scale == 2 else down(bg, 2, "box")
                    for color, outline, shadow in list(zip(ink, (2, 1, 0), (2, 0, 0)))[-layers:]:
                        alpha = glyph(font, text, size*scale, outline*scale, shadow*scale)
                        # glyph() starts 18 pixels from the left at both sizes.
                        if scale == 1:
                            alpha = alpha[:, :, :60, 9:201]
                        rgb = composite(rgb, color, alpha)
                    rows.append(rgb)
        return torch.cat(rows)

    target = render(2)
    active = F.max_pool2d((target-bg).abs().amax(1), 7, stride=1, padding=3) > 0.05
    strokes = target[:, 0] > 0.68
    print("text input model active-RGB-MAE stroke-area-ratio")
    for mode in ("box", "bilinear", "bicubic", "native"):
        x = render(1) if mode == "native" else down(target, 2, mode)
        for name, run in models.items():
            rgb = (run((x*255).round()/255).clamp(0, 1)*255).round()/255
            error = 255*(rgb-target).abs().mean(1)[active].mean()
            area = (rgb[:, 0] > 0.68).sum()/strokes.sum()
            print(mode, name, round(error.item(), 3), round(area.item(), 4))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("hlsl", type=Path)
    parser.add_argument("--split", choices=("validation", "test"), default="validation")
    parser.add_argument("--box", action="store_true", help="Only 2x2 averages, including round-trip color error")
    weights_source = parser.add_mutually_exclusive_group()
    weights_source.add_argument("--box-weights", type=Path, default=ROOT,
                                help="Read fused8, guide8, preview16 and detail from this box.py output directory")
    parser.add_argument("--font", type=Path, help="Also compare directly rasterized and reduced Japanese text")
    weights_source.add_argument("--deep-loop", type=Path,
                                help="Compare the research loop with this .npz on 2x2 averages")
    parser.add_argument("--ensemble", action="store_true", help="Also compare eight views and enforce block means")
    args = parser.parse_args()
    if args.ensemble and not args.deep_loop:
        parser.error("--ensemble requires --deep-loop")
    if args.deep_loop and not args.box:
        parser.error("--deep-loop requires --box")
    torch.backends.cudnn.allow_tf32 = False
    if args.deep_loop:
        from deep_loop import DeepLoop, ensemble, half_predict, match_mean
        model = DeepLoop.load(args.deep_loop)
        reference = artflow(args.hlsl)

        def run(x):
            return model(x, inference=True)

        models = {"ArtFlow": reference, "deep48": run, "deep48-FP16": lambda x: half_predict(model, x)}
        if args.ensemble:
            models["ArtFlow-8way"] = lambda x: match_mean(x, ensemble(reference, x))
            models["deep48-8way"] = lambda x: ensemble(run, x)
    else:
        models = models_for(args.hlsl, args.box_weights)
    compare(args.rgb, args.split, models, args.box)
    if args.font:
        text_edges(args.font, models)
