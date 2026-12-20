import { checkboxCriterion, nativeCriterionTarget, requiredControlRole, selectionCriterion } from './criteriaEval';
import { resolveWordChoices, type WordChoiceEvidence } from './wordChoices';
import { sameControlToken } from './controlEvidence';
import { nativeLanding } from './nativeLanding';
import { classifyClickRisk } from './policyEngineUtil';
import type { UiaPerceptionResult } from './uiaPerception';

type Verb = 'button' | 'tab' | 'link' | 'check' | 'uncheck' | 'select' | 'empty';
type WordMode = 'similar' | 'synonym';
type Command = { verb: Verb; label: string; wordMode?: WordMode; evidence?: WordChoiceEvidence };
type Step = {
  criterion: string;
  word_match?: WordChoiceEvidence;
  transition?: { condition: 'visible' | 'delay' | 'enabled' | 'appears'; preflight: 'visible' | 'pending';
    minimum_delay_ms?: number; timeout_ms?: number };
  role: string;
  expected_input: 'click' | 'observe' | 'type';
  field?: string;
  position?: 'right' | 'below';
  inferred?: boolean;
  click_risk: ReturnType<typeof classifyClickRisk>;
};
export type NativeGoalPlan = {
  steps: Step[];
  // Private preflight evidence, never returned by preview or used for dispatch.
  points: Array<{ label: string; role: string; nx: number; ny: number; controlToken?: string }>;
  // Only checks the observed form. Does not derive any action from untrusted UI text.
  accepts: (tree: UiaPerceptionResult) => boolean;
};

const action = /^(?:(?:click|press|activate|select|choose|check|uncheck|tick|untick|turn\s+(?:on|off))\b|点击|单击|按下|勾选|取消勾选|选中|选择|切换到)/i;
const commandJoin = /(?:\s*,?\s+(?:and\s+then|then|and)\s+|[,;，；。]\s*(?:然后|接着|再)?\s*|\s+(?:然后|接着|再)\s*|\.\s+)(?=(?:click|press|activate|select|choose|check|uncheck|tick|untick|turn\s+(?:on|off))\b|点击|单击|按下|勾选|取消勾选|选中|选择|切换到)/i;
const nameListJoin = /\s*(?:,\s*(?:and\s+)?|、|，|以及|(?<=\u0001)和(?=\u0001)|\s+and\s+)\s*/i;

