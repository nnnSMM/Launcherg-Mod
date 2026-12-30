"""Read the actual shipped buffers, not training checkpoints. No source images are exported."""
import argparse
import math
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from detail import Detail, local_color
from spatial import SITES
from loop import down, up, luma, read
from train import crop, metrics

ROOT = Path(__file__).resolve().parents[2] / "src-tauri/src/infrastructure/windowsimpl/upscale"


def weights(name, folder=ROOT):
    return torch.from_numpy(np.fromfile(folder / (name + ".bin"), dtype="<f4")).cuda()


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


def recurrent(lr, scale, params, packed=False):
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
            rgb = F.pixel_shuffle(F.conv2d(h, head), scale)
            # D3D11's RGB10A2 stores a biased residual with zero at code 512.
            delta = (rgb*511).round().clamp(-512, 511)/511 if packed else fp16(rgb)
            yield up(lr, scale) + delta
        h = fp16(h)


def double_features(lr, params):
    """Replay the 2x block, including the half-precision feedback anchor."""
    z = fp16(conv(lr, params[:432]))
    block = params[432:14256].view(6, 2304)
    anchor = conv(F.leaky_relu(z, 0.1), block[0])
    for repeat in range(2):
        if repeat:
            h = fp16(F.leaky_relu(fp16(anchor) + conv(h, block[4]), 0.1))
        else:
            h = F.leaky_relu(anchor, 0.1)
        for i in range(4):
            if i:
                h = F.leaky_relu(conv(h, block[i]), 0.1)
            h = F.leaky_relu(fp16(anchor), 0.1) if not repeat and i == 0 else fp16(h)
            if not repeat and i < 2:
                yield h
        detail = fp16(F.leaky_relu(conv(h, block[5]), 0.1))
        yield detail


def pack(x):
    return (x*511).round().clamp(-512, 511)/511


