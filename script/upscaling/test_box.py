"""CPU checks for the two detail layouts and the local colour decoder."""
import unittest

import numpy as np
import torch

from box import specialize
from detail import local_color


class BoxTests(unittest.TestCase):
    def test_fold_and_respecialize(self):
        initial = np.random.default_rng(410).normal(0, .1, 16388).astype("<f4")
        rgb = specialize("detail", initial)
        compact = specialize("detail", initial, local_color=True)
        self.assertEqual(compact.shape, (15236,))
        np.testing.assert_array_equal(compact[:-900], rgb[:-2052])
        np.testing.assert_array_equal(compact[-324:], rgb[-324:])
        r, g, b = rgb[-2052:-324].reshape(144, 3, 4).transpose(1, 0, 2)
        y = compact[-900:-324].reshape(144, 4)
        np.testing.assert_allclose(y, .299*r + .587*g + .114*b, atol=1e-7)
        np.testing.assert_allclose(y.mean(axis=1), 0, atol=1e-7)
        for fold in (False, True):
            again = specialize("detail", compact, local_color=fold)
            np.testing.assert_allclose(again, compact, atol=1e-7)

    def test_gain_is_local_and_preserves_phase_mean(self):
        x = torch.zeros(1, 3, 5, 5)
        phases = torch.tensor([1., -1., 2., -2.]).view(1, 4, 1, 1).expand(1, 4, 5, 5)
        neutral = phases.repeat(1, 3, 1, 1)
        torch.testing.assert_close(local_color(x, phases), neutral)
        x[0, 0, 2, 2] = 1
        rgb = local_color(x, phases)
        self.assertEqual((rgb[0, 0] != neutral[0, 0]).sum().item(), 5)
        torch.testing.assert_close(rgb.view(1, 3, 4, 5, 5).mean(2), torch.zeros_like(x))


if __name__ == "__main__":
    unittest.main()
