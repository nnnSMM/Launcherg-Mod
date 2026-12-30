"""CPU-only checks for D3D11 routing and the local checkpoint."""
import unittest

import numpy as np
import torch

from refine import flat_pass, weights
from score_sparse import box_input
from sparse import DEFAULT, EXTRA, flat_decoder, pass_body


class SparseTests(unittest.TestCase):
    def test_box_rounds_exact_half_values_to_even_before_normalizing(self):
        tile = torch.tensor([[[[0, 1, 254], [0, 1, 254]],
                              [[1, 2, 255], [1, 2, 255]]]], dtype=torch.uint8)
        self.assertEqual(box_input(tile).flatten().tolist(), [0, 2, 254])

    def test_trained_coefficients_and_both_output_paths(self):
        data = weights(DEFAULT, EXTRA)
        self.assertEqual(sum(x.size for x in data.values()), 13548)
        code = flat_decoder(data)
        for i in range(3):
            self.assertIn(f"R{i}[gxy]=s{i}", code)
        body = pass_body("    float2 pos = foo;", 12, data)
        self.assertIn("active:register(t9)", body)
        self.assertIn("active[gxy]==0", body)
        self.assertLess(body.index("return;"), body.index("float2 pos"))
        out = pass_body("", 13, data)
        self.assertIn("void Pass13(", out)
        self.assertEqual(out.count("OUTPUT["), 4)

    def test_encoder_skips_empty_slots_only_in_the_candidate(self):
        body = "    uint2 gxy = blockStart;\n    float2 pos = gxy * pt;"
        self.assertEqual(pass_body(body, 1, None), body)
        code = pass_body(body, 1, weights(DEFAULT, EXTRA))
        self.assertIn("coords:register(t10)", code)
        self.assertLess(code.index("if (codeword == 0) return;"), code.index("float2 pos"))
        self.assertNotIn("codeword>>31", code)

    def test_pointwise_correction_transposes_each_4x4_matrix(self):
        inputs = ", ".join(f"T{i}" for i in range(8))
        body = f"//!IN {inputs}\n    V4 v_0_0 ="
        body += ("M4(" + ",".join(["0"]*16) + ")") * (9*8*8)
        delta = np.zeros((32, 32))
        delta[21, 10] = 2.
        code = flat_pass(body+"    r0 = L2(", 2, None, delta=delta)
        line, = [line for line in code.splitlines() if "r5 = MulAdd(s2," in line]
        row = [float(k) for k in line.split("M4(")[1].split(")")[0].split(",")]
        self.assertEqual(row[4*2+1], 2.)
        self.assertEqual(sum(row), 2.)
        self.assertIn("codeword>>31", code)
        self.assertNotIn("INPUT.SampleLevel", code)

    def test_complete_batch_mapping_including_the_bottom_partial_tile(self):
        # Rmp8x8 assigns each half-group to eight columns by four rows.
        slots = set()
        for i in range(512):
            x = ((i >> 5) % 4)*8 + i%8
            y = (i >> 7)*4 + (i >> 3)%4
            self.assertEqual((y//4)*4 + x//8, i//32)
            slots.add((x, y))
        self.assertEqual(slots, {(x, y) for x in range(32) for y in range(16)})
        # With a half-height bottom tile, pointwise slots are still placed
        # at the end of the list, beyond the last input row.
        self.assertGreaterEqual((511 >> 7)*4, 1080%16)


if __name__ == "__main__":
    unittest.main()
