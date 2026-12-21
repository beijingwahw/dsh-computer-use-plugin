import asyncio
import base64
import hashlib
import io
import json
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import ANY, AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from PIL import Image

from dsh_physical import routes
from dsh_physical.ui_tree import L2OCRBackend, UIElement


def image_bytes(size=(100, 80), color=(18, 52, 86), fmt="PNG"):
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, format=fmt)
    return out.getvalue()


def element(name="supplied-image"):
    return UIElement(source="L2-ocr", role="text", name=name,
                     rect={"x": 0.1, "y": 0.25, "width": 0.4, "height": 0.5}, score=0.75)


def payload(data):
    return {"image_base64": base64.b64encode(data).decode("ascii")}


class ImageOcrRouteTests(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(routes.router)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.l2 = SimpleNamespace(extract=AsyncMock(return_value=([element()], None)))
        self.funnel = SimpleNamespace(l2=self.l2, extract=AsyncMock(side_effect=AssertionError("no funnel")))
        self.screen = Mock(side_effect=AssertionError("no live screen"))
        controllers = patch.dict(routes._controllers, {"funnel": self.funnel, "screen": self.screen}, clear=True)
        controllers.start()
        self.addCleanup(controllers.stop)

    def post(self, data):
        response = self.client.post("/v1/ocr_image", json=payload(data))
        self.assertEqual(response.status_code, 200)
        return response.json()

    def test_png_jpeg_use_exact_bytes_without_capture_or_l1(self):
        for fmt in ("PNG", "JPEG"):
            with self.subTest(format=fmt):
                self.l2.extract.reset_mock()
                data = image_bytes(fmt=fmt)
                result = self.post(data)
                self.assertEqual(result["status"], "success")
                self.assertEqual(result["data"], {
                    "image_sha256": hashlib.sha256(data).hexdigest(),
                    "width": 100, "height": 80, "elements": [element().to_dict()],
                })
                self.l2.extract.assert_awaited_once_with(
                    data, timeout_s=ANY, on_abandon=ANY, on_settled=ANY,
                )
        self.funnel.extract.assert_not_called()
        self.assertEqual(self.screen.mock_calls, [])

    def test_empty_ocr_is_success_not_unavailability(self):
        self.l2.extract.return_value = ([], None)
        result = self.post(image_bytes())
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["data"]["elements"], [])

    def test_l2_fault_is_failure_not_empty_success(self):
        self.l2.extract.return_value = ([], "L2 backend disabled")
        result = self.post(image_bytes())
        self.assertEqual(result["status"], "failure")
        self.assertEqual(result["error"]["kind"], "ocr_unavailable")
        self.assertNotIn("data", result)

    def test_bad_json_base64_and_shapes_do_not_echo_request_or_call_ocr(self):
        for body in (b'{"image_base64":"private-invalid-%%%"}', b'{bad-private-json',
                     b'{"image_base64":17}', b'{}', b'[]', b'{"image_base64":""}',
                     b'{"image_base64":"YQ==","unexpected":"private-value"}'):
            with self.subTest(case=body[:12]):
                response = self.client.post("/v1/ocr_image", content=body,
                                            headers={"Content-Type": "application/json"})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["error"]["kind"], "invalid_args")
                self.assertNotIn("private-", response.text)
        self.l2.extract.assert_not_called()

    def test_corrupt_unsupported_and_animated_images_do_not_reach_ocr(self):
        animation = io.BytesIO()
        Image.new("RGB", (8, 8), "red").save(animation, format="PNG", save_all=True,
            append_images=[Image.new("RGB", (8, 8), "blue")], duration=10, loop=0)
        cases = [b'not-a-picture', image_bytes()[:48], image_bytes(fmt="GIF"), animation.getvalue()]
        for data in cases:
            with self.subTest(size=len(data)):
                self.assertEqual(self.post(data)["error"]["kind"], "invalid_args")
        self.l2.extract.assert_not_called()

    def test_byte_pixel_and_resized_dimension_budgets(self):
        data = image_bytes()
        with patch.object(routes, "_OCR_MAX_BYTES", 8, create=True):
            self.assertEqual(self.post(data)["error"]["kind"], "invalid_args")
        with patch.object(routes, "_OCR_MAX_PIXELS", 31_999, create=True):
            self.assertEqual(self.post(data)["error"]["kind"], "invalid_args")
        self.assertEqual(self.post(image_bytes((8193, 1)))["error"]["kind"], "invalid_args")
        self.assertEqual(self.post(image_bytes((4097, 10)))["error"]["kind"], "invalid_args")
        self.l2.extract.assert_not_called()
        with patch.object(routes, "_OCR_MAX_PIXELS", 32_000, create=True):
            self.assertEqual(self.post(data)["status"], "success")

    def test_chunked_body_budget_does_not_depend_on_content_length(self):
        with patch.object(routes, "_OCR_MAX_BODY_BYTES", 100, create=True):
            response = self.client.post("/v1/ocr_image", content=iter([b' ' * 60, b' ' * 60]),
                                        headers={"Content-Type": "application/json"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["error"]["kind"], "invalid_args")
        self.l2.extract.assert_not_called()

    def test_palette_and_transparent_png_are_converted_to_rgb_pixels(self):
        for mode, color, expected in (("P", 1, [18, 52, 86]), ("RGBA", (18, 52, 86, 0), [255, 255, 255])):
            with self.subTest(mode=mode):
                image = Image.new(mode, (100, 80), color)
                if mode == "P":
                    image.putpalette([0, 0, 0, 18, 52, 86] + [0] * 762)
                output = io.BytesIO()
                image.save(output, format="PNG")
                l2 = L2OCRBackend("rapidocr", ["en"])
                pixels = []
                l2._engine = lambda array: (pixels.append(array[0, 0].tolist()), None)
                self.funnel.l2 = l2
                self.assertEqual(self.post(output.getvalue())["status"], "success")
                self.assertEqual(pixels, [expected])

    def test_invalid_engine_scores_are_not_promoted_to_measured_confidence(self):
        l2 = L2OCRBackend("rapidocr", ["en"])
        box = [[20, 40], [100, 40], [100, 120], [20, 120]]
        scores = ["0.75", "nan", "inf", "-inf", "1.1", None, "invalid"]
        l2._engine = lambda array: ([(box, str(index), score) for index, score in enumerate(scores)], None)
        self.funnel.l2 = l2
        result = self.post(image_bytes())
        measured = [(el["name"], el["score"]) for el in result["data"]["elements"] if "score" in el]
        self.assertEqual(measured, [("0", 0.75)])

    def test_real_decoder_and_l2_coordinate_mapping_with_fake_engine(self):
        l2 = L2OCRBackend("rapidocr", ["en"])
        calls = []

        def engine(array):
            calls.append((array.shape, array[0, 0].tolist(), threading.get_ident()))
            return [([[20, 40], [100, 40], [100, 120], [20, 120]], "pixel-source", "0.75")], None

        l2._engine = engine
        self.funnel.l2 = l2
        result = self.post(image_bytes())
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["data"]["elements"], [element("pixel-source").to_dict()])
        self.assertEqual(calls[0][:2], ((160, 200, 3), [18, 52, 86]))
        self.assertNotEqual(calls[0][2], threading.get_ident())