// Remove quoted spans before looking for verbs and separators. A UI label
// may literally contain a comma, a negation, or an entire second command.
function commands(text: string): Command[] | null {
  if (!text || text.length > 2048 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const quoted: string[] = [];
  const masked = text.trim().replace(/"([^"]+)"|「([^」]+)」|“([^”]+)”/gu,
    (_, a, b, c) => '\u0001' + (quoted.push(a ?? b ?? c) - 1) + '\u0001');
  if (/["“”「」]/u.test(masked)) return null;
  const phrases = masked.replace(/\s+/gu, ' ').replace(/^(?:please\s+|请\s*)/i, '').replace(/[.。]$/, '').split(commandJoin);
  const result: Command[] = [];
  const names = new Set<string>();
  for (let phrase of phrases) {
    phrase = phrase.trim();
    const match = action.exec(phrase);
    if (!match) return null;
    const word = match[0].toLowerCase().replace(/\s+/g, ' ');
    let body = phrase.slice(match[0].length).trim();
    let verb: Verb;
    let wordMode: WordMode | undefined;
    if (/^(?:select|choose|选择|选中)$/.test(word)) {
      verb = 'select';
      // Semantic expansion requires the explicit word exercise. A quoted
      // caption containing the same phrase stays on the literal path.
      const english = /^(words\s+similar\s+to|synonyms\s+(?:of|for))\s+(.+)$/i.exec(body);
      const chinese = /^与\s*(.+?)\s*(意思相近的英文单词|相似的英文单词|同义的英文单词)$/u.exec(body);
      if (english || chinese) {
        wordMode = english ? (/^synonyms/i.test(english[1]) ? 'synonym' : 'similar')
          : chinese![2] === '同义的英文单词' ? 'synonym' : 'similar';
        body = (english?.[2] ?? chinese![1]).trim();
        if (!body || /^(?:nothing|none|无|不选任何项)$/i.test(body)) return null;
      }
      if (/^(?:nothing|none|无|不选任何项)$/i.test(body)) {
        result.push({ verb: 'empty', label: body });
        continue;
      }
    } else if (/^(?:check|tick|turn on|勾选)$/.test(word)) verb = 'check';
    else if (/^(?:uncheck|untick|turn off|取消勾选)$/.test(word)) verb = 'uncheck';
    else {
      body = body.replace(/^(?:on\s+)?(?:the\s+)?/i, '');
      const prefix = /^(?:(button|tab|link)\s+|(按钮|标签页|链接)\s*)/i.exec(body);
      if (prefix) body = body.slice(prefix[0].length);
      const suffix = /(?:\s+(button|tab|link)|\s*(按钮|标签页|链接))$/i.exec(body);
      if (prefix && suffix) return null;
      if (suffix) body = body.slice(0, suffix.index);
      const kind = (prefix?.[1] ?? prefix?.[2] ?? suffix?.[1] ?? suffix?.[2] ?? '').toLowerCase();
      if (word === '切换到' && /^(?:button|按钮|link|链接)$/.test(kind)) return null;
      verb = kind === 'link' || kind === '链接' ? 'link' : word === '切换到' || kind === 'tab' || kind === '标签页' ? 'tab' : 'button';
    }
    if (!body) return null;
    const parts = verb === 'button' || verb === 'tab' || verb === 'link' ? [body] : body.split(nameListJoin);
    for (const part of parts) {
      const ref = /^\u0001(\d+)\u0001$/.exec(part);
      if (verb === 'link' && !ref) return null;
      if (!ref && (!/^[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u.test(part) ||
          /^(?:and|then|or|not|except|nothing|none|any|all|either|neither|it|them|this|that|全部|所有|其他|其余|不要|别|不|或)$/i.test(part))) return null;
      const label = ref ? quoted[Number(ref[1])] : part;
      if (!label || names.has(label) || nativeCriterionTarget('CLICK CONTROL: "' + label + '"') !== label) return null;
      names.add(label);
      result.push({ verb, label, wordMode });
    }
  }
  if (result.length === 0 || result.length > 32) return null;
  // A set selection is a single form followed by at most one commit button.
  // Explicit check/uncheck commands can express a partial update instead.
  if (result.some(c => c.verb === 'select' || c.verb === 'empty')) {
    const form = result.at(-1)?.verb === 'button' ? result.slice(0, -1) : result;
    if (form.some(c => c.wordMode !== form[0].wordMode)) return null;
    if (!form.every(c => c.verb === 'select') && !(form.length === 1 && form[0].verb === 'empty')) return null;
  }
  return result;
}

/** Compile only fully parsed instructions for visible controls in a single
 * bound window. Arbitrary input, a missing later target or an impossible
 * state goal never turns into a prefix of executable actions. */
export function planNativeGoal(
  goal: string, tree: UiaPerceptionResult, width: number, height: number, allowWordChoices = false,
): NativeGoalPlan | null {
  const parsed = commands(goal);
  if (!parsed || !tree.windowRect || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  const wordMode = parsed[0].wordMode;
  if (wordMode) {
    if (!allowWordChoices) return null;
    const requested = parsed.filter(c => c.verb === 'select');
    const choices = resolveWordChoices(requested.map(c => c.label), tree, wordMode === 'synonym');
    if (!choices) return null;
    for (const [i, choice] of choices.entries()) {
      requested[i].label = choice.label;
      requested[i].evidence = choice.evidence;
    }
  }
  const steps: Step[] = [];
  const points: NativeGoalPlan['points'] = [];
  const selected = new Set(parsed.filter(c => c.verb === 'select').map(c => c.label));
  const empty = parsed.some(c => c.verb === 'empty');
  let formRole: 'radio' | 'checkbox' | undefined = empty ? 'checkbox' : undefined;
  for (const { label, verb, evidence } of parsed) {
    if (verb === 'empty') {
      if (tree.elements.some(e => e.label.toLowerCase() === label.toLowerCase())) return null;
      continue;
    }
    const hit = nativeLanding(tree, label, width, height, verb);
    if (!hit) return null;
    const { role, checked } = hit.control;
    let criterion: string, observe = false;
    if (verb === 'button' || verb === 'tab' || verb === 'link') {
      if (verb === 'link' && parsed.length !== 1) return null;
      if (role !== verb) return null;
      criterion = 'CLICK CONTROL ' + verb.toUpperCase() + ': "' + label + '"';
      if (requiredControlRole(criterion) !== role || nativeCriterionTarget(criterion) !== label) return null;
    } else {
      if ((role !== 'checkbox' && role !== 'radio') || typeof checked !== 'boolean') return null;
      if (verb === 'select') {
        if ((formRole && formRole !== role) || (role === 'radio' && selected.size !== 1)) return null;
        formRole = role;
      } else if (role !== 'checkbox') return null;
      const desired = verb !== 'uncheck';
      criterion = (role === 'radio' ? 'RADIO ON' : desired ? 'CHECKBOX ON' : 'CHECKBOX OFF') + ': "' + label + '"';
      const state = role === 'checkbox' ? checkboxCriterion(criterion) : selectionCriterion(criterion);
      if (state?.name !== label || state.checked !== desired) return null;
      observe = checked === desired;
    }
    const token = hit.control.controlToken;
    if (!sameControlToken(token, token)) return null;
    points.push({ label, role, nx: hit.x / width, ny: hit.y / height, ...(token ? { controlToken: token } : {}) });
    steps.push({ criterion, role, ...(evidence ? { word_match: evidence } : {}), expected_input: observe ? 'observe' : 'click', click_risk: role === 'link' && classifyClickRisk(label) === 'benign' ? 'sensitive' : classifyClickRisk(label) });
  }
  if (!steps.length) return null;
  // For a selection list, a checked outsider is a conflict, never implicit
  // consent to clear another option. Pin the membership during the run.
  const signature = (t: UiaPerceptionResult) => {
    if (!formRole) return '';
    if (wordMode && (t.elements.some(e => e.role === 'radio') || t.disabledControls?.some(e => e.role === 'radio'))) return null;
    const members = t.elements.filter(e => e.role === formRole);
    if (!members.length || members.length > 128 || t.disabledControls?.some(e => e.role === formRole)) return null;
    const labels = new Set<string>();
    for (const e of members) {
      if (e.source !== 'uia' || !e.label || typeof e.checked !== 'boolean' || labels.has(e.label) ||
          (formRole === 'checkbox' && e.checked && !selected.has(e.label))) return null;
      labels.add(e.label);
    }
    return JSON.stringify([...labels].sort());
  };
  const pinned = signature(tree);
  if (pinned === null) return null;
  const identities = points.filter(p => p.controlToken);
  return { steps, points, accepts: current => !!current.windowRect && signature(current) === pinned &&
    identities.every(p => current.elements.some(e =>
      e.label === p.label && e.role === p.role && e.source === 'uia' && e.controlToken === p.controlToken)) };
}
