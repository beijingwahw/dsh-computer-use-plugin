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


_CASES = (
    ("input_holds", "active_holds", [{
        "hold_id": "hold_key", "kind": "key", "target": "alt",
        "ttl_ms": 30_000, "remaining_ms": 25_000,
    }]),
    ("input_hold_audit", "hold_audit", [{
        "audit_seq": 7, "event": "hold_down", "hold_id": "hold_key",
    }]),
)


class InputHoldObservationDeadlineTests(unittest.IsolatedAsyncioTestCase):
    async def _start(self, route, method, normal_payload, *, timeout_ms=20, blocking=True):
        entered = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()
        drained = asyncio.Event()
        disconnect = asyncio.Event()
        calls = []
        state = SimpleNamespace(status=None, body=b"")
        lock = asyncio.Lock()

        async def native():
            calls.append(1)
            async with lock:
                entered.set()
                if not blocking:
                    return normal_payload
                try:
                    await release.wait()
                except asyncio.CancelledError:
                    cancelled.set()
                    await release.wait()
                    drained.set()
                    return normal_payload

        ctrl = SimpleNamespace(**{method: native})
        config = SimpleNamespace(actions=ActionConfig(
            pause_after_action_ms=0,
            step_timeout_ms=timeout_ms,
        ))
        app = FastAPI()
        app.include_router(routes.router)
        path = f"/v1/{route}"
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "GET", "scheme": "http", "path": path,
            "raw_path": path.encode(), "query_string": b"",
            "headers": [], "client": ("127.0.0.1", 1234),
            "server": ("test", 80), "root_path": "",
        }
        sent_request = False

        async def receive():
            nonlocal sent_request
            if not sent_request:
                sent_request = True
                return {"type": "http.request", "body": b"", "more_body": False}
            await disconnect.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                state.status = message["status"]
            elif message["type"] == "http.response.body":
                state.body += message.get("body", b"")

        routes._controllers.clear()
        routes._controllers.update({"config": config, "input": ctrl})
        with patch.object(input_mod, "_io_lock", lock):
            operation = asyncio.create_task(app(scope, receive, send))
            await asyncio.wait_for(entered.wait(), 0.2)
        return operation, disconnect, release, drained, cancelled, calls, state, lock

    async def test_all_observation_routes_timeout_before_lock_drain(self):
        for route, method, normal_payload in _CASES:
            with self.subTest(route=route):
                operation, _disconnect, release, drained, cancelled, calls, state, lock = await self._start(
                    route, method, normal_payload,
                )
                try:
                    done, _pending = await asyncio.wait({operation}, timeout=0.2)
                    self.assertIn(operation, done, "observation deadline must not wait for lock drain")
                    response = json.loads(state.body)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
                    self.assertTrue(cancelled.is_set())
                    self.assertEqual(calls, [1])
                    self.assertTrue(lock.locked())
                finally:
                    release.set()
                    await asyncio.gather(operation, return_exceptions=True)
                await asyncio.wait_for(drained.wait(), 0.2)
                self.assertFalse(lock.locked())
                self.assertEqual(calls, [1], "late observation completion must not replay")

    async def test_all_observation_routes_disconnect_before_lock_drain(self):
        for route, method, normal_payload in _CASES:
            with self.subTest(route=route):
                operation, disconnect, release, drained, cancelled, calls, state, lock = await self._start(
                    route, method, normal_payload, timeout_ms=1_000,
                )
                try:
                    disconnect.set()
                    done, _pending = await asyncio.wait({operation}, timeout=0.2)
                    self.assertIn(operation, done, "observation disconnect must not wait for lock drain")
                    response = json.loads(state.body)
                    self.assertEqual(response["status"], "failure")
                    self.assertEqual(response["error"]["kind"], ErrorKind.ACTION_TIMEOUT.value)
                    self.assertTrue(cancelled.is_set())
                    self.assertEqual(calls, [1])
                    self.assertTrue(lock.locked())
                finally:
                    release.set()
                    await asyncio.gather(operation, return_exceptions=True)
                await asyncio.wait_for(drained.wait(), 0.2)
                self.assertFalse(lock.locked())
                self.assertEqual(calls, [1])

    async def test_all_observation_routes_normal_response_is_unchanged(self):
        for route, method, normal_payload in _CASES:
            with self.subTest(route=route):
                operation, _disconnect, _release, _drained, cancelled, calls, state, lock = await self._start(
                    route, method, normal_payload, timeout_ms=1_000, blocking=False,
                )
                await asyncio.wait_for(operation, 0.5)
                response = json.loads(state.body)
                self.assertEqual(response["status"], "success")
                self.assertEqual(response["data"], normal_payload)
                self.assertFalse(cancelled.is_set())
                self.assertEqual(calls, [1])
                self.assertFalse(lock.locked())
