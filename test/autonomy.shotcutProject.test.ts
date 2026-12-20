import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { resolvePythonBin } from '../src/physicalExecution/pythonBin.ts';
import {
  compileShotcutProject,
  ShotcutProjectError,
  type ShotcutProjectPlan,
  type ShotcutProjectTrack,
} from '../src/autonomy/shotcutProject.ts';

const validPlan = (): ShotcutProjectPlan => ({
  schemaVersion: 1,
  profile: { width: 1920, height: 1080, fps: 30 },
  tracks: [{
    segments: [
      { kind: 'blank', lengthFrames: 2 },
      {
        kind: 'clip',
        resource: 'C:\\Clips\\A&B "<intro>.mp4',
        sourceInFrame: 5,
        sourceOutFrame: 35,
      },
      { kind: 'blank', lengthFrames: 4 },
    ],
  }],
});

const dissolvePlan = (): ShotcutProjectPlan => ({
  schemaVersion: 1,
  profile: { width: 1920, height: 1080, fps: 30 },
  tracks: [
    { segments: [{ kind: 'clip', resource: 'C:\\Clips\\before.mp4', sourceInFrame: 0, sourceOutFrame: 100 }] },
    { segments: [
      { kind: 'blank', lengthFrames: 50 },
      { kind: 'clip', resource: 'C:\\Clips\\after.mp4', sourceInFrame: 0, sourceOutFrame: 60 },
    ] },
  ],
  transitions: [{ kind: 'dissolve', startFrame: 50, endFrame: 74, aTrack: 0, bTrack: 1 }],
});

test('Shotcut MLT 编译器把显式 dissolve 编译为官方 luma 与 mix 双转场', () => {
  const result = compileShotcutProject(dissolvePlan());
  assert.equal(result.summary.transitionCount, 1);
  assert.equal(result.summary.durationFrames, 110);
  const transitionBlocks = result.xml.match(/      <transition id="transition\d+" in="50" out="74">[\s\S]*?      <\/transition>/g) ?? [];
  assert.equal(transitionBlocks.length, 2);
  assert.match(transitionBlocks[0]!, /<property name="a_track">0<\/property>/);
  assert.match(transitionBlocks[0]!, /<property name="b_track">1<\/property>/);
  assert.match(transitionBlocks[0]!, /<property name="mlt_service">luma<\/property>/);
  assert.doesNotMatch(transitionBlocks[0]!, /<property name="resource">/);
  assert.match(transitionBlocks[1]!, /<property name="a_track">0<\/property>/);
  assert.match(transitionBlocks[1]!, /<property name="b_track">1<\/property>/);
  assert.match(transitionBlocks[1]!, /<property name="mlt_service">mix<\/property>/);
  assert.match(transitionBlocks[1]!, /<property name="start">0\.0<\/property>/);
  assert.match(transitionBlocks[1]!, /<property name="end">1\.0<\/property>/);
  assert.ok(result.xml.indexOf('</multitrack>') < result.xml.indexOf('<transition id='));
  assert.equal(result.boundaries.shotcutTask055Complete, false);
});

test('Shotcut dissolve MLT 可由独立 XML 解析器还原双转场结构', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-shotcut-dissolve-xml-'));
  try {
    const path = join(directory, 'project.mlt');
    const result = compileShotcutProject(dissolvePlan());
    await writeFile(path, result.xml, 'utf8');
    const script = [
      'import sys, xml.etree.ElementTree as ET',
      'root = ET.parse(sys.argv[1]).getroot()',
      'tractor = root.find("tractor")',
      'transitions = tractor.findall("transition")',
      'assert len(transitions) == 2',
      'assert [item.attrib for item in transitions] == [',
      '    {"id": "transition0", "in": "50", "out": "74"},',
      '    {"id": "transition1", "in": "50", "out": "74"},',
      ']',
      'assert [[[p.attrib["name"], p.text] for p in item.findall("property")] for item in transitions] == [',
      '    [["a_track", "0"], ["b_track", "1"], ["mlt_service", "luma"]],',
      '    [["a_track", "0"], ["b_track", "1"], ["mlt_service", "mix"], ["start", "0.0"], ["end", "1.0"]],',
      ']',
      'assert [item.attrib for item in tractor.findall("multitrack/track")] == [',
      '    {"producer": "playlist0"}, {"producer": "playlist1"},',
      ']',
    ].join('\n');
    await promisify(execFile)(resolvePythonBin(), ['-c', script, path]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Shotcut MLT 编译器拒绝无片段覆盖、非法轨道、越界与重叠 dissolve', () => {
  const cases: Array<[() => unknown, RegExp]> = [
    [() => ({ ...dissolvePlan(), transitions: {} }), /transitions must be an array/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], kind: 'wipe' }] }), /kind must be dissolve/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], extra: true }] }), /unexpected transition \d+ field/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], startFrame: -1 }] }), /startFrame/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], endFrame: 110 }] }), /endFrame/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], aTrack: -1 }] }), /aTrack/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], aTrack: 0, bTrack: 0 }] }), /adjacent/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], aTrack: 0, bTrack: 2 }] }), /bTrack/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], startFrame: 49, endFrame: 50 }] }), /real clip/],
    [() => ({ ...dissolvePlan(), transitions: [{ ...dissolvePlan().transitions![0], startFrame: 100, endFrame: 101 }] }), /real clip/],
    [() => ({ ...dissolvePlan(), transitions: [
      { kind: 'dissolve', startFrame: 50, endFrame: 74, aTrack: 0, bTrack: 1 },
      { kind: 'dissolve', startFrame: 74, endFrame: 80, aTrack: 0, bTrack: 1 },
    ] }), /overlap/],
  ];
  for (const [makeCase, expected] of cases) {
    assert.throws(() => compileShotcutProject(makeCase() as ShotcutProjectPlan), expected);
  }
});

