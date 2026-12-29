"""Read the actual shipped buffers, not training checkpoints. No source images are exported."""
import argparse
import math
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from loop import down, up, luma, read
from train import crop, metrics

ROOT = Path(__file__).resolve().parents[2] / "src-tauri/src/infrastructure/windowsimpl/upscale"


def weights(name):
    return torch.from_numpy(np.fromfile(ROOT / (name + ".bin"), dtype="<f4")).cuda()


def conv(x, w):
    n = x.size(1)
    k = w.view(3, 3, n, -1).permute(3, 2, 0, 1)
    return F.conv2d(F.pad(x, (1, 1, 1, 1), mode="replicate"), k)


def fp16(x):
    return x.half().float()


def fixed(lr, scale, params, width, depth):
    h = luma(lr)
    for _ in range(depth):
        count = 9 * h.size(1) * width
        h = fp16(F.leaky_relu(conv(h, params[:count]), 0.1))
        params = params[count:]
    residual = fp16(F.pixel_shuffle(conv(h, params), 2))
    return up(lr, scale) + F.interpolate(residual, size=(lr.size(2)*scale, lr.size(3)*scale),
                                         mode="bilinear", align_corners=False)


def recurrent(lr, scale, params):
    start = (scale-2)*432
    z = fp16(conv(lr, params[start:start+432]))
    h = F.leaky_relu(z, 0.1)
    heads = params[3168:].view(-1, 832)
    assert len(heads) in (1, 4)
    for step in range(1, 9):
        h = h*0.25 + 0.75*F.leaky_relu(z + conv(h, params[864:3168]), 0.1)
        if step in (1, 2, 4, 8):
            head = heads[(step.bit_length()-1) % len(heads)]
            head = head[:256] if scale == 2 else head[256:]
            head = head.view(-1, 16, 4)[:, :, :3].permute(2, 0, 1).reshape(-1, 16, 1, 1)
            yield up(lr, scale) + fp16(F.pixel_shuffle(F.conv2d(h, head), scale))
        h = fp16(h)


def render(lr, scale, models):
    yield "linear", up(lr, scale)
    yield "cubic", up(lr, scale, "bicubic")
    for name, n, d in (("fast", 8, 2), ("balanced", 16, 3), ("quality", 16, 6)):
        yield name, fixed(lr, scale, models[name], n, d)
    for i, pred in enumerate(recurrent(lr, scale, models["loop"])):
        yield "loop" + str(2**i), pred


@torch.no_grad()
def evaluate(folder, split, candidate=None):
    models = {n: weights(n) for n in ("fast", "balanced", "quality", "loop")}
    if candidate:
        models["loop"] = torch.from_numpy(np.fromfile(candidate, dtype="<f4")).cuda()
    data, = read(folder, split)
    for scale in (2, 3):
        sums = {}
        for batch in data.split(64):
            target = batch[:, :72, :72].permute(0, 3, 1, 2).float()/255
            for mode in ("box", "bilinear", "bicubic"):
                lr = (down(target, scale, mode)*255).round()/255
                previous = None
                for name, pred in render(lr, scale, models):
                    rgb = (pred.clamp(0, 1)*255).round()/255
                    m = metrics(luma(rgb), luma(target))
                    diff = crop(rgb-target)
                    color = (diff-luma(diff)).abs().sum()
                    # 30 HR pixels of padding on each side exceed the 9 LR pixel
                    # radius even at 3x. Report this smaller central region too.
                    center = (rgb-target)[:, :, 30:-30, 30:-30]
                    delta = rgb.new_zeros(())
                    if name.startswith("loop"):
                        if previous is not None:
                            delta = crop(rgb-previous).abs().sum()
                        previous = rgb
                    stats = torch.cat([m, torch.stack([diff.square().sum(), color, center.square().sum(), delta])])
                    sums[name] = sums.get(name, 0)+stats
        print(split, scale, "RGB-PSNR Y-PSNR Y-SSIM edge-MAE chroma-MAE center-RGB-PSNR exit-MAE")
        for name, total in sums.items():
            mse, n, ssim, windows, err, pixels, rgb, color, center, delta = total.tolist()
            print(f"{name:9} {-10*math.log10(rgb/(3*n)):.3f} {-10*math.log10(mse/n):.3f} "
                  f"{ssim/windows:.5f} {255*err/pixels:.3f} {255*color/(3*n):.3f} "
                  f"{-10*math.log10(center/(3*n/16)):.3f} {255*delta/(3*n):.3f}")


@torch.no_grad()
def pairs(folder):
    # Count invalidated pixels with an exact nine-pixel halo. Pair direction is arbitrary.
    pairs = np.load(folder/"pairs.npy", allow_pickle=False)
    edits = torch.from_numpy(pairs[:, 0] != pairs[:, 1]).cuda().any(-1).float()
    changed = F.max_pool2d(edits[:, None], 19, stride=1, padding=9)
    print("pairs", len(edits), "median edited/with halo", edits.mean((1, 2)).median().item(),
          changed.mean((1, 2, 3)).median().item())
    # Partial, full and occluded frames in both directions. Check that the
    # entire signal outside the theoretical dependency area stays identical.
    params = weights("loop")
    maximum = 0
    global_deltas = []
    for pair, mask in zip(pairs, changed):
        x = torch.from_numpy(pair).cuda().float().permute(0, 3, 1, 2)/255
        pred = list(recurrent(x, 3, params))[-1].clamp(0, 1)
        outside = 1-F.interpolate(mask[None], scale_factor=3)[0]
        maximum = max(maximum, ((pred[0]-pred[1]).abs()*outside).max().item())
        # Structural probe only. Nonzero global response normalization couples
        # distant features even before the first recurrent step.
        features = F.conv2d(x, params[432:864].reshape(3, 3, 3, 16).permute(3, 2, 0, 1), padding=1)
        norm = features.norm(dim=(2, 3), keepdim=True)
        global_features = features*(1+0.1*norm/(norm.mean(1, keepdim=True)+1e-6))
        delta = ((global_features[0]-global_features[1]).abs()*(1-mask)).max()
        global_deltas.append(delta.item())
    print("max unchanged area delta", maximum)
    print("pairs affected outside halo by GRN probe", sum(d > 1e-6 for d in global_deltas))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("--test", action="store_true")
    parser.add_argument("--candidate", type=Path, help="Alternative recurrent weights for validation only")
    args = parser.parse_args()
    torch.backends.cudnn.allow_tf32 = False
    if args.test and args.candidate:
        parser.error("Select a model using validation before running the held-out test")
    if not args.test and not args.candidate:
        pairs(args.rgb)
    evaluate(args.rgb, "test" if args.test else "validation", args.candidate)
