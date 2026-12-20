import { isFiniteNumber as finiteNumber } from '../dialects/numbers';
import type { OcrResult, OcrWord } from '../textReader.js';
import type { WebTutorialField, WebTutorialStep } from './webTutorial.js';

const MAX_OCR_WORDS = 20_000;
const MAX_OCR_CHARS = 1_048_576;
const MAX_OCR_LINES = 4_096;
const MAX_LINE_CHARS = 2_000;
const MAX_STEPS = 128;
const MAX_FIELDS = 32;
const MAX_TARGETS = 16;
const STEP_MARKER = /^(?:step\s+)?(\d{1,3})(?:\s*[.)、]|\s*[:：])\s*(.*)$/i;
const PROHIBITIVE_INSTRUCTION = /\b(?:never|not|don['’]t|must\s+not|shall\s+not|should\s+not|cannot|can['’]t|won['’]t|avoid|refrain\s+from)\b|不要|请勿|不准|不得|不可|禁止|切勿|避免|严禁|勿要|别(?:点|按|选|填|输入|使用|执行|开启|关闭|删除)/i;

export interface TutorialOcrContext {
  domain: string;
  fail(kind: string, message: string): never;
}

interface LocatedWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TutorialOcrLine {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export function acceptedWords(
  result: OcrResult,
  minConfidence: number,
  context: TutorialOcrContext,
  allowEmpty = false,
): LocatedWord[] {
  const fail = (kind: string, message: string): never => context.fail(kind, `${context.domain} ${message}`);
  if (!result || typeof result !== 'object' || typeof result.text !== 'string' || !Array.isArray(result.words)) {
    fail('invalid-ocr-output', 'result is malformed');
  }
  if (result.text.length > MAX_OCR_CHARS || result.words.length > MAX_OCR_WORDS) {
    fail('ocr-output-limit', 'output exceeds its bounded capacity');
  }
  if (result.words.length === 0) {
    if (allowEmpty && result.text.trim() === '') return [];
    if (allowEmpty) fail('invalid-ocr-output', 'empty word evidence contradicts non-empty text');
    fail('no-word-evidence', 'requires word-level evidence');
  }
  const words: LocatedWord[] = [];
  let chars = 0;
  for (const raw of result.words as OcrWord[]) {
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || !finiteNumber(raw.confidence)) {
      fail('invalid-ocr-output', 'word is malformed');
    }
    const text = raw.text.replace(/\s+/g, ' ').trim();
    if (text === '') continue;
    chars += text.length;
    if (chars > MAX_OCR_CHARS) {
      fail('ocr-output-limit', 'text exceeds its bounded capacity');
    }
    if (raw.confidenceAssumed === true || raw.confidence < minConfidence) continue;
    const box = raw.bbox_normalized;
    if (!box || ![box.x0, box.y0, box.x1, box.y1].every(finiteNumber) ||
        box.x0 < 0 || box.y0 < 0 || box.x1 > 1 || box.y1 > 1 || box.x1 <= box.x0 || box.y1 <= box.y0) {
      fail('invalid-ocr-output', 'word coordinates are malformed');
    }
    words.push({ text, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 });
  }
  return words;
}

export function locatedLinesFromWords(words: readonly LocatedWord[], context: TutorialOcrContext): TutorialOcrLine[] {
  const fail = (kind: string, message: string): never => context.fail(kind, `${context.domain} ${message}`);
  if (words.length === 0) return [];
  const ordered = [...words].sort((left, right) =>
    (left.y0 + left.y1) / 2 - (right.y0 + right.y1) / 2 || left.x0 - right.x0);
  const heights = ordered.map(word => word.y1 - word.y0).sort((left, right) => left - right);
  const medianHeight = heights[Math.floor(heights.length / 2)] ?? 0.01;
  const tolerance = Math.max(0.006, medianHeight * 0.75);
  const lines: Array<{ y: number; words: LocatedWord[] }> = [];
  for (const word of ordered) {
    const y = (word.y0 + word.y1) / 2;
    let closest: { y: number; words: LocatedWord[] } | undefined;
    let distance = tolerance;
    for (const line of lines) {
      const candidate = Math.abs(line.y - y);
      if (candidate <= distance) {
        closest = line;
        distance = candidate;
      }
    }
    if (closest) closest.words.push(word);
    else lines.push({ y, words: [word] });
  }
  const output = lines
    .sort((left, right) => left.y - right.y)
    .map(line => {
      const words = line.words.sort((left, right) => left.x0 - right.x0);
      for (let index = 1; index < words.length; index++) {
        if (words[index].x0 - words[index - 1].x1 > 0.08) {
          fail('ambiguous-layout', 'line has an ambiguous column gap');
        }
      }
      return {
        text: words.map(word => word.text).join(' '),
        bbox: {
          x0: Math.min(...words.map(word => word.x0)),
          y0: Math.min(...words.map(word => word.y0)),
          x1: Math.max(...words.map(word => word.x1)),
          y1: Math.max(...words.map(word => word.y1)),
        },
      };
    });
  if (output.length > MAX_OCR_LINES || output.some(line => line.text.length > MAX_LINE_CHARS)) {
    fail('ocr-output-limit', 'line capacity exceeded');
  }
  return output;
}

export function linesFromWords(words: readonly LocatedWord[], context: TutorialOcrContext): string[] {
  return locatedLinesFromWords(words, context).map(line => line.text);
}

function quotedTargets(instruction: string, context: TutorialOcrContext): string[] {
  const targets = new Set<string>();
  const pattern = /“([^”]+)”|「([^」]+)」|"([^"\r\n]+)"|'([^'\r\n]+)'/g;
  for (const match of instruction.matchAll(pattern)) {
    const target = (match[1] ?? match[2] ?? match[3] ?? match[4]).replace(/\s+/g, ' ').trim();
    if (target === '' || target.includes('{{')) continue;
    targets.add(target);
    if (targets.size > MAX_TARGETS) {
      context.fail('target-limit', `${context.domain} target limit 16 exceeded`);
    }
  }
  return [...targets];
}

