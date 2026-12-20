from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np

DEFAULT_MAX_BYTES = 64 * 1024 * 1024
DEFAULT_MAX_FRAMES = 12_000
DEFAULT_MAX_DURATION_MS = 120_000
DEFAULT_MAX_SIDE = 1920
DEFAULT_MAX_PIXELS = 2_000_000
DEFAULT_TIMEOUT_MS = 60_000
ANALYSIS_WIDTH = 160
ANALYSIS_HEIGHT = 90
CUT_THRESHOLD = 0.4
MOTION_THRESHOLD = 0.002
JPEG_QUALITY = 80
DEFAULT_MAX_SELECTED_FRAMES = 32
DEFAULT_MAX_IMAGE_BYTES = 512 * 1024
DEFAULT_MAX_TOTAL_IMAGE_BYTES = 2 * 1024 * 1024

_ALLOWED_OPTIONS = {
    "source",
    "maxBytes",
    "maxFrames",
    "maxDurationMs",
    "maxSide",
    "maxPixels",
    "timeoutMs",
    "maxSelectedFrames",
    "maxImageBytes",
    "maxTotalImageBytes",
}
_DEFAULTS = {
    "maxBytes": DEFAULT_MAX_BYTES,
    "maxFrames": DEFAULT_MAX_FRAMES,
    "maxDurationMs": DEFAULT_MAX_DURATION_MS,
    "maxSide": DEFAULT_MAX_SIDE,
    "maxPixels": DEFAULT_MAX_PIXELS,
    "timeoutMs": DEFAULT_TIMEOUT_MS,
    "maxSelectedFrames": DEFAULT_MAX_SELECTED_FRAMES,
    "maxImageBytes": DEFAULT_MAX_IMAGE_BYTES,
    "maxTotalImageBytes": DEFAULT_MAX_TOTAL_IMAGE_BYTES,
}
_LIMITS = {
    "maxBytes": DEFAULT_MAX_BYTES,
    "maxFrames": DEFAULT_MAX_FRAMES,
    "maxDurationMs": DEFAULT_MAX_DURATION_MS,
    "maxSide": 7680,
    "maxPixels": 33_000_000,
    "timeoutMs": DEFAULT_TIMEOUT_MS,
    "maxSelectedFrames": DEFAULT_MAX_SELECTED_FRAMES,
    "maxImageBytes": 1024 * 1024,
    "maxTotalImageBytes": 3 * 1024 * 1024,
}


class VideoTutorialError(RuntimeError):
    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind
        self.message = message


def _integer(options: dict[str, Any], name: str) -> int:
    value = options.get(name, _DEFAULTS[name])
    if isinstance(value, bool) or not isinstance(value, int):
        raise VideoTutorialError("invalid-options", f"{name} must be an integer")
    if value < 1 or value > _LIMITS[name]:
        raise VideoTutorialError("invalid-options", f"{name} must be between 1 and {_LIMITS[name]}")
    return value


