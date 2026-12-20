import { createHash } from 'node:crypto';

const MAX_TRACKS = 32;
const MAX_SEGMENTS_PER_TRACK = 1_024;
const MAX_TOTAL_SEGMENTS = 8_192;
const MAX_CLIPS = 4_096;
const MAX_DURATION_FRAMES = 10_000_000;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_TRANSITIONS = 256;

export type ShotcutProjectSegment =
  | { kind: 'blank'; lengthFrames: number }
  | { kind: 'clip'; resource: string; sourceInFrame: number; sourceOutFrame: number };

export interface ShotcutProjectTransition {
  kind: 'dissolve';
  startFrame: number;
  endFrame: number;
  aTrack: number;
  bTrack: number;
}

export interface ShotcutProjectTrack {
  segments: ShotcutProjectSegment[];
}

export interface ShotcutProjectProfile {
  width: number;
  height: number;
  fps: number;
}

export interface ShotcutProjectPlan {
  schemaVersion: 1;
  profile: ShotcutProjectProfile;
  tracks: ShotcutProjectTrack[];
  transitions?: ShotcutProjectTransition[];
}

export interface ShotcutMltProject {
  schemaVersion: 1;
  format: 'mlt-xml';
  xml: string;
  sha256: string;
  summary: {
    trackCount: number;
    clipCount: number;
    blankCount: number;
    transitionCount: number;
    durationFrames: number;
    durationMs: number;
  };
  boundaries: {
    inferredEditing: false;
    exactVfrPts: false;
    shotcutTask055Complete: false;
  };
}

export class ShotcutProjectError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = 'ShotcutProjectError';
    this.kind = kind;
  }
}

function fail(message: string): never {
  throw new ShotcutProjectError('invalid-plan', message);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`unexpected ${label} field: ${key}`);
  }
}

function integer(value: unknown, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    fail(`${label} must be an integer from ${minimum} to ${maximum}`);
  }
  return value as number;
}

function xmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function validXmlCodePoints(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || code > 0xfffd) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = value.charCodeAt(++index);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function resourcePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4_096 || value.trim() !== value) {
    fail('clip resource must be a trimmed path of at most 4096 characters');
  }
  if (!validXmlCodePoints(value) || /[\u0000-\u001f\u007f]/.test(value)) fail('clip resource contains invalid XML characters');
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value) && !/^[a-zA-Z]:[\\/]/.test(value)) {
    fail('clip resource must be a local path, not a URI');
  }
  return value;
}

function gcd(left: number, right: number): number {
  return right === 0 ? left : gcd(right, left % right);
}

interface ValidatedPlan {
  profile: ShotcutProjectProfile;
  tracks: ShotcutProjectSegment[][];
  transitions: ShotcutProjectTransition[];
  resources: string[];
  durationFrames: number;
  clipCount: number;
  blankCount: number;
}

