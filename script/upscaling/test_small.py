"""CPU checks for standalone compact 2x checkpoints and kernel packing."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import torch

from export_latest import DEPTHS, parameters, shapes, spatial
from refine import weights
from tensor import matrix, pack_layers, pack_small, winograd
from train_art import Compact
from train_small import Small, exact_sample


class SmallTests(unittest.TestCase):
    def test_trainable_on_all_layers_and_two_shared_updates(self):
        model = Small(4)
        calls = []
        model.core.register_forward_hook(lambda *args: calls.append(True))
        x = torch.rand(1, 3, 9, 11)
        y = model(x)
        self.assertEqual(len(calls), 2)
        self.assertEqual(y.shape, (1, 3, 18, 22))
        torch.testing.assert_close(torch.nn.functional.avg_pool2d(y, 2), x)
        y.square().mean().backward()
        for p in model.parameters():
            self.assertTrue(torch.isfinite(p.grad).all())
            self.assertGreater(p.grad.abs().max().item(), 0.)

    def test_box_ties_and_flat_color(self):
        tile = torch.tensor([[[[0, 1, 254], [0, 1, 254]],
                              [[1, 2, 255], [1, 2, 255]]]], dtype=torch.uint8)
        _, lr = exact_sample(tile, "box")
        self.assertEqual((lr*255).flatten().tolist(), [0, 2, 254])
        c = lr.expand(1, 3, 6, 6)
        torch.testing.assert_close(Small(6)(c), lr.expand(1, 3, 12, 12))

    def test_standalone_checkpoints_contain_the_complete_network(self):
        for depth, count in ((4, 25420), (6, 43852), (12, 99148)):
            path = Path(__file__).with_name(f"small{depth}.npz")
            with np.load(path, allow_pickle=False) as data:
                params = {k: torch.from_numpy(data[k]) for k in data.files}
            self.assertEqual(sum(t.numel() for t in params.values()), count)
            net = Small(depth)
            net.load_state_dict(params)
            self.assertTrue(all(torch.isfinite(p).all() for p in net.parameters()))

    def test_compact_retrains_the_retained_artflow_layers(self):
        layers = [(torch.randn(shape)*.01, torch.zeros(shape[0])) for shape in shapes(8)]
        net = Compact(layers)
        for layer, index in zip(net.layers, (0, 1, 6, 7)):
            torch.testing.assert_close(layer.weight, layers[index][0])
        x = torch.rand(1, 3, 8, 9)
        out = net(x)
        torch.testing.assert_close(torch.nn.functional.avg_pool2d(out, 2), x)
        out.square().mean().backward()
        for p in net.parameters():
            self.assertTrue(torch.isfinite(p.grad).all())

    def test_embedded_pairs_match_the_trained_corrections(self):
        root = Path(__file__).resolve()
        gpu = root.parents[2]/"src-tauri/src/infrastructure/windowsimpl/upscale/latest"
        self.assertEqual(DEPTHS, (4, 8, 12))
        for depth in DEPTHS:
            raw = (gpu/f"spatial{depth}.bin").read_bytes()
            self.assertEqual(len(raw), 16*(224+2312*(depth-2)+867+667))
            if depth == 4:
                layers, d = parameters(depth)
            else:
                # Recover ArtFlow directly from the embedded projection and
                # residual matrices. CI needs neither original shader.
                data = np.frombuffer(raw, dtype="<f4")
                self.assertTrue(np.isfinite(data).all())
                layers = []
                for out, inp, h, w in shapes(depth):
                    n = out*inp*h*w
                    kernel = data[:n].reshape(h, w, inp, out).transpose(3, 2, 0, 1)
                    layers.append((kernel, data[n:n+out]))
                    data = data[n+out:]
                d = weights(root.with_name("art8.npz" if depth == 8 else "refine12.npz"))
            self.assertTrue(raw == spatial(layers, d))
            self.assertTrue(pack_layers(layers, d) == (gpu/f"tensor{depth}.bin").read_bytes())

    def test_packed_sizes_and_residual_scale(self):
        with TemporaryDirectory() as folder:
            p = Path(folder)/"trial.npz"
            for depth in (4, 6):
                net = Small(depth)
                net.export(p, 1.)
                blob = pack_small(p, depth)
                self.assertEqual(len(blob), 18688 + (depth-2)*32832)
                w = net.layers[1].weight.detach().numpy()
                self.assertEqual(blob[3584:3584+32768], matrix(winograd(5*w)))
                with self.assertRaises((KeyError, ValueError)):
                    pack_small(p, 10-depth)
