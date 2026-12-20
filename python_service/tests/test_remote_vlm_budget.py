import asyncio
import os
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical import routes  # noqa: E402
from dsh_physical.config import FunnelConfig  # noqa: E402
from dsh_physical.ui_tree import L3VLMBackend  # noqa: E402


class _Response:
    def __init__(self, content):
        self._content = content

    def raise_for_status(self):
        return None

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


class RemoteVlmBudgetTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def _backend(*, backend="remote-openai", attempts=3, timeout_s=0.05):
        return L3VLMBackend(FunnelConfig(
            l3_backend=backend,
            l3_model="test-vlm",
            l3_remote_endpoint="https://vlm.invalid/v1/chat/completions",
            l3_remote_api_key_env="DSH_VLM_API_KEY",
            l3_max_attempts=attempts,
            remote_vlm_timeout_s=timeout_s,
        ))

    @staticmethod
    def _client_patch(handler, calls):
        class Client:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def post(self, url, **kwargs):
                timeout = kwargs.get("timeout")
                calls.append({"url": url, "timeout": timeout})
                return await handler(timeout)

        return patch("httpx.AsyncClient", Client)

    async def test_openai_total_timeout_is_fixed_and_never_retried(self):
        calls = []

        async def blocked(_timeout):
            await asyncio.sleep(1)
            return _Response("late")

        backend = self._backend(attempts=3, timeout_s=0.03)
        with patch.dict(os.environ, {"DSH_VLM_API_KEY": "test-key"}), \
                self._client_patch(blocked, calls):
            started = time.monotonic()
            elements, fault = await backend.arbitrate(b"image", [], [])
            elapsed = time.monotonic() - started
        self.assertEqual(elements, [])
        self.assertEqual(fault, "remote VLM timed out")
        self.assertEqual(len(calls), 1)
        self.assertLess(elapsed, 0.25)

    async def test_openai_retry_uses_remaining_total_budget(self):
        calls = []

        async def flaky(timeout):
            if len(calls) == 1:
                await asyncio.sleep(0.02)
                raise RuntimeError("transient")
            await asyncio.sleep(1)
            return _Response("late")

        backend = self._backend(attempts=3, timeout_s=0.06)
        with patch.dict(os.environ, {"DSH_VLM_API_KEY": "test-key"}), \
                self._client_patch(flaky, calls):
            elements, fault = await backend.arbitrate(b"image", [], [])
        self.assertEqual(elements, [])
        self.assertEqual(fault, "remote VLM timed out")
        self.assertEqual(len(calls), 2)
        self.assertGreater(calls[0]["timeout"], 0)
        self.assertGreater(calls[1]["timeout"], 0)
        self.assertLess(calls[1]["timeout"], calls[0]["timeout"])

    async def test_openai_non_timeout_retry_success_is_preserved(self):
        calls = []
        content = '[{"name":"OK","role":"button","x":0.1,"y":0.1,"w":0.2,"h":0.1}]'

        async def flaky(_timeout):
            if len(calls) == 1:
                raise RuntimeError("transient")
            return _Response(content)

        backend = self._backend(attempts=2, timeout_s=0.2)
        with patch.dict(os.environ, {"DSH_VLM_API_KEY": "test-key"}), \
                self._client_patch(flaky, calls):
            elements, fault = await backend.arbitrate(b"image", [], [])
        self.assertIsNone(fault)
        self.assertEqual([element.name for element in elements], ["OK"])
        self.assertEqual(len(calls), 2)

    async def test_doubao_timeout_is_fixed_and_not_retried(self):
        calls = []

        async def blocked(_timeout):
            await asyncio.sleep(1)
            return _Response("late")

        backend = self._backend(backend="remote-doubao", timeout_s=0.03)
        with patch.dict(os.environ, {"DSH_VLM_API_KEY": "test-key"}), \
                self._client_patch(blocked, calls):
            elements, fault = await backend.arbitrate(b"image", [], [])
        self.assertEqual(elements, [])
        self.assertEqual(fault, "remote VLM timed out")
        self.assertEqual(len(calls), 1)

    async def test_remote_cancellation_propagates_without_replay(self):
        calls = []
        entered = asyncio.Event()

        async def blocked(_timeout):
            calls.append(1)
            entered.set()
            await asyncio.Event().wait()
            return _Response("late")

        backend = self._backend(attempts=3, timeout_s=1)
        with patch.dict(os.environ, {"DSH_VLM_API_KEY": "test-key"}), \
                self._client_patch(blocked, calls):
            task = asyncio.create_task(backend.arbitrate(b"image", [], []))
            await asyncio.wait_for(entered.wait(), 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual(len([call for call in calls if isinstance(call, dict)]), 1)
        self.assertEqual(calls[-1], 1)


class UiTreeTotalBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_route_total_budget_returns_action_timeout(self):
        entered = threading.Event()

        async def blocked_extract(**_kwargs):
            entered.set()
            await asyncio.sleep(1)
            return types.SimpleNamespace(to_dict=lambda: {"elements": []})

        screen = types.SimpleNamespace(get_screen_size=lambda: _async_value({"width": 1920, "height": 1080}))
        saved = dict(routes._controllers)
        routes._controllers.clear()
        routes._controllers.update({
            "funnel": types.SimpleNamespace(extract=blocked_extract),
            "screen": screen,
        })
        try:
            started = time.monotonic()
            response = await routes.get_ui_tree(routes.UiTreeRequest(source="tree", timeout_ms=30))
            elapsed = time.monotonic() - started
        finally:
            routes._controllers.clear()
            routes._controllers.update(saved)
        self.assertTrue(entered.is_set())
        self.assertEqual(response["status"], "failure")
        self.assertEqual(response["error"]["kind"], "action_timeout")
        self.assertLess(elapsed, 0.25)

    async def test_route_default_total_budget_is_fifteen_seconds(self):
        self.assertEqual(routes.UiTreeRequest(source="tree").timeout_ms, 15_000)

    async def test_route_rejects_invalid_total_budgets(self):
        from pydantic import ValidationError

        for value in (0, -1, 1.5, "100", True):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                routes.UiTreeRequest(source="tree", timeout_ms=value)


async def _async_value(value):
    return value


if __name__ == "__main__":
    unittest.main()
