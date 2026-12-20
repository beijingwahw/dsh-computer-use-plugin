"""合成图像上验证熵与谱残差双通道显著度。"""

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

_SERVICE = str(Path(__file__).resolve().parents[1])
if _SERVICE not in sys.path:
    sys.path.insert(0, _SERVICE)

from dsh_physical.screen import compute_salience  # noqa: E402


def _smooth_bg_with_cursor(seed: int = 7) -> Image.Image:
    """平滑渐变背景 + 12px 高对比光标形异常 @ (348-360, 88-100)"""
    W, H = 480, 320
    yy = np.arange(H)
    arr = np.tile((128 + 15 * np.sin(yy * np.pi / H)).astype(np.uint8)[:, None], (1, W))
    arr += np.random.default_rng(seed).integers(0, 4, size=(H, W), dtype=np.uint8)
    arr[88:100, 348:360] = 255
    arr[90:96, 351:357] = 40
    return Image.fromarray(arr)


class SalienceTests(unittest.TestCase):
    def test_schema_and_determinism(self):
        img = _smooth_bg_with_cursor()
        result = compute_salience(img)
        self.assertEqual(result, compute_salience(img))
        for key in ("zones", "blocks", "spectral_blocks", "stats"):
            self.assertIn(key, result)
        self.assertEqual(len(result["blocks"]), 96)
        self.assertEqual(len(result["spectral_blocks"]), 96)
        self.assertLessEqual(len(result["zones"]), 6)
        self.assertEqual(set(result["stats"]), {"mean", "std", "max"})
        self.assertTrue(result["zones"])
        expected = {"x", "y", "width", "height", "entropy", "spectral", "fused"}
        self.assertGreaterEqual(set(result["zones"][0]), expected)

    def test_flat_image_no_zones(self):
        result = compute_salience(Image.new("L", (480, 320), 128))
        self.assertEqual(result["zones"], [])

    def test_entropy_channel_regression(self):
        rng = np.random.default_rng(3)
        img = Image.fromarray(rng.integers(0, 255, size=(320, 480), dtype=np.uint8))
        result = compute_salience(img)
        mean, std = result["stats"]["mean"], result["stats"]["std"]
        spectral = np.asarray(result["spectral_blocks"], dtype=np.float64)
        # 固定噪声样本应有对比度，零方差不能让后面的断言全部跳过。
        self.assertGreater(std, 1e-9)
        self.assertGreater(spectral.std(), 1e-9)
        z_e = (np.asarray(result["blocks"]) - mean) / std
        z_s = (spectral - spectral.mean()) / spectral.std()
        # 块级包含关系独立于展示时的前六个热区截断。
        entropy_hot = set(np.flatnonzero(z_e >= 1.0))
        fused_hot = set(np.flatnonzero(np.maximum(z_e, z_s) >= 1.0))
        self.assertTrue(entropy_hot)
        self.assertLessEqual(entropy_hot, fused_hot)
        scores = [zone["fused"] for zone in result["zones"]]
        self.assertTrue(scores)
        self.assertEqual(scores, sorted(scores, reverse=True))
        # 关闭谱通道，直接核对生产实现输出的最强热点，防止只验证上面的公式。
        with patch("dsh_physical.screen._spectral_residual_blocks", return_value=[0.0] * 96):
            entropy_only = compute_salience(img)
        self.assertTrue(entropy_only["zones"])
        self.assertEqual(entropy_only["zones"][0]["entropy"], max(result["blocks"]))

    def test_cursor_point_anomaly(self):
        result = compute_salience(_smooth_bg_with_cursor())
        mean, std = result["stats"]["mean"], result["stats"]["std"]
        spectral = np.asarray(result["spectral_blocks"], dtype=np.float64)
        idx = int(94 / 320 * 8) * 12 + int(354 / 480 * 12)
        self.assertGreater(std, 1e-9)
        self.assertGreater(spectral.std(), 1e-9)
        self.assertLess((result["blocks"][idx] - mean) / std, 1.0)
        self.assertGreaterEqual((spectral[idx] - spectral.mean()) / spectral.std(), 3.0)
        self.assertTrue(any(
            z["x"] <= 348 / 480 and z["x"] + z["width"] >= 360 / 480
            and z["y"] <= 88 / 320 and z["y"] + z["height"] >= 100 / 320
            for z in result["zones"]
        ), result["zones"])

    def test_high_contrast_block_localization(self):
        width, height = 480, 320
        x = np.arange(width)
        arr = np.tile((np.sin(x * np.pi / 8.0) * 60 + 120).astype(np.uint8), (height, 1))
        arr[150:170, 300:330] = 255
        result = compute_salience(Image.fromarray(arr))
        self.assertTrue(result["zones"])
        top = result["zones"][0]
        self.assertLessEqual(top["x"], 300 / width)
        self.assertGreaterEqual(top["x"] + top["width"], 330 / width)
        self.assertLessEqual(top["y"], 150 / height)
        self.assertGreaterEqual(top["y"] + top["height"], 170 / height)


if __name__ == "__main__":
    unittest.main()