def validate_options(options: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(options, dict):
        raise VideoTutorialError("invalid-options", "options must be a JSON object")
    unexpected = sorted(set(options) - _ALLOWED_OPTIONS)
    if unexpected:
        raise VideoTutorialError("invalid-options", f"unexpected option: {unexpected[0]}")
    source = options.get("source")
    if not isinstance(source, str) or not source or source != source.strip():
        raise VideoTutorialError("invalid-options", "source must be a non-empty trimmed string")
    if len(source) > 128 or any(ord(char) < 32 for char in source):
        raise VideoTutorialError("invalid-options", "source must be at most 128 printable characters")
    validated = {"source": source}
    for name in _DEFAULTS:
        validated[name] = _integer(options, name)
    return validated


def validate_compare_options(options: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(options, dict):
        raise VideoTutorialError("invalid-options", "options must be a JSON object")
    numeric_names = (
        "maxBytes",
        "maxFrames",
        "maxDurationMs",
        "maxSide",
        "maxPixels",
        "timeoutMs",
    )
    allowed = {*numeric_names, "referenceSource", "candidateSource"}
    unexpected = sorted(set(options) - allowed)
    if unexpected:
        raise VideoTutorialError("invalid-options", f"unexpected option: {unexpected[0]}")
    validated: dict[str, Any] = {}
    for name in ("referenceSource", "candidateSource"):
        source = options.get(name)
        if not isinstance(source, str) or not source or source != source.strip():
            raise VideoTutorialError("invalid-options", f"{name} must be a non-empty trimmed string")
        if len(source) > 128 or any(ord(char) < 32 for char in source):
            raise VideoTutorialError("invalid-options", f"{name} must be at most 128 printable characters")
        validated[name] = source
    for name in numeric_names:
        validated[name] = _integer(options, name)
    return validated


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _time_ms(frame_index: int, fps: float) -> float:
    return round(frame_index * 1000.0 / fps, 3)


def _finish_motion(active: dict[str, Any] | None, fps: float) -> dict[str, Any] | None:
    if active is None:
        return None
    count = active["endFrame"] - active["startFrame"]
    return {
        "startFrame": active["startFrame"],
        "endFrame": active["endFrame"],
        "startTimeMs": _time_ms(active["startFrame"], fps),
        "endTimeMs": _time_ms(active["endFrame"], fps),
        "durationMs": round((active["endFrame"] - active["startFrame"]) * 1000.0 / fps, 3),
        "meanDelta": round(active["sumDelta"] / count, 6),
        "peakDelta": round(active["peakDelta"], 6),
    }


def analyze_video(source_path: str | os.PathLike[str], options: dict[str, Any]) -> dict[str, Any]:
    validated = validate_options(options)
    path = Path(source_path)
    try:
        size_bytes = path.stat().st_size
    except OSError as exc:
        raise VideoTutorialError("input-unavailable", f"cannot stat video: {exc.strerror or exc}") from exc
    if size_bytes <= 0:
        raise VideoTutorialError("empty-video", "video byte input is empty")
    if size_bytes > validated["maxBytes"]:
        raise VideoTutorialError("byte-limit", f"video exceeds {validated['maxBytes']} byte limit")

    source_hash = _sha256(path)
    deadline = time.monotonic() + validated["timeoutMs"] / 1000.0
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        capture.release()
        raise VideoTutorialError("decode-open", "OpenCV could not open the video")

    frame_deltas: list[dict[str, Any]] = []
    cuts: list[dict[str, Any]] = []
    motion_segments: list[dict[str, Any]] = []
    active_motion: dict[str, Any] | None = None
    previous = None
    frame_count = 0
    source_width = 0
    source_height = 0
    analyzed_width = 0
    analyzed_height = 0
    fps = 0.0
    truncated = False

    try:
        fps = float(capture.get(cv2.CAP_PROP_FPS))
        if not math.isfinite(fps) or fps <= 0 or fps > 1000:
            raise VideoTutorialError("invalid-fps", "video frame rate must be finite and in (0, 1000]")
        reported_frames_value = float(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        reported_frames = (
            int(reported_frames_value)
            if math.isfinite(reported_frames_value) and reported_frames_value >= 0
            else 0
        )

        while frame_count < validated["maxFrames"]:
            if time.monotonic() >= deadline:
                raise VideoTutorialError("deadline", "video analysis deadline exceeded")
            if frame_count and frame_count * 1000.0 / fps > validated["maxDurationMs"]:
                truncated = True
                break
            ok, frame = capture.read()
            if time.monotonic() >= deadline:
                raise VideoTutorialError(
                    "deadline",
                    "video analysis deadline exceeded; native OpenCV read is not preemptible",
                )
            if not ok or frame is None:
                if reported_frames > frame_count:
                    raise VideoTutorialError(
                        "decode-failure",
                        f"video decode stopped at frame {frame_count} of {reported_frames}",
                    )
                if reported_frames <= 0:
                    truncated = True
                break

            source_height, source_width = int(frame.shape[0]), int(frame.shape[1])
            if source_width <= 0 or source_height <= 0:
                raise VideoTutorialError("invalid-frame", "decoded frame has invalid dimensions")
            if source_width > validated["maxSide"] or source_height > validated["maxSide"]:
                raise VideoTutorialError("pixel-limit", "decoded frame exceeds configured side limit")
            if source_width * source_height > validated["maxPixels"]:
                raise VideoTutorialError("pixel-limit", "decoded frame exceeds configured pixel limit")

            scale = min(1.0, ANALYSIS_WIDTH / source_width, ANALYSIS_HEIGHT / source_height)
            if scale < 1.0:
                frame = cv2.resize(
                    frame,
                    (max(1, round(source_width * scale)), max(1, round(source_height * scale))),
                    interpolation=cv2.INTER_AREA,
                )
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            analyzed_height, analyzed_width = int(gray.shape[0]), int(gray.shape[1])

            if previous is not None:
                mean_delta = round(float(np.mean(cv2.absdiff(gray, previous))) / 255.0, 6)
                item = {
                    "frameIndex": frame_count,
                    "timeMs": _time_ms(frame_count, fps),
                    "meanAbsDelta": mean_delta,
                }
                frame_deltas.append(item)
                if mean_delta >= CUT_THRESHOLD:
                    finished = _finish_motion(active_motion, fps)
                    if finished is not None:
                        motion_segments.append(finished)
                    active_motion = None
                    cuts.append({"frameIndex": frame_count, "timeMs": item["timeMs"], "delta": item["meanAbsDelta"]})
                elif mean_delta >= MOTION_THRESHOLD:
                    if active_motion is None:
                        active_motion = {
                            "startFrame": frame_count - 1,
                            "endFrame": frame_count,
                            "sumDelta": mean_delta,
                            "peakDelta": mean_delta,
                        }
                    else:
                        active_motion["endFrame"] = frame_count
                        active_motion["sumDelta"] += mean_delta
                        active_motion["peakDelta"] = max(active_motion["peakDelta"], mean_delta)
                else:
                    finished = _finish_motion(active_motion, fps)
                    if finished is not None:
                        motion_segments.append(finished)
                    active_motion = None

            previous = gray
            frame_count += 1
        else:
            truncated = reported_frames <= 0 or reported_frames > frame_count

        if frame_count == 0:
            raise VideoTutorialError("no-frames", "video decoder produced no frames")
        finished = _finish_motion(active_motion, fps)
        if finished is not None:
            motion_segments.append(finished)
    finally:
        capture.release()

    return {
        "schemaVersion": 1,
        "source": {"name": validated["source"], "sizeBytes": size_bytes, "sha256": source_hash},
        "video": {
            "width": source_width,
            "height": source_height,
            "fps": round(fps, 6),
            "frameCount": frame_count,
            "durationMs": round(frame_count * 1000.0 / fps, 3),
            "timeBasis": "frame-index/fps",
        },
        "frames": {
            "analyzedWidth": analyzed_width,
            "analyzedHeight": analyzed_height,
            "truncated": truncated,
            "nativeReadPreemptible": False,
        },
        "analysis": {"cutThreshold": CUT_THRESHOLD, "motionThreshold": MOTION_THRESHOLD},
        "frameDelta": frame_deltas,
        "cuts": cuts,
        "motionSegments": motion_segments,
    }


def _representative_candidates(analysis: dict[str, Any]) -> list[tuple[int, list[str]]]:
    reasons: dict[int, list[str]] = {}

    def add(frame_index: int, reason: str) -> None:
        reasons.setdefault(frame_index, [])
        if reason not in reasons[frame_index]:
            reasons[frame_index].append(reason)

    add(0, "first")
    for cut in analysis["cuts"]:
        add(cut["frameIndex"], "cut")
    for segment in analysis["motionSegments"]:
        start = segment["startFrame"]
        end = segment["endFrame"]
        add(start, "motion-start")
        add((start + end) // 2, "motion-middle")
        add(end, "motion-end")
    order = {"first": 0, "cut": 1, "motion-start": 2, "motion-middle": 3, "motion-end": 4}
    return [
        (frame_index, sorted(items, key=lambda reason: order[reason]))
        for frame_index, items in sorted(
            reasons.items(),
            key=lambda item: (min(order[reason] for reason in item[1]), item[0]),
        )
    ]


def extract_video_frames(source_path: str | os.PathLike[str], options: dict[str, Any]) -> dict[str, Any]:
    validated = validate_options(options)
    started = time.monotonic()
    analysis = analyze_video(source_path, validated)
    elapsed_ms = int((time.monotonic() - started) * 1000)
    remaining_ms = validated["timeoutMs"] - elapsed_ms
    if remaining_ms < 1:
        raise VideoTutorialError("deadline", "video frame extraction deadline exceeded")

    candidates = _representative_candidates(analysis)
    limit = validated["maxSelectedFrames"]
    selected = candidates[:limit]
    selection_truncated = len(candidates) > limit
    by_frame = {frame_index: reasons for frame_index, reasons in selected}
    targets = sorted(by_frame)
    if not targets:
        raise VideoTutorialError("no-frames", "video decoder produced no representative frames")

    path = Path(source_path)
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        capture.release()
        raise VideoTutorialError("decode-open", "OpenCV could not reopen the video for frame extraction")
    images: list[dict[str, Any]] = []
    total_image_bytes = 0
    frame_index = 0
    deadline = time.monotonic() + remaining_ms / 1000.0
    try:
        while frame_index <= targets[-1]:
            if time.monotonic() >= deadline:
                raise VideoTutorialError(
                    "deadline",
                    "video frame extraction deadline exceeded; native OpenCV read is not preemptible",
                )
            ok, frame = capture.read()
            if time.monotonic() >= deadline:
                raise VideoTutorialError(
                    "deadline",
                    "video frame extraction deadline exceeded; native OpenCV read is not preemptible",
                )
            if not ok or frame is None:
                raise VideoTutorialError(
                    "decode-failure",
                    f"video decode stopped at frame {frame_index} during representative frame extraction",
                )
            if frame_index in by_frame:
                height, width = int(frame.shape[0]), int(frame.shape[1])
                ok, encoded = cv2.imencode(
                    ".jpg",
                    frame,
                    [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY],
                )
                if not ok:
                    raise VideoTutorialError("frame-encode", "OpenCV could not encode a representative frame")
                data = encoded.tobytes()
                if len(data) > validated["maxImageBytes"]:
                    raise VideoTutorialError(
                        "frame-output-limit",
                        f"representative frame {frame_index} exceeds the configured image byte limit",
                    )
                total_image_bytes += len(data)
                if total_image_bytes > validated["maxTotalImageBytes"]:
                    raise VideoTutorialError(
                        "frame-output-limit",
                        "representative frames exceed the configured total image byte limit",
                    )
                images.append(
                    {
                        "frameIndex": frame_index,
                        "timeMs": _time_ms(frame_index, analysis["video"]["fps"]),
                        "reasons": by_frame[frame_index],
                        "width": width,
                        "height": height,
                        "encoding": "jpeg",
                        "sha256": hashlib.sha256(data).hexdigest(),
                        "data": base64.b64encode(data).decode("ascii"),
                    }
                )
            frame_index += 1
    finally:
        capture.release()

    return {
        "schemaVersion": 1,
        "source": analysis["source"],
        "video": analysis["video"],
        "cuts": analysis["cuts"],
        "motionSegments": analysis["motionSegments"],
        "frameDelta": analysis["frameDelta"],
        "selection": {
            "maxFrames": limit,
            "maxImageBytes": validated["maxImageBytes"],
            "maxTotalImageBytes": validated["maxTotalImageBytes"],
            "truncated": selection_truncated,
        },
        "frames": {
            "selectedCount": len(images),
            "analysisTruncated": analysis["frames"]["truncated"],
            "nativeReadPreemptible": False,
        },
        "images": images,
    }


def compare_videos(
    reference_path: str | Path,
    candidate_path: str | Path,
    options: dict[str, Any],
) -> dict[str, Any]:
    settings = validate_compare_options(options)
    reference = Path(reference_path)
    candidate = Path(candidate_path)
    reference_size = reference.stat().st_size
    candidate_size = candidate.stat().st_size
    if reference_size == 0 or candidate_size == 0:
        raise VideoTutorialError("empty-video", "video input must not be empty")
    if reference_size > settings["maxBytes"] or candidate_size > settings["maxBytes"]:
        raise VideoTutorialError("byte-limit", "video input exceeds the configured byte limit")
    reference_capture = cv2.VideoCapture(str(reference))
    candidate_capture = None
    deadline = time.monotonic() + settings["timeoutMs"] / 1000.0
    try:
        if not reference_capture.isOpened():
            raise VideoTutorialError("decode-open", "reference video could not be opened")
        candidate_capture = cv2.VideoCapture(str(candidate))
        if not candidate_capture.isOpened():
            raise VideoTutorialError("decode-open", "candidate video could not be opened")
        reference_fps = float(reference_capture.get(cv2.CAP_PROP_FPS))
        candidate_fps = float(candidate_capture.get(cv2.CAP_PROP_FPS))
        if (
            not math.isfinite(reference_fps)
            or not math.isfinite(candidate_fps)
            or reference_fps <= 0.0
            or candidate_fps <= 0.0
            or abs(reference_fps - candidate_fps) > 1e-6
        ):
            raise VideoTutorialError("timeline-mismatch", "videos must have the same positive frame rate")
        fps = round(reference_fps, 6)
        reference_frame_count = int(round(reference_capture.get(cv2.CAP_PROP_FRAME_COUNT)))
        candidate_frame_count = int(round(candidate_capture.get(cv2.CAP_PROP_FRAME_COUNT)))
        if reference_frame_count > 0 and candidate_frame_count > 0 and reference_frame_count != candidate_frame_count:
            raise VideoTutorialError("timeline-mismatch", "videos must have the same frame count")
        frame_delta: list[dict[str, Any]] = []
        frame_count = 0
        width = 0
        height = 0
        while True:
            if time.monotonic() >= deadline:
                raise VideoTutorialError("timeout", "video comparison deadline exceeded")
            reference_ok, reference_frame = reference_capture.read()
            candidate_ok, candidate_frame = candidate_capture.read()
            if time.monotonic() >= deadline:
                raise VideoTutorialError("timeout", "video comparison deadline exceeded")
            if reference_ok != candidate_ok:
                raise VideoTutorialError(
                    "timeline-mismatch",
                    "videos ended on different frames",
                )
            if not reference_ok:
                if reference_frame_count > frame_count or candidate_frame_count > frame_count:
                    raise VideoTutorialError("decode-failure", "a video ended before its reported frame count")
                break
            if frame_count >= settings["maxFrames"]:
                raise VideoTutorialError("frame-limit", "video exceeds the configured frame limit")
            if frame_count * 1000.0 / fps >= settings["maxDurationMs"]:
                raise VideoTutorialError("duration-limit", "video exceeds the configured duration limit")
            if frame_count == 0:
                height, width = reference_frame.shape[:2]
                if candidate_frame.shape[:2] != (height, width):
                    raise VideoTutorialError("timeline-mismatch", "videos must have the same frame dimensions")
                if width <= 0 or height <= 0 or width > settings["maxSide"] or height > settings["maxSide"]:
                    raise VideoTutorialError("frame-limit", "frame dimensions exceed the configured side limit")
                if width * height > settings["maxPixels"]:
                    raise VideoTutorialError("frame-limit", "frame dimensions exceed the configured pixel limit")
            elif reference_frame.shape[:2] != (height, width) or candidate_frame.shape[:2] != (height, width):
                raise VideoTutorialError("timeline-mismatch", "video frame dimensions changed during decoding")
            difference = cv2.absdiff(reference_frame, candidate_frame)
            changed_pixels = np.count_nonzero(np.any(difference != 0, axis=2))
            mean_abs_delta = float(np.mean(difference)) / 255.0
            different_pixel_ratio = changed_pixels / (width * height)
            frame_delta.append(
                {
                    "frameIndex": frame_count,
                    "timeMs": round(frame_count * 1000.0 / fps, 6),
                    "meanAbsDelta": round(mean_abs_delta, 12),
                    "differentPixelRatio": round(different_pixel_ratio, 12),
                    "identical": bool(changed_pixels == 0),
                }
            )
            frame_count += 1
        if frame_count == 0:
            raise VideoTutorialError("decode-failure", "videos did not yield any frames")
        differing = [item["frameIndex"] for item in frame_delta if not item["identical"]]
        peak = max(frame_delta, key=lambda item: item["meanAbsDelta"])
        return {
            "schemaVersion": 1,
            "reference": {
                "name": settings["referenceSource"],
                "sizeBytes": reference_size,
                "sha256": _sha256(reference),
            },
            "candidate": {
                "name": settings["candidateSource"],
                "sizeBytes": candidate_size,
                "sha256": _sha256(candidate),
            },
            "video": {
                "width": width,
                "height": height,
                "fps": fps,
                "frameCount": frame_count,
                "durationMs": round(frame_count * 1000.0 / fps, 6),
                "timeBasis": "frame-index/fps",
            },
            "frames": {
                "comparedFrames": frame_count,
                "nativeReadPreemptible": False,
            },
            "comparison": {
                "metric": "bgr-mean-absolute-delta/255",
                "exactFrameCount": frame_count - len(differing),
                "differingFrameCount": len(differing),
                "firstDifferenceFrame": differing[0] if differing else None,
                "lastDifferenceFrame": differing[-1] if differing else None,
                "meanFrameDelta": round(sum(item["meanAbsDelta"] for item in frame_delta) / frame_count, 12),
                "peakFrameDelta": peak["meanAbsDelta"],
                "peakFrameIndex": peak["frameIndex"],
                "meanDifferentPixelRatio": round(
                    sum(item["differentPixelRatio"] for item in frame_delta) / frame_count,
                    12,
                ),
            },
            "frameDelta": frame_delta,
        }
    finally:
        reference_capture.release()
        if candidate_capture is not None:
            candidate_capture.release()


def _read_stdin(max_bytes: int) -> bytes:
    data = sys.stdin.buffer.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise VideoTutorialError("byte-limit", f"video exceeds {max_bytes} byte limit")
    if not data:
        raise VideoTutorialError("empty-video", "video byte input is empty")
    return data


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    temporary_path: str | None = None
    try:
        if len(args) == 4 and args[0] == "compare":
            options = validate_compare_options(json.loads(args[1]))
            result = compare_videos(args[2], args[3], options)
        elif len(args) in (1, 2) and (len(args) == 1 or args[0] in {"analysis", "frames"}):
            mode = args[0] if len(args) == 2 else "analysis"
            options = validate_options(json.loads(args[-1]))
            data = _read_stdin(options["maxBytes"])
            with tempfile.NamedTemporaryFile(prefix="dsh-video-tutorial-", suffix=".bin", delete=False) as temporary:
                temporary.write(data)
                temporary_path = temporary.name
            result = extract_video_frames(temporary_path, options) if mode == "frames" else analyze_video(temporary_path, options)
        else:
            raise VideoTutorialError("invalid-options", "expected analysis/frames or compare with two paths and JSON options")
        json.dump(result, sys.stdout, ensure_ascii=False, separators=(",", ":"))
        sys.stdout.write("\n")
        return 0
    except VideoTutorialError as exc:
        json.dump({"ok": False, "error": {"kind": exc.kind, "message": exc.message}}, sys.stderr, separators=(",", ":"))
        sys.stderr.write("\n")
        return 2
    except Exception as exc:
        message = f"video tutorial analysis failed: {exc}"
        json.dump({"ok": False, "error": {"kind": "runtime-failure", "message": message}}, sys.stderr, separators=(",", ":"))
        sys.stderr.write("\n")
        return 2
    finally:
        if temporary_path is not None:
            try:
                os.unlink(temporary_path)
            except FileNotFoundError:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