class ConcurrentImageOcrTests(unittest.IsolatedAsyncioTestCase):
    async def test_stream_stops_at_budget_without_reading_remaining_chunks(self):
        chunks = iter([b' ' * 60, b' ' * 60, b'private-unread-body'])
        reads = []

        async def receive():
            chunk = next(chunks)
            reads.append(len(chunk))
            return {"type": "http.request", "body": chunk, "more_body": True}

        req = Request({"type": "http", "method": "POST", "path": "/v1/ocr_image", "headers": []}, receive)
        with patch.object(routes, "_OCR_MAX_BODY_BYTES", 100), patch.object(routes, "_decode_ocr_image") as decode:
            response = await routes.ocr_image(req)
        self.assertEqual(response["error"]["kind"], "invalid_args")
        self.assertEqual(reads, [60, 60])
        decode.assert_not_called()
        self.assertNotIn("private", json.dumps(response))

    async def test_request_validation_and_image_decode_run_off_event_loop(self):
        loop_thread = threading.get_ident()
        threads = []
        decode = routes._decode_ocr_image

        def observed_decode(body):
            threads.append(threading.get_ident())
            return decode(body)

        app = FastAPI()
        app.include_router(routes.router)
        l2 = SimpleNamespace(extract=AsyncMock(return_value=([], None)))
        with patch.object(routes, "_decode_ocr_image", side_effect=observed_decode), \
                patch.dict(routes._controllers, {"funnel": SimpleNamespace(l2=l2)}, clear=True):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.post("/v1/ocr_image", json=payload(image_bytes()))
        self.assertEqual(response.json()["status"], "success")
        self.assertEqual(len(threads), 1)
        self.assertNotEqual(threads[0], loop_thread)

    async def test_entire_l2_preprocessing_runs_off_event_loop(self):
        data = image_bytes()
        loop_thread = threading.get_ident()
        threads = []
        open_image = Image.open

        def observed_open(*args, **kwargs):
            threads.append(threading.get_ident())
            return open_image(*args, **kwargs)

        l2 = L2OCRBackend("rapidocr", ["en"])
        l2._engine = lambda array: (None, None)
        with patch.object(Image, "open", side_effect=observed_open):
            self.assertEqual(await l2.extract(data), ([], None))
        self.assertTrue(threads)
        self.assertNotIn(loop_thread, threads)

    async def test_upload_deadline_returns_timeout_and_releases_admission(self):
        async def receive():
            await asyncio.Event().wait()

        req = Request({"type": "http", "method": "POST", "path": "/v1/ocr_image", "headers": []}, receive)
        with patch.object(routes, "_OCR_BODY_TIMEOUT_S", 0.01, create=True):
            response = await asyncio.wait_for(routes.ocr_image(req), 1)
        self.assertEqual(response["error"]["kind"], "action_timeout")

    async def test_inference_timeout_keeps_admission_until_native_work_settles(self):
        data = json.dumps(payload(image_bytes())).encode()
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

        def request():
            receive = AsyncMock(return_value={"type": "http.request", "body": data, "more_body": False})
            return Request({"type": "http", "method": "POST", "path": "/v1/ocr_image", "headers": []}, receive)

        l2 = L2OCRBackend("rapidocr", ["en"], timeout_s=0.03)
        l2._engine = blocked_engine
        # Keep the request budget wide enough for the second image decode on
        # hosted runners. The blocked native inference still exercises the
        # timeout path because the engine owns the 2s barrier below.
        config = SimpleNamespace(funnel=SimpleNamespace(ocr_timeout_s=0.5))
        admission = threading.BoundedSemaphore(1)
        with patch.object(routes, "_ocr_admission", admission), \
                patch.dict(routes._controllers, {"funnel": SimpleNamespace(l2=l2), "config": config}, clear=True):
            try:
                response = await asyncio.wait_for(routes.ocr_image(request()), 1)
                self.assertEqual(response["error"]["kind"], "action_timeout")
                self.assertTrue(entered.is_set())
                self.assertEqual(calls, [1])
                rejected = await asyncio.wait_for(routes.ocr_image(request()), 0.2)
                self.assertEqual(rejected["error"]["kind"], "busy")
            finally:
                release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 1))
            acquired = await asyncio.to_thread(admission.acquire, True, 1)
            self.assertTrue(acquired)
            admission.release()
            self.assertEqual((await asyncio.wait_for(routes.ocr_image(request()), 1))["status"], "success")
            self.assertEqual(calls, [1, 1])

    async def test_inflight_admission_rejects_before_read_and_survives_cancellation(self):
        data = json.dumps(payload(image_bytes())).encode()
        started = asyncio.Event()
        release = asyncio.Event()
        calls = []

        async def extract(image, **_kwargs):
            calls.append(image)
            if len(calls) == 2:
                started.set()
            await release.wait()
            return [], None

        def request():
            receive = AsyncMock(return_value={"type": "http.request", "body": data, "more_body": False})
            return Request({"type": "http", "method": "POST", "path": "/v1/ocr_image", "headers": []}, receive), receive

        first, _ = request()
        second, _ = request()
        excess, receive_excess = request()
        funnel = SimpleNamespace(l2=SimpleNamespace(extract=extract))
        with patch.dict(routes._controllers, {"funnel": funnel}, clear=True):
            a = asyncio.create_task(routes.ocr_image(first))
            b = asyncio.create_task(routes.ocr_image(second))
            try:
                await asyncio.wait_for(started.wait(), 1)
                rejected = await asyncio.wait_for(routes.ocr_image(excess), 0.2)
                self.assertEqual(rejected["error"]["kind"], "busy")
                a.cancel()
                a.cancel()
                rejected = await asyncio.wait_for(routes.ocr_image(excess), 0.2)
                self.assertEqual(rejected["error"]["kind"], "busy")
                receive_excess.assert_not_called()
            finally:
                release.set()
                results = await asyncio.gather(a, b, return_exceptions=True)
            self.assertIsInstance(results[0], asyncio.CancelledError)
            self.assertEqual(results[1]["status"], "success")
            self.assertEqual((await routes.ocr_image(excess))["status"], "success")

    async def test_distinct_images_keep_identity_during_overlapping_ocr(self):
        app = FastAPI()
        app.include_router(routes.router)
        a = image_bytes()
        b = image_bytes((200, 160), (86, 52, 18))
        pending_a = asyncio.Event()
        saw_a = asyncio.Event()

        async def extract(data, **_kwargs):
            if data == a:
                saw_a.set()
                await pending_a.wait()
                return [element("A")], None
            await saw_a.wait()
            pending_a.set()
            return [element("B")], None

        funnel = SimpleNamespace(l2=SimpleNamespace(extract=extract))
        with patch.dict(routes._controllers, {"funnel": funnel}, clear=True):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                ra, rb = await asyncio.wait_for(asyncio.gather(
                    client.post("/v1/ocr_image", json=payload(a)),
                    client.post("/v1/ocr_image", json=payload(b)),
                ), timeout=3)
        for response, data, name, width in ((ra, a, "A", 100), (rb, b, "B", 200)):
            self.assertEqual(response.status_code, 200)
            body = response.json()["data"]
            self.assertEqual(body["image_sha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(body["width"], width)
            self.assertEqual(body["elements"][0]["name"], name)


if __name__ == "__main__":
    unittest.main()
