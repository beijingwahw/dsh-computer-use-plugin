"""验证判稳采样、深树预算、远程模型、脱敏与服务边界。"""

import asyncio
import os
import sys
import types
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image

_SERVICE = Path(__file__).resolve().parents[1]
if str(_SERVICE) not in sys.path:
    sys.path.insert(0, str(_SERVICE))

from dsh_physical.atomic import _settle_region_from_params, settle_region_for_point  # noqa: E402
from dsh_physical.config import AppConfig, FunnelConfig, ServerConfig  # noqa: E402
from dsh_physical.pii import find_pii_regions, is_pii_text, redact_regions  # noqa: E402
from dsh_physical.routes import router  # noqa: E402
from dsh_physical.server import _resolve_tcp_host  # noqa: E402
from dsh_physical.ui_tree import L1TreeBackend, _parse_vlm_elements, prune_depth_nodes  # noqa: E402


def _source(path):
    return (_SERVICE.parent / path).read_text(encoding="utf-8")


class SettleRegionTests(unittest.TestCase):
    """执-1 判稳轮询裁剪独立于最终证据帧。"""

    def test_center_edge_and_radius_clamp(self):
        center = settle_region_for_point(0.5, 0.5)
        self.assertLess(abs(center["x"] - 0.25), 1e-9)
        self.assertLess(abs(center["width"] - 0.5), 1e-9)
        edge = settle_region_for_point(0.05, 0.97)
        self.assertEqual(edge["x"], 0.0)
        self.assertLess(abs(edge["y"] - 0.72), 1e-9)
        self.assertLess(abs(edge["width"] - 0.3), 1e-9)
        self.assertLess(abs(edge["height"] - 0.28), 1e-9)
        self.assertLessEqual(settle_region_for_point(0.5, 0.5, r=9.0)["width"], 1.0 + 1e-9)

    def test_click_and_drag_endpoints(self):
        self.assertIsNotNone(_settle_region_from_params("click_mouse", {"x": 0.3, "y": 0.4}))
        drag = {"start": {"x": 0.2, "y": 0.2}, "end": {"x": 0.6, "y": 0.2}}
        self.assertIsNotNone(_settle_region_from_params("drag_mouse", drag))

    def test_unlocated_or_invalid_input_uses_full_screen(self):
        for action, args in (
            ("type_text", {"text": "hi"}),
            ("scroll_page", {}),
            ("click_mouse", {"x": "abc", "y": None}),
            ("drag_mouse", {"endX": 0.6, "endY": 0.2}),
        ):
            with self.subTest(action=action):
                self.assertIsNone(_settle_region_from_params(action, args))

    def test_polling_crop_and_full_screen_evidence(self):
        screen = _source("python_service/dsh_physical/screen.py")
        self.assertIn("settle_region: dict | None = None", screen)
        self.assertIn("self._crop_region(full, poll_region)", screen)
        self.assertIn("证据域回全屏", screen)
        self.assertIn("settle_domain", screen)
        atomic = _source("python_service/dsh_physical/atomic.py")
        self.assertIn("settle_region=settle_region", atomic)
        self.assertIn("_settle_region_from_params", atomic)


class _FakeRect:
    left, top, width, height = 10, 20, 100, 50


class _FakeCtrl:
    def __init__(self, name, children=()):
        self.Name = name
        self.ControlTypeName = "Pane"
        self.IsEnabled = True
        self.BoundingRectangle = _FakeRect()
        self._children = list(children)

    def GetChildren(self):
        return self._children


def _make_fake_ua():
    grandkid = _FakeCtrl("grandkid-win")
    child = _FakeCtrl("child-win", [grandkid])
    root = _FakeCtrl("root", [_FakeCtrl("top-a", [child]), _FakeCtrl("top-b")])
    mod = types.ModuleType("uiautomation")
    mod.GetRootControl = lambda: root
    return mod


class TreeBudgetTests(unittest.TestCase):
    """执-2 限制深度和节点总量，保留广度优先顺序。"""

    def test_pruning_respects_depth_and_node_budgets(self):
        items = [(1, "a"), (2, "b"), (8, "c"), (3, "d"), (1, "e")]
        self.assertEqual(prune_depth_nodes(items, max_depth=3, max_nodes=10),
                         [(1, "a"), (2, "b"), (3, "d"), (1, "e")])
        self.assertEqual(prune_depth_nodes(items, max_depth=8, max_nodes=2), [(1, "a"), (2, "b")])
        self.assertEqual(prune_depth_nodes(items, 3, 0), [])

    def test_deep_tree_limits_and_host_request(self):
        tree = _source("python_service/dsh_physical/ui_tree.py")
        self.assertIn("max_depth = 6 if deep else 1", tree)
        self.assertIn("deadline = time.monotonic()", tree)
        self.assertIn(">= 4000", tree)
        routes = _source("python_service/dsh_physical/routes.py")
        self.assertIn("deep_l1: bool = False", routes)
        self.assertIn("deep_l1=req.deep_l1", routes)
        adapter = _source("src/physicalExecution/adapter.ts")
        self.assertIn("deepL1?: boolean", adapter)
        self.assertIn("deep_l1: args?.deepL1 ?? false", adapter)

    def test_only_deep_tree_reads_grandchildren(self):
        with patch.dict(sys.modules, {"uiautomation": _make_fake_ua()}):
            backend = L1TreeBackend("uiautomation")
            deep, _ = asyncio.run(backend._extract_uiautomation(None, deep=True))
            shallow, _ = asyncio.run(backend._extract_uiautomation(None, deep=False))
        self.assertGreaterEqual({e.name for e in deep}, {"grandkid-win", "child-win"})
        self.assertEqual({e.name for e in shallow}, {"top-a", "top-b"})


