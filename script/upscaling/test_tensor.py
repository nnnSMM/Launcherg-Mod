"""CPU checks for the private 12x32 Tensor Core pack, without a driver or export."""
import unittest
from unittest.mock import patch

import numpy as np
import torch

from score_sparse import deltas
from sparse import DEFAULT as SPARSE
from tensor import DEFAULT, matrix, pack, pairs, weights, winograd
from train_sparse import dense_penalty


class TensorTests(unittest.TestCase):
    def test_mma_fragments_match_all_channels_and_spatial_taps(self):
        w = np.arange(32*32*9, dtype=np.float32).reshape(32, 32, 3, 3) % 1999
        packed = np.frombuffer(matrix(w), "<f2").reshape(3, 3, 2, 2, 32, 2, 2, 2)
        for lane in range(32):
            for lo in range(2):
                for hi in range(2):
                    o = lane//4 + 8*lo
                    i = (lane % 4)*2 + 8*hi
                    actual = packed[:, :, :, :, lane, lo, hi]
                    expected = w[o::16, i::16].transpose(2, 3, 1, 0)
                    np.testing.assert_array_equal(actual[..., 0], expected)
                    np.testing.assert_array_equal(actual[..., 1], w[o::16, i+1::16].transpose(2, 3, 1, 0))

    def test_dense_penalty_ignores_exact_pixels_and_handles_a_flat_target(self):
        target = torch.zeros(1, 3, 16, 16)
        self.assertEqual(dense_penalty(target, target), 0.)
        self.assertTrue(torch.isfinite(dense_penalty(target+.1, target)))
        target[:, :, :, 8:] = 1.
        pred = target.clone()
        pred[:, :, :, 7] = .1
        self.assertGreater(dense_penalty(pred, target), 0.)

    def test_paired_metrics_use_edge_counts_and_keep_the_sign_of_each_delta(self):
        a = np.array([[10., 9., 10., 2., 100.], [10., 8., 10., 0., 0.]])
        b = np.array([[1., 9.1, 10., 1., 100.], [1., 8.3, 10., 0., 0.]])
        self.assertTrue(np.isnan(deltas(a, b)[1, 2]))
        change = deltas(a.sum(0, keepdims=True), b.sum(0, keepdims=True))
        np.testing.assert_allclose(change[0], [10., .02, -2.55])

    def test_winograd_reconstructs_the_four_correlations(self):
        # These are the input and output transforms in tensor.cu.
        bt = np.array([[1, 0, -1, 0], [0, 1, 1, 0], [0, -1, 1, 0], [0, 1, 0, -1]])
        at = np.array([[1, 1, 1, 0], [0, 1, -1, -1]])
        x = np.arange(16, dtype=np.float32).reshape(4, 4)**2
        w = np.eye(9, dtype=np.float32).reshape(9, 1, 3, 3)
        y = at @ ((bt @ x @ bt.T) * winograd(w)) @ at.T
        ref = torch.nn.functional.conv2d(torch.tensor(x)[None, None], torch.tensor(w))
        np.testing.assert_array_equal(y[:, 0], ref[0].numpy())

    def test_dense_pack_layout_and_checkpoint(self):
        d = weights(DEFAULT)
        self.assertEqual(sum(w.size for w in d.values()), 2668)

        def layer(o, i):
            return torch.zeros(o, i, 3, 3), torch.arange(o).float()

        layers = [layer(32, 3)] + [layer(32, 32)]*10 + [layer(12, 32)]
        with patch("tensor.reference"), patch("tensor.read_layers", return_value=layers):
            blob = pack(None, DEFAULT)
            with self.assertRaises(ValueError):
                pack(None, SPARSE)
        self.assertEqual(len(blob), 347008)
        front = np.frombuffer(blob, "<f4", count=28*32).reshape(28, 32)
        np.testing.assert_array_equal(front[-1], np.arange(32))
        offset = front.nbytes + 10*(32*32*16+32)*2 + (16*32*9+16)*2
        enc = np.frombuffer(blob, "<f2", count=9*16*16, offset=offset)
        enc = enc.reshape(3, 3, 8, 4, 2, 2, 2).transpose(4, 2, 5, 3, 6, 0, 1)
        enc = enc.reshape(16, 16, 3, 3)
        np.testing.assert_array_equal(enc[:, :12], d["encode.weight"][:, 3:].astype("<f2"))
        np.testing.assert_allclose(enc[:, 12:15].astype(float).mean((2, 3)), 0., atol=.0003)
        np.testing.assert_array_equal(enc[:, 15], 0.)
        gain = np.frombuffer(blob[-32:], "<f2")
        np.testing.assert_array_equal(gain, pairs(np.pad(d["gain"].ravel(), (0, 4))).astype("<f2").ravel())