test('Shotcut dissolve 执行 256/257 个精确容量界', () => {
  const plan: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: [
      { segments: [{ kind: 'clip', resource: 'C:\\Clips\\a.mp4', sourceInFrame: 0, sourceOutFrame: 256 }] },
      { segments: [{ kind: 'clip', resource: 'C:\\Clips\\b.mp4', sourceInFrame: 0, sourceOutFrame: 256 }] },
    ],
    transitions: Array.from({ length: 256 }, (_, startFrame) => ({
      kind: 'dissolve' as const, startFrame, endFrame: startFrame, aTrack: 0, bTrack: 1,
    })),
  };
  const allowed = compileShotcutProject(plan);
  assert.equal(allowed.summary.transitionCount, 256);
  assert.equal((allowed.xml.match(/<transition id=/g) ?? []).length, 512);
  plan.transitions!.push({ kind: 'dissolve', startFrame: 256, endFrame: 256, aTrack: 0, bTrack: 1 });
  assert.throws(() => compileShotcutProject(plan), /transition limit/);
});

test('Shotcut dissolve 允许从第 0 帧开始的单帧区间', () => {
  const plan: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 1 },
    tracks: [
      { segments: [{ kind: 'clip', resource: 'C:\\Clips\\a.mp4', sourceInFrame: 0, sourceOutFrame: 1 }] },
      { segments: [{ kind: 'clip', resource: 'C:\\Clips\\b.mp4', sourceInFrame: 0, sourceOutFrame: 1 }] },
    ],
    transitions: [{ kind: 'dissolve', startFrame: 0, endFrame: 0, aTrack: 0, bTrack: 1 }],
  };
  const result = compileShotcutProject(plan);
  assert.equal(result.summary.durationMs, 1000);
  assert.match(result.xml, /<transition id="transition0" in="0" out="0">/);
});

test('Shotcut profile 与逐轨/总片段容量接受精确上界并拒绝越界', () => {
  for (const profile of [
    { width: 16_384, height: 1, fps: 1 },
    { width: 1, height: 16_384, fps: 240 },
    { width: 1920, height: 1080, fps: 1.123456 },
  ]) {
    assert.equal(compileShotcutProject({ ...validPlan(), profile }).schemaVersion, 1);
  }

  const perTrack: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: [{ segments: Array.from({ length: 1024 }, () => ({ kind: 'blank' as const, lengthFrames: 1 })) }],
  };
  assert.equal(compileShotcutProject(perTrack).summary.blankCount, 1024);
  perTrack.tracks[0].segments.push({ kind: 'blank', lengthFrames: 1 });
  assert.throws(() => compileShotcutProject(perTrack), /segment count/);

  const total: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: Array.from({ length: 8 }, () => ({
      segments: Array.from({ length: 1024 }, () => ({ kind: 'blank' as const, lengthFrames: 1 })),
    })),
  };
  assert.equal(compileShotcutProject(total).summary.blankCount, 8192);
  total.tracks.push({ segments: [{ kind: 'blank', lengthFrames: 1 }] });
  assert.throws(() => compileShotcutProject(total), /8192 segment limit/);
});

test('Shotcut clip 容量接受 4096 个并拒绝第 4097 个', () => {
  const track = (): ShotcutProjectTrack => ({
    segments: Array.from({ length: 1024 }, () => ({
      kind: 'clip' as const, resource: 'C:\\Clips\\shared.mp4', sourceInFrame: 0, sourceOutFrame: 1,
    })),
  });
  const plan: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: [track(), track(), track(), track()],
  };
  const result = compileShotcutProject(plan);
  assert.equal(result.summary.clipCount, 4096);
  assert.equal((result.xml.match(/<producer id=/g) ?? []).length, 1);
  plan.tracks.push(track());
  assert.throws(() => compileShotcutProject(plan), /4096 clip limit/);
});

