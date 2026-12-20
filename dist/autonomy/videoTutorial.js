import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePythonBin } from '../physicalExecution/pythonBin.js';
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const PYTHON_ROOT = resolve(MODULE_DIR, '..', '..', 'python_service');
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const MAX_FRAMES = 12000;
const MAX_DURATION_MS = 120000;
const MAX_SIDE = 7680;
const MAX_PIXELS = 33000000;
const MAX_TIMEOUT_MS = 120000;
const MAX_FRAME_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_SELECTED_FRAMES = 32;
const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 3 * 1024 * 1024;
const CUT_THRESHOLD = 0.4;
const MOTION_THRESHOLD = 0.002;
export class VideoTutorialError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.name = 'VideoTutorialError';
        this.kind = kind;
    }
}
function boundedInteger(value, fallback, maximum, label) {
    const actual = value ?? fallback;
    if (!Number.isSafeInteger(actual) || actual < 1 || actual > maximum) {
        throw new VideoTutorialError('invalid-options', `video tutorial ${label} must be an integer from 1 to ${maximum}`);
    }
    return actual;
}
function validateOptions(options) {
    if (!options || typeof options !== 'object') {
        throw new VideoTutorialError('invalid-options', 'video tutorial options are required');
    }
    const allowed = new Set(['source', 'timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels']);
    for (const key of Object.keys(options)) {
        if (!allowed.has(key))
            throw new VideoTutorialError('invalid-options', `unexpected video tutorial option: ${key}`);
    }
    const source = options.source;
    if (typeof source !== 'string' || !source || source.trim() !== source || source.length > 128) {
        throw new VideoTutorialError('invalid-options', 'video tutorial source must be trimmed and at most 128 characters');
    }
    if ([...source].some(char => char.charCodeAt(0) < 32)) {
        throw new VideoTutorialError('invalid-options', 'video tutorial source must be printable');
    }
    return {
        source,
        timeoutMs: boundedInteger(options.timeoutMs, 60000, MAX_TIMEOUT_MS, 'timeoutMs'),
        maxBytes: boundedInteger(options.maxBytes, MAX_VIDEO_BYTES, MAX_VIDEO_BYTES, 'maxBytes'),
        maxFrames: boundedInteger(options.maxFrames, MAX_FRAMES, MAX_FRAMES, 'maxFrames'),
        maxDurationMs: boundedInteger(options.maxDurationMs, MAX_DURATION_MS, MAX_DURATION_MS, 'maxDurationMs'),
        maxSide: boundedInteger(options.maxSide, 1920, MAX_SIDE, 'maxSide'),
        maxPixels: boundedInteger(options.maxPixels, 2000000, MAX_PIXELS, 'maxPixels'),
    };
}
function validateCompareOptions(options) {
    if (!options || typeof options !== 'object') {
        throw new VideoTutorialError('invalid-options', 'video tutorial comparison options are required');
    }
    const allowed = new Set(['referenceSource', 'candidateSource', 'timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels']);
    for (const key of Object.keys(options)) {
        if (!allowed.has(key))
            throw new VideoTutorialError('invalid-options', `unexpected video tutorial comparison option: ${key}`);
    }
    const sourceName = (value, label) => {
        if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 128 ||
            [...value].some(char => char.charCodeAt(0) < 32)) {
            throw new VideoTutorialError('invalid-options', `video tutorial ${label} must be printable, trimmed, and at most 128 characters`);
        }
        return value;
    };
    return {
        referenceSource: sourceName(options.referenceSource, 'referenceSource'),
        candidateSource: sourceName(options.candidateSource, 'candidateSource'),
        timeoutMs: boundedInteger(options.timeoutMs, 60000, MAX_TIMEOUT_MS, 'timeoutMs'),
        maxBytes: boundedInteger(options.maxBytes, MAX_VIDEO_BYTES, MAX_VIDEO_BYTES, 'maxBytes'),
        maxFrames: boundedInteger(options.maxFrames, MAX_FRAMES, MAX_FRAMES, 'maxFrames'),
        maxDurationMs: boundedInteger(options.maxDurationMs, MAX_DURATION_MS, MAX_DURATION_MS, 'maxDurationMs'),
        maxSide: boundedInteger(options.maxSide, 1920, MAX_SIDE, 'maxSide'),
        maxPixels: boundedInteger(options.maxPixels, 2000000, MAX_PIXELS, 'maxPixels'),
    };
}
function validateFrameOptions(options) {
    if (!options || typeof options !== 'object') {
        throw new VideoTutorialError('invalid-options', 'video tutorial options are required');
    }
    const allowed = new Set(['source', 'timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels', 'maxSelectedFrames', 'maxImageBytes', 'maxTotalImageBytes']);
    for (const key of Object.keys(options)) {
        if (!allowed.has(key))
            throw new VideoTutorialError('invalid-options', `unexpected video tutorial option: ${key}`);
    }
    const baseOptions = { source: options.source };
    for (const key of ['timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels']) {
        if (options[key] !== undefined)
            Object.assign(baseOptions, { [key]: options[key] });
    }
    return {
        ...validateOptions(baseOptions),
        maxSelectedFrames: boundedInteger(options.maxSelectedFrames, MAX_SELECTED_FRAMES, MAX_SELECTED_FRAMES, 'maxSelectedFrames'),
        maxImageBytes: boundedInteger(options.maxImageBytes, 512 * 1024, MAX_IMAGE_BYTES, 'maxImageBytes'),
        maxTotalImageBytes: boundedInteger(options.maxTotalImageBytes, 2 * 1024 * 1024, MAX_TOTAL_IMAGE_BYTES, 'maxTotalImageBytes'),
    };
}
function record(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new VideoTutorialError('invalid-output', `video tutorial ${label} must be an object`);
    }
    return value;
}
function integer(value, label, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new VideoTutorialError('invalid-output', `video tutorial ${label} is outside its integer domain`);
    }
    return value;
}
function finite(value, label, minimum = 0, maximum = Number.MAX_VALUE) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
        throw new VideoTutorialError('invalid-output', `video tutorial ${label} is outside its numeric domain`);
    }
    return value;
}
function exactKeys(value, keys, label) {
    const actual = Object.keys(value).sort();
    const expected = [...keys].sort();
    if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
        throw new VideoTutorialError('invalid-output', `video tutorial ${label} has an unexpected shape`);
    }
}
function parseAnalysis(value, options, sizeBytes, expectedSha256) {
    const root = record(value, 'analysis');
    exactKeys(root, ['schemaVersion', 'source', 'video', 'frames', 'analysis', 'frameDelta', 'cuts', 'motionSegments'], 'analysis');
    if (root.schemaVersion !== 1)
        throw new VideoTutorialError('invalid-output', 'unsupported video tutorial schema');
    const source = record(root.source, 'source');
    exactKeys(source, ['name', 'sizeBytes', 'sha256'], 'source');
    if (source.name !== options.source || integer(source.sizeBytes, 'source size') !== sizeBytes) {
        throw new VideoTutorialError('invalid-output', 'video tutorial source identity does not match the request');
    }
    if (source.sha256 !== expectedSha256) {
        throw new VideoTutorialError('invalid-output', 'video tutorial source digest does not match the input snapshot');
    }
    const video = record(root.video, 'video');
    exactKeys(video, ['width', 'height', 'fps', 'frameCount', 'durationMs', 'timeBasis'], 'video');
    const width = integer(video.width, 'video width', 1, options.maxSide);
    const height = integer(video.height, 'video height', 1, options.maxSide);
    if (width * height > options.maxPixels) {
        throw new VideoTutorialError('invalid-output', 'video tutorial dimensions exceed the configured pixel limit');
    }
    const fps = finite(video.fps, 'video fps', 0.000001, 1000);
    const frameCount = integer(video.frameCount, 'video frame count', 1, options.maxFrames);
    finite(video.durationMs, 'video duration', 0, options.maxDurationMs + 1000);
    if (video.timeBasis !== 'frame-index/fps') {
        throw new VideoTutorialError('invalid-output', 'video tutorial time basis is unsupported');
    }
    const closeTime = (actual, expected, label) => {
        if (Math.abs(finite(actual, label, 0, options.maxDurationMs + 1000) - expected) > 0.0011) {
            throw new VideoTutorialError('invalid-output', `video tutorial ${label} is inconsistent with frame timing`);
        }
    };
    closeTime(video.durationMs, frameCount * 1000 / fps, 'video duration');
    const frames = record(root.frames, 'frames');
    exactKeys(frames, ['analyzedWidth', 'analyzedHeight', 'truncated', 'nativeReadPreemptible'], 'frames');
    integer(frames.analyzedWidth, 'analyzed width', 1, 160);
    integer(frames.analyzedHeight, 'analyzed height', 1, 90);
    if (typeof frames.truncated !== 'boolean' || frames.nativeReadPreemptible !== false) {
        throw new VideoTutorialError('invalid-output', 'video tutorial frame boundary flags are malformed');
    }
    const analysis = record(root.analysis, 'analysis thresholds');
    exactKeys(analysis, ['cutThreshold', 'motionThreshold'], 'analysis thresholds');
    if (analysis.cutThreshold !== CUT_THRESHOLD || analysis.motionThreshold !== MOTION_THRESHOLD) {
        throw new VideoTutorialError('invalid-output', 'video tutorial analysis thresholds are unsupported');
    }
    if (!Array.isArray(root.frameDelta) || root.frameDelta.length !== frameCount - 1) {
        throw new VideoTutorialError('invalid-output', 'video tutorial frame delta sequence is incomplete');
    }
    const frameDelta = root.frameDelta.map((item, index) => {
        const delta = record(item, 'frame delta');
        exactKeys(delta, ['frameIndex', 'timeMs', 'meanAbsDelta'], 'frame delta');
        const frameIndex = index + 1;
        if (integer(delta.frameIndex, 'frame delta index', frameIndex, frameIndex) !== frameIndex) {
            throw new VideoTutorialError('invalid-output', 'frame deltas must be contiguous from frame 1');
        }
        closeTime(delta.timeMs, frameIndex * 1000 / fps, 'frame delta time');
        finite(delta.meanAbsDelta, 'frame delta', 0, 1);
        return delta;
    });
    const expectedCuts = frameDelta.filter(delta => delta.meanAbsDelta >= CUT_THRESHOLD);
    if (!Array.isArray(root.cuts) || root.cuts.length !== expectedCuts.length) {
        throw new VideoTutorialError('invalid-output', 'video tutorial cuts do not match frame deltas');
    }
    const cuts = root.cuts.map((item, index) => {
        const cut = record(item, 'cut');
        exactKeys(cut, ['frameIndex', 'timeMs', 'delta'], 'cut');
        const expected = expectedCuts[index];
        if (integer(cut.frameIndex, 'cut frame', 1, frameCount - 1) !== expected.frameIndex ||
            finite(cut.delta, 'cut delta', 0, 1) !== expected.meanAbsDelta) {
            throw new VideoTutorialError('invalid-output', 'video tutorial cut evidence contradicts frame deltas');
        }
        closeTime(cut.timeMs, expected.timeMs, 'cut time');
        return cut;
    });
    const expectedMotion = [];
    let active;
    const finishMotion = () => {
        if (active === undefined)
            return;
        const count = active.endFrame - active.startFrame;
        expectedMotion.push({
            startFrame: active.startFrame,
            endFrame: active.endFrame,
            startTimeMs: Math.round(active.startFrame * 1000 / fps * 1000) / 1000,
            endTimeMs: Math.round(active.endFrame * 1000 / fps * 1000) / 1000,
            durationMs: Math.round(count * 1000 / fps * 1000) / 1000,
            meanDelta: Math.round(active.sumDelta / count * 1000000) / 1000000,
            peakDelta: active.peakDelta,
        });
        active = undefined;
    };
    for (const delta of frameDelta) {
        if (delta.meanAbsDelta >= CUT_THRESHOLD || delta.meanAbsDelta < MOTION_THRESHOLD) {
            finishMotion();
        }
        else if (active === undefined) {
            active = {
                startFrame: delta.frameIndex - 1,
                endFrame: delta.frameIndex,
                sumDelta: delta.meanAbsDelta,
                peakDelta: delta.meanAbsDelta,
            };
        }
        else {
            active.endFrame = delta.frameIndex;
            active.sumDelta += delta.meanAbsDelta;
            active.peakDelta = Math.max(active.peakDelta, delta.meanAbsDelta);
        }
    }
    finishMotion();
    if (!Array.isArray(root.motionSegments) || root.motionSegments.length !== expectedMotion.length) {
        throw new VideoTutorialError('invalid-output', 'video tutorial motion segments do not match frame deltas');
    }
    const motionSegments = root.motionSegments.map((item, index) => {
        const segment = record(item, 'motion segment');
        exactKeys(segment, ['startFrame', 'endFrame', 'startTimeMs', 'endTimeMs', 'durationMs', 'meanDelta', 'peakDelta'], 'motion segment');
        const expected = expectedMotion[index];
        if (integer(segment.startFrame, 'motion start frame', 0, frameCount - 1) !== expected.startFrame ||
            integer(segment.endFrame, 'motion end frame', 0, frameCount - 1) !== expected.endFrame) {
            throw new VideoTutorialError('invalid-output', 'video tutorial motion frames contradict frame deltas');
        }
        closeTime(segment.startTimeMs, expected.startTimeMs, 'motion start time');
        closeTime(segment.endTimeMs, expected.endTimeMs, 'motion end time');
        closeTime(segment.durationMs, expected.durationMs, 'motion duration');
        const meanDelta = finite(segment.meanDelta, 'motion mean delta', 0, 1);
        const peakDelta = finite(segment.peakDelta, 'motion peak delta', 0, 1);
        if (Math.abs(meanDelta - expected.meanDelta) > 0.0000011 || peakDelta !== expected.peakDelta) {
            throw new VideoTutorialError('invalid-output', 'video tutorial motion strength contradicts frame deltas');
        }
        return segment;
    });
    return root;
}
async function jpegDimensions(bytes, maxPixels) {
    try {
        const { default: sharp } = await import('sharp');
        const { data, info } = await sharp(bytes, { limitInputPixels: maxPixels })
            .raw()
            .toBuffer({ resolveWithObject: true });
        if (data.length === 0 || info.width < 1 || info.height < 1) {
            throw new Error('empty JPEG decode');
        }
        return { width: info.width, height: info.height };
    }
    catch {
        throw new VideoTutorialError('invalid-output', 'video tutorial representative frame is not a decodable JPEG');
    }
}
async function parseFrameSelection(value, options, sizeBytes, expectedSha256) {
    const root = record(value, 'frame selection');
    exactKeys(root, ['schemaVersion', 'source', 'video', 'cuts', 'motionSegments', 'frameDelta', 'selection', 'frames', 'images'], 'frame selection');
    if (root.schemaVersion !== 1)
        throw new VideoTutorialError('invalid-output', 'unsupported video tutorial frame schema');
    const source = record(root.source, 'source');
    exactKeys(source, ['name', 'sizeBytes', 'sha256'], 'source');
    if (source.name !== options.source || integer(source.sizeBytes, 'source size') !== sizeBytes || source.sha256 !== expectedSha256) {
        throw new VideoTutorialError('invalid-output', 'video tutorial source identity does not match the input snapshot');
    }
    const video = record(root.video, 'video');
    exactKeys(video, ['width', 'height', 'fps', 'frameCount', 'durationMs', 'timeBasis'], 'video');
    const width = integer(video.width, 'video width', 1, options.maxSide);
    const height = integer(video.height, 'video height', 1, options.maxSide);
    if (width * height > options.maxPixels) {
        throw new VideoTutorialError('invalid-output', 'video tutorial dimensions exceed the configured pixel limit');
    }
    const fps = finite(video.fps, 'video fps', 0.000001, 1000);
    const frameCount = integer(video.frameCount, 'video frame count', 1, options.maxFrames);
    finite(video.durationMs, 'video duration', 0, options.maxDurationMs + 1000);
    if (video.timeBasis !== 'frame-index/fps')
        throw new VideoTutorialError('invalid-output', 'video tutorial time basis is unsupported');
    const closeTime = (actual, expected, label) => {
        if (Math.abs(finite(actual, label, 0, options.maxDurationMs + 1000) - expected) > 0.0011) {
            throw new VideoTutorialError('invalid-output', `video tutorial ${label} is inconsistent with frame timing`);
        }
    };
    closeTime(video.durationMs, frameCount * 1000 / fps, 'video duration');
    if (!Array.isArray(root.cuts))
        throw new VideoTutorialError('invalid-output', 'video tutorial cuts must be an array');
    let previousCut = 0;
    const cuts = root.cuts.map((item, index) => {
        const cut = record(item, 'cut');
        exactKeys(cut, ['frameIndex', 'timeMs', 'delta'], 'cut');
        const frameIndex = integer(cut.frameIndex, 'cut frame', previousCut + 1, frameCount - 1);
        const delta = finite(cut.delta, 'cut delta', CUT_THRESHOLD, 1);
        closeTime(cut.timeMs, frameIndex * 1000 / fps, 'cut time');
        previousCut = frameIndex;
        return cut;
    });
    if (!Array.isArray(root.motionSegments))
        throw new VideoTutorialError('invalid-output', 'video tutorial motion segments must be an array');
    let previousEnd = -1;
    const motionSegments = root.motionSegments.map(item => {
        const segment = record(item, 'motion segment');
        exactKeys(segment, ['startFrame', 'endFrame', 'startTimeMs', 'endTimeMs', 'durationMs', 'meanDelta', 'peakDelta'], 'motion segment');
        const startFrame = integer(segment.startFrame, 'motion start frame', previousEnd + 1, frameCount - 2);
        const endFrame = integer(segment.endFrame, 'motion end frame', startFrame + 1, frameCount - 1);
        if (cuts.some(cut => cut.frameIndex >= startFrame && cut.frameIndex <= endFrame)) {
            throw new VideoTutorialError('invalid-output', 'video tutorial motion segment crosses a hard cut');
        }
        closeTime(segment.startTimeMs, startFrame * 1000 / fps, 'motion start time');
        closeTime(segment.endTimeMs, endFrame * 1000 / fps, 'motion end time');
        closeTime(segment.durationMs, (endFrame - startFrame) * 1000 / fps, 'motion duration');
        const meanDelta = finite(segment.meanDelta, 'motion mean delta', MOTION_THRESHOLD);
        const peakDelta = finite(segment.peakDelta, 'motion peak delta', meanDelta);
        if (meanDelta >= CUT_THRESHOLD || peakDelta >= CUT_THRESHOLD) {
            throw new VideoTutorialError('invalid-output', 'video tutorial motion strength reaches the hard-cut threshold');
        }
        previousEnd = endFrame;
        return segment;
    });
    if (!Array.isArray(root.frameDelta) || root.frameDelta.length !== frameCount - 1) {
        throw new VideoTutorialError('invalid-output', 'video tutorial frame delta sequence is incomplete');
    }
    const frameDelta = root.frameDelta.map((item, index) => {
        const delta = record(item, 'frame delta');
        exactKeys(delta, ['frameIndex', 'timeMs', 'meanAbsDelta'], 'frame delta');
        const frameIndex = index + 1;
        if (integer(delta.frameIndex, 'frame delta index', frameIndex, frameIndex) !== frameIndex) {
            throw new VideoTutorialError('invalid-output', 'frame deltas must be contiguous from frame 1');
        }
        closeTime(delta.timeMs, frameIndex * 1000 / fps, 'frame delta time');
        finite(delta.meanAbsDelta, 'frame delta', 0, 1);
        return delta;
    });
    const expectedCuts = frameDelta.filter(delta => delta.meanAbsDelta >= CUT_THRESHOLD);
    if (root.cuts.length !== expectedCuts.length)
        throw new VideoTutorialError('invalid-output', 'video tutorial cuts do not match frame deltas');
    for (let index = 0; index < expectedCuts.length; index++) {
        const expected = expectedCuts[index];
        if (cuts[index].frameIndex !== expected.frameIndex || cuts[index].delta !== expected.meanAbsDelta || cuts[index].timeMs !== expected.timeMs) {
            throw new VideoTutorialError('invalid-output', 'video tutorial cut evidence contradicts frame deltas');
        }
    }
    const expectedMotion = [];
    let active;
    const finishMotion = () => {
        if (active === undefined)
            return;
        const count = active.endFrame - active.startFrame;
        expectedMotion.push({
            startFrame: active.startFrame,
            endFrame: active.endFrame,
            startTimeMs: Math.round(active.startFrame * 1000 / fps * 1000) / 1000,
            endTimeMs: Math.round(active.endFrame * 1000 / fps * 1000) / 1000,
            durationMs: Math.round(count * 1000 / fps * 1000) / 1000,
            meanDelta: Math.round(active.sumDelta / count * 1000000) / 1000000,
            peakDelta: active.peakDelta,
        });
        active = undefined;
    };
    for (const delta of frameDelta) {
        if (delta.meanAbsDelta >= CUT_THRESHOLD || delta.meanAbsDelta < MOTION_THRESHOLD)
            finishMotion();
        else if (active === undefined)
            active = { startFrame: delta.frameIndex - 1, endFrame: delta.frameIndex, sumDelta: delta.meanAbsDelta, peakDelta: delta.meanAbsDelta };
        else {
            active.endFrame = delta.frameIndex;
            active.sumDelta += delta.meanAbsDelta;
            active.peakDelta = Math.max(active.peakDelta, delta.meanAbsDelta);
        }
    }
    finishMotion();
    if (motionSegments.length !== expectedMotion.length)
        throw new VideoTutorialError('invalid-output', 'video tutorial motion segments do not match frame deltas');
    for (let index = 0; index < expectedMotion.length; index++) {
        const expected = expectedMotion[index];
        const actual = motionSegments[index];
        if (actual.startFrame !== expected.startFrame || actual.endFrame !== expected.endFrame ||
            actual.startTimeMs !== expected.startTimeMs || actual.endTimeMs !== expected.endTimeMs || actual.durationMs !== expected.durationMs ||
            Math.abs(actual.meanDelta - expected.meanDelta) > 0.0000011 || actual.peakDelta !== expected.peakDelta) {
            throw new VideoTutorialError('invalid-output', 'video tutorial motion evidence contradicts frame deltas');
        }
    }
    const selection = record(root.selection, 'selection');
    exactKeys(selection, ['maxFrames', 'maxImageBytes', 'maxTotalImageBytes', 'truncated'], 'selection');
    if (integer(selection.maxFrames, 'selection frame limit', 1, options.maxSelectedFrames) !== options.maxSelectedFrames ||
        integer(selection.maxImageBytes, 'selection image limit', 1, options.maxImageBytes) !== options.maxImageBytes ||
        integer(selection.maxTotalImageBytes, 'selection total limit', 1, options.maxTotalImageBytes) !== options.maxTotalImageBytes ||
        typeof selection.truncated !== 'boolean') {
        throw new VideoTutorialError('invalid-output', 'video tutorial selection limits do not match the request');
    }
    const frames = record(root.frames, 'frames');
    exactKeys(frames, ['selectedCount', 'analysisTruncated', 'nativeReadPreemptible'], 'frames');
    if (typeof frames.analysisTruncated !== 'boolean' || frames.nativeReadPreemptible !== false) {
        throw new VideoTutorialError('invalid-output', 'video tutorial frame boundary flags are malformed');
    }
    const candidates = new Map();
    const add = (frameIndex, reason) => {
        const reasons = candidates.get(frameIndex) ?? [];
        if (!reasons.includes(reason))
            reasons.push(reason);
        candidates.set(frameIndex, reasons);
    };
    add(0, 'first');
    for (const cut of cuts)
        add(cut.frameIndex, 'cut');
    for (const segment of motionSegments) {
        add(segment.startFrame, 'motion-start');
        add(Math.floor((segment.startFrame + segment.endFrame) / 2), 'motion-middle');
        add(segment.endFrame, 'motion-end');
    }
    const priorityRank = {
        first: 0,
        cut: 1,
        'motion-start': 2,
        'motion-middle': 3,
        'motion-end': 4,
    };
    const priority = [...candidates.entries()].sort(([leftFrame, leftReasons], [rightFrame, rightReasons]) => {
        const rank = (reasons) => Math.min(...reasons.map(reason => priorityRank[reason]));
        return rank(leftReasons) - rank(rightReasons) || leftFrame - rightFrame;
    });
    const expected = priority.slice(0, options.maxSelectedFrames);
    const expectedTruncated = priority.length > expected.length;
    if (selection.truncated !== expectedTruncated || integer(frames.selectedCount, 'selected frame count', 1, options.maxSelectedFrames) !== expected.length) {
        throw new VideoTutorialError('invalid-output', 'video tutorial selection count or truncation is inconsistent');
    }
    if (!Array.isArray(root.images) || root.images.length !== expected.length) {
        throw new VideoTutorialError('invalid-output', 'video tutorial representative image sequence is incomplete');
    }
    const ordered = [...expected].sort(([left], [right]) => left - right);
    let totalImageBytes = 0;
    const images = [];
    for (const [index, item] of root.images.entries()) {
        const image = record(item, 'representative frame');
        exactKeys(image, ['frameIndex', 'timeMs', 'reasons', 'width', 'height', 'encoding', 'sha256', 'data'], 'representative frame');
        const [frameIndex, reasons] = ordered[index];
        if (integer(image.frameIndex, 'representative frame index', frameIndex, frameIndex) !== frameIndex ||
            image.encoding !== 'jpeg' || !Array.isArray(image.reasons) || image.reasons.length !== reasons.length ||
            image.reasons.some((reason, reasonIndex) => reason !== reasons[reasonIndex])) {
            throw new VideoTutorialError('invalid-output', 'video tutorial representative frame identity or reasons are inconsistent');
        }
        closeTime(image.timeMs, frameIndex * 1000 / fps, 'representative frame time');
        const encoded = image.data;
        if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > Math.ceil(options.maxImageBytes / 3) * 4 + 4 ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
            throw new VideoTutorialError('invalid-output', 'video tutorial representative frame encoding is malformed');
        }
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.toString('base64') !== encoded || bytes.length > options.maxImageBytes) {
            throw new VideoTutorialError('invalid-output', 'video tutorial representative frame encoding is non-canonical or oversized');
        }
        totalImageBytes += bytes.length;
        if (totalImageBytes > options.maxTotalImageBytes)
            throw new VideoTutorialError('invalid-output', 'video tutorial representative frames exceed the total image limit');
        const dimensions = await jpegDimensions(bytes, options.maxPixels);
        if (dimensions.width !== width || dimensions.height !== height ||
            integer(image.width, 'representative width', 1, options.maxSide) !== dimensions.width ||
            integer(image.height, 'representative height', 1, options.maxSide) !== dimensions.height) {
            throw new VideoTutorialError('invalid-output', 'video tutorial representative frame dimensions contradict JPEG bytes or video metadata');
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        if (image.sha256 !== sha256)
            throw new VideoTutorialError('invalid-output', 'video tutorial representative frame digest does not match JPEG bytes');
        images.push({ frameIndex, timeMs: image.timeMs, reasons: reasons, width: dimensions.width, height: dimensions.height, sha256, encoding: 'jpeg', bytes });
    }
    return {
        schemaVersion: 1,
        source: source,
        video: video,
        cuts,
        motionSegments,
        frameDelta,
        selection: selection,
        frames: frames,
        images,
    };
}
function parseVideoComparison(value, options, reference, candidate) {
    const root = record(value, 'comparison');
    exactKeys(root, ['schemaVersion', 'reference', 'candidate', 'video', 'frames', 'comparison', 'frameDelta'], 'comparison');
    if (root.schemaVersion !== 1)
        throw new VideoTutorialError('invalid-output', 'unsupported video tutorial comparison schema');
    const source = (input, name, bytes) => {
        const item = record(input, 'comparison source');
        exactKeys(item, ['name', 'sizeBytes', 'sha256'], 'comparison source');
        if (item.name !== name || integer(item.sizeBytes, 'comparison source size') !== bytes.length ||
            item.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
            throw new VideoTutorialError('invalid-output', 'video tutorial comparison source identity does not match the input snapshot');
        }
        return item;
    };
    const referenceSource = source(root.reference, options.referenceSource, reference);
    const candidateSource = source(root.candidate, options.candidateSource, candidate);
    const video = record(root.video, 'comparison video');
    exactKeys(video, ['width', 'height', 'fps', 'frameCount', 'durationMs', 'timeBasis'], 'comparison video');
    const width = integer(video.width, 'comparison video width', 1, options.maxSide);
    const height = integer(video.height, 'comparison video height', 1, options.maxSide);
    if (width * height > options.maxPixels) {
        throw new VideoTutorialError('invalid-output', 'video tutorial comparison dimensions exceed the configured pixel limit');
    }
    const fps = finite(video.fps, 'comparison video fps', 0.000001, 1000);
    const frameCount = integer(video.frameCount, 'comparison frame count', 1, options.maxFrames);
    if (video.timeBasis !== 'frame-index/fps') {
        throw new VideoTutorialError('invalid-output', 'video tutorial comparison time basis is unsupported');
    }
    const closeNumber = (actual, expected, label) => {
        const numeric = finite(actual, label, 0, 1);
        if (Math.abs(numeric - expected) > 0.0000000000011) {
            throw new VideoTutorialError('invalid-output', `video tutorial comparison ${label} contradicts frame evidence`);
        }
        return numeric;
    };
    const closeTime = (actual, expected, label) => {
        if (Math.abs(finite(actual, label, 0, options.maxDurationMs + 1000) - expected) > 0.0011) {
            throw new VideoTutorialError('invalid-output', `video tutorial comparison ${label} contradicts frame timing`);
        }
    };
    closeTime(video.durationMs, frameCount * 1000 / fps, 'duration');
    const frames = record(root.frames, 'comparison frames');
    exactKeys(frames, ['comparedFrames', 'nativeReadPreemptible'], 'comparison frames');
    if (integer(frames.comparedFrames, 'compared frame count', frameCount, frameCount) !== frameCount ||
        frames.nativeReadPreemptible !== false) {
        throw new VideoTutorialError('invalid-output', 'video tutorial comparison frame boundary evidence is inconsistent');
    }
    if (!Array.isArray(root.frameDelta) || root.frameDelta.length !== frameCount) {
        throw new VideoTutorialError('invalid-output', 'video tutorial comparison frame sequence is incomplete');
    }
    const frameDelta = root.frameDelta.map((input, index) => {
        const item = record(input, 'comparison frame delta');
        exactKeys(item, ['frameIndex', 'timeMs', 'meanAbsDelta', 'differentPixelRatio', 'identical'], 'comparison frame delta');
        if (integer(item.frameIndex, 'comparison frame index', index, index) !== index) {
            throw new VideoTutorialError('invalid-output', 'video tutorial comparison frames must be contiguous from frame zero');
        }
        closeTime(item.timeMs, index * 1000 / fps, 'frame time');
        const meanAbsDelta = finite(item.meanAbsDelta, 'comparison mean delta', 0, 1);
        const differentPixelRatio = finite(item.differentPixelRatio, 'comparison different pixel ratio', 0, 1);
        const expectedIdentical = meanAbsDelta === 0 && differentPixelRatio === 0;
        if (meanAbsDelta > differentPixelRatio + 0.0000000000011 || item.identical !== expectedIdentical) {
            throw new VideoTutorialError('invalid-output', 'video tutorial comparison frame identity contradicts its pixel metrics');
        }
        return {
            frameIndex: index,
            timeMs: item.timeMs,
            meanAbsDelta,
            differentPixelRatio,
            identical: expectedIdentical,
        };
    });
    const differing = frameDelta.filter(item => !item.identical).map(item => item.frameIndex);
    const peak = frameDelta.reduce((best, item) => item.meanAbsDelta > best.meanAbsDelta ? item : best);
    const comparison = record(root.comparison, 'comparison aggregate');
    exactKeys(comparison, [
        'metric', 'exactFrameCount', 'differingFrameCount', 'firstDifferenceFrame', 'lastDifferenceFrame',
        'meanFrameDelta', 'peakFrameDelta', 'peakFrameIndex', 'meanDifferentPixelRatio',
    ], 'comparison aggregate');
    if (comparison.metric !== 'bgr-mean-absolute-delta/255' ||
        integer(comparison.exactFrameCount, 'exact comparison frame count', 0, frameCount) !== frameCount - differing.length ||
        integer(comparison.differingFrameCount, 'differing comparison frame count', 0, frameCount) !== differing.length ||
        integer(comparison.peakFrameIndex, 'peak comparison frame index', 0, frameCount - 1) !== peak.frameIndex ||
        comparison.firstDifferenceFrame !== (differing[0] ?? null) || comparison.lastDifferenceFrame !== (differing.at(-1) ?? null)) {
        throw new VideoTutorialError('invalid-output', 'video tutorial comparison aggregate contradicts frame identities');
    }
    closeNumber(comparison.peakFrameDelta, peak.meanAbsDelta, 'peak frame delta');
    closeNumber(comparison.meanFrameDelta, frameDelta.reduce((sum, item) => sum + item.meanAbsDelta, 0) / frameCount, 'mean frame delta');
    closeNumber(comparison.meanDifferentPixelRatio, frameDelta.reduce((sum, item) => sum + item.differentPixelRatio, 0) / frameCount, 'mean different pixel ratio');
    return {
        schemaVersion: 1,
        reference: referenceSource,
        candidate: candidateSource,
        video: video,
        frames: frames,
        comparison: comparison,
        frameDelta,
    };
}
function pythonFailure(stderr) {
    try {
        const value = JSON.parse(stderr.trim());
        if (typeof value.error?.kind === 'string' && typeof value.error.message === 'string') {
            return new VideoTutorialError(value.error.kind, value.error.message);
        }
    }
    catch {
        // Fall through to a bounded diagnostic when the child did not emit the structured error.
    }
    return new VideoTutorialError('runtime-failure', stderr.trim().slice(-1024) || 'video tutorial Python process failed');
}
function runPython(mode, snapshot, candidateSnapshot, options, temporaryRoot) {
    return new Promise((resolveAnalysis, reject) => {
        const args = mode === 'compare'
            ? ['-m', 'dsh_physical.video_tutorial', 'compare', JSON.stringify(options), join(temporaryRoot, 'reference.bin'), join(temporaryRoot, 'candidate.bin')]
            : ['-m', 'dsh_physical.video_tutorial', mode, JSON.stringify(options)];
        const child = spawn(resolvePythonBin(), args, {
            cwd: PYTHON_ROOT,
            env: {
                ...process.env,
                DSH_FORCE_LEGACY_SYSTEM: '1',
                TMPDIR: temporaryRoot,
                TEMP: temporaryRoot,
                TMP: temporaryRoot,
            },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            shell: false,
        });
        let stdout = '';
        let stderr = '';
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let timedOut = false;
        let settled = false;
        let closed = false;
        let primaryError;
        let killFallback;
        let deadlineTimer;
        const closeStdio = () => {
            for (const stream of [child.stdin, child.stdout, child.stderr]) {
                try {
                    stream?.destroy();
                }
                catch { /* best-effort parent-side pipe cleanup */ }
            }
        };
        const settle = (error, result) => {
            if (settled)
                return;
            settled = true;
            if (deadlineTimer !== undefined)
                clearTimeout(deadlineTimer);
            if (killFallback !== undefined)
                clearTimeout(killFallback);
            if (error) {
                closeStdio();
                reject(error);
            }
            else
                resolveAnalysis(result);
        };
        const requestStop = (error) => {
            if (closed || settled || primaryError !== undefined)
                return;
            primaryError = error;
            try {
                child.kill('SIGTERM');
            }
            catch { /* best-effort signal */ }
            // A descendant may inherit the pipe write ends. Closing the parent read
            // ends prevents 'close' from waiting on that descendant after direct exit.
            closeStdio();
            if (settled || closed)
                return;
            if (killFallback === undefined) {
                killFallback = setTimeout(() => {
                    if (!closed && !settled) {
                        try {
                            child.kill('SIGKILL');
                        }
                        catch { /* best-effort signal */ }
                    }
                }, 500);
            }
        };
        const fail = (error) => {
            if (closed)
                settle(error);
            else
                requestStop(error);
        };
        const timeoutError = () => new VideoTutorialError('timeout', `video tutorial analysis timed out after ${options.timeoutMs}ms`);
        child.stdout?.on('data', (chunk) => {
            if (settled || primaryError !== undefined)
                return;
            stdoutBytes += chunk.length;
            if (stdoutBytes > (mode === 'frames' ? MAX_FRAME_OUTPUT_BYTES : MAX_OUTPUT_BYTES)) {
                requestStop(new VideoTutorialError('output-limit', 'video tutorial output exceeded the bounded channel'));
                return;
            }
            stdout += chunk.toString('utf8');
        });
        child.stderr?.on('data', (chunk) => {
            if (settled || primaryError !== undefined)
                return;
            stderrBytes += chunk.length;
            if (stderrBytes > MAX_STDERR_BYTES) {
                requestStop(new VideoTutorialError('output-limit', 'video tutorial diagnostics exceeded the bounded channel'));
                return;
            }
            stderr += chunk.toString('utf8');
        });
        child.stdin?.on('error', (error) => {
            if (!timedOut)
                fail(new VideoTutorialError('stdin-failure', `video tutorial stdin failed: ${error.message}`));
        });
        child.on('error', (error) => {
            fail(new VideoTutorialError('runtime-unavailable', `video tutorial Python process could not start: ${error.message}`));
        });
        child.once('exit', (code, signal) => {
            // 'close' also waits for stdio EOF. On an already-failed run a descendant
            // may keep those pipe write handles open after the direct child exits.
            if (primaryError !== undefined) {
                closed = true;
                settle(primaryError);
            }
        });
        child.on('close', (code) => {
            closed = true;
            if (settled)
                return;
            if (primaryError !== undefined) {
                settle(primaryError);
                return;
            }
            if (code !== 0) {
                settle(pythonFailure(stderr));
                return;
            }
            try {
                const expectedSha256 = createHash('sha256').update(snapshot).digest('hex');
                const parsed = JSON.parse(stdout);
                void (async () => {
                    try {
                        const result = mode === 'compare'
                            ? parseVideoComparison(parsed, options, snapshot, candidateSnapshot)
                            : mode === 'frames'
                                ? parseFrameSelection(parsed, options, snapshot.length, expectedSha256)
                                : parseAnalysis(parsed, options, snapshot.length, expectedSha256);
                        settle(undefined, result);
                    }
                    catch (error) {
                        settle(error instanceof Error ? error : new VideoTutorialError('invalid-output', 'malformed video tutorial output'));
                    }
                })();
            }
            catch (error) {
                settle(error instanceof Error ? error : new VideoTutorialError('invalid-output', 'malformed video tutorial output'));
            }
        });
        deadlineTimer = setTimeout(() => {
            if (settled || primaryError !== undefined)
                return;
            timedOut = true;
            requestStop(timeoutError());
        }, options.timeoutMs);
        if (mode === 'compare')
            child.stdin?.end();
        else
            child.stdin?.end(snapshot);
    });
}
export async function analyzeVideoTutorial(bytes, options) {
    const validated = validateOptions(options);
    if (!(bytes instanceof Uint8Array)) {
        throw new VideoTutorialError('invalid-input', 'video tutorial bytes input must be a Uint8Array');
    }
    if (bytes.byteLength === 0) {
        throw new VideoTutorialError('invalid-input', 'video tutorial bytes input is empty');
    }
    if (bytes.byteLength > validated.maxBytes) {
        throw new VideoTutorialError('byte-limit', `video tutorial input exceeds ${validated.maxBytes} byte limit`);
    }
    const snapshot = Buffer.from(bytes);
    const temporaryRoot = await mkdtemp(join(tmpdir(), 'dsh-video-analysis-'));
    try {
        return await runPython('analysis', snapshot, undefined, validated, temporaryRoot);
    }
    finally {
        await rm(temporaryRoot, { recursive: true, force: true });
    }
}
export async function extractVideoTutorialFrames(bytes, options) {
    const validated = validateFrameOptions(options);
    if (!(bytes instanceof Uint8Array)) {
        throw new VideoTutorialError('invalid-input', 'video tutorial bytes input must be a Uint8Array');
    }
    if (bytes.byteLength === 0) {
        throw new VideoTutorialError('invalid-input', 'video tutorial bytes input is empty');
    }
    if (bytes.byteLength > validated.maxBytes) {
        throw new VideoTutorialError('byte-limit', `video tutorial input exceeds ${validated.maxBytes} byte limit`);
    }
    const snapshot = Buffer.from(bytes);
    const temporaryRoot = await mkdtemp(join(tmpdir(), 'dsh-video-analysis-'));
    try {
        return await runPython('frames', snapshot, undefined, validated, temporaryRoot);
    }
    finally {
        await rm(temporaryRoot, { recursive: true, force: true });
    }
}
export async function compareVideoTutorial(referenceBytes, candidateBytes, options) {
    const validated = validateCompareOptions(options);
    const snapshot = (bytes, label) => {
        if (!(bytes instanceof Uint8Array)) {
            throw new VideoTutorialError('invalid-input', `video tutorial ${label} bytes input must be a Uint8Array`);
        }
        if (bytes.byteLength === 0) {
            throw new VideoTutorialError('invalid-input', `video tutorial ${label} bytes input is empty`);
        }
        if (bytes.byteLength > validated.maxBytes) {
            throw new VideoTutorialError('byte-limit', `video tutorial ${label} input exceeds ${validated.maxBytes} byte limit`);
        }
        return Buffer.from(bytes);
    };
    const reference = snapshot(referenceBytes, 'reference');
    const candidate = snapshot(candidateBytes, 'candidate');
    const temporaryRoot = await mkdtemp(join(tmpdir(), 'dsh-video-comparison-'));
    try {
        const referencePath = join(temporaryRoot, 'reference.bin');
        const candidatePath = join(temporaryRoot, 'candidate.bin');
        await Promise.all([writeFile(referencePath, reference), writeFile(candidatePath, candidate)]);
        return await runPython('compare', reference, candidate, validated, temporaryRoot);
    }
    finally {
        await rm(temporaryRoot, { recursive: true, force: true });
    }
}
