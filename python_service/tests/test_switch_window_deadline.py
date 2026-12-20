import asyncio
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import input as input_mod, routes  # noqa: E402
from dsh_physical.config import ActionConfig  # noqa: E402
from dsh_physical.errors import ErrorKind  # noqa: E402


class SwitchWindowDeadlineTests(unittest.IsolatedAsyncioTestCase):
    async def _start(self, *, timeout_ms=20, blocking=True):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()
        drained = asyncio.Event()
        disconnect = asyncio.Event()
        calls = []
        state = SimpleNamespace(status=None, body=b"")
        lock = asyncio.Lock()

        async def switch_by_title(keyword):
            calls.append(keyword)
            async with lock:
                entered.set()
                if not blocking:
                    return {"method": "native", "matched": "Target", "keyword": keyword}
                try:
                    await release.wait()
                except asyncio.CancelledError:
                    cancelled.set()
                    await release.wait()
                    drained.set()
                    return {"method": "native", "matched": "Target", "keyword": keyword}

        window = SimpleNamespace(switch_by_title=switch_by_title)
        config = SimpleNamespace(actions=ActionConfig(
            pause_after_action_ms=0,
            step_timeout_ms=timeout_ms,
        ))
        app = FastAPI()
        app.include_router(routes.router)
        payload = json.dumps({"keyword": "Target"}).encode()
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "POST", "scheme": "http", "path": "/v1/switch_window",
            "raw_path": b"/v1/switch_window", "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "client": ("127.0.0.1", 1234), "server": ("test", 80), "root_path": "",
        }
        sent_request = False

        async def receive():
            nonlocal sent_request
            if not sent_request:
                sent_request = True
                return {"type": "http.request", "body": payload, "more_body": False}
            await disconnect.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                state.status = message["status"]
            elif message["type"] == "http.response.body":
                state.body += message.get("body", b"")

        routes._controllers.clear()
        routes._controllers.update({"config": config, "window": window})
        with patch.object(input_mod, "_io_lock", lock):
            operation = asyncio.create_task(app(scope, receive, send))
            await asyncio.wait_for(entered.wait(), 0.2)
        return operation, disconnect, release, drained, cancelled, calls, state, lock

    async def test_timeout_returns_before_native_switch_drain_and_keeps_lock(self):
        operation, _disconnect, release, drained, cancelled, calls, state, lock = await self._start()
        try:
            done, _pending = await asyncio.wait({operation}, timeout=0.2)
            self.assertIn(operation, done, "switch deadline must not wait for native drain")
            response = json.loads(state.body)
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
            self.assertTrue(cancelled.is_set())
            self.assertEqual(calls, ["Target"])
            self.assertTrue(lock.locked())
        finally:
            release.set()
            await asyncio.gather(operation, return_exceptions=True)
        await asyncio.wait_for(drained.wait(), 0.2)
        self.assertFalse(lock.locked())
        self.assertEqual(calls, ["Target"], "late native completion must not replay window switching")

    async def test_disconnect_returns_before_native_switch_drain(self):
        operation, disconnect, release, drained, cancelled, calls, state, lock = await self._start(
            timeout_ms=1_000,
        )
        try:
            disconnect.set()
            done, _pending = await asyncio.wait({operation}, timeout=0.2)
            self.assertIn(operation, done, "switch disconnect must not wait for native drain")
            response = json.loads(state.body)
            self.assertEqual(response["status"], "failure")
            self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
            self.assertTrue(cancelled.is_set())
            self.assertEqual(calls, ["Target"])
            self.assertTrue(lock.locked())
        finally:
            release.set()
            await asyncio.gather(operation, return_exceptions=True)
        await asyncio.wait_for(drained.wait(), 0.2)
        self.assertFalse(lock.locked())
        self.assertEqual(calls, ["Target"])

    async def test_normal_switch_response_is_unchanged(self):
        operation, _disconnect, _release, _drained, cancelled, calls, state, lock = await self._start(
            timeout_ms=1_000, blocking=False,
        )
        await asyncio.wait_for(operation, 0.5)
        response = json.loads(state.body)
        self.assertEqual(response["status"], "success")
        self.assertEqual(response["data"], {
            "method": "native", "matched": "Target", "keyword": "Target",
        })
        self.assertFalse(cancelled.is_set())
        self.assertEqual(calls, ["Target"])
        self.assertFalse(lock.locked())