def preview(lr, params, width):
    h = luma(lr)
    layers = []
    for i in range(4 if width == 8 else 5):
        size = 5 if width in (8, 12) and i == 0 else 3
        inputs = 1 if i == 0 else width
        count = size*size*inputs*width
        w = params[:count].view(size, size, inputs, width).permute(3, 2, 0, 1)
        layers.append((w, params[count:count+width].view(1, width, 1, 1)))
        params = params[count+width:]
    if width == 12:
        extra = params[:2*width].view(2, width, 1, 1)
        params = params[2*width:]
        layers[4:4] = [(layers[i+2][0], extra[i]) for i in range(2)]
    for w, bias in layers:
        h = F.conv2d(F.pad(h, (w.size(2)//2,)*4, mode="replicate"), w)
        h = fp16(F.leaky_relu(h + bias, 0.1) - F.leaky_relu(bias, 0.1))
    assert params.numel() == 36*(width+1)
    y = conv(h, params[:-36])
    skip = params[-36:].view(3, 3, 1, 4).permute(3, 2, 0, 1).repeat(3, 1, 1, 1)
    raw = F.conv2d(F.pad(lr, (1,)*4, mode="replicate"), skip, groups=3)
    # compact12 is a retired RGB-neutral reference.
    detail = y.repeat(1, 3, 1, 1) if width == 12 else local_color(lr, y)
    return up(lr, 2) + pack(F.pixel_shuffle(detail + raw, 2))


def pointwise(h, w):
    return F.conv2d(h, w.view(h.size(1), -1).T[:, :, None, None])


def pixel_loop(lr, params, model):
    """Read the packed 2x kernels independently of the training graph."""
    from channel_loop import activate
    from pixel_loop import PIXEL_MODELS

    width, expand, exchange = PIXEL_MODELS[model]

    def take(n):
        nonlocal params
        values, params = params[:n], params[n:]
        return values

    kernel = take(25*expand).view(5, 5, 1, expand).permute(3, 2, 0, 1)
    z = F.conv2d(F.pad(luma(lr), (2,)*4, mode="replicate"), kernel)
    z = activate(z, take(expand)[:, None, None], take(expand)[:, None, None])
    if exchange:
        z = pointwise(z, take(4*expand))
        z = fp16(activate(z, take(4)[:, None, None], take(4)[:, None, None]))
        z = conv(z, take(9*4*width))
    else:
        z = pointwise(z, take(expand*width))
    body = take(2*width*width).view(2, -1)
    bias = take(5*width).view(5, width, 1, 1)
    slope = take(5*width).view_as(bias)
    gain = take(4*width).view(4, width, 1, 1)
    h = anchor = activate(z, bias[0], slope[0])
    for i in range(4):
        z = pointwise(h, body[i % 2]) + anchor*gain[i]
        h = activate(z, bias[i+1], slope[i+1])
    y = pointwise(h, take(4*width))
    skip = params.view(3, 3, 1, 4).permute(3, 2, 0, 1).repeat(3, 1, 1, 1)
    rgb = F.conv2d(F.pad(lr, (1,)*4, mode="replicate"), skip, groups=3)
    return up(lr, 2) + pack(F.pixel_shuffle(local_color(lr, y) + rgb, 2))


def channel_loop(lr, params, width, directional=False, expand=False, guided=False):
    # Recreate the precision boundaries and layout of the shipped shaders.
    def take(n):
        nonlocal params
        value, params = params[:n], params[n:]
        return value

    def feature(h, size, output, sparse=False):
        n = h.size(1)
        if sparse:
            # Restore the 4-channel groups stored for each spatial offset.
            w = params.new_zeros(9, 3, 4, output)
            for k, group in SITES:
                w[k, group] = take(4*output).view(4, output)
        else:
            w = take(size*size*n*output)
        w = w.view(size, size, n, output).permute(3, 2, 0, 1)
        y = F.conv2d(F.pad(h, (size//2,)*4, mode="replicate"), w)
        return activate(y, take(output))

    def activate(h, b, slope=None):
        b = b.view(1, -1, 1, 1)
        if slope is not None:
            return h + (slope.view_as(b)-1)*((h+b).clamp_max(0)-b.clamp_max(0))
        return F.leaky_relu(h+b, 0.1)-F.leaky_relu(b, 0.1)

    if guided:
        expand = True
    if expand:
        assert width == 8
        w = take(25*16).view(5, 5, 1, 16).permute(3, 2, 0, 1)
        b, proj, offset = take(16), take(16*8), take(8)
        h = F.conv2d(F.pad(luma(lr), (2,)*4, mode="replicate"), w)
        h = activate(h, b, take(16))
        h = fp16(activate(pointwise(h, proj), offset, take(8)))
    else:
        h = fp16(feature(luma(lr), 5, width))
    if width == 8:
        local = h
        h = conv(h, take(9*8*8))
        body = take(2*8*8).view(2, -1)
        bias = take(5*8).view(5, 8)
        gain = take(2*8).view(2, 8, 1, 1)
        slopes = take(5*8).view(5, 8) if expand else [None]*5
        head = take(8*4)
        if guided:
            w = h.new_zeros(9, 8, 4)
            w[[1, 3, 4, 5, 7]] = take(5*8*4).view(5, 8, 4)
            guide = conv(local, w).abs()
            updates = take(2*4*8).view(2, -1)
        anchor = h = activate(h, bias[0], slopes[0])
        for i in range(4):
            h = pointwise(h, body[i % 2])
            if i >= 2:
                h = h + anchor*gain[i-2]
            elif guided:
                h = h + pointwise(guide, updates[i])
            h = activate(h, bias[i+1], slopes[i+1])
        y = pointwise(h, head)
        if guided:
            y = y + pointwise(guide, take(4*4))
    else:
        assert width == 12
        for i in range(4):
            h = feature(h, 3, 12, sparse=directional and i != 1)
            if i == 1:
                anchor = h
                first, second = take(2*12*12).view(2, -1)
                for bias in take(2*12).view(2, 12):
                    h = anchor + pointwise(activate(pointwise(h, first), bias), second)
            h = fp16(h)
        y = conv(h, take(9*12*4))
    skip = params.view(3, 3, 1, 4).permute(3, 2, 0, 1).repeat(3, 1, 1, 1)
    raw = F.conv2d(F.pad(lr, (1,)*4, mode="replicate"), skip, groups=3)
    return up(lr, 2) + pack(F.pixel_shuffle(local_color(lr, y)+raw, 2))


def double_recurrent(lr, params, packed=False):
    base = up(lr, 2)
    heads = params[14256:].view(4, -1)
    assert heads.size(1) in (1728, 2052)
    for feature, head in zip(double_features(lr, params), heads):
        rgb = conv(feature, head[:1728])
        if head.numel() > 1728:
            rgb = rgb + conv(lr, head[1728:])
        yield base + (pack if packed else fp16)(F.pixel_shuffle(rgb, 2))


@torch.no_grad()
def reference():
    # A small crop of the D3D11 benchmark, far enough from all artificial
    # edges to reproduce the upper-left corner of the coloured square.
    v = torch.arange(102, 134, device="cuda")
    lr = (v[:, None] ^ v[None, :]).float().repeat(1, 3, 1, 1)
    lr[:, :, 16:, 16:] = lr.new_tensor([75, 132, 222])[:, None, None]
    for name, scale, rgb in [
        ("bridge8", 2, pixel_loop(lr/255, weights("bridge8"), "bridge8")),
        ("pixel12", 2, pixel_loop(lr/255, weights("pixel12"), "pixel12")),
        ("guide8", 2, channel_loop(lr/255, weights("guide8"), 8, guided=True)),
        ("direction", 2, channel_loop(lr/255, weights("direction"), 12, directional=True)),
        ("hybrid12", 2, channel_loop(lr/255, weights("hybrid12"), 12)),
        ("pixel16", 2, pixel_loop(lr/255, weights("pixel16"), "pixel16")),
        ("compact", 2, preview(lr/255, weights("compact12"), 12)),
        ("medium", 2, preview(lr/255, weights("preview16"), 16)),
        ("detail", 2, Detail(ROOT / "detail.bin").cuda().eval()(lr/255, True)),
        ("loop3", 3, list(recurrent(lr/255, 3, weights("loop"), packed=True))[-1]),
    ]:
        a = 15*scale
        print(f"{name} RGB reference", (rgb[0, :, a:a+4, a:a+4].clamp(0, 1)*255).round()
              .permute(1, 2, 0).int().tolist())


def render(lr, scale, models):
    yield "linear", up(lr, scale)
    yield "cubic", up(lr, scale, "bicubic")
    for name, n, d in (("fast", 8, 2), ("balanced", 16, 3), ("quality", 16, 6)):
        yield name, fixed(lr, scale, models[name], n, d)
    for i, pred in enumerate(recurrent(lr, scale, models["loop"])):
        yield "loop" + str(2**i), pred
    if scale == 2:
        for i, pred in enumerate(double_recurrent(lr, models["loop2"])):
            yield "double" + str(2**i), pred
        for name in ("bridge8", "pixel12", "pixel16"):
            yield name, pixel_loop(lr, models[name], name)
        yield "direction", channel_loop(lr, models["direction"], 12, directional=True)
        yield "project8", channel_loop(lr, models["project8"], 8, expand=True)
        yield "guide8", channel_loop(lr, models["guide8"], 8, guided=True)
        for name, n in (("fused8", 8), ("hybrid12", 12)):
            yield name, channel_loop(lr, models[name], n)
        for name, n in (("preview8", 8), ("compact12", 12), ("preview16", 16)):
            yield name, preview(lr, models[name], n)
        for i, pred in enumerate(double_recurrent(lr, models["loop2"], packed=True)):
            if i >= 2:
                yield "final" + str(2**i), pred
        yield "detail", models["detail"](lr, True)
    else:
        for i, pred in enumerate(recurrent(lr, scale, models["loop"], packed=True)):
            yield "packed" + str(2**i), pred


@torch.no_grad()
def evaluate(folder, split, candidate=None, double=None, detail=None):
    models = {n: weights(n) for n in ("fast", "balanced", "quality", "loop", "preview8", "compact12", "preview16",
                                     "fused8", "project8", "guide8", "hybrid12", "direction",
                                     "bridge8", "pixel12", "pixel16")}
    models["loop2"] = torch.from_numpy(np.fromfile(double, dtype="<f4")).cuda() if double else weights("loop2")
    models["detail"] = Detail(detail or ROOT / "detail.bin").cuda().eval()
    if candidate:
        models["loop"] = torch.from_numpy(np.fromfile(candidate, dtype="<f4")).cuda()
    data, = read(folder, split)
    for scale in (2, 3):
        if (double or detail) and scale != 2:
            continue
        sums = {}
        by_mode = {}
        modes = ("box", "bilinear", "bicubic")
        for batch in data.split(64):
            target = batch[:, :72, :72].permute(0, 3, 1, 2).float()/255
            for mode in modes:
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
                    if name.startswith(("loop", "double", "packed", "final")):
                        if not name.endswith("1") and name != "final4":
                            delta = crop(rgb-previous).abs().sum()
                        previous = rgb
                    stats = torch.cat([m, torch.stack([diff.square().sum(), color, center.square().sum(), delta])])
                    sums[name] = sums.get(name, 0)+stats
                    if scale == 2 and name in ("quality", "compact12", "preview16", "final8", "detail",
                                              "bridge8", "pixel12", "pixel16", "fused8", "project8", "guide8", "hybrid12", "direction"):
                        key = (name, mode)
                        by_mode[key] = by_mode.get(key, 0) + stats[6]
        print(split, scale, "RGB-PSNR Y-PSNR Y-SSIM edge-MAE chroma-MAE center-RGB-PSNR exit-MAE")
        for name, total in sums.items():
            mse, n, ssim, windows, err, pixels, rgb, color, center, delta = total.tolist()
            change = f"{255*delta/(3*n):.3f}" if name.startswith(("loop", "double", "packed", "final")) and not name.endswith("1") and name != "final4" else "-"
            print(f"{name:9} {-10*math.log10(rgb/(3*n)):.3f} {-10*math.log10(mse/n):.3f} "
                  f"{ssim/windows:.5f} {255*err/pixels:.3f} {255*color/(3*n):.3f} "
                  f"{-10*math.log10(center/(3*n/16)):.3f} {change}")

        for (name, mode), error in by_mode.items():
            count = 3*sums[name][1].item()/len(modes)
            print(f"2x {name:9} {mode:8} RGB-PSNR {-10*math.log10(error.item()/count):.3f}")


@torch.no_grad()
def pairs(folder):
    # Pair direction is arbitrary. Dilate by the exact dependency radius per model.
    pairs = np.load(folder/"pairs.npy", allow_pickle=False)
    edits = torch.from_numpy(pairs[:, 0] != pairs[:, 1]).cuda().any(-1).float()
    changed = F.max_pool2d(edits[:, None], 19, stride=1, padding=9)
    print("pairs", len(edits), "median edited/with halo", edits.mean((1, 2)).median().item(),
          changed.mean((1, 2, 3)).median().item())
    # Partial, full and occluded frames in both directions. Check that the
    # entire signal outside the theoretical dependency area stays identical.
    params = weights("loop")
    model2 = Detail(ROOT / "detail.bin").cuda().eval()
    changed2 = F.max_pool2d(edits[:, None], 23, stride=1, padding=11)
    maximum = 0
    maximum2 = 0
    global_deltas = []
    for pair, mask, mask2 in zip(pairs, changed, changed2):
        x = torch.from_numpy(pair).cuda().float().permute(0, 3, 1, 2)/255
        pred = list(recurrent(x, 3, params, packed=True))[-1].clamp(0, 1)
        outside = 1-F.interpolate(mask[None], scale_factor=3)[0]
        maximum = max(maximum, ((pred[0]-pred[1]).abs()*outside).max().item())
        pred2 = model2(x, True).clamp(0, 1)
        outside2 = 1-F.interpolate(mask2[None], scale_factor=2)[0]
        maximum2 = max(maximum2, ((pred2[0]-pred2[1]).abs()*outside2).max().item())
        # Structural probe only. Nonzero global response normalization couples
        # distant features even before the first recurrent step.
        features = F.conv2d(x, params[432:864].reshape(3, 3, 3, 16).permute(3, 2, 0, 1), padding=1)
        norm = features.norm(dim=(2, 3), keepdim=True)
        global_features = features*(1+0.1*norm/(norm.mean(1, keepdim=True)+1e-6))
        delta = ((global_features[0]-global_features[1]).abs()*(1-mask)).max()
        global_deltas.append(delta.item())
    print("max unchanged area delta 2x/3x", maximum2, maximum)
    print("pairs affected outside halo by GRN probe", sum(d > 1e-6 for d in global_deltas))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("rgb", type=Path)
    parser.add_argument("--test", action="store_true")
    parser.add_argument("--candidate", type=Path, help="Alternative recurrent weights for validation only")
    parser.add_argument("--double", type=Path, help="Validate a legacy four-exit 2x model")
    parser.add_argument("--detail", type=Path, help="Validate a 2x model exported by detail.py")
    args = parser.parse_args()
    torch.backends.cudnn.allow_tf32 = False
    custom = args.candidate or args.double or args.detail
    if args.test and custom:
        parser.error("Select a model using validation before running the held-out test")
    if not args.test and not custom:
        reference()
        pairs(args.rgb)
    evaluate(args.rgb, "test" if args.test else "validation", args.candidate, args.double, args.detail)
