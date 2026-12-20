from __future__ import annotations

import base64
import hashlib
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

try:
    import cv2
    import numpy as np
except ImportError:  # pragma: no cover - exercised only when optional runtime is absent
    cv2 = None
    np = None

from dsh_physical import video_tutorial


def _write_mjpg(path: Path, frames: list, fps: float = 10.0) -> None:
    height, width = frames[0].shape[:2]
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("MJPG codec unavailable")
    try:
        for frame in frames:
            writer.write(frame)
    finally:
        writer.release()


@unittest.skipUnless(cv2 is not None and np is not None, "OpenCV runtime required")
class VideoTutorialIntegrationTests(unittest.TestCase):
    def test_real_video_preserves_cut_frame_numbers_and_media_time(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cuts.avi"
            black = np.zeros((90, 160, 3), dtype=np.uint8)
            white = np.full((90, 160, 3), 255, dtype=np.uint8)
            _write_mjpg(path, [black] * 4 + [white] * 4 + [black] * 4)
            expected_hash = hashlib.sha256(path.read_bytes()).hexdigest()
            result = video_tutorial.analyze_video(path, {"source": "cuts.avi"})

        self.assertEqual(result["video"]["frameCount"], 12)
        self.assertAlmostEqual(result["video"]["durationMs"], 1200.0, delta=1.0)
        self.assertEqual([item["frameIndex"] for item in result["cuts"]], [4, 8])
        self.assertEqual(result["frames"]["analyzedWidth"], 160)
        self.assertEqual(result["frames"]["analyzedHeight"], 90)
        self.assertEqual(len(result["frameDelta"]), 11)
        self.assertEqual(result["source"]["sha256"], expected_hash)
        self.assertEqual(result["video"]["timeBasis"], "frame-index/fps")

    def test_real_video_groups_continuous_motion_with_duration(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "motion.avi"
            frames = [
                np.full((90, 160, 3), value, dtype=np.uint8)
                for value in [0, 64, 128, 192, 255, 255, 255]
            ]
            _write_mjpg(path, frames)
            result = video_tutorial.analyze_video(path, {"source": "motion.avi"})

        self.assertEqual(result["video"]["frameCount"], 7)
        self.assertEqual([item["startFrame"] for item in result["motionSegments"]], [0])
        segment = result["motionSegments"][0]
        self.assertEqual(segment["startFrame"], 0)
        self.assertEqual(segment["endFrame"], 4)
        self.assertEqual(segment["durationMs"], 400.0)
        self.assertAlmostEqual(segment["startTimeMs"], 0.0, delta=1.0)
        self.assertAlmostEqual(segment["endTimeMs"], 400.0, delta=1.0)
        self.assertGreater(segment["peakDelta"], 0.1)

    def test_representative_frames_preserve_cut_and_motion_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "motion.avi"
            frames = [
                np.full((90, 160, 3), value, dtype=np.uint8)
                for value in [0, 64, 128, 192, 255, 255, 255]
            ]
            _write_mjpg(path, frames)
            result = video_tutorial.extract_video_frames(path, {"source": "motion.avi"})

        self.assertEqual([item["frameIndex"] for item in result["images"]], [0, 2, 4])
        self.assertEqual(
            [item["reasons"] for item in result["images"]],
            [["first", "motion-start"], ["motion-middle"], ["motion-end"]],
        )
        for item in result["images"]:
            self.assertEqual(item["encoding"], "jpeg")
            self.assertEqual((item["width"], item["height"]), (160, 90))
            decoded = base64.b64decode(item["data"], validate=True)
            self.assertTrue(decoded.startswith(b"\xff\xd8"))
            self.assertEqual(item["sha256"], hashlib.sha256(decoded).hexdigest())

    def test_representative_frame_cap_is_deterministic_and_marks_truncation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cuts.avi"
            black = np.zeros((90, 160, 3), dtype=np.uint8)
            white = np.full((90, 160, 3), 255, dtype=np.uint8)
            _write_mjpg(path, [black] * 4 + [white] * 4 + [black] * 4)
            result = video_tutorial.extract_video_frames(path, {"source": "cuts.avi", "maxSelectedFrames": 2})

        self.assertEqual([item["frameIndex"] for item in result["images"]], [0, 4])
        self.assertTrue(result["selection"]["truncated"])

    def test_representative_frame_cap_uses_reason_priority_across_segments(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "separated-motion.avi"
            frames = [
                np.full((90, 160, 3), value, dtype=np.uint8)
                for value in [0, 32, 64, 0, 0, 0, 32, 64, 0]
            ]
            _write_mjpg(path, frames)
            result = video_tutorial.extract_video_frames(
                path,
                {"source": "separated-motion.avi", "maxSelectedFrames": 3},
            )

        self.assertEqual([item["frameIndex"] for item in result["images"]], [0, 1, 5])
        self.assertEqual(
            [item["reasons"] for item in result["images"]],
            [["first", "motion-start"], ["motion-middle"], ["motion-start"]],
        )
        self.assertTrue(result["selection"]["truncated"])

    def test_compare_identical_videos_reports_every_frame_exact(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "same.avi"
            _write_mjpg(path, [np.zeros((90, 160, 3), dtype=np.uint8)] * 6)
            result = video_tutorial.compare_videos(
                path,
                path,
                {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"},
            )

        self.assertEqual(result["video"]["frameCount"], 6)
        self.assertEqual(result["comparison"]["exactFrameCount"], 6)
        self.assertEqual(result["comparison"]["differingFrameCount"], 0)
        self.assertIsNone(result["comparison"]["firstDifferenceFrame"])
        self.assertIsNone(result["comparison"]["lastDifferenceFrame"])
        self.assertTrue(all(item["identical"] for item in result["frameDelta"]))

    def test_compare_reports_the_exact_first_and_last_different_frames(self):
        with tempfile.TemporaryDirectory() as directory:
            reference = Path(directory) / "reference.avi"
            candidate = Path(directory) / "candidate.avi"
            _write_mjpg(reference, [np.zeros((90, 160, 3), dtype=np.uint8)] * 6)
            _write_mjpg(
                candidate,
                [np.zeros((90, 160, 3), dtype=np.uint8)] * 5
                + [np.full((90, 160, 3), 255, dtype=np.uint8)],
            )
            result = video_tutorial.compare_videos(
                reference,
                candidate,
                {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"},
            )

        self.assertEqual(result["comparison"]["firstDifferenceFrame"], 5)
        self.assertEqual(result["comparison"]["lastDifferenceFrame"], 5)
        self.assertEqual(result["comparison"]["differingFrameCount"], 1)
        self.assertFalse(result["frameDelta"][5]["identical"])
        self.assertGreater(result["comparison"]["peakFrameDelta"], 0.9)

    def test_compare_rejects_frame_rate_and_frame_count_mismatches(self):
        with tempfile.TemporaryDirectory() as directory:
            reference = Path(directory) / "reference.avi"
            different_fps = Path(directory) / "different-fps.avi"
            different_count = Path(directory) / "different-count.avi"
            frame = np.zeros((90, 160, 3), dtype=np.uint8)
            _write_mjpg(reference, [frame] * 6, fps=10.0)
            _write_mjpg(different_fps, [frame] * 6, fps=5.0)
            _write_mjpg(different_count, [frame] * 5, fps=10.0)
            options = {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"}
            for candidate in (different_fps, different_count):
                with self.subTest(candidate=candidate.name):
                    with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                        video_tutorial.compare_videos(reference, candidate, options)
                    self.assertEqual(caught.exception.kind, "timeline-mismatch")

    def test_compare_rejects_reported_count_mismatch_and_partial_decode(self):
        class FrameCapture:
            def __init__(self, reported, available):
                self.reported = reported
                self.available = available
                self.read_count = 0
                self.released = False

            def isOpened(self):
                return True

            def get(self, prop):
                if prop == cv2.CAP_PROP_FPS:
                    return 10.0
                return float(self.reported)

            def read(self):
                self.read_count += 1
                if self.read_count > self.available:
                    return False, None
                return True, np.zeros((8, 8, 3), dtype=np.uint8)

            def release(self):
                self.released = True

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "frames.avi"
            path.write_bytes(b"video")
            options = {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"}
            for reported, expected in (((6, 7), "timeline-mismatch"), ((2, 2), "decode-failure")):
                with self.subTest(reported=reported):
                    captures = [FrameCapture(value, 1) for value in reported]
                    with mock.patch.object(video_tutorial.cv2, "VideoCapture", side_effect=captures):
                        with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                            video_tutorial.compare_videos(path, path, options)
                    self.assertEqual(caught.exception.kind, expected)
                    self.assertTrue(all(capture.released for capture in captures))

    def test_compare_frame_cap_accepts_exact_eof_and_rejects_one_more_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "six.avi"
            _write_mjpg(path, [np.zeros((90, 160, 3), dtype=np.uint8)] * 6)
            options = {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"}
            exact = video_tutorial.compare_videos(path, path, {**options, "maxFrames": 6})
            self.assertEqual(exact["frames"]["comparedFrames"], 6)
            with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                video_tutorial.compare_videos(path, path, {**options, "maxFrames": 5})
            self.assertEqual(caught.exception.kind, "frame-limit")

    def test_compare_options_require_two_bounded_sources(self):
        with self.assertRaises(video_tutorial.VideoTutorialError):
            video_tutorial.validate_compare_options({"referenceSource": " reference.avi", "candidateSource": "candidate.avi"})
        with self.assertRaises(video_tutorial.VideoTutorialError):
            video_tutorial.validate_compare_options({"referenceSource": "reference.avi", "candidateSource": "candidate.avi", "unexpected": True})

    def test_compare_reports_first_and_last_across_multiple_different_frames(self):
        with tempfile.TemporaryDirectory() as directory:
            reference = Path(directory) / "reference.avi"
            candidate = Path(directory) / "candidate.avi"
            black = np.zeros((90, 160, 3), dtype=np.uint8)
            changed = np.full((90, 160, 3), 32, dtype=np.uint8)
            _write_mjpg(reference, [black] * 6)
            _write_mjpg(candidate, [changed, black, black, changed, black, black])
            result = video_tutorial.compare_videos(
                reference,
                candidate,
                {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"},
            )
        self.assertEqual(result["comparison"]["firstDifferenceFrame"], 0)
        self.assertEqual(result["comparison"]["lastDifferenceFrame"], 3)
        self.assertEqual(result["comparison"]["differingFrameCount"], 2)

    def test_compare_metrics_are_exact_on_native_bgr_frames(self):
        class FrameCapture:
            def __init__(self, value):
                self.value = value
                self.read_count = 0
                self.released = False

            def isOpened(self):
                return True

            def get(self, prop):
                if prop == cv2.CAP_PROP_FPS:
                    return 10.0
                return 1.0

            def read(self):
                self.read_count += 1
                if self.read_count > 1:
                    return False, None
                return True, np.full((8, 8, 3), self.value, dtype=np.uint8)

            def release(self):
                self.released = True

        captures = [FrameCapture(0), FrameCapture(32)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "frames.avi"
            path.write_bytes(b"video")
            with mock.patch.object(video_tutorial.cv2, "VideoCapture", side_effect=captures):
                result = video_tutorial.compare_videos(
                    path,
                    path,
                    {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"},
                )
        self.assertAlmostEqual(result["frameDelta"][0]["meanAbsDelta"], 32 / 255, places=12)
        self.assertEqual(result["frameDelta"][0]["differentPixelRatio"], 1.0)
        self.assertTrue(all(capture.released for capture in captures))

    def test_compare_deadline_releases_both_captures(self):
        class SlowCapture:
            def __init__(self):
                self.released = False

            def isOpened(self):
                return True

            def get(self, prop):
                return 10.0 if prop == cv2.CAP_PROP_FPS else 1.0

            def read(self):
                time.sleep(0.02)
                return True, np.zeros((8, 8, 3), dtype=np.uint8)

            def release(self):
                self.released = True

        captures = [SlowCapture(), SlowCapture()]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slow.avi"
            path.write_bytes(b"video")
            with mock.patch.object(video_tutorial.cv2, "VideoCapture", side_effect=captures):
                with self.assertRaisesRegex(video_tutorial.VideoTutorialError, "deadline"):
                    video_tutorial.compare_videos(
                        path,
                        path,
                        {"referenceSource": "reference.avi", "candidateSource": "candidate.avi", "timeoutMs": 1},
                    )
        self.assertTrue(all(capture.released for capture in captures))

    def test_compare_rejects_dimension_mismatch_before_frame_diff(self):
        with tempfile.TemporaryDirectory() as directory:
            reference = Path(directory) / "reference.avi"
            candidate = Path(directory) / "candidate.avi"
            _write_mjpg(reference, [np.zeros((90, 160, 3), dtype=np.uint8)] * 3)
            _write_mjpg(candidate, [np.zeros((90, 320, 3), dtype=np.uint8)] * 3)
            with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                video_tutorial.compare_videos(
                    reference,
                    candidate,
                    {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"},
                )
        self.assertEqual(caught.exception.kind, "timeline-mismatch")

    def test_compare_rejects_partial_decode_instead_of_returning_a_prefix(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "partial.avi"
            _write_mjpg(path, [np.zeros((90, 160, 3), dtype=np.uint8)] * 6)
            path.write_bytes(path.read_bytes()[:-500])
            with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                video_tutorial.compare_videos(
                    path,
                    path,
                    {"referenceSource": "reference.avi", "candidateSource": "candidate.avi"},
                )
        self.assertEqual(caught.exception.kind, "decode-failure")

    def test_compare_byte_limit_is_checked_before_either_decode(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "large.avi"
            path.write_bytes(b"x" * 16)
            with mock.patch.object(cv2, "VideoCapture", side_effect=AssertionError("decode must not start")):
                with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                    video_tutorial.compare_videos(
                        path,
                        path,
                        {
                            "referenceSource": "reference.avi",
                            "candidateSource": "candidate.avi",
                            "maxBytes": 15,
                        },
                    )
        self.assertEqual(caught.exception.kind, "byte-limit")

    def test_empty_and_non_video_files_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "empty.avi"
            path.write_bytes(b"")
            with self.assertRaises(video_tutorial.VideoTutorialError):
                video_tutorial.analyze_video(path, {"source": "empty.avi"})

    def test_frame_cap_is_exact_and_marks_truncation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cap.avi"
            frame = np.zeros((90, 160, 3), dtype=np.uint8)
            _write_mjpg(path, [frame] * 6)
            result = video_tutorial.analyze_video(path, {"source": "cap.avi", "maxFrames": 3})

        self.assertEqual(result["video"]["frameCount"], 3)
        self.assertTrue(result["frames"]["truncated"])
        self.assertEqual(len(result["frameDelta"]), 2)

    def test_exact_frame_cap_at_clean_eof_is_not_truncation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "exact-cap.avi"
            frame = np.zeros((90, 160, 3), dtype=np.uint8)
            _write_mjpg(path, [frame] * 3)
            result = video_tutorial.analyze_video(path, {"source": "exact-cap.avi", "maxFrames": 3})

        self.assertEqual(result["video"]["frameCount"], 3)
        self.assertFalse(result["frames"]["truncated"])
        self.assertEqual(len(result["frameDelta"]), 2)

    def test_partial_decode_is_not_reported_as_clean_eof(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "partial.avi"
            frame = np.zeros((90, 160, 3), dtype=np.uint8)
            _write_mjpg(path, [frame] * 12)
            path.write_bytes(path.read_bytes()[:-500])
            with self.assertRaises(video_tutorial.VideoTutorialError) as caught:
                video_tutorial.analyze_video(path, {"source": "partial.avi"})

        self.assertEqual(caught.exception.kind, "decode-failure")

    def test_oversized_input_is_rejected_before_video_decode(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "large.avi"
            path.write_bytes(b"x" * 16)
            with mock.patch.object(cv2, "VideoCapture", side_effect=AssertionError("decode must not start")):
                with self.assertRaisesRegex(video_tutorial.VideoTutorialError, "byte limit"):
                    video_tutorial.analyze_video(path, {"source": "large.avi", "maxBytes": 15})


class VideoTutorialBoundaryTests(unittest.TestCase):
    def test_deadline_releases_capture_and_reports_nonpreemptive_native_read(self):
        class SlowCapture:
            released = False

            def isOpened(self):
                return True

            def get(self, _prop):
                return 10.0 if _prop == cv2.CAP_PROP_FPS else 0.0

            def read(self):
                time.sleep(0.02)
                return True, np.zeros((8, 8, 3), dtype=np.uint8)

            def release(self):
                self.released = True

        capture = SlowCapture()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slow.avi"
            path.write_bytes(b"video")
            with mock.patch.object(video_tutorial.cv2, "VideoCapture", return_value=capture):
                with self.assertRaisesRegex(video_tutorial.VideoTutorialError, "deadline"):
                    video_tutorial.analyze_video(path, {"source": "slow.avi", "timeoutMs": 1})
        self.assertTrue(capture.released)

    def test_low_fps_duration_boundary_uses_unrounded_frame_time(self):
        class LowFpsCapture:
            released = False

            def isOpened(self):
                return True

            def get(self, prop):
                if prop == cv2.CAP_PROP_FPS:
                    return 0.008333333333
                return 2.0

            def read(self):
                return True, np.zeros((8, 8, 3), dtype=np.uint8)

            def release(self):
                self.released = True

        capture = LowFpsCapture()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "low-fps.avi"
            path.write_bytes(b"video")
            with mock.patch.object(video_tutorial.cv2, "VideoCapture", return_value=capture):
                result = video_tutorial.analyze_video(
                    path,
                    {"source": "low-fps.avi", "maxDurationMs": 120_000},
                )

        self.assertEqual(result["video"]["frameCount"], 1)
        self.assertEqual(result["video"]["durationMs"], 120_000.0)
        self.assertTrue(result["frames"]["truncated"])
        self.assertTrue(capture.released)

    def test_cli_options_json_is_strict(self):
        with self.assertRaises(video_tutorial.VideoTutorialError):
            video_tutorial.validate_options({"unexpected": True})


if __name__ == "__main__":
    unittest.main()