function validatePlan(input: unknown): ValidatedPlan {
  const plan = record(input, 'project plan');
  exactKeys(plan, ['schemaVersion', 'profile', 'tracks', 'transitions'], 'project plan');
  if (plan.schemaVersion !== 1) fail('project plan schemaVersion must be 1');
  const profileInput = record(plan.profile, 'profile');
  exactKeys(profileInput, ['width', 'height', 'fps'], 'profile');
  const width = integer(profileInput.width, 'profile.width', 1, 16_384);
  const height = integer(profileInput.height, 'profile.height', 1, 16_384);
  if (width * height > 33_000_000) fail('profile exceeds the pixel limit');
  const fps = profileInput.fps;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps < 1 || fps > 240 ||
      (String(fps).split('.')[1]?.length ?? 0) > 6) {
    fail('profile.fps must be finite, from 1 to 240, with at most 6 decimal places');
  }
  if (!Array.isArray(plan.tracks) || plan.tracks.length < 1 || plan.tracks.length > MAX_TRACKS) {
    fail(`project track limit is ${MAX_TRACKS}; at least one track is required`);
  }

  const tracks: ShotcutProjectSegment[][] = [];
  const clipRanges: Array<Array<[number, number]>> = [];
  const resources: string[] = [];
  const resourceIds = new Map<string, string>();
  let totalSegments = 0;
  let clipCount = 0;
  let blankCount = 0;
  let durationFrames = 0;
  for (let trackIndex = 0; trackIndex < plan.tracks.length; trackIndex++) {
    const track = record(plan.tracks[trackIndex], `track ${trackIndex}`);
    exactKeys(track, ['segments'], `track ${trackIndex}`);
    if (!Array.isArray(track.segments) || track.segments.length < 1 || track.segments.length > MAX_SEGMENTS_PER_TRACK) {
      fail(`track ${trackIndex} segment count must be from 1 to ${MAX_SEGMENTS_PER_TRACK}`);
    }
    totalSegments += track.segments.length;
    if (totalSegments > MAX_TOTAL_SEGMENTS) fail(`project exceeds the ${MAX_TOTAL_SEGMENTS} segment limit`);
    let trackDuration = 0;
    const clipIntervals: Array<[number, number]> = [];
    const segments: ShotcutProjectSegment[] = [];
    for (let segmentIndex = 0; segmentIndex < track.segments.length; segmentIndex++) {
      const label = `track ${trackIndex} segment ${segmentIndex}`;
      const segment = record(track.segments[segmentIndex], label);
      if (segment.kind === 'blank') {
        exactKeys(segment, ['kind', 'lengthFrames'], label);
        const lengthFrames = integer(segment.lengthFrames, `${label}.lengthFrames`, 1, MAX_DURATION_FRAMES);
        trackDuration += lengthFrames;
        if (trackDuration > MAX_DURATION_FRAMES) fail('project exceeds the duration limit');
        blankCount++;
        segments.push({ kind: 'blank', lengthFrames });
      } else if (segment.kind === 'clip') {
        exactKeys(segment, ['kind', 'resource', 'sourceInFrame', 'sourceOutFrame'], label);
        const resource = resourcePath(segment.resource);
        const sourceInFrame = integer(segment.sourceInFrame, `${label}.sourceInFrame`, 0, 1_000_000_000);
        const sourceOutFrame = integer(segment.sourceOutFrame, `${label}.sourceOutFrame`, 1, 1_000_000_001);
        if (sourceOutFrame <= sourceInFrame) fail(`${label}.sourceOutFrame must be after sourceInFrame`);
        const lengthFrames = sourceOutFrame - sourceInFrame;
        trackDuration += lengthFrames;
        clipIntervals.push([trackDuration - lengthFrames, trackDuration - 1]);
        if (trackDuration > MAX_DURATION_FRAMES) fail('project exceeds the duration limit');
        clipCount++;
        if (clipCount > MAX_CLIPS) fail(`project exceeds the ${MAX_CLIPS} clip limit`);
        if (!resourceIds.has(resource)) {
          resourceIds.set(resource, `producer${resources.length}`);
          resources.push(resource);
        }
        segments.push({ kind: 'clip', resource, sourceInFrame, sourceOutFrame });
      } else {
        fail(`${label}.kind must be blank or clip`);
      }
    }
    tracks.push(segments);
    clipRanges.push(clipIntervals);
    durationFrames = Math.max(durationFrames, trackDuration);
  }

  const transitionsInput = plan.transitions;
  if (transitionsInput !== undefined && !Array.isArray(transitionsInput)) fail('transitions must be an array');
  const transitionInputs = transitionsInput ?? [];
  if (transitionInputs.length > MAX_TRANSITIONS) fail(`project transition limit is ${MAX_TRANSITIONS}`);
  const transitions: ShotcutProjectTransition[] = [];
  for (let index = 0; index < transitionInputs.length; index++) {
    const label = `transition ${index}`;
    const transition = record(transitionInputs[index], label);
    exactKeys(transition, ['kind', 'startFrame', 'endFrame', 'aTrack', 'bTrack'], label);
    if (transition.kind !== 'dissolve') fail(`${label}.kind must be dissolve`);
    const startFrame = integer(transition.startFrame, `${label}.startFrame`, 0, MAX_DURATION_FRAMES - 1);
    const endFrame = integer(transition.endFrame, `${label}.endFrame`, 0, MAX_DURATION_FRAMES - 1);
    if (endFrame < startFrame) fail(`${label}.endFrame must not precede startFrame`);
    if (endFrame >= durationFrames) fail(`${label}.endFrame must be inside the project timeline`);
    const aTrack = integer(transition.aTrack, `${label}.aTrack`, 0, tracks.length - 1);
    const bTrack = integer(transition.bTrack, `${label}.bTrack`, 0, tracks.length - 1);
    if (bTrack !== aTrack + 1) fail(`${label} tracks must be adjacent in bottom-to-top order`);
    for (const track of [aTrack, bTrack]) {
      if (!clipRanges[track]!.some(([start, end]) => startFrame >= start && endFrame <= end)) {
        fail(`${label} requires a real clip covering every frame on track ${track}`);
      }
    }
    if (transitions.some(other => other.aTrack === aTrack && other.bTrack === bTrack &&
        startFrame <= other.endFrame && endFrame >= other.startFrame)) {
      fail(`${label} must not overlap another transition on the same track pair`);
    }
    transitions.push({ kind: 'dissolve', startFrame, endFrame, aTrack, bTrack });
  }
  return {
    profile: { width, height, fps },
    tracks,
    transitions,
    resources,
    durationFrames,
    clipCount,
    blankCount,
  };
}

