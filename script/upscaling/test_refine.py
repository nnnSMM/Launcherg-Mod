"""CPU checks for the local ArtFlow correction exporter."""
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np
import torch
import torch.nn.functional as F

from loop import up
from refine import DEFAULT, Refinement, build, final_pass, flat_pass, reference, weights


class RefineTests(unittest.TestCase):
    def test_correction_preserves_block_means_and_exports_only_its_weights(self):
        with patch("refine.reference"), patch("refine.artflow", return_value=lambda x: up(x, 2)):
            model = Refinement(None)
        params = weights(DEFAULT)
        model.load_state_dict({k: torch.from_numpy(v) for k, v in params.items()})
        x = torch.linspace(0, 1, 3*7*9).view(1, 3, 7, 9)
        result = model(x)
        torch.testing.assert_close(F.avg_pool2d(result, 2), x, atol=1e-6, rtol=0)
        self.assertGreater((result - up(x, 2)).abs().max().item(), 1e-5)
        with TemporaryDirectory() as folder:
            path = Path(folder) / "correction.npz"
            model.export(path, 1)
            with np.load(path, allow_pickle=False) as data:
                self.assertEqual(set(data.files), set(params))
                for k in params:
                    np.testing.assert_array_equal(data[k], params[k])

    def test_pass_uses_two_rounds_and_corrects_all_phases(self):
        w = weights(DEFAULT)
        before = w["encode.weight"].copy()
        code = final_pass(w)
        np.testing.assert_array_equal(w["encode.weight"], before)
        self.assertEqual(code.count("= mad(a"), 64)
        self.assertEqual(code.count("= mad(b"), 64)
        self.assertEqual(code.count("OUTPUT["), 4)
        self.assertIn("if (any(p >= dims)) return;", code)
        self.assertIn("float3(s11_0.rgb) - 0.25*(u0+u1+u2+u3)", code)
        for phase in range(4):
            self.assertIn(f"saturate(u{phase}+dc)", code)

    def test_preserves_dense_passes(self):
        passes = "".join(f"//!PASS {i}\nlayer{i}\n" for i in range(1, 10))
        dense = build(passes, weights(DEFAULT))
        self.assertTrue(dense.startswith(passes.split("//!PASS 9")[0]))
        self.assertEqual(dense.count("//!PASS "), 9)
        self.assertNotIn("layer9", dense)
        with self.assertRaises(ValueError):
            build(passes, weights(DEFAULT), 255)

    def test_flat_kernel_sums_spatial_offsets_only(self):
        inputs = ", ".join(f"T{i}" for i in range(8))
        header = f"//!IN {inputs}\n    V4 v_0_0 ="
        # Distinguish source 2, output 5. Nine coefficients become one.
        body = "".join("M4(" + ",".join([str(i+j+10*k)]*16) + ")"
                       for i in range(9) for j in range(8) for k in range(8))
        variant = flat_pass(header+body+"    r0 = L2(", 2, 7)
        self.assertIn(f"//!IN {inputs}, INPUT", variant)
        self.assertIn("r5 = MulAdd(s2, M4(5.04000000e+02,", variant)
        self.assertIn(body, variant)

        # Use the coordinates actually emitted for the point sampler.
        offsets = [(int(x), int(y)) for x, y in re.findall(r"float2\((-?\d+),(-?\d+)\)", variant)]
        self.assertEqual(len(offsets), 9)
        self.assertIn("span.z)*255.0 < 7.5", variant)
        for pattern in (lambda x, y: x % 2, lambda x, y: y % 2, lambda x, y: (x+y) % 2,
                        lambda x, y: x == -1, lambda x, y: x == 1,
                        lambda x, y: y == -1, lambda x, y: y == 1):
            samples = [255*pattern(x, y) for x, y in offsets]
            self.assertGreater(max(samples) - min(samples), 7.5)

    def test_rejects_unrecognized_source_and_invalid_parameters(self):
        with TemporaryDirectory() as folder:
            hlsl = Path(folder) / "invalid.hlsl"
            hlsl.write_text("//!PASS 9\n")
            with self.assertRaises(ValueError):
                reference(hlsl)
            values = weights(DEFAULT)
            values["bias"][0, 0, 0, 0] = np.nan
            np.savez(Path(folder) / "bad.npz", **values)
            with self.assertRaises(ValueError):
                weights(Path(folder) / "bad.npz")


if __name__ == "__main__":
    unittest.main()