test('Shotcut 保留合法非 BMP 资源字符', () => {
  const plan = validPlan();
  const clip = plan.tracks[0].segments[1];
  if (clip.kind !== 'clip') throw new Error('fixture');
  clip.resource = 'C:\\Clips\\😀.mp4';
  assert.ok(compileShotcutProject(plan).xml.includes('<property name="resource">C:\\Clips\\😀.mp4</property>'));
});

test('Shotcut 轨道与时长容量接受精确上界并拒绝越界', () => {
  const tracks: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: Array.from({ length: 32 }, () => ({ segments: [{ kind: 'blank' as const, lengthFrames: 1 }] })),
  };
  assert.equal(compileShotcutProject(tracks).summary.trackCount, 32);
  tracks.tracks.push({ segments: [{ kind: 'blank', lengthFrames: 1 }] });
  assert.throws(() => compileShotcutProject(tracks), /track limit/);

  const duration: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: [{ segments: [{ kind: 'blank', lengthFrames: 10_000_000 }] }],
  };
  assert.equal(compileShotcutProject(duration).summary.durationFrames, 10_000_000);
  duration.tracks[0].segments = [
    { kind: 'blank', lengthFrames: 10_000_000 },
    { kind: 'blank', lengthFrames: 1 },
  ];
  assert.throws(() => compileShotcutProject(duration), /duration limit/);
});

test('Shotcut dissolve 允许覆盖工程最后一帧', () => {
  const plan: ShotcutProjectPlan = {
    schemaVersion: 1,
    profile: { width: 640, height: 360, fps: 30 },
    tracks: [
      { segments: [{ kind: 'clip', resource: 'C:\\Clips\\a.mp4', sourceInFrame: 0, sourceOutFrame: 2 }] },
      { segments: [{ kind: 'clip', resource: 'C:\\Clips\\b.mp4', sourceInFrame: 0, sourceOutFrame: 2 }] },
    ],
    transitions: [{ kind: 'dissolve', startFrame: 1, endFrame: 1, aTrack: 0, bTrack: 1 }],
  };
  assert.match(compileShotcutProject(plan).xml, /in="1" out="1"/);
});

test('Shotcut 保留 U+FFFD 并拒绝其后的非法 XML code point', () => {
  const plan = validPlan();
  const clip = plan.tracks[0].segments[1];
  if (clip.kind !== 'clip') throw new Error('fixture');
  clip.resource = 'C:\\Clips\\\ufffd.mp4';
  assert.ok(compileShotcutProject(plan).xml.includes('<property name="resource">C:\\Clips\\\ufffd.mp4</property>'));
  clip.resource = 'C:\\Clips\\\ufffe.mp4';
  assert.throws(() => compileShotcutProject(plan), /invalid XML characters/);
});

test('Shotcut MLT 编译器把显式编辑决策写成结构完整的双端点多轨工程', () => {
  const result = compileShotcutProject(validPlan());
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.format, 'mlt-xml');
  assert.equal(result.summary.trackCount, 1);
  assert.equal(result.summary.clipCount, 1);
  assert.equal(result.summary.blankCount, 2);
  assert.equal(result.summary.transitionCount, 0);
  assert.doesNotMatch(result.xml, /<transition id=/);
  assert.equal(result.summary.durationFrames, 36);
  assert.equal(result.summary.durationMs, 1200);
  assert.equal(result.sha256, createHash('sha256').update(result.xml).digest('hex'));
  assert.match(result.xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<mlt>\n/);
  assert.match(result.xml, /<profile width="1920" height="1080" fps="30"/);
  assert.ok(result.xml.includes('<property name="resource">C:\\Clips\\A&amp;B &quot;&lt;intro&gt;.mp4</property>'));
  assert.match(result.xml, /<blank length="2"\/>/);
  assert.match(result.xml, /<entry producer="producer0" in="5" out="34"\/>/);
  assert.match(result.xml, /<blank length="4"\/>/);
  assert.match(result.xml, /<tractor id="tractor0" in="0" out="35">/);
  assert.match(result.xml, /<track producer="playlist0"\/>/);
  assert.deepEqual(result.boundaries, {
    inferredEditing: false,
    exactVfrPts: false,
    shotcutTask055Complete: false,
  });
});

