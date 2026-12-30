"""CPU invariants of the RGB loop and its serialized research weights."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import torch
import torch.nn.functional as F

from deep_loop import DeepLoop, ensemble, match_mean, tiled
from loop import up


class DeepLoopTests(unittest.TestCase):
    @torch.no_grad()
    def test_constant_and_block_means(self):
        model = DeepLoop.load(device="cpu")
        color = torch.tensor([0.23, 0.81, 0.7]).view(1, 3, 1, 1).expand(1, 3, 7, 12)
        torch.testing.assert_close(model(color, True), up(color, 2), atol=2e-6, rtol=0)
        x = torch.rand((2, 3, 12, 7), generator=torch.Generator().manual_seed(28))
        y = model(x)
        torch.testing.assert_close(y, model(x, True))
        self.assertEqual(tuple(y.shape), (2, 3, 24, 14))
        torch.testing.assert_close(F.avg_pool2d(y, 2), x, atol=3e-7, rtol=0)

    @torch.no_grad()
    def test_gain_round_trip(self):
        model = DeepLoop.load(device="cpu")
        x = torch.rand((1, 3, 9, 13), generator=torch.Generator().manual_seed(29))
        single = model(x, True)
        base = match_mean(x, up(x, 2))
        self.assertGreater((single-base).abs().max().item(), 1e-3)
        with TemporaryDirectory() as folder:
            path = Path(folder) / "weights.npz"
            model.export(path, .75)
            loaded = DeepLoop.load(path, device="cpu")
        torch.testing.assert_close(loaded(x, True), base + (single-base)*.75, atol=2e-6, rtol=0)
        torch.testing.assert_close(model(x, True), single)

    @torch.no_grad()
    def test_tiles_include_halo_at_seams_and_rectangular_edges(self):
        model = DeepLoop.load(device="cpu")
        x = torch.rand((1, 3, 42, 32), generator=torch.Generator().manual_seed(20))

        def run(z):
            return model(z, True)

        full = tiled(run, x, 0)
        # Different convolution shapes may round differently at each FP16
        # boundary. Check the learned output within a fraction of one RGB step.
        torch.testing.assert_close(tiled(run, x, 17), full, atol=.2/255, rtol=0)
        with self.assertRaises(ValueError):
            tiled(run, x, -1)

    def test_furthest_dependency_is_present_in_all_directions(self):
        # An exact integer pattern isolates tile alignment from FP16 roundoff.
        x = torch.arange(61*57.).view(1, 1, 61, 57)

        def corners(z):
            h, w = z.shape[-2:]
            p = F.pad(z, (14,)*4, mode="replicate")
            return F.pixel_shuffle(torch.cat([
                p[:, :, dy:dy+h, dx:dx+w] for dy in (0, 28) for dx in (0, 28)
            ], dim=1), 2)

        torch.testing.assert_close(tiled(corners, x, 19), corners(x), rtol=0, atol=0)

    def test_eight_rectangular_views(self):
        x = torch.arange(15.).reshape(1, 1, 3, 5)
        views = set()

        def run(z):
            views.add(tuple(z.flatten().tolist()))
            return F.interpolate(z, scale_factor=2)

        torch.testing.assert_close(ensemble(run, x), F.interpolate(x, scale_factor=2))
        self.assertEqual(len(views), 8)


if __name__ == "__main__":
    unittest.main()
