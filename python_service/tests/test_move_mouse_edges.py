"""move_mouse 归一化边缘像素律：与 TypeScript 回执保持同域。"""
from __future__ import annotations

import unittest

from dsh_physical.config import ActionConfig
from dsh_physical.input import InputController


class MoveMouseEdgeTests(unittest.TestCase):
    def test_normalized_edges_clamp_to_last_physical_pixel(self) -> None:
        ctrl = InputController(ActionConfig())
        ctrl._screen_size = (1920, 1080)
        self.assertEqual(ctrl._normalize_to_pixel(1.0, 1.0), (1919, 1079))
        self.assertEqual(ctrl._normalize_to_pixel(0.0, 0.0), (0, 0))
        self.assertEqual(ctrl._normalize_to_pixel(0.25, 0.5), (480, 540))


if __name__ == "__main__":
    unittest.main()
