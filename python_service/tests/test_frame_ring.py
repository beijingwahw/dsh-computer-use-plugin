"""帧环锁纪律（D-G94 · ΠΑΛΙΓΓΕΝΕΣΙΑ·PG-0 遍历 P1）。

病灶：``wait_stable(keep_frame=True)`` 的入环/清环/序号自增**不持帧锁**，而
``_get_frame``（frame_stats / frame_diff / frame_rowmeans 的公共读）在 SCREEN_POOL
线程持锁 ``reversed`` 迭代同一个 deque —— 迭代中变异 ⇒ ``RuntimeError``，经
``safe_call`` 落成 internal_error。

审判是确定性的（零竞态赌博）：读线程在迭代产出首元素后「泊车」，写协程同时入环。
  · 无锁变异（旧）：写穿透泊车中的迭代 ⇒ 读线程 RuntimeError —— 红；
  · 持锁入环（新）：写阻塞在帧锁上直至读线程放锁 —— 绿。
锁不变量的单源由源级执法钉死：帧环只有一个写口 ``_push_frame``。
"""
import asyncio
import concurrent.futures
import inspect
import io
import math
import sys
import threading
import time
from collections import deque
from pathlib import Path
from unittest import mock

# ΑΩ-R32：discover 以本目录为 top-level，注入 python_service/（dsh_physical 所在目录）
_SVC_ROOT = str(Path(__file__).resolve().parents[1])
if _SVC_ROOT not in sys.path:
    sys.path.insert(0, _SVC_ROOT)

import unittest  # noqa: E402

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from dsh_physical import executors as executors_mod  # noqa: E402
from dsh_physical import screen as screen_mod  # noqa: E402
from dsh_physical.config import ScreenshotConfig  # noqa: E402
from dsh_physical.errors import ErrorKind, PhysicalError  # noqa: E402
from dsh_physical.executors import SCREEN_POOL  # noqa: E402
from dsh_physical.screen import ScreenCapture, compute_dhash  # noqa: E402

_DEADLINE_S = 10.0
_W, _H = 64, 48


def _frame(v: int = 100) -> Image.Image:
    """平图（任意亮度 ⇒ dhash 恒全零 ⇒ 稳定）。"""
    return Image.new("RGB", (_W, _H), (v, v, v))


def _step_frame(split: int) -> Image.Image:
    """明暗竖阶（阶位随 split 移动 ⇒ dhash 逐帧不同）。"""
    arr = np.full((_H, _W, 3), 40, dtype=np.uint8)
    arr[:, split:] = 220
    return Image.fromarray(arr)


def _pattern_frame(width: int, height: int) -> Image.Image:
    yy, xx = np.indices((height, width))
    arr = np.stack(((xx * 37 + yy * 11) % 256, (xx * 5 + yy * 53) % 256, (xx * 17 + yy * 29) % 256), axis=-1)
    return Image.fromarray(arr.astype(np.uint8))


def _node_region_hash(image: Image.Image, spec: dict) -> str:
    """独立复刻 Node regionDhashCore 的像素框；不调用生产坐标助手。"""
    width, height = image.size
    cx = math.floor(spec["x"] * width + 0.5)
    cy = math.floor(spec["y"] * height + 0.5)
    radius = min(1.0, max(0.0, spec["r"]))
    rx = max(8, math.floor(radius * width + 0.5))
    ry = max(8, math.floor(radius * height + 0.5))
    left, top = max(0, cx - rx), max(0, cy - ry)
    crop_w, crop_h = min(width - left, rx * 2), min(height - top, ry * 2)
    return compute_dhash(image.crop((left, top, left + crop_w, top + crop_h)))


class _ParkingDeque(deque):
    """``reversed`` 迭代产出首元素后泊车 —— 复现「SCREEN_POOL 线程迭代进行到一半」。

    ``appended_while_parked``：泊车窗口内有写者 append（= 未持帧锁的变异穿透）。
    """

    def __init__(self, iterable, parked: threading.Event, resume: threading.Event):
        super().__init__(iterable)
        self._parked = parked
        self._resume = resume
        self.appended_while_parked = threading.Event()

    def __reversed__(self):
        it = super().__reversed__()
        for item in it:
            yield item
            self._parked.set()
            if not self._resume.wait(_DEADLINE_S):
                raise AssertionError("泊车的读线程未被放行（测试编排故障）")
            yield from it
            return

    def append(self, item):
        if self._parked.is_set() and not self._resume.is_set():
            self.appended_while_parked.set()
        super().append(item)


