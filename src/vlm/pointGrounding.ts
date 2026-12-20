import { focusView, pairedView } from './focusView';
import { getSharp } from '../_legacyDeps';
import { markProposal, reviewPixels } from './pointReview';
import { imageDigest } from '../perceptualHash';

type Point = { x: number; y: number };
type Area = { left: number; top: number; width: number; height: number };
type Recovery = 'context-agreement' | 'focus-agreement' | 'consensus-agreement' |
  'crop-focus-agreement' | 'crop-context-agreement' | 'adaptive-original' | 'adaptive-crop' |
  'paired-original' | 'paired-crop' | 'scale-crop' | 'scale-detail';
type Outcome =
  | { ok: true; point: Point; normalized: Point; alternativeNormalized?: Point; landingReviewed?: true;
      selectiveChecked?: true; agreementChecked?: true; actionabilityChecked?: true; identityChecked?: true; pixelChecked?: true; evidence: 'single-view' | 'two-views' | 'region-agreement' | Recovery;
      width: number; height: number; digest: string }
  | { ok: false; reason: 'endpoint' | 'target' | 'frame' | 'weak-contrast' | 'dimmed-region' | 'uncertain-target' | 'negative-review' | 'identity-unconfirmed' | 'refused' | 'disagreement' | 'malformed' | 'timeout' | 'unavailable' };

interface Request {
  endpoint: string;
  target: string;
  timeoutMs: number;
  // On spatial disagreement only, ask for an offset view, a focus view,
  // or both in order. A refusal or invalid answer always stops the request.
  // Only read-only modes may choose a crop point.
  // context-quorum preserves the offset check's original first choice.
  // Adaptive is read-only. Only a local, unresolved offset vote can trigger
  // another observation. Paired may compare disjoint candidate centers
  // in both orders when the offset did not trigger that observation.
  // Scale independently re-localizes from the original pixels at higher detail.
  verify?: boolean | 'context' | 'focus' | 'consensus' | 'quorum' | 'context-quorum' | 'adaptive' | 'paired' | 'scale' | 'scale-auto';
  /** Never bypass spatial verification or allow a reviewer to choose a new point. */
  actionabilityCheck?: boolean;
  /** Read-only. Use opening tokens from both views to route marked review. */
  selectiveCheck?: boolean;
  /** Also require marked review when the selected point and first two views diverge. */
  agreementCheck?: boolean;
  /** Read-only. Describe the marked control without the request, then compare using text alone. */
  identityCheck?: boolean;
  /** Run just the deterministic vetoes. A requested model review always includes them. */
  pixelCheck?: boolean;
  /** Internal, window-local evidence supplied by a token-bound button plan.
   * Neither model coordinates nor tool arguments can nominate this landing. */
  buttonRegion?: {
    landing: Point;
    assess(first: Point, second: Point): 'interior' | 'overlap' | 'distant' | null;
  };
  signal?: AbortSignal;
}

/** These checks are conjunctive and never change the first proposal. */
export function viewVerification(context: boolean, focus: boolean) {
  if (focus) return context ? 'consensus' as const : 'focus' as const;
  return context ? 'context' as const : true as const;
}

const MAX_RESPONSE = 32 * 1024;
const MAX_PIXELS = 36_000_000;

// Only this interface speaks the UI-Venus dialect. A caller cannot redirect
// screenshots or the local credential through a task label or a model answer.
export function isPointEndpoint(value: string): boolean {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1\/chat\/completions$/.test(value)) return false;
  try {
    const u = new URL(value);
    return u.href === value && Number(u.port) >= 1024;
  } catch { return false; }
}