test('Shotcut MLT 输出可由独立 XML 解析器还原帧级结构', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-shotcut-xml-'));
  try {
    const path = join(directory, 'project.mlt');
    const result = compileShotcutProject(validPlan());
    await writeFile(path, result.xml, 'utf8');
    const script = [
      'import sys, xml.etree.ElementTree as ET',
      'root = ET.parse(sys.argv[1]).getroot()',
      'assert root.tag == "mlt"',
      'assert root.find("profile").attrib["width"] == "1920"',
      'assert root.find("producer/property[@name=\\"resource\\"]").text == sys.argv[2]',
      'playlist = root.find("playlist")',
      'assert [(item.tag, item.attrib.get("length")) for item in playlist] == [("blank", "2"), ("entry", None), ("blank", "4")]',
      'assert playlist.find("entry").attrib == {"producer": "producer0", "in": "5", "out": "34"}',
      'assert root.find("tractor").attrib == {"id": "tractor0", "in": "0", "out": "35"}',
      'assert root.find("tractor/multitrack/track").attrib == {"producer": "playlist0"}',
    ].join('\n');
    const clip = validPlan().tracks[0].segments[1];
    if (clip.kind !== 'clip') throw new Error('fixture');
    await promisify(execFile)(resolvePythonBin(), ['-c', script, path, clip.resource]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Shotcut MLT 编译器复用媒体生产器并保留底层到顶层轨道顺序', () => {
  const plan = validPlan();
  plan.tracks.push({ segments: [{ kind: 'clip', resource: plan.tracks[0].segments[1].kind === 'clip'
    ? plan.tracks[0].segments[1].resource : '', sourceInFrame: 0, sourceOutFrame: 12 }] });
  const result = compileShotcutProject(plan);
  assert.equal((result.xml.match(/<producer id=/g) ?? []).length, 1);
  assert.match(result.xml, /<track producer="playlist0"\/>\n      <track producer="playlist1"\/>/);
  assert.match(result.xml, /<tractor id="tractor0" in="0" out="35">/);
  assert.equal(result.summary.clipCount, 2);
});

test('Shotcut MLT 编译器拒绝畸形计划、越界帧与不安全资源', () => {
  const cases: Array<() => unknown> = [
    () => null,
    () => ({ ...validPlan(), schemaVersion: 2 }),
    () => ({ ...validPlan(), extra: true }),
    () => ({ ...validPlan(), tracks: [] }),
    () => ({ ...validPlan(), tracks: [{ segments: [] }] }),
    () => {
      const plan = validPlan();
      plan.profile.fps = Number.NaN;
      return plan;
    },
    () => {
      const plan = validPlan();
      plan.profile.fps = 241;
      return plan;
    },
    () => {
      const plan = validPlan();
      plan.tracks[0].segments[0] = { kind: 'blank', lengthFrames: 0 };
      return plan;
    },
    () => {
      const plan = validPlan();
      const clip = plan.tracks[0].segments[1];
      if (clip.kind !== 'clip') throw new Error('fixture');
      clip.sourceInFrame = -1;
      return plan;
    },
    () => {
      const plan = validPlan();
      const clip = plan.tracks[0].segments[1];
      if (clip.kind !== 'clip') throw new Error('fixture');
      clip.sourceOutFrame = clip.sourceInFrame;
      return plan;
    },
    () => {
      const plan = validPlan();
      const clip = plan.tracks[0].segments[1];
      if (clip.kind !== 'clip') throw new Error('fixture');
      clip.resource = 'https://example.invalid/clip.mp4';
      return plan;
    },
    () => {
      const plan = validPlan();
      const clip = plan.tracks[0].segments[1];
      if (clip.kind !== 'clip') throw new Error('fixture');
      clip.resource = 'bad\u0000name.mp4';
      return plan;
    },
    ...['\ud800', '\udbff', '\udc00', '\udfff', '\u0001'].map(resource => () => {
      const plan = validPlan();
      const clip = plan.tracks[0].segments[1];
      if (clip.kind !== 'clip') throw new Error('fixture');
      clip.resource = `C:\\Clips\\${resource}.mp4`;
      return plan;
    }),
    () => ({ ...validPlan(), profile: { width: 16_385, height: 1, fps: 30 } }),
    () => ({ ...validPlan(), profile: { width: 1, height: 16_385, fps: 30 } }),
    () => ({ ...validPlan(), profile: { width: 1920, height: 1080, fps: 1.1234567 } }),
  ];
  for (const makeCase of cases) {
    assert.throws(() => compileShotcutProject(makeCase() as ShotcutProjectPlan), ShotcutProjectError);
  }
});

test('Shotcut MLT 编译器拒绝超容量时间线而非截断', () => {
  const plan = validPlan();
  plan.tracks = Array.from({ length: 33 }, () => ({
    segments: [{ kind: 'blank' as const, lengthFrames: 1 }],
  }));
  assert.throws(() => compileShotcutProject(plan), /track limit/);
});

test('根入口公开 Shotcut MLT 编译器', async () => {
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.compileShotcutProject, 'function');
});