export function compileShotcutProject(input: ShotcutProjectPlan): ShotcutMltProject {
  const plan = validatePlan(input);
  const { width, height, fps } = plan.profile;
  const divisor = gcd(width, height);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mlt>',
    `  <profile width="${width}" height="${height}" fps="${fps}" display_aspect_num="${width / divisor}" display_aspect_den="${height / divisor}" sample_aspect_num="1" sample_aspect_den="1"/>`,
  ];
  for (let index = 0; index < plan.resources.length; index++) {
    lines.push(
      `  <producer id="producer${index}">`,
      `    <property name="resource">${xmlText(plan.resources[index])}</property>`,
      '    <property name="mlt_service">avformat</property>',
      '  </producer>',
    );
  }
  for (let trackIndex = 0; trackIndex < plan.tracks.length; trackIndex++) {
    lines.push(`  <playlist id="playlist${trackIndex}">`);
    for (const segment of plan.tracks[trackIndex]) {
      if (segment.kind === 'blank') {
        lines.push(`    <blank length="${segment.lengthFrames}"/>`);
      } else {
        const producer = plan.resources.indexOf(segment.resource);
        lines.push(`    <entry producer="producer${producer}" in="${segment.sourceInFrame}" out="${segment.sourceOutFrame - 1}"/>`);
      }
    }
    lines.push('  </playlist>');
  }
  lines.push(
    `  <tractor id="tractor0" in="0" out="${plan.durationFrames - 1}">`,
    `    <multitrack id="multitrack0">`,
  );
  for (let trackIndex = 0; trackIndex < plan.tracks.length; trackIndex++) {
    lines.push(`      <track producer="playlist${trackIndex}"/>`);
  }
  lines.push('    </multitrack>');
  for (let index = 0; index < plan.transitions.length; index++) {
    const transition = plan.transitions[index]!;
    const attributes = `id="transition${index * 2}" in="${transition.startFrame}" out="${transition.endFrame}"`;
    lines.push(
      `      <transition ${attributes}>`,
      `        <property name="a_track">${transition.aTrack}</property>`,
      `        <property name="b_track">${transition.bTrack}</property>`,
      '        <property name="mlt_service">luma</property>',
      '      </transition>',
      `      <transition id="transition${index * 2 + 1}" in="${transition.startFrame}" out="${transition.endFrame}">`,
      `        <property name="a_track">${transition.aTrack}</property>`,
      `        <property name="b_track">${transition.bTrack}</property>`,
      '        <property name="mlt_service">mix</property>',
      '        <property name="start">0.0</property>',
      '        <property name="end">1.0</property>',
      '      </transition>',
    );
  }
  lines.push('  </tractor>', '</mlt>');
  const xml = `${lines.join('\n')}\n`;
  if (Buffer.byteLength(xml, 'utf8') > MAX_XML_BYTES) fail(`project exceeds the ${MAX_XML_BYTES} byte XML limit`);
  return {
    schemaVersion: 1,
    format: 'mlt-xml',
    xml,
    sha256: createHash('sha256').update(xml).digest('hex'),
    summary: {
      trackCount: plan.tracks.length,
      clipCount: plan.clipCount,
      blankCount: plan.blankCount,
      transitionCount: plan.transitions.length,
      durationFrames: plan.durationFrames,
      durationMs: Math.round(plan.durationFrames * 1_000_000 / fps) / 1_000,
    },
    boundaries: {
      inferredEditing: false,
      exactVfrPts: false,
      shotcutTask055Complete: false,
    },
  };
}
