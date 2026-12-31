"""Measure 2x box quality on Launcherg's actual 4K RGBA output (Windows)."""
import argparse
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F

from loop import luma
from train import crop, metrics


def box_input(batch):
    # Avoid floating-point ambiguity at n+0.5 from normalizing before
    # pooling. All four-sample sums and their quarters are exact in FP32.
    hr = batch[:, :72, :72].permute(0, 3, 1, 2).float()
    return F.avg_pool2d(hr, 2).round()


def mosaics(data, folder):
    # Each 36x36 input has a 12px replicated margin on all sides. The
    # application receives exactly 32 by 18 tiles, including the last batch.
    for i, batch in enumerate(data.split(576)):
        tiles = F.pad(box_input(batch), (12,)*4, mode="replicate").byte()
        image = np.zeros((576, 60, 60, 3), np.uint8)
        image[:len(batch)] = tiles.permute(0, 2, 3, 1).numpy()
        image = image.reshape(18, 32, 60, 60, 3).transpose(0, 2, 1, 3, 4)
        Image.fromarray(image.reshape(1080, 1920, 3)).save(folder/f"{i:02}.png", compress_level=0)


def score(data, path, scene_size=None):
    size = scene_size or len(data)
    # Additive sums per scene. A scene can cross a 576-patch frame boundary.
    sums = np.zeros((len(data)//size, 5))
    count = 0
    with path.open("rb") as output:
        for batch in data.split(576):
            frame = np.fromfile(output, dtype=np.uint8, count=2160*3840*4)
            tiles = frame.reshape(18, 120, 32, 120, 4).transpose(0, 2, 1, 3, 4)
            block = tiles[:, :, 24:96, 24:96, :3].reshape(576, 72, 72, 3)
            rgb = torch.from_numpy(block[:len(batch)]).permute(0, 3, 1, 2).double()
            hr = batch[:, :72, :72].permute(0, 3, 1, 2).double()
            errors = crop(rgb-hr).square().mean((1, 2, 3))
            x, y = luma(rgb)/255, luma(hr)/255
            pos = 0
            while pos < len(batch):
                end = min(len(batch), pos + size - count % size)
                row = sums[count//size]
                row[0] += errors[pos:end].sum().item()
                row[1:] += metrics(x[pos:end], y[pos:end])[2:].numpy()
                count += end - pos
                pos = end
        if output.read(1):
            raise ValueError("Unexpected frame count")
    mse, ssim, windows, edge, pixels = sums.sum(0)
    psnr = 10*np.log10(255**2*len(data)/mse) if mse else np.inf
    print(path.stem, "RGB PSNR", psnr,
          "Y SSIM", ssim/windows, "Y edge MAE", 255*edge/pixels if pixels else "n/a")
    return sums


def deltas(a, b):
    # Both denominators depend on the reference, including the edge mask.
    # Sum before dividing so near-empty scenes cannot dominate the edge MAE.
    with np.errstate(divide="ignore", invalid="ignore"):
        ratio = np.divide(a[:, 0], b[:, 0], out=np.ones(len(a)), where=(a[:, 0]+b[:, 0]) > 0)
        return np.stack([10*np.log10(ratio),
                         (b[:, 1]-a[:, 1])/a[:, 2],
                         255*(b[:, 3]-a[:, 3])/a[:, 4]], axis=1)


def report_scenes(a, b):
    rng = np.random.default_rng(402)
    samples = []
    for start in range(0, 5000, 64):
        rows = rng.integers(len(a), size=(min(64, 5000-start), len(a)))
        samples.append(deltas(a[rows].sum(1), b[rows].sum(1)))
    samples = np.concatenate(samples)
    gains = deltas(a, b)
    for i, name in enumerate(("PSNR", "SSIM", "edge MAE")):
        valid = ~np.isnan(gains[:, i])
        wins = gains[:, i] < 0 if i == 2 else gains[:, i] > 0
        draws = samples[:, i]
        draws = draws[~np.isnan(draws)]
        method = "linear" if np.isfinite(draws).all() else "nearest"
        interval = np.percentile(draws, [2.5, 97.5], method=method) if len(draws) else "n/a"
        print(name, "scene wins", wins.sum(), "/", valid.sum(), "paired bootstrap 95% delta", interval)


def compare(patches, shaders, scene_size, embedded=None):
    data = torch.from_numpy(np.load(patches, allow_pickle=False))
    if not 576 < len(data) <= 24*576 or data.dtype != torch.uint8 or data.shape[1:] != (80, 80, 3):
        raise ValueError("Expected 577 to 13824 80x80 RGB patches from a single split")
    if scene_size is not None and (scene_size < 1 or len(data) % scene_size):
        raise ValueError("Supply complete scenes in contiguous groups")
    root = Path(__file__).resolve().parents[2]
    with TemporaryDirectory(dir=shaders.parent if shaders else None) as tmp:
        folder = Path(tmp)
        mosaics(data, folder)
        env = dict(os.environ, LAUNCHERG_UPSCALE_PATCHES=str(folder))
        if embedded:
            if embedded == "cuda":
                env["LAUNCHERG_TEST_CUDA"] = "1"
            else:
                env.pop("LAUNCHERG_TEST_CUDA", None)
            subprocess.run(["cargo", "test", "--offline", "--manifest-path", "src-tauri/Cargo.toml",
                            "embedded_upscale_quality", "--", "--ignored", "--test-threads=1"],
                           cwd=root, env=env, check=True)
            for depth in (4, 6, 12):
                score(data, folder/f"small{depth}.rgba", scene_size)
            return
        env["LAUNCHERG_LOCAL_SR"] = str(shaders)
        subprocess.run(["cargo", "test", "--offline", "--manifest-path", "src-tauri/Cargo.toml",
                        "--features", "local-upscale", "local_upscale_quality", "--",
                        "--ignored", "--test-threads=1"], cwd=root, env=env, check=True)
        variant = {"1": "tensor", "small6": "small6", "small4": "small4"}.get(
            env.get("LAUNCHERG_LOCAL_TENSOR"), "sparse")
        base, candidate = [score(data, folder/(name+".rgba"), scene_size)
                           for name in ("art12", variant)]
    if scene_size:
        report_scenes(base, candidate)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("patches", type=Path, help="A held-out NPY file from the RGB dataset")
    parser.add_argument("--embedded", choices=("d3d11", "cuda"))
    parser.add_argument("shaders", nargs="?", type=Path, help="Directory generated by sparse.py")
    parser.add_argument("--scene-size", type=int, help="Only for equal numbers of patches per scene")
    args = parser.parse_args()
    if bool(args.shaders) == bool(args.embedded):
        parser.error("Use --embedded or the path to an experimental shader folder")
    compare(args.patches, args.shaders and args.shaders.resolve(strict=True), args.scene_size, args.embedded)
