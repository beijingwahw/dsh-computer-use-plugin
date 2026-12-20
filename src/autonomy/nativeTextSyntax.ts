import { assertActionAllowed } from '../tools/actionGate';
import { classifyClickRisk } from './policyEngineUtil';

export type TextRequest = { label: string; expected: string; side?: import('./fieldRelations').Placement };
export const textGoalMarker = '[native edit session]';

export function isTextGoal(goal: string): boolean {
  return /^(?:(?:enter|type|fill)\b|在|填写)/iu.test(goal);
}

// Parse only the instruction supplied by the caller. Never interpret UI names as commands.
export function textRequests(goal: string): TextRequest[] | null {
  if (!goal || goal.length > 2048 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal)) return null;
  const quotes: string[] = [];
  const template = goal.trim().replace(/"([^"“”「」]+)"|“([^"“”「」]+)”|「([^"“”「」]+)」/gu,
    (_, a, b, c) => { quotes.push(a ?? b ?? c); return '\x01'; }).replace(/[.。]$/, '');
  const clauses = template.split(/\s+(?:and(?: then)?|then)\s+|\s*[,;，；。]\s*(?:然后|再)?\s*/i);
  if (!clauses.length || clauses.length > 8) return null;
  const requests: TextRequest[] = [];
  for (const clause of clauses) {
    let label: string | undefined, expected: string | undefined;
    let side: TextRequest['side'];
    const spatial = /^(?:fill\s+(?:the\s+)?(?:text\s+)?field\s+((?:to\s+the\s+)?right\s+of|below)\s+\x01\s+with\s+\x01|在\s*\x01\s*(右侧|下方)(?:的)?输入框(?:中|里)?\s*(?:输入|填写)\s*\x01)$/i.exec(clause);
    const entry = /^(?:enter|type)\s+\x01(?:\s+in\s+(?:all\s+)?(upper|lower)\s*case(?:\s+letters)?)?\s+(?:in|into)\s+(?:the\s+)?(\x01(?:\s+(?:text\s+)?(?:field|input))?|text\s+(?:field|input))$/i.exec(clause);
    if (spatial) {
      label = quotes.shift();
      expected = quotes.shift();
      side = spatial[2] === '下方' || spatial[1]?.toLowerCase() === 'below' ? 'below' : 'right';
    } else if (/^(?:fill\s+\x01\s+with\s+\x01|在\s*\x01\s*(?:中|里)?\s*(?:输入|填写)\s*\x01)$/i.test(clause)) {
      label = quotes.shift();
      expected = quotes.shift();
    } else if (entry) {
      expected = quotes.shift();
      const named = entry[2].startsWith('\x01');
      if (!named && clauses.length !== 1) return null;
      label = named ? quotes.shift() : '';
      if (entry[1] && expected) {
        // No locale is assumed. Only transform when the instruction names the operation.
        expected = entry[1].toLowerCase() === 'upper' ? expected.toUpperCase() : expected.toLowerCase();
      }
    } else return null;
    if (label === undefined || !expected || label !== label.trim() || label.length > 19 ||
        expected !== expected.trim() || expected.length > 128 || /[^\p{L}\p{M}\p{N} .,'_()\-]/u.test(expected) ||
        /pass(?:word|code)|secret|token|credit|card|cvv|otp|\bpin\b|account|terminal|shell|command|address bar|密码|口令|验证码|密钥|银行卡|账号|终端|命令|地址栏/i.test(label.normalize('NFKC')) ||
        classifyClickRisk(label) !== 'benign' || !assertActionAllowed('type_text', { text: expected }).allowed ||
        requests.some(r => r.label === label)) return null;
    requests.push({ label, expected, ...(side ? { side } : {}) });
  }
  return quotes.length ? null : requests;
}
