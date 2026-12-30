"""Verify the pixel-loop wire format without a GPU or private images."""
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from detail import local_color
from evaluate import ROOT, pixel_loop
from pixel_loop import PIXEL_MODELS, PixelLoop


class PixelTests(unittest.TestCase):
    @torch.no_grad()
    def test_export_matches_both_training_graphs(self):
        # Non-default slopes, gains and offsets catch permuted activation tables.
        with torch.random.fork_rng(devices=[]), tempfile.TemporaryDirectory() as folder:
            torch.manual_seed(12)
            x = torch.rand(2, 3, 11, 13)
            path = Path(folder) / "weights.bin"
            for name, layout in PIXEL_MODELS.items():
                with self.subTest(name=name):
                    net = PixelLoop(*layout, color=local_color)
                    for param in net.parameters():
                        param.uniform_(-0.3, 0.3)
                    net.export(path)
                    data = torch.from_numpy(np.fromfile(path, dtype="<f4"))
                    pred = pixel_loop(x, data, name)
                    expected = net(x, inference=True)
                    # FP32 folding can move a value across a packing threshold.
                    self.assertLessEqual((expected-pred).abs().max().item(), 1/511 + 1e-6)
                    self.assertLess((expected-pred).abs().mean().item(), 1e-5)
                    torch.testing.assert_close(F.avg_pool2d(pred, 2), x, atol=.5/511 + 1e-6, rtol=0)

    @torch.no_grad()
    def test_shipped_weights_preserve_flat_color_and_translation(self):
        with torch.random.fork_rng(devices=[]):
            torch.manual_seed(31)
            x = torch.rand(1, 3, 15, 17)
            flat = torch.tensor([.1, .5, .8]).view(1, 3, 1, 1).expand_as(x)
            for name in ("bridge8", "pixel12", "pixel16"):
                with self.subTest(name=name):
                    data = torch.from_numpy(np.fromfile(ROOT / (name + ".bin"), dtype="<f4"))
                    torch.testing.assert_close(pixel_loop(flat, data, name), F.interpolate(flat, scale_factor=2))
                    rgb = pixel_loop(x, data, name)
                    for axis in (2, 3):
                        moved = pixel_loop(x.roll(1, axis), data, name).roll(-2, axis)
                        torch.testing.assert_close(moved[:, :, 8:-8, 8:-8], rgb[:, :, 8:-8, 8:-8])
