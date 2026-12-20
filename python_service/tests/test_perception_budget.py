import asyncio
import io
import os
import sys
import threading
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from PIL import Image

_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

from dsh_physical.config import FunnelConfig, load_config_from_env  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.ui_tree import L3VLMBackend, L2OCRBackend  # noqa: E402


class PerceptionBudgetConfigTests(unittest.TestCase):
    def _load(self, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("DSH_PHYSICAL_")}
        clean.update(env)
        with patch.dict(os.environ, clean, clear=True):
            return load_config_from_env().funnel

    def test_defaults_and_env_budgets(self):
        defaults = self._load()
        self.assertEqual(defaults.ocr_timeout_s, 10.0)
        self.assertEqual(defaults.local_vlm_timeout_s, 60.0)
        self.assertEqual(defaults.alignment_timeout_s, 2.0)
        self.assertEqual(defaults.remote_vlm_timeout_s, 12.0)
        configured = self._load(
            DSH_PHYSICAL_OCR_TIMEOUT_S="0.25",
            DSH_PHYSICAL_LOCAL_VLM_TIMEOUT_S="1.5",
            DSH_PHYSICAL_ALIGNMENT_TIMEOUT_S="0.75",
            DSH_PHYSICAL_REMOTE_VLM_TIMEOUT_S="2.5",
        )
        self.assertEqual(configured.ocr_timeout_s, 0.25)
        self.assertEqual(configured.local_vlm_timeout_s, 1.5)
        self.assertEqual(configured.alignment_timeout_s, 0.75)
        self.assertEqual(configured.remote_vlm_timeout_s, 2.5)

    def test_invalid_budgets_are_rejected_not_clamped(self):
        for name in (
            "DSH_PHYSICAL_OCR_TIMEOUT_S",
            "DSH_PHYSICAL_LOCAL_VLM_TIMEOUT_S",
            "DSH_PHYSICAL_ALIGNMENT_TIMEOUT_S",
            "DSH_PHYSICAL_REMOTE_VLM_TIMEOUT_S",
        ):
            for value in ("0", "-1", "nan", "inf", "not-a-number"):
                with self.subTest(name=name, value=value), self.assertRaises(ValueError):
                    self._load(**{name: value})


class OcrBudgetTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # These tests inject stalls at a specific stage with a 30 ms budget.
        # A cold NumPy import inside prepare_image can consume it before the
        # injected stage starts. Leave the actual decode and engine calls timed.
        __import__("numpy")

    @staticmethod
    def _image_bytes():
        output = io.BytesIO()
        Image.new("RGB", (100, 80), (18, 52, 86)).save(output, format="PNG")
        return output.getvalue()

    async def test_engine_timeout_is_fixed_fault_and_never_replays(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_engine(_array):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return None, None
            finally:
                finished.set()

        backend = L2OCRBackend("rapidocr", ["en"], timeout_s=0.03)
        backend._engine = blocked_engine
        try:
            elements, fault = await backend.extract(self._image_bytes())
            self.assertEqual(elements, [])
            self.assertEqual(fault, "ocr timed out")
            self.assertEqual(calls, [1])
        finally:
            release.set()
        self.assertTrue(finished.wait(1))

    async def test_engine_initialization_timeout_is_fixed_fault_and_never_replays(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_load(**_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return object()
            finally:
                finished.set()

        rapidocr = types.ModuleType("rapidocr_onnxruntime")
        rapidocr.RapidOCR = blocked_load
        backend = L2OCRBackend("rapidocr", ["en"], timeout_s=0.03)
        with patch.dict(sys.modules, {"rapidocr_onnxruntime": rapidocr}):
            try:
                elements, fault = await backend.extract(self._image_bytes())
                self.assertEqual(elements, [])
                self.assertEqual(fault, "ocr timed out")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(finished.wait(1))

    async def test_preprocessing_timeout_is_fixed_fault_and_never_replays(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        engine_calls = []

        def blocked_open(*_args, **_kwargs):
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                raise OSError("late decode failure")
            finally:
                finished.set()

        backend = L2OCRBackend("rapidocr", ["en"], timeout_s=0.03)
        backend._engine = lambda _array: engine_calls.append(1)
        with patch.object(Image, "open", side_effect=blocked_open):
            try:
                elements, fault = await backend.extract(self._image_bytes())
                self.assertEqual(elements, [])
                self.assertEqual(fault, "ocr timed out")
                self.assertEqual(engine_calls, [])
            finally:
                release.set()
        self.assertTrue(finished.wait(1))

    async def test_busy_backpressure_is_not_downgraded_to_ocr_fault(self):
        backend = L2OCRBackend("rapidocr", ["en"], timeout_s=0.03)
        backend._engine = lambda _array: (None, None)
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch("dsh_physical.ui_tree.run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await backend.extract(self._image_bytes())
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)


class LocalVlmBudgetTests(unittest.IsolatedAsyncioTestCase):
    def _modules(self, *, load, chat):
        llama_module = types.ModuleType("llama_cpp")
        chat_format = types.ModuleType("llama_cpp.llama_chat_format")
        llama_module.Llama = load
        chat_format.Llava15ChatHandler = lambda **_kwargs: object()
        return {"llama_cpp": llama_module, "llama_cpp.llama_chat_format": chat_format}

    async def test_model_load_timeout_is_fixed_fault_and_never_replays(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        def blocked_load(**_kwargs):
            calls.append(1)
            entered.set()
            try:
                if not release.wait(2):
                    raise RuntimeError("test barrier timed out")
                return object()
            finally:
                finished.set()

        backend = L3VLMBackend(FunnelConfig(
            l3_backend="local-llama", l3_model_path="fake-model", local_vlm_timeout_s=0.03,
        ))
        with patch.dict(sys.modules, self._modules(load=blocked_load, chat=None)):
            try:
                elements, fault = await backend.arbitrate(b"fake-image", [], [])
                self.assertEqual(elements, [])
                self.assertEqual(fault, "local VLM timed out")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(finished.wait(1))

    async def test_chat_timeout_is_fixed_fault_and_never_replays(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        calls = []

        class Model:
            def create_chat_completion(self, **_kwargs):
                calls.append(1)
                entered.set()
                try:
                    if not release.wait(2):
                        raise RuntimeError("test barrier timed out")
                    return {"choices": [{"message": {"content": "late"}}]}
                finally:
                    finished.set()

        backend = L3VLMBackend(FunnelConfig(
            l3_backend="local-llama", l3_model_path="fake-model", local_vlm_timeout_s=0.03,
        ))
        with patch.dict(sys.modules, self._modules(load=lambda **_kwargs: Model(), chat=None)):
            try:
                elements, fault = await backend.arbitrate(b"fake-image", [], [])
                self.assertEqual(elements, [])
                self.assertEqual(fault, "local VLM timed out")
                self.assertEqual(calls, [1])
            finally:
                release.set()
        self.assertTrue(finished.wait(1))

    async def test_busy_backpressure_is_not_downgraded_to_vlm_fault(self):
        backend = L3VLMBackend(FunnelConfig(
            l3_backend="local-llama", l3_model_path="fake-model", local_vlm_timeout_s=0.03,
        ))
        error = PhysicalError(ErrorKind.BUSY, "executor pool queue full")
        with patch.dict(sys.modules, self._modules(load=lambda **_kwargs: object(), chat=None)), \
                patch("dsh_physical.ui_tree.run_in_bounded", AsyncMock(side_effect=error)):
            with self.assertRaises(PhysicalError) as caught:
                await backend.arbitrate(b"fake-image", [], [])
        self.assertIs(caught.exception.kind, ErrorKind.BUSY)


if __name__ == "__main__":
    unittest.main()