class RemoteModelTests(unittest.TestCase):
    """感-1 远程模型配置、重试预算与响应解析。"""

    def test_backend_config_and_retry_budget(self):
        cfg = FunnelConfig(l3_backend="remote-openai", l3_model="qwen2.5-vl-7b", l3_max_attempts=3)
        self.assertEqual(cfg.l3_backend, "remote-openai")
        self.assertEqual(cfg.l3_model, "qwen2.5-vl-7b")
        self.assertEqual(cfg.l3_max_attempts, 3)
        tree = _source("python_service/dsh_physical/ui_tree.py")
        self.assertIn('backend == "remote-openai"', tree)
        self.assertIn("for attempt in range(1, attempts + 1)", tree)
        self.assertIn("attempt {attempt}/{attempts}", tree)
        self.assertIn('"temperature": 0', tree)
        self.assertIn('"model": self.config.l3_model', tree)
        self.assertIn("isinstance(content, list)", tree)

    def test_fenced_json_with_surrounding_text(self):
        elements, fault = _parse_vlm_elements(
            '前置噪音 ```json\n'
            '[{"name": "保存", "role": "button", "x": 0.1, "y": 0.2, "w": 0.05, "h": 0.02}]'
            '\n``` 后置噪音'
        )
        self.assertIsNone(fault)
        self.assertEqual([e.name for e in elements], ["保存"])

    def test_plain_prose_is_a_fault(self):
        elements, fault = _parse_vlm_elements("这不是 JSON")
        self.assertIsNotNone(fault)
        self.assertEqual(elements, [])


class RedactionTests(unittest.TestCase):
    """安-3 敏感文本与区域脱敏。"""

    def test_sensitive_text_detection(self):
        self.assertEqual(is_pii_text("alice@example.com"), "email")
        self.assertEqual(is_pii_text("13812345678"), "phone")
        self.assertEqual(is_pii_text("6222021001102345678"), "card")
        self.assertIsNotNone(is_pii_text("110101199003078515"))
        self.assertIsNone(is_pii_text("保存按钮"))
        self.assertIsNone(is_pii_text("Total: 12"))

    def test_only_sensitive_regions_are_selected(self):
        regions = find_pii_regions([
            ("保存", (0.1, 0.1, 0.05, 0.02)),
            ("bob@test.org", (0.5, 0.5, 0.1, 0.02)),
        ])
        self.assertEqual([region.kind for region in regions], ["email"])

    def test_pixelation_preserves_layout_and_outside_pixels(self):
        img = Image.new("RGB", (100, 40), "white")
        img.paste("black", (40, 10, 60, 30))
        regions = find_pii_regions([("bob@test.org", (0.45, 0.2, 0.2, 0.4))])
        redacted = redact_regions(img, [regions[0]], blocks=8)
        self.assertEqual(redacted.size, img.size)
        self.assertNotEqual(redacted.crop((40, 10, 60, 30)), Image.new("RGB", (20, 20), "black"))
        self.assertEqual(redacted.crop((0, 0, 20, 8)), Image.new("RGB", (20, 8), "white"))

    def test_screenshot_redaction_and_unavailable_ocr(self):
        screen = _source("python_service/dsh_physical/screen.py")
        self.assertIn("DSH_PHYSICAL_REDACT_PII", screen)
        self.assertIn("_redact_pii(img)", screen)
        self.assertIn("redact skipped", screen)


class ServiceBoundaryTests(unittest.TestCase):
    def test_version(self):
        self.assertIn('"version": "0.10.0"', _source("python_service/dsh_physical/routes.py"))

    def test_non_loopback_needs_both_opt_ins(self):
        # G8 只解析绑定地址，不启动监听。隔离调用者可能已设置的确认变量。
        ack = "DSH_PHYSICAL_I_KNOW_THIS_IS_DANGEROUS"
        with patch.dict(os.environ):
            os.environ.pop(ack, None)
            for allow, host in ((False, "0.0.0.0"), (True, "192.168.1.10")):
                with self.subTest(allow_external=allow, host=host):
                    config = ServerConfig(transport="tcp", allow_external=allow, tcp_host=host)
                    with self.assertRaises(ValueError):
                        _resolve_tcp_host(AppConfig(server=config))
            loopback = ServerConfig(transport="tcp", tcp_host="127.0.0.1")
            self.assertEqual(_resolve_tcp_host(AppConfig(server=loopback)), "127.0.0.1")
            os.environ[ack] = "true"
            with self.assertRaises(ValueError):
                _resolve_tcp_host(AppConfig(server=ServerConfig(transport="tcp", tcp_host="0.0.0.0")))
            external = ServerConfig(transport="tcp", allow_external=True)
            with redirect_stderr(StringIO()) as warning:
                self.assertEqual(_resolve_tcp_host(AppConfig(server=external)), "0.0.0.0")
            self.assertIn("0.0.0.0", warning.getvalue())

    def test_delete_route_accepts_absolute_shm_paths(self):
        # G9 匹配路由即可，无需访问或删除文件。
        routes = [r for r in router.routes if getattr(r, "path", "") == "/v1/shm/{name:path}"]
        self.assertEqual(len(routes), 1)
        name = "/home/u/.dsh/shots/dsh-shot-abc123.png"
        scope = {"type": "http", "method": "DELETE", "path": "/v1/shm/" + name}
        match, child = routes[0].matches(scope)
        self.assertEqual(match.name, "FULL")
        self.assertEqual(child["path_params"]["name"], name)


if __name__ == "__main__":
    unittest.main()