class _ProbeLock:
    """帧锁探针：锁被占用时又有进入者 ⇒ ``contended``（写者确实在等读线程放锁）。"""

    def __init__(self):
        self._inner = threading.Lock()
        self.contended = threading.Event()

    def __enter__(self):
        if self._inner.locked():
            self.contended.set()
        self._inner.acquire()
        return self

    def __exit__(self, *exc):
        self._inner.release()
        return False


def _rig():
    """两枚哨兵帧在环 + 泊车 deque + 锁探针；抓帧桩恒定 ⇒ 首轮即稳定。"""
    ctrl = ScreenCapture(ScreenshotConfig())
    arr = np.zeros((_H // 2, _W // 2, 3), dtype=np.uint8)
    ctrl._frame_seq = 2
    parked, resume = threading.Event(), threading.Event()
    ctrl._frames = _ParkingDeque([
        (1, arr, (_W, _H)),
        (2, arr + 7, (_W, _H)),
    ], parked, resume)
    probe = _ProbeLock()
    ctrl._frames_lock = probe
    patcher = mock.patch.object(ctrl, "_capture_image", return_value=_frame())
    return ctrl, ctrl._frames, probe, patcher


class RegionHashParityTests(unittest.TestCase):
    def test_frame_evidence_hash_matches_node_min_radius_rounding_and_edges(self):
        cases = [
            (100, 80, {"x": 0.505, "y": 0.5, "r": 0.015}),
            (100, 80, {"x": 0.025, "y": 0.025, "r": 0.015}),
            (100, 80, {"x": 0.99, "y": 0.02, "r": 0.15}),
            (100, 80, {"x": 1.0, "y": 1.0, "r": 0.15}),
            (64, 48, {"x": 0.5, "y": 0.5, "r": 0.001}),
            (64, 48, {"x": 0.5, "y": 0.5, "r": 1e308}),
        ]
        for width, height, spec in cases:
            with self.subTest(size=(width, height), spec=spec):
                ctrl = ScreenCapture(ScreenshotConfig())
                original = _pattern_frame(width, height)
                buf = io.BytesIO()
                original.save(buf, format="PNG")
                arr = np.asarray(original.resize((width // 2, height // 2)))
                frame_id, _ = ctrl._push_frame(arr, (width, height), buf.getvalue())
                self.assertEqual(
                    ctrl.frame_region_hash(frame_id, spec),
                    _node_region_hash(original, spec),
                )

    def test_capture_and_wait_stable_region_hashes_share_node_scale(self):
        original = _pattern_frame(100, 80)
        first = {"x": 0.505, "y": 0.5, "r": 0.015}
        second = {"x": 0.99, "y": 0.02, "r": 0.15}
        expected_first = _node_region_hash(original, first)
        expected_second = _node_region_hash(original, second)
        ctrl = ScreenCapture(ScreenshotConfig())
        with mock.patch.object(ctrl, "_capture_image", return_value=original):
            _, captured = asyncio.run(ctrl.capture(
                format="jpeg", want_region_hash=first, want_region_hash2=second,
            ))
            stable = asyncio.run(ctrl.wait_stable(
                poll_ms=1, max_wait_ms=1000,
                want_region_hash=first, want_region_hash2=second,
            ))
        self.assertTrue(stable["stable"])
        self.assertEqual(captured["region_dhash"], expected_first)
        self.assertEqual(captured["region_dhash2"], expected_second)
        self.assertEqual(stable["region_dhash"], expected_first)
        self.assertEqual(stable["region_dhash2"], expected_second)


class ScreenWaitPoolDisciplineTests(unittest.TestCase):
    def _assert_screen_pool(self, capture_calls: int, get_pool: mock.Mock) -> None:
        self.assertEqual(get_pool.call_count, capture_calls)
        self.assertTrue(all(call == mock.call(SCREEN_POOL) for call in get_pool.call_args_list))

    def test_wait_stable_polls_and_evidence_use_screen_pool(self):
        ctrl = ScreenCapture(ScreenshotConfig())
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        try:
            with mock.patch.object(executors_mod, "get", return_value=pool) as get_pool, \
                    mock.patch.object(
                        ctrl, "_capture_image",
                        side_effect=[_frame(), _step_frame(8), _step_frame(8)],
                    ) as capture:
                out = asyncio.run(ctrl.wait_stable(poll_ms=1, max_wait_ms=1000))
            self.assertTrue(out["stable"])
            self.assertEqual(out["polls"], 2)
            self._assert_screen_pool(capture.call_count, get_pool)
        finally:
            pool.shutdown()

    def test_wait_stable_region_sampling_and_full_evidence_use_screen_pool(self):
        ctrl = ScreenCapture(ScreenshotConfig())
        last = _step_frame(8)
        self.assertNotEqual(compute_dhash(last), compute_dhash(_frame()))
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        try:
            with mock.patch.object(executors_mod, "get", return_value=pool) as get_pool, \
                    mock.patch.object(
                        ctrl, "_capture_image",
                        side_effect=[_frame(), last],
                    ) as capture:
                out = asyncio.run(ctrl.wait_stable(
                    poll_ms=1, max_wait_ms=1000,
                    settle_region={"x": 0.75, "y": 0.4, "width": 0.2, "height": 0.2},
                ))
            self.assertTrue(out["stable"])
            self.assertEqual(out["settle_domain"], "region")
            self.assertEqual(capture.call_args_list, [mock.call(None), mock.call(None)])
            self.assertEqual(out["dhash"], compute_dhash(last))
            self.assertEqual(out["phash"], screen_mod.compute_phash(last))
            self._assert_screen_pool(capture.call_count, get_pool)
        finally:
            pool.shutdown()

    def test_wait_change_handshake_and_poll_use_screen_pool(self):
        ctrl = ScreenCapture(ScreenshotConfig())
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        reference = compute_dhash(_step_frame(8))
        try:
            with mock.patch.object(executors_mod, "get", return_value=pool) as get_pool, \
                    mock.patch.object(
                        ctrl, "_capture_image", side_effect=[_step_frame(8), _frame()],
                    ) as capture:
                first = asyncio.run(ctrl.wait_change())
                changed = asyncio.run(ctrl.wait_change(
                    reference_dhash=reference, poll_ms=1, timeout_ms=1000,
                ))
            self.assertFalse(first["changed"])
            self.assertTrue(changed["changed"])
            self._assert_screen_pool(capture.call_count, get_pool)
        finally:
            pool.shutdown()


class FrameRingLockDisciplineTests(unittest.TestCase):
    def test_wait_stable_keep_frame_blocks_on_frame_lock(self):
        ctrl, ring, probe, patcher = _rig()
        reader_out, reader_err = [], []
        writer_out, writer_err = [], []

        def read():
            try:
                reader_out.append(ctrl.frame_stats(1, []))  # 请求较旧帧 ⇒ 迭代越过首元素
            except BaseException as e:  # noqa: BLE001 —— 审判对象正是异常本身
                reader_err.append(e)

        def write():
            try:
                writer_out.append(asyncio.run(ctrl.wait_stable(
                    poll_ms=1, max_wait_ms=2000, tolerance=64, keep_frame=True,
                )))
            except BaseException as e:  # noqa: BLE001
                writer_err.append(e)

        with patcher:
            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            self.assertTrue(ring._parked.wait(_DEADLINE_S), "读线程未进入迭代")
            writer = threading.Thread(target=write, daemon=True)
            writer.start()
            deadline = time.monotonic() + _DEADLINE_S
            while time.monotonic() < deadline:
                if ring.appended_while_parked.is_set() or probe.contended.is_set():
                    break
                time.sleep(0.001)

            self.assertFalse(
                ring.appended_while_parked.is_set(),
                "wait_stable(keep_frame) 未持帧锁即入环 —— 穿透了读线程进行中的迭代",
            )
            self.assertTrue(
                probe.contended.is_set(),
                "写者应在帧锁上等待读线程放锁（锁不变量：帧环变异恒持 _frames_lock）",
            )
            ring._resume.set()
            reader.join(_DEADLINE_S)
            writer.join(_DEADLINE_S)

        self.assertFalse(reader.is_alive() or writer.is_alive(), "线程未在期限内收束")
        self.assertEqual(reader_err, [], f"读线程迭代中撞上帧环变异：{reader_err}")
        self.assertEqual(writer_err, [], f"写者异常：{writer_err}")
        self.assertEqual(len(reader_out), 1)
        self.assertEqual(len(reader_out[0]), 1, "读线程拿到帧 1 的统计")
        self.assertIn("mean", reader_out[0][0])
        out = writer_out[0]
        self.assertTrue(out["stable"])
        self.assertEqual(out["frame_id"], 3, "序号续接（哨兵 2 之后）")
        self.assertEqual(out["frame_count"], 3)
        self.assertEqual(ctrl.frame_ids(), [1, 2, 3])

    def test_wait_stable_frame_entries_match_capture_shape_and_evict(self):
        """与 capture() 同律：半分辨率 RGB + 原始全屏尺寸；容量驱逐 FIFO。"""
        ctrl = ScreenCapture(ScreenshotConfig())
        cap = ScreenCapture.MAX_CACHED_FRAMES
        self.assertGreaterEqual(cap, 2)

        async def push():
            return await ctrl.wait_stable(
                poll_ms=1, max_wait_ms=2000, tolerance=64, keep_frame=True,
            )

        with mock.patch.object(ctrl, "_capture_image", return_value=_frame(90)):
            for i in range(cap + 2):
                out = asyncio.run(push())
                self.assertEqual(out["frame_id"], i + 1)
                self.assertEqual(out["frame_count"], min(i + 1, cap))
        self.assertEqual(ctrl.frame_ids(), list(range(3, cap + 3)))
        fid, arr, full_size = ctrl._frames[-1]
        self.assertEqual(fid, cap + 2)
        self.assertEqual(arr.shape, (_H // 2, _W // 2, 3))
        self.assertEqual(arr.dtype, np.uint8)
        self.assertEqual(full_size, (_W, _H))

    def test_unstable_wait_does_not_touch_ring(self):
        """未稳定 ⇒ 诚实不收敛：不入环、序号不动（与 capture 的 unchanged 短路同律）。"""
        ctrl = ScreenCapture(ScreenshotConfig())

        async def run():
            return await ctrl.wait_stable(
                poll_ms=1, max_wait_ms=30, tolerance=0, keep_frame=True,
            )

        splits = iter([8, 24, 40, 56] * 64)
        with mock.patch.object(
            ctrl, "_capture_image", side_effect=lambda *_a: _step_frame(next(splits)),
        ):
            out = asyncio.run(run())
        self.assertFalse(out["stable"])
        self.assertGreater(out["polls"], 0, "确实轮询过（非首轮即稳）")
        self.assertIsNone(out["frame_id"])
        self.assertEqual(out["frame_count"], 0)
        self.assertEqual(ctrl.frame_ids(), [])
        self.assertEqual(ctrl._frame_seq, 0)

    def test_full_resolution_evidence_hash_uses_original_frame_and_evicts(self):
        ctrl = ScreenCapture(ScreenshotConfig())
        arr = np.zeros((_H // 2, _W // 2, 3), dtype=np.uint8)
        original = _step_frame(17)
        buf = io.BytesIO()
        original.save(buf, format="PNG")
        fid, _ = ctrl._push_frame(arr, (_W, _H), buf.getvalue())
        ctrl._capture_image = mock.Mock(return_value=_step_frame(48))
        expected = _node_region_hash(original, {"x": 0.5, "y": 0.5, "r": 0.15})
        self.assertEqual(ctrl.frame_region_hash(fid, {"x": 0.5, "y": 0.5, "r": 0.15}), expected)
        ctrl._capture_image.assert_not_called()
        for _ in range(ctrl.MAX_CACHED_FRAMES):
            ctrl._push_frame(arr, (_W, _H))
        with self.assertRaises(PhysicalError) as caught:
            ctrl.frame_region_hash(fid, {"x": 0.5, "y": 0.5, "r": 0.15})
        self.assertEqual(caught.exception.kind, ErrorKind.INVALID_ARGS)
        self.assertNotIn(fid, ctrl._evidence_frames)

    def test_ring_has_single_writer_under_lock(self):
        """源级：帧环变异面唯一写口 _push_frame —— append / 序号自增各恰一处。"""
        src = inspect.getsource(screen_mod.ScreenCapture)
        self.assertEqual(src.count("self._frames.append("), 1, "入环只许一个写口")
        self.assertEqual(src.count("self._frame_seq += 1"), 1, "序号自增只许一个写口")
        self.assertEqual(src.count("self._frames.popleft()"), 1, "清环只许一个写口")
        self.assertIn("def _push_frame(", src)
        body = src.split("def _push_frame(", 1)[1]
        self.assertIn("with self._frames_lock:", body, "写口恒持帧锁")
        self.assertEqual(
            src.count("self._push_frame("), 2,
            "capture / wait_stable 恰两个生产写口",
        )


if __name__ == "__main__":
    unittest.main()