// UI-Venus opens ordinary coordinates with "[" and typically refuses with "[-".
// Measure competition at that fork. Later digits also vary within a correct box.
// This is a model-specific ranking signal, never a probability of a correct click.
function openingSupport(content: unknown, text: string): number | null {
  if (!Array.isArray(content) || content.length < 2 || content.length > 33 ||
      content.some(entry => typeof entry?.token !== 'string') ||
      content.map(entry => entry.token).join('') !== text) return null;
  const first = content[0];
  const top = first.top_logprobs;
  if (first.token !== '[' || !Array.isArray(top) || top.length !== 3 ||
      top[0]?.token !== first.token || top[0].logprob !== first.logprob) return null;
  let mass = 0;
  const tokens = new Set<string>();
  for (const item of top) {
    if (typeof item?.token !== 'string' || tokens.has(item.token) ||
        !Number.isFinite(item.logprob) || item.logprob > 0 || item.logprob > first.logprob) return null;
    tokens.add(item.token);
    mass += Math.exp(item.logprob);
  }
  // Allow float32 rounding. Cap each contribution so one saturated view
  // cannot on its own waive a marked review.
  if (mass > 1.000001) return null;
  return Math.min(10, -Math.log(-Math.expm1(first.logprob)));
}

async function content(response: Response, scored: boolean) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > MAX_RESPONSE) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const choice = data?.choices?.[0];
    if (data?.choices?.length !== 1 || choice?.finish_reason !== 'stop' || choice.message?.tool_calls != null
        || typeof choice.message?.content !== 'string') return null;
    const text = choice.message.content.trim() as string;
    return { text, support: scored ? openingSupport(choice.logprobs?.content, text) : null };
  } catch { return null; }
}

