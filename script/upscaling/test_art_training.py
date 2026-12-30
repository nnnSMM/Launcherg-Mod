"""Regression checks for training-time changes and the deployed layouts."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

import numpy as np
import torch
import torch.nn.functional as F

from art_training import RepKernel, branch_kernels, edge_penalty, phase_loss, png_weights, sobel
from artflow import artflow
from channel_loop import Fused
from detail import Detail, local_color, training_model
from evaluate import ROOT, channel_loop


class TrainingTests(unittest.TestCase):
    @torch.no_grad()
    def test_fold_is_the_sum_of_explicit_branches(self):
        torch.manual_seed(14244)
        x = torch.randn(2, 4, 12, 9)
        kernel = torch.randn(4, 4, 3, 3)
        extra = RepKernel(kernel)
        self.assertTrue(torch.equal(extra(kernel), kernel))
        for p in extra.parameters():
            p.normal_()
        expected = F.conv2d(x, kernel, padding=1) + .5*(
            F.conv2d(x, extra.row, padding=(0, 1)) +
            F.conv2d(x, extra.col, padding=(1, 0)) +
            F.conv2d(x, extra.center[:, :, None, None]) +
            x*extra.identity[:, None, None])
        torch.testing.assert_close(F.conv2d(x, extra(kernel), padding=1), expected)

    @torch.no_grad()
    def test_shared_kernels_fold_into_existing_detail_buffer(self):
        net = Detail(ROOT / "detail.bin")
        branch_kernels(net.body)
        net.body.parametrizations["2"][0].row[:, 0, 0, 1].fill_(.001)
        x = torch.rand(1, 3, 8, 12, generator=torch.Generator().manual_seed(42))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "model.bin"
            net.export(path)
            self.assertEqual(path.stat().st_size, (ROOT / "detail.bin").stat().st_size)
            torch.testing.assert_close(Detail(path).eval()(x, True), net(x, True))

    @torch.no_grad()
    def test_load_and_export_both_channel_loops(self):
        x = torch.rand(1, 3, 9, 8, generator=torch.Generator().manual_seed(135))
        for name, guide in (("fused8", False), ("guide8", True)):
            with self.subTest(name=name), TemporaryDirectory() as folder:
                buf = ROOT / (name + ".bin")
                net = Fused(expand=guide, color=local_color)
                net.load_buffer(buf)
                saved = Path(folder) / "out.bin"
                net.export(saved, 1.)
                values = np.fromfile(saved, dtype="<f4")
                np.testing.assert_allclose(values, np.fromfile(buf, dtype="<f4"), atol=1e-7)
                ref = channel_loop(x, torch.from_numpy(values), 8, guided=guide)
                torch.testing.assert_close(net(x, True), ref, atol=1/511+1e-6, rtol=0)

    def test_guide_training_uses_deployed_color_for_all_new_options(self):
        flags = dict(teacher=None, reparam=False, art_loss=False, ema=False, phase=False, glyph_font=None)
        args = SimpleNamespace(model="guide8", initial=ROOT / "guide8.bin", **flags)
        # Keep old, documented recipes reproducible.
        self.assertIsNone(training_model(args).color)
        for flag in flags:
            with self.subTest(flag=flag):
                option = SimpleNamespace(**{**vars(args), flag: True})
                self.assertIs(training_model(option).color, local_color)

    def test_phase_supervision_ignores_a_different_mean_in_each_box(self):
        torch.manual_seed(56)
        pred, target, teacher = torch.rand(3, 2, 3, 12, 8).unbind(0)
        pred.requires_grad_(True)
        offset = F.interpolate(torch.rand(2, 3, 6, 4), scale_factor=2)
        loss = phase_loss(pred, target, teacher)
        torch.testing.assert_close(loss, phase_loss(pred+offset, target, teacher-offset))
        loss.backward()
        self.assertGreater(pred.grad.abs().sum().item(), 0)
        torch.testing.assert_close(F.avg_pool2d(pred.grad, 2), torch.zeros_like(offset[:, :, ::2, ::2]))

    def test_art_loss_emphasizes_detail_without_padding_edges(self):
        flat = torch.zeros(1, 3, 72, 72)
        textured = torch.rand(flat.shape, generator=torch.Generator().manual_seed(5))
        inputs = torch.cat([flat, textured]).permute(0, 2, 3, 1)
        smooth, busy = png_weights((inputs*255).byte())
        self.assertGreater(busy, smooth)
        filters = sobel("cpu")
        self.assertEqual(edge_penalty(flat, flat+1, filters).item(), 0)
        self.assertGreater(edge_penalty(flat, textured, filters).item(), 0)

    def test_reject_unknown_shader(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "unknown.hlsl"
            path.write_text("//!PASS 1", encoding="utf-8")
            with self.assertRaises(ValueError):
                artflow(path, device="cpu")


if __name__ == "__main__":
    unittest.main()