function tutorialFields(instruction: string, targets: readonly string[], context: TutorialOcrContext): WebTutorialField[] {
  const fields: WebTutorialField[] = [];
  const names = new Set<string>();
  for (const match of instruction.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    const name = match[1];
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) {
      context.fail('invalid-placeholder', `${context.domain} placeholder name is invalid`);
    }
    if (names.has(name)) continue;
    names.add(name);
    if (fields.length >= MAX_FIELDS) {
      context.fail('field-limit', `${context.domain} field limit 32 exceeded`);
    }
    const placeholder = match[0];
    const offset = match.index ?? 0;
    const required = instruction.slice(Math.max(0, offset - 1), offset) === '*' ||
      instruction.slice(offset + placeholder.length, offset + placeholder.length + 1) === '*';
    fields.push({ name, label: targets[0] ?? name, required });
  }
  const remainder = instruction.replace(/\{\{\s*[^{}]+?\s*\}\}/g, '');
  if (remainder.includes('{{') || remainder.includes('}}')) {
    context.fail('invalid-placeholder', `${context.domain} placeholder is malformed`);
  }
  return fields;
}

function stepFromInstruction(number: number, instruction: string, context: TutorialOcrContext): WebTutorialStep {
  if (instruction === '') context.fail('empty-step', `${context.domain} step instruction is empty`);
  if (instruction.length > 500) {
    context.fail('instruction-limit', `${context.domain} step instruction exceeds 500 characters`);
  }
  if (PROHIBITIVE_INSTRUCTION.test(instruction)) {
    context.fail('unsafe-instruction', `${context.domain} refuses prohibitive instructions`);
  }
  const targets = quotedTargets(instruction, context);
  return { stepId: `step-${number}`, instruction, fields: tutorialFields(instruction, targets, context), targets };
}

export function parseFrameLines(lines: readonly string[], steps: WebTutorialStep[], context: TutorialOcrContext): boolean {
  const firstMarker = lines.findIndex(line => STEP_MARKER.test(line));
  if (firstMarker === -1) return false;
  for (const rawLine of lines.slice(firstMarker)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (line === '') continue;
    const marker = STEP_MARKER.exec(line);
    if (!marker) {
      context.fail('ambiguous-continuation', `${context.domain} refuses unmarked continuation or UI text`);
    }
    const embeddedMarkers = [...line.matchAll(/(?:^|\s)(?:step\s+)?\d{1,3}(?:\s*[.)、]|\s*[:：])/gi)];
    if (embeddedMarkers.length > 1) {
      context.fail('invalid-steps', `${context.domain} line contains multiple step markers`);
    }
    const number = Number(marker[1]);
    if (number !== steps.length + 1) {
      context.fail('invalid-steps', `${context.domain} steps must be unique and consecutive from 1`);
    }
    if (steps.length >= MAX_STEPS) {
      context.fail('step-limit', `${context.domain} step limit 128 exceeded`);
    }
    steps.push(stepFromInstruction(number, marker[2].trim(), context));
  }
  return true;
}
