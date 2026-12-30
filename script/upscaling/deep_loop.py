"""Quality-first RGB loop for 2x2 averages. Independent of ArtFlow at inference."""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn
import torch.nn.functional as F

from channel_loop import highpass
from loop import up


DEFAULT = Path(__file__).with_name("deep48.npz")


class DeepLoop(nn.Module):
    """RGB box inverse with repeated local residual layers."""

    def __init__(self):
        super().__init__()
        width = 48
        self.input = nn.Conv2d(3, width, 3, bias=False)
        self.start = nn.Conv2d(width, width, 3, bias=False)
        self.core = nn.ModuleList(nn.Conv2d(width, width, 3, bias=False) for _ in range(5))
        self.last = nn.Conv2d(width, width, 3, bias=False)
        self.bias = nn.Parameter(torch.zeros(13, width, 1, 1))
        self.head = nn.Conv2d(width, 12, 3, bias=False)
        self.skip = nn.Conv2d(3, 12, 3, bias=False)
        with torch.no_grad():
            for layer in [self.input, self.start, *self.core, self.last]:
                nn.init.orthogonal_(layer.weight, gain=1.35)
            self.head.weight.mul_(.05)
            self.skip.weight.zero_()

    def forward(self, x, inference=None):
        if inference is None:
            inference = not self.training

        # Implicit zero padding keeps training fast. Evaluate the saved model
        # with replicated edges and FP16 feature storage as in the shader tests.
        def conv(layer, t):
            if inference:
                return layer(F.pad(t, (1,)*4, mode="replicate"))
            return F.conv2d(t, layer.weight, padding=1)

        def act(y, i):
            b = self.bias[i].to(y.dtype)
            if inference and not torch.is_grad_enabled():
                h = F.leaky_relu(y.add_(b), .1, inplace=True).sub_(F.leaky_relu(b, .1))
            else:
                h = F.leaky_relu(y+b, .1) - F.leaky_relu(b, .1)
            return h.half().float() if inference and h.dtype == torch.float32 else h

        padded = F.pad(x, (1,)*4, mode="replicate")
        a = act(F.conv2d(padded, highpass(self.input.weight)), 0)
        h = anchor = act(conv(self.start, a), 1)
        del a
        # Share the five spatial kernels across two rounds, with a separate
        # threshold per step. Reinject the same features between rounds and before decoding.
        for i in range(10):
            y = conv(self.core[i % 5], h)
            if i == 4:
                y = y + anchor
            h = act(y, i+2)
            del y
        h = act(conv(self.last, h) + anchor, 12)
        phases = conv(self.head, h) + F.conv2d(padded, highpass(self.skip.weight))
        base = up(x, 2)
        result = base + F.pixel_shuffle(phases, 2)
        return match_mean(x, result)

    @torch.no_grad()
    def export(self, dest, gain=1.):
        state = {k: v.cpu().numpy() for k, v in self.state_dict().items()}
        for name in ("head.weight", "skip.weight"):
            state[name] = state[name]*gain
        with dest.open("wb") as f:
            np.savez(f, **state)

    @classmethod
    def load(cls, source=DEFAULT, device="cuda"):
        with np.load(source, allow_pickle=False) as data:
            net = cls()
            net.load_state_dict({key: torch.from_numpy(data[key]) for key in data.files})
        return net.eval().to(device=device, memory_format=torch.channels_last)


def half_predict(model, x):
    """Use CUDA FP16 convolutions, retaining the input and mean correction in FP32."""
    with torch.autocast("cuda", dtype=torch.float16):
        return model(x, inference=True)


def match_mean(x, y):
    """Keep the three predicted contrasts per channel and restore the measured DC."""
    return y + F.interpolate(x - F.avg_pool2d(y, 2), scale_factor=2)


def tiled(run, x, size):
    """Limit peak storage to one tile, including the full network halo."""
    height, width = x.shape[-2:]
    if size == 0 or max(height, width) <= size:
        return run(x)
    if size < 0:
        raise ValueError("tile size must be non-negative")
    result = x.new_empty((*x.shape[:2], 2*height, 2*width))
    # 3x3 input, start, 2 rounds of 5, last and RGB output. Clipping the
    # input rectangle here leaves actual image edges to each layer's pad.
    radius = 14
    for top in range(0, height, size):
        for left in range(0, width, size):
            bottom, right = min(top+size, height), min(left+size, width)
            y, z = max(0, top-radius), max(0, left-radius)
            part = x[:, :, y:bottom+radius, z:right+radius]
            out = run(part.contiguous(memory_format=torch.channels_last))
            result[:, :, 2*top:2*bottom, 2*left:2*right] = out[
                :, :, 2*(top-y):2*(bottom-y), 2*(left-z):2*(right-z)]
    return result


def ensemble(run, x):
    """Align the eight predictions before clipping and quantizing the output."""
    total = 0
    for i in range(8):
        dims = [j+2 for j in range(2) if i & (1 << j)]
        z = x.flip(dims)
        if i & 4:
            z = z.transpose(2, 3)
        y = run(z.contiguous(memory_format=torch.channels_last))
        if i & 4:
            y = y.transpose(2, 3)
        total = total + y.flip(dims)
    return total / 8


@torch.inference_mode()
def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path, help="New PNG file, never overwritten")
    parser.add_argument("--weights", type=Path, default=DEFAULT)
    parser.add_argument("--ensemble", action="store_true")
    parser.add_argument("--fp16", action="store_true", help="Also run convolutions in FP16 on CUDA")
    parser.add_argument("--tile", type=int, default=512, help="Low-resolution tile size, 0 for the whole input")
    args = parser.parse_args()
    if args.tile < 0:
        parser.error("Use a non-negative tile size")
    if args.output.suffix.lower() != ".png" or args.output.exists():
        parser.error("Choose a new .png output path")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if args.fp16 and device != "cuda":
        parser.error("--fp16 requires a CUDA device")
    torch.backends.cudnn.allow_tf32 = False
    model = DeepLoop.load(args.weights, device)
    with Image.open(args.input) as im:
        pixels = np.array(im.convert("RGB"))
    x = torch.from_numpy(pixels).to(device).permute(2, 0, 1)[None].float()/255

    def predict(part):
        return half_predict(model, part) if args.fp16 else model(part)

    def run(rgb):
        return tiled(predict, rgb, args.tile)

    y = ensemble(run, x) if args.ensemble else run(x)
    out = (y[0].clamp(0, 1)*255).round().byte().permute(1, 2, 0)
    with args.output.open("xb") as f:
        Image.fromarray(out.cpu().numpy()).save(f, format="PNG")


if __name__ == "__main__":
    main()
