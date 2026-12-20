import asyncio
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from pydantic import ValidationError

from dsh_physical import auth, routes, server
from dsh_physical.config import AppConfig
from dsh_physical.errors import ErrorKind, PhysicalError


class InputHoldRouteTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.saved_controllers = dict(routes._controllers)
        self.ctrl = SimpleNamespace(
            hold_key=AsyncMock(return_value={"hold_id": "hold_key", "held": True}),
            hold_mouse=AsyncMock(return_value={"hold_id": "hold_mouse", "held": True}),
            release_hold=AsyncMock(return_value={"released": True}),
            release_all_holds=AsyncMock(return_value={"released": 0, "hold_ids": []}),
            active_holds=AsyncMock(return_value=[]),
            hold_audit=AsyncMock(return_value=[]),
        )
        routes._controllers["input"] = self.ctrl

    def tearDown(self):
        routes._controllers.clear()
        routes._controllers.update(self.saved_controllers)

    async def test_key_hold_endpoint_preserves_lease_and_options(self):
        result = await routes.hold_key(SimpleNamespace(
            key="ALT", ttl_ms=1234, dry_run=True, surface=None,
        ))
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["data"]["hold_id"], "hold_key")
        self.ctrl.hold_key.assert_awaited_once_with("ALT", 1234, dry_run=True)

    async def test_mouse_hold_endpoint_preserves_lease_and_options(self):
        result = await routes.hold_mouse(SimpleNamespace(
            button="right", ttl_ms=4321, dry_run=False, surface=None,
        ))
        self.assertEqual(result["data"]["hold_id"], "hold_mouse")
        self.ctrl.hold_mouse.assert_awaited_once_with("right", 4321, dry_run=False)

    async def test_release_and_observation_endpoints_use_host_lease_registry(self):
        released = await routes.release_hold(SimpleNamespace(hold_id="hold_key"))
        active = await routes.input_holds()
        audit = await routes.input_hold_audit()
        self.assertTrue(released["data"]["released"])
        self.assertEqual(active["data"], [])
        self.assertEqual(audit["data"], [])
        self.ctrl.release_hold.assert_awaited_once_with("hold_key")
        self.ctrl.active_holds.assert_awaited_once_with()
        self.ctrl.hold_audit.assert_awaited_once_with()

    async def test_release_all_normalizes_ids_to_json_array(self):
        self.ctrl.release_all_holds.return_value = {
            "released": 2, "hold_ids": {"hold_a", "hold_b"}, "reason": "shutdown",
        }
        result = await routes.release_all_holds(SimpleNamespace(reason="shutdown"))
        self.assertEqual(result["data"]["released"], 2)
        self.assertEqual(result["data"]["hold_ids"], ["hold_a", "hold_b"])
        self.ctrl.release_all_holds.assert_awaited_once_with("shutdown")

    async def test_non_host_surface_is_rejected_before_dispatch(self):
        for endpoint, req, method in (
            (routes.hold_key, SimpleNamespace(
                key="alt", ttl_ms=30_000, dry_run=False, surface="android:device",
            ), self.ctrl.hold_key),
            (routes.hold_mouse, SimpleNamespace(
                button="left", ttl_ms=30_000, dry_run=False, surface="host:1",
            ), self.ctrl.hold_mouse),
        ):
            with self.subTest(endpoint=endpoint.__name__):
                result = await endpoint(req)
                self.assertEqual(result["status"], "failure")
                self.assertEqual(result["error"]["kind"], "invalid_args")
                self.assertEqual(result["error"]["delivery"], "not_sent")
                method.assert_not_awaited()

    async def test_controlled_error_keeps_failure_envelope(self):
        self.ctrl.release_hold.side_effect = PhysicalError(
            ErrorKind.INVALID_STATE, "unknown hold",
        )
        result = await routes.release_hold(SimpleNamespace(hold_id="hold_forged"))
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], "invalid_state")