async function ask(req: Request, signal: AbortSignal, bytes: Buffer | null, mime: string, prompt: string, limit: number, scored = false) {
  signal.throwIfAborted();
  const token = process.env.DSH_LOCAL_GROUNDING_KEY;
  const response = await fetch(req.endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify({
      model: 'dsh-ui-venus', temperature: 0, max_tokens: limit, stream: false,
      messages: [{ role: 'user', content: [
        ...(bytes ? [{ type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + bytes.toString('base64') } }] : []),
        { type: 'text', text: prompt },
      ] }],
      ...(scored ? { logprobs: true, top_logprobs: 3 } : {}),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return 'unavailable' as const;
  }
  const answer = await content(response, scored);
  signal.throwIfAborted();
  return answer ?? { text: null, support: null };
}

async function query(req: Request, signal: AbortSignal, bytes: Buffer, area: Area, mime: string, scores?: number[]) {
  const answer = await ask(req, signal, bytes, mime, 'Locate the center of the UI element described below.\n' +
    req.target.trim() + '\nReturn only [x,y] on the 0 to 1000 coordinate scale. ' +
    'If the target is absent or the instruction is infeasible, return [-1,-1].', 32, !!scores);
  if (typeof answer === 'string') return answer;
  const raw = answer.text;
  if (!raw || !/^\[\s*(?:-1|0|[1-9]\d{0,3})\s*,\s*(?:-1|0|[1-9]\d{0,3})\s*\]$/.test(raw)) return 'malformed';
  const [x, y] = JSON.parse(raw) as [number, number];
  if (x === -1 && y === -1) return 'refused';
  if (x < 0 || x > 1000 || y < 0 || y > 1000) return 'malformed';
  if (scores) {
    if (answer.support === null) return 'malformed';
    scores.push(answer.support);
  }
  // The right and bottom boundaries belong to the last pixel, never the next display.
  return {
    x: area.left + Math.min(area.width - 1, Math.floor(x * area.width / 1000)),
    y: area.top + Math.min(area.height - 1, Math.floor(y * area.height / 1000)),
  };
}

// This request deliberately has no task text. The second request has no
// screenshot. An observation is untrusted data, never a coordinate or action.
async function checkIdentity(req: Request, signal: AbortSignal, marked: Buffer):
Promise<'unavailable' | 'identity-unconfirmed' | 'malformed' | null> {
  const description = await ask(req, signal, marked, 'image/png',
    'What UI control is at the center of the red circle? Describe only that control. Include its exact visible label or icon, ' +
    'the row or group it belongs to, and what clicking it would do. Use one short sentence.', 60);
  if (typeof description === 'string') return description;
  const observation = description.text;
  if (!observation || observation.length > 512 || !/[\p{L}\p{N}]/u.test(observation) ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|<\||\|>/u.test(observation) ||
      /^(?:yes|no|unknown|none|null|n\/a|absent|not visible|not found)[.!]?$/i.test(observation) ||
      /^\s*\[.*\]\s*$/.test(observation)) return 'malformed';
  const vote = await ask(req, signal, null, '',
    'Given this observation of a control, does this control perform the requested operation, including its specified details? ' +
    'Reply only YES or NO.\nObservation: ' + JSON.stringify(observation) +
    '\nRequest: ' + JSON.stringify(req.target.trim()), 8);
  if (typeof vote === 'string') return vote;
  if (vote.text === 'NO') return 'identity-unconfirmed';
  return vote.text === 'YES' ? null : 'malformed';
}

/** Ground a supplied frame, without acquiring screen authority or performing an action. */
export async function locateScreenTarget(frame: Buffer, req: Request): Promise<Outcome> {
  if (!isPointEndpoint(req.endpoint)) return { ok: false, reason: 'endpoint' };
  if (req.actionabilityCheck !== undefined && typeof req.actionabilityCheck !== 'boolean') return { ok: false, reason: 'target' };
  if (req.pixelCheck !== undefined && typeof req.pixelCheck !== 'boolean') return { ok: false, reason: 'target' };
  if (req.identityCheck !== undefined && typeof req.identityCheck !== 'boolean') return { ok: false, reason: 'target' };
  if (req.identityCheck && req.buttonRegion !== undefined) return { ok: false, reason: 'target' };
  if (req.selectiveCheck !== undefined && typeof req.selectiveCheck !== 'boolean') return { ok: false, reason: 'target' };
  if (req.agreementCheck !== undefined && typeof req.agreementCheck !== 'boolean') return { ok: false, reason: 'target' };
  const agreement = req.agreementCheck;
  const selective = req.selectiveCheck || agreement;
  if (selective && (req.buttonRegion !== undefined || (req.verify !== undefined && req.verify !== 'scale-auto'))) {
    return { ok: false, reason: 'target' };
  }
  const review = req.pixelCheck || req.actionabilityCheck || req.identityCheck || selective;
  if (req.verify !== undefined && typeof req.verify !== 'boolean' &&
      req.verify !== 'context' && req.verify !== 'focus' && req.verify !== 'consensus' &&
      req.verify !== 'quorum' && req.verify !== 'context-quorum' && req.verify !== 'adaptive' && req.verify !== 'paired' &&
      req.verify !== 'scale' && req.verify !== 'scale-auto') {
    return { ok: false, reason: 'target' };
  }
  const region = req.buttonRegion;
  const requested = selective ? 'scale-auto' : req.verify || !!review || !!region;
  if ((req.verify === 'quorum' || req.verify === 'context-quorum' || req.verify === 'adaptive' ||
       req.verify === 'paired' || req.verify === 'scale' || req.verify === 'scale-auto') &&
      region !== undefined) return { ok: false, reason: 'target' };

  if (typeof req.target !== 'string' || !req.target.trim() || req.target.length > 512 ||
      /[\u0000-\u001f\u007f]|<\||\|>/.test(req.target)) return { ok: false, reason: 'target' };
  if (!Buffer.isBuffer(frame) || !frame.length || frame.length > 24 * 1024 * 1024) return { ok: false, reason: 'frame' };
  if (!Number.isSafeInteger(req.timeoutMs) || req.timeoutMs <= 0 || req.timeoutMs > 600_000) {
    return { ok: false, reason: 'timeout' };
  }
  const timer = AbortSignal.timeout(req.timeoutMs);
  const signal = req.signal ? AbortSignal.any([req.signal, timer]) : timer;
  const image = Buffer.from(frame);
  let stage: 'frame' | 'unavailable' = 'frame';
  try {
    signal.throwIfAborted();
    const sharp = await getSharp();
    const source = sharp(image, { limitInputPixels: MAX_PIXELS });
    const meta = await source.metadata() as { width: number; height: number; format?: string; pages?: number; orientation?: number };
    const { width, height, format } = meta;
    if (!width || !height || Math.max(width, height) > 16384 || width * height > MAX_PIXELS ||
        (format !== 'png' && format !== 'jpeg') || (meta.pages ?? 1) > 1 || (meta.orientation ?? 1) !== 1) {
      return { ok: false, reason: 'frame' };
    }
    // Choose before inference. The bundled launcher budgets at least 1024
    // merged 32x32 patches. Below this area a second zoom often loses context.
    const mediumPixels = Math.ceil(width * .55) * Math.ceil(height * .55);
    const verify = requested === 'scale-auto' ? (mediumPixels >= 1024 * 32 * 32 ? 'scale' : 'adaptive') : requested;
    const adaptive = verify === 'adaptive' || verify === 'paired';
    stage = 'unavailable';
    const scores: number[] | undefined = selective ? [] : undefined;
    let markedReview = !!req.actionabilityCheck;
    const point = await query(req, signal, image, { left: 0, top: 0, width, height }, 'image/' + format, scores);
    if (typeof point === 'string') return { ok: false, reason: point };
    let selected = point;
    let recovery: Recovery | undefined;
    let alternative: Point | undefined;
    let regionAgreement = false, overlap = false;
    const landing = region && { ...region.landing };
    if (landing && (!Number.isInteger(landing.x) || !Number.isInteger(landing.y) ||
        landing.x < 0 || landing.x >= width || landing.y < 0 || landing.y >= height)) {
      return { ok: false, reason: 'target' };
    }
    if (verify) {
      // Offset the proposal from the crop center. Always re-detect on the
      // original pixels, without drawing a marker or revealing the first answer.
      const w = Math.ceil(width * 0.55), h = Math.ceil(height * 0.55);
      const area = {
        left: Math.max(0, Math.min(width - w, Math.round(point.x - w * 0.38))),
        top: Math.max(0, Math.min(height - h, Math.round(point.y - h * 0.62))),
        width: w, height: h,
      };
      const crop = await source.extract(area).png().toBuffer();
      const second = await query(req, signal, crop, area, 'image/png', scores);
      if (typeof second === 'string') return { ok: false, reason: second };
      if (scores) {
        const support = scores[0] + scores[1];
        if (support < 10) return { ok: false, reason: 'uncertain-target' };
        markedReview ||= support < 16;
      }
      const distance = Math.hypot(point.x - second.x, point.y - second.y);
      const tolerance = Math.min(24, Math.max(4, Math.min(width, height) * 0.015));
      const membership = region?.assess({ ...point }, { ...second });
      if (region && membership !== 'interior' && membership !== 'distant' && membership !== 'overlap') {
        return { ok: false, reason: 'disagreement' };
      }
      overlap = membership === 'overlap';
      if (verify === 'scale') {
        // Early exit only on tight agreement. The third observation is a
        // new proposal, so even near-agreement otherwise requires support.
        const fw = Math.ceil(width * .23), fh = Math.ceil(height * .23);
        if (Math.min(fw, fh) < 16 || fw >= w || fh >= h) return { ok: false, reason: 'frame' };
        if (distance <= tolerance / 3) {
          selected = second;
          recovery = 'scale-crop';
        } else {
          const detail = {
            left: Math.max(0, Math.min(width - fw, Math.round(second.x - fw * .62))),
            top: Math.max(0, Math.min(height - fh, Math.round(second.y - fh * .38))),
            width: fw, height: fh,
          };
          // Extract again from the full frame. The detail rectangle may
          // cross a boundary of the first crop. Never extract from a crop.
          signal.throwIfAborted();
          const fine = await sharp(image, { limitInputPixels: MAX_PIXELS }).extract(detail).png().toBuffer();
          if (!fine.length || fine.length > 24 * 1024 * 1024) return { ok: false, reason: 'frame' };
          const candidate = await query(req, signal, fine, detail, 'image/png');
          if (typeof candidate === 'string') return { ok: false, reason: candidate };
          const nearest = Math.min(Math.hypot(point.x - candidate.x, point.y - candidate.y),
            Math.hypot(second.x - candidate.x, second.y - candidate.y));
          if (nearest > 2 * tolerance / 3) return { ok: false, reason: 'disagreement' };
          selected = candidate;
          recovery = 'scale-detail';
        }
      } else if (distance > tolerance) {
        // Ambiguous pixels cannot rescue disagreement. Explicit third-view
        // checks, when requested, still have to succeed independently.
        if (overlap || (verify === true && membership !== 'interior')) return { ok: false, reason: 'disagreement' };
        regionAgreement = verify === true;
        // Choose the third observation before reading its answer. Outside
        // the local neighbourhood, cropping may have lost distant context:
        // the offset canvas can only corroborate the full-screen proposal.
        const near = distance <= .18 * Math.min(width, height);
        const allowOffsetCrop = (verify === 'context-quorum' || adaptive) && near;
        let unresolved: Point | undefined;
        const radius = 4 * tolerance;
        if (verify === 'context' || verify === 'context-quorum' || adaptive ||
            verify === 'consensus' || (verify === 'quorum' && !near)) {
          // Restore distant labels without revealing the first answer.
          const dx = Math.ceil(width / 8), dy = Math.ceil(height / 8);
          const cw = width + dx, ch = height + dy;
          if (Math.max(cw, ch) > 16384 || cw * ch > MAX_PIXELS) return { ok: false, reason: 'frame' };
          signal.throwIfAborted();
          const canvas = await sharp({
            create: { width: cw, height: ch, channels: 3, background: '#808080' },
          }).composite([{ input: image, left: dx, top: 0 }]).png().toBuffer();
          if (canvas.length > 24 * 1024 * 1024) return { ok: false, reason: 'frame' };
          const third = await query(req, signal, canvas, {
            left: -dx, top: 0, width: cw, height: ch,
          }, 'image/png');
          if (typeof third === 'string') return { ok: false, reason: third };
          if (third.x < 0 || third.y >= height) return { ok: false, reason: 'disagreement' };
          const fromFirst = Math.hypot(point.x - third.x, point.y - third.y);
          const fromCrop = Math.hypot(second.x - third.x, second.y - third.y);
          if (fromFirst <= tolerance) {
            recovery = 'context-agreement';
          } else if (allowOffsetCrop && fromCrop <= tolerance) {
            // Only a valid offset response that missed the original proposal
            // may rescue a nearby alternative. Never emit the third point.
            selected = second;
            recovery = 'crop-context-agreement';
          } else if (adaptive && near && Math.min(fromFirst, fromCrop) <= radius) {
            // This vote is too weak to pick a winner. It only bounds where
            // the next view may corroborate a previously proposed point.
            unresolved = third;
          } else if (verify === 'paired' && Math.min(fromFirst, fromCrop) <= 8 * tolerance) {
            // Retain all earlier decisions, including failed focus checks.
            // Exchanging the patches makes a fixed left/right choice fail.
            const view = await pairedView(sharp, image, width, height, point, second, tolerance, signal);
            if (!view) return { ok: false, reason: 'disagreement' };
            const vote = await query(req, signal, await view.render(false), view.area, 'image/png');
            if (typeof vote === 'string') return { ok: false, reason: vote };
            const reverse = await query(req, signal, await view.render(true), view.area, 'image/png');
            if (typeof reverse === 'string') return { ok: false, reason: reverse };
            const winner = view.identify(vote, false);
            if (!winner || winner !== view.identify(reverse, true) ||
                (winner === 'original' ? fromFirst : fromCrop) > 8 * tolerance) {
              return { ok: false, reason: 'disagreement' };
            }
            selected = winner === 'original' ? point : second;
            alternative = winner === 'original' ? second : point;
            recovery = winner === 'original' ? 'paired-original' : 'paired-crop';
          } else {
            return { ok: false, reason: 'disagreement' };
          }
        }
        const compareBoth = (verify === 'quorum' && near) || unresolved !== undefined;
        if (verify === 'focus' || verify === 'consensus' || compareBoth) {
          const view = await focusView(sharp, image, width, height, point, signal);
          if (!view) return { ok: false, reason: 'frame' };
          const extra = await query(req, signal, view.png, {
            left: 0, top: 0, width: view.width, height: view.height,
          }, 'image/png');
          if (typeof extra === 'string') return { ok: false, reason: extra };
          const supportsFirst = view.confirms(extra, tolerance);
          const supportsCrop = compareBoth && view.confirms(extra, tolerance, second);
          if (supportsFirst === supportsCrop) return { ok: false, reason: 'disagreement' };
          if (unresolved) {
            selected = supportsCrop ? second : point;
            if (Math.hypot(selected.x - unresolved.x, selected.y - unresolved.y) > radius) {
              return { ok: false, reason: 'disagreement' };
            }
            recovery = supportsCrop ? 'adaptive-crop' : 'adaptive-original';
            alternative = supportsCrop ? point : second;
          } else if (supportsCrop) {
            selected = second;
            recovery = 'crop-focus-agreement';
          } else {
            recovery = verify === 'consensus' ? 'consensus-agreement' : 'focus-agreement';
          }
        }
      }
      // The opening tokens support proposing a point, not its location. A later
      // recovery can change the selection but cannot erase the initial spread.
      if (agreement) {
        const spread = Math.max(distance, Math.hypot(selected.x - point.x, selected.y - point.y),
          Math.hypot(selected.x - second.x, selected.y - second.y));
        markedReview ||= spread > tolerance / 2;
      }
    }
    // Keep all host-requested vetoes on the selected proposal. Apply them to
    // the intended input location as well. An ambiguous vote additionally
    // requires a positive marked review of the precommitted free interior.
    const reviews = review ? [{ at: selected, marked: markedReview }] : [];
    if (landing && (overlap || review)) {
      if (reviews.length && landing.x === selected.x && landing.y === selected.y) reviews[0].marked ||= overlap;
      else reviews.push({ at: landing, marked: overlap || !!req.actionabilityCheck });
    }
    for (const { at, marked: needsVote } of reviews) {
      const veto = await reviewPixels(sharp, image, width, height, at, signal);
      if (veto) return { ok: false, reason: veto };
      if (!needsVote && !req.identityCheck) continue;
      const marked = await markProposal(sharp, image, width, height, at);
      if (marked.length > 24 * 1024 * 1024) return { ok: false, reason: 'frame' };
      if (needsVote) {
        const vote = await ask(req, signal, marked, 'image/png',
          'Look at the red circle. Is it on the visible and enabled target for the following request? ' +
          'If the target is absent, disabled, or behind an open dialog answer NO. Otherwise answer YES.\nRequest: ' +
          JSON.stringify(req.target.trim()) + '\nAnswer YES or NO only.', 8);
        if (typeof vote === 'string') return { ok: false, reason: 'unavailable' };
        if (vote.text === 'NO') return { ok: false, reason: 'negative-review' };
        if (vote.text !== 'YES') return { ok: false, reason: 'malformed' };
      }
      if (req.identityCheck) {
        const reason = await checkIdentity(req, signal, marked);
        if (reason) return { ok: false, reason };
      }
    }
    signal.throwIfAborted();
    return {
      ...(overlap ? { landingReviewed: true as const } : {}),
      ...(review ? { pixelChecked: true as const } : {}),
      ...(selective ? { selectiveChecked: true as const } : {}),
      ...(agreement ? { agreementChecked: true as const } : {}),
      ...(markedReview ? { actionabilityChecked: true as const } : {}),
      ...(req.identityCheck ? { identityChecked: true as const } : {}),
      ok: true, point: selected, normalized: { x: selected.x / width, y: selected.y / height },
      ...(alternative ? { alternativeNormalized: { x: alternative.x / width, y: alternative.y / height } } : {}),
      evidence: regionAgreement ? 'region-agreement' : recovery ?? (verify ? 'two-views' : 'single-view'),
      width, height, digest: imageDigest(image),
    };
  } catch {
    return { ok: false, reason: signal.aborted ? 'timeout' : stage };
  }
}
