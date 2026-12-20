import asyncio
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes  # noqa: E402
from dsh_physical.config import ActionConfig  # noqa: E402
from dsh_physical.errors import ErrorKind  # noqa: E402


_CASES = (
    ("click", {"x": 0.2, "y": 0.3}, "click"),
    ("move", {"x": 0.2, "y": 0.3}, "move"),
    ("drag", {"start": {"x": 0.2, "y": 0.3}, "end": {"x": 0.8, "y": 0.9}}, "drag"),
    ("scroll", {"direction": "down", "amount": 3}, "scroll"),
    ("hotkey", {"keys": ["ctrl", "a"]}, "press_hotkey"),
    ("type_text", {"text": "hello"}, "type_text"),
)


class HidRouteDeadlineTests(unittest.IsolatedAsyncioTestCase):
    def _app(self, ctrl, timeout_ms):
        app = FastAPI()
        app.include_router(routes.router)
        config = SimpleNamespace(actions=ActionConfig(
            pause_after_action_ms=0,
            step_timeout_ms=timeout_ms,
        ))
        return app, config

    @staticmethod
    def _scope(route, payload):
        path = f"/v1/hid/{route}"
        return {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "POST", "scheme": "http", "path": path,
            "raw_path": path.encode(), "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "client": ("127.0.0.1", 1234), "server": ("test", 80), "root_path": "",
        }, payload

    async def _start(self, route, payload, method, *, timeout_ms=20, blocking=True):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()
        drained = asyncio.Event()
        disconnect = asyncio.Event()
        calls = []
        state = SimpleNamespace(status=None, body=b"")

        async def native(*_args, **_kwargs):
            calls.append(1)
            entered.set()
            if not blocking:
                return {"frames_sent": 1}
            try:
                await release.wait()
            except asyncio.CancelledError:
                cancelled.set()
                await release.wait()
                drained.set()
                return {"frames_sent": 1}

        ctrl = SimpleNamespace(**{method: native})
        app, config = self._app(ctrl, timeout_ms)
        scope, body = self._scope(route, json.dumps(payload).encode())
        sent_request = False

        async def receive():
            nonlocal sent_request
            if not sent_request:
                sent_request = True
                return {"type": "http.request", "body": body, "more_body": False}
            await disconnect.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                state.status = message["status"]
            elif message["type"] == "http.response.body":
                state.body += message.get("body", b"")

        routes._controllers.clear()
        routes._controllers.update({"config": config, "hid": ctrl})
        operation = asyncio.create_task(app(scope, receive, send))
        await asyncio.wait_for(entered.wait(), 0.2)
        return operation, disconnect, release, drained, cancelled, calls, state

    async def test_all_hid_routes_timeout_before_native_drain(self):
        for route, payload, method in _CASES:
            with self.subTest(route=route):
                operation, _disconnect, release, drained, cancelled, calls, state = await self._start(
                    route, payload, method,
                )
                try:
                    done, _pending = await asyncio.wait({operation}, timeout=0.2)
                    self.assertIn(operation, done, "HID route deadline must not wait for native drain")
                    response = json.loads(state.body)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
                    self.assertTrue(cancelled.is_set())
                    self.assertEqual(calls, [1])
                finally:
                    release.set()
                    await asyncio.gather(operation, return_exceptions=True)
                await asyncio.wait_for(drained.wait(), 0.2)
                self.assertEqual(calls, [1], "late native completion must not replay the HID action")

    async def test_all_hid_routes_disconnect_before_native_drain(self):
        for route, payload, method in _CASES:
            with self.subTest(route=route):
                operation, disconnect, release, drained, cancelled, calls, state = await self._start(
                    route, payload, method, timeout_ms=1_000,
                )
                try:
                    disconnect.set()
                    done, _pending = await asyncio.wait({operation}, timeout=0.2)
                    self.assertIn(operation, done, "HID route disconnect must not wait for native drain")
                    response = json.loads(state.body)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
                    self.assertTrue(cancelled.is_set())
                    self.assertEqual(calls, [1])
                finally:
                    release.set()
                    await asyncio.gather(operation, return_exceptions=True)
                await asyncio.wait_for(drained.wait(), 0.2)
                self.assertEqual(calls, [1])

    async def test_all_hid_routes_normal_response_is_unchanged(self):
        for route, payload, method in _CASES:
            with self.subTest(route=route):
                operation, _disconnect, _release, _drained, cancelled, calls, state = await self._start(
                    route, payload, method, timeout_ms=1_000, blocking=False,
                )
                await asyncio.wait_for(operation, 0.5)
                response = json.loads(state.body)
                self.assertEqual(response["status"], "success")
                self.assertEqual(response["data"], {"frames_sent": 1})
                self.assertFalse(cancelled.is_set())
                self.assertEqual(calls, [1])