class InputHoldRequestTests(unittest.TestCase):
    def test_ttl_is_strict_bounded_integer(self):
        for value in (True, False, 0, 120_001, 1.5, "100"):
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    routes.HoldKeyRequest(key="alt", ttl_ms=value)
        self.assertEqual(routes.HoldKeyRequest(key="alt", ttl_ms=1).ttl_ms, 1)
        self.assertEqual(routes.HoldKeyRequest(key="alt", ttl_ms=120_000).ttl_ms, 120_000)

    def test_hold_identity_is_bounded_nonempty(self):
        with self.assertRaises(ValidationError):
            routes.ReleaseHoldRequest(hold_id="")
        with self.assertRaises(ValidationError):
            routes.ReleaseHoldRequest(hold_id="x" * 129)

    def test_release_all_reason_accepts_64_and_rejects_65_characters(self):
        self.assertEqual(routes.ReleaseAllHoldsRequest(reason="x" * 64).reason, "x" * 64)
        with self.assertRaises(ValidationError):
            routes.ReleaseAllHoldsRequest(reason="x" * 65)


class InputHoldCapabilityTests(unittest.TestCase):
    def test_every_hold_endpoint_requires_dedicated_capability(self):
        expected = {
            "/v1/hold_key": "input_hold",
            "/v1/hold_mouse": "input_hold",
            "/v1/release_hold": "input_hold",
            "/v1/release_all_holds": "input_hold",
            "/v1/input_holds": "input_hold",
            "/v1/input_hold_audit": "input_hold",
        }
        self.assertIn("input_hold", auth.ALL_CAPS)
        for path, capability in expected.items():
            with self.subTest(path=path):
                self.assertEqual(auth.ENDPOINT_CAPABILITY[path], capability)
                self.assertEqual(server._match_capability(path, "GET"), capability)
                self.assertEqual(server._match_capability(path, "POST"), capability)

    def test_health_declares_hold_contract(self):
        screen = SimpleNamespace(get_screen_size=AsyncMock(return_value={"width": 1, "height": 1}))
        window = SimpleNamespace(method=lambda: "fake")
        saved = dict(routes._controllers)
        routes._controllers.update(
            input=SimpleNamespace(), screen=screen, window=window, config=AppConfig(),
        )
        try:
            result = asyncio.run(routes.health())
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertEqual(result["data"]["version"], "0.10.0")
        self.assertTrue(result["data"]["execution_features"]["input_holds"])
        self.assertIn("input_hold", result["data"]["capabilities"])


class InputHoldShutdownTests(unittest.IsolatedAsyncioTestCase):
    async def test_lifespan_releases_holds_before_executor_shutdown(self):
        events = []
        input_ctrl = SimpleNamespace(
            release_all_holds=AsyncMock(side_effect=lambda reason: events.append(("release", reason))),
        )
        android = SimpleNamespace(
            close=lambda: events.append(("android",)), grab_frame=lambda *_a, **_kw: None,
        )
        uvc = SimpleNamespace(close=AsyncMock())
        hid = SimpleNamespace(close=AsyncMock())
        screen = SimpleNamespace(
            close=AsyncMock(side_effect=lambda: events.append(("screen",))),
        )
        funnel = SimpleNamespace()
        window = SimpleNamespace()
        config = replace(AppConfig(), server=replace(AppConfig().server, transport="tcp"))
        with tempfile.TemporaryDirectory() as tmp, patch.multiple(
            server,
            ensure_key=lambda _path: b"k" * 32,
            InputController=lambda _actions: input_ctrl,
            AndroidController=lambda _config: android,
            ScreenCapture=lambda *_a, **_kw: screen,
            UIFunnel=lambda _config: funnel,
            WindowManager=lambda _config, **_kwargs: window,
            UvcController=lambda _config: uvc,
            HidController=lambda _config: hid,
        ), patch.object(
            server.executors_module, "startup", side_effect=lambda _config: {},
        ), patch.object(
            server.executors_module, "shutdown_all",
            side_effect=lambda *_a, **_kw: events.append(("executors",)),
        ), patch.object(
            server.rawinput_module, "shutdown",
            side_effect=lambda: events.append(("rawinput",)),
        ), patch.object(server.shm_module, "cleanup_all"):
            app = server.create_app(config)
            async with app.router.lifespan_context(app):
                pass
        input_ctrl.release_all_holds.assert_awaited_once_with("shutdown")
        self.assertLess(events.index(("release", "shutdown")), events.index(("executors",)))
        self.assertLess(events.index(("rawinput",)), events.index(("executors",)))
        self.assertLess(events.index(("screen",)), events.index(("executors",)))
        screen.close.assert_awaited_once_with()
