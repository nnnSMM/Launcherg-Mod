"""Synthetic before/after experiment. No OCR, screenshots or game data required."""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch
import torch.nn.functional as F

from evaluate import recurrent, weights
from loop import down, up


def glyph(font, text, size, outline, shadow):
    canvas = Image.new("L", (384, 120))
    ImageDraw.Draw(canvas).text((18, 0), text, font=ImageFont.truetype(str(font), size),
                                fill=255, stroke_width=outline)
    x = torch.from_numpy(np.asarray(canvas).copy()).cuda()[None, None].float()/255
    return x.roll((shadow, shadow), (2, 3))


def composite(background, color, alpha):
    return background + (color-background)*alpha


def separate(before, after, palette):
    # Project the observed colour change onto each candidate colour vector.
    # Blended edges and low-contrast pixels are explicitly treated as ambiguous.
    vectors = palette-before
    delta = after-before
    norm = vectors.square().sum(1, keepdim=True)
    alpha = ((delta*vectors).sum(1, keepdim=True)/norm.clamp_min(1e-6)).clamp(0, 1)
    errors = (delta-alpha*vectors).abs().amax(1, keepdim=True)
    error, choice = errors.min(0, keepdim=True)
    confident = (error < 0.015) & (norm.gather(0, choice) > 0.03)
    active = delta.abs().amax(1, keepdim=True) > 0.025
    if not active.any() or (confident & active).sum() < 0.9*active.sum():
        return None
    return alpha*confident*(torch.arange(len(palette), device=alpha.device)[:, None, None, None] == choice)


@torch.no_grad()
def test(font):
    params = weights("loop")
    y, x = torch.meshgrid(torch.arange(120, device="cuda"), torch.arange(384, device="cuda"), indexing="ij")
    bg = torch.stack([x/1200+0.15, y/640+0.19, 0.33+0.05*torch.cos(x/14)])[None]
    palette = torch.tensor([[0.10, 0.09, 0.14], [0.20, 0.12, 0.34], [1.0, 0.96, 0.88]], device="cuda")[:, :, None, None]
    for size, text in [(30, "ふりがな　ぱぴぷぺ"), (60, "濁点が残る")]:
        for layers in (1, 3):
            after = bg
            for color, outline, shadow in list(zip(palette, (3, 2, 0), (4, 0, 0)))[-layers:]:
                after = composite(after, color, glyph(font, text, size, outline, shadow))
            low = down(after, 3, "box")
            base = list(recurrent(low, 3, params))[-1].clamp(0, 1)
            alphas = separate(down(bg, 3, "box"), low, palette[-layers:])
            result = base
            if alphas is not None:
                # Give separation the favourable case of an exact cached backdrop.
                result = bg
                for a, color in zip(up(alphas, 3, "bicubic").clamp(0, 1), palette[-layers:]):
                    result = composite(result, color, a)
            active = F.max_pool2d((after-bg).abs().amax(1), 7, stride=1, padding=3) > 0.05
            def error(img):
                return round(255*(img-after).abs().mean(1)[active].mean().item(), 3)
            def coverage(img):
                return round(((img[:, 0] > 0.68).sum() / (after[:, 0] > 0.68).sum()).item(), 3)
            print(size, layers, "accepted", alphas is not None, "MAE loop/matte", error(base), error(result),
                  "stroke area ratio", coverage(base), coverage(result))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("font", type=Path)
    test(parser.parse_args().font)
