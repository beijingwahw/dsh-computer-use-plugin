import { checkContact, contactReads, reserveContact, waitForContact } from './browserContactDeadline';
import type { ButtonPoint } from './browserReach';
import type { WebBrowserTransport } from './webBrowser';

export type MouseReceipt = {
  /** Evidence that could not be re-established. No page text or node ids. */
  unverified_step?: Readonly<{index:number; check:'handlers'|'point'}>;
  press: 'not_sent' | 'unknown' | 'acknowledged';
  release: 'not_sent' | 'normal' | 'cleanup';
  release_acknowledged: boolean;
  trusted_click: boolean;
  /** A release-bound control can disappear before Chromium emits click. */
  trusted_mouseup?: true;
  mouseup_without_ack?: true;
  /** Only the host can opt an isolated board into single-contact input. */
  pointer_type?: 'touch';
  /** A new contact with this target cannot be authorized from this process. */
  contact_unresolved?: true;
  /** The matching pointer ended without a verified activation. */
  contact_ended?: true;
  /** Diagnostic only. Never count a lost acknowledgement as success. */
  click_without_ack?: true;
  cancel_observed?: true;
  /** Off-target trusted click observed during cleanup. Absence is inconclusive. */
  cleanup_click?: true;
  stage: 'before_press' | 'press' | 'recheck' | 'release' | 'receipt' | 'verified';
};

/**
 * A browser event witness and a world-state commit are separate facts.  This
 * small lifecycle keeps callers from treating a trusted pointer event as a
 * completed task.  The optional settlement input is supplied only by the
 * independent goal verifier.
 */
export type GestureCommitState =
  | 'not-started'
  | 'contact-active'
  | 'activation-observed'
  | 'settled'
  | 'cancelled'
  | 'uncertain';

export type GestureSettlement = Readonly<{ worldVerified?: boolean }>;

function gestureCommitState(log: Readonly<MouseReceipt>, settlement?: GestureSettlement): GestureCommitState {
  if (log.press === 'not_sent' && log.release === 'not_sent') return 'not-started';
  if (log.release === 'cleanup' && log.cancel_observed) return 'cancelled';
  if (log.contact_unresolved || log.click_without_ack || log.mouseup_without_ack || log.contact_ended) return 'uncertain';
  const activation = log.trusted_click || log.trusted_mouseup;
  if (activation && settlement?.worldVerified === true) return 'settled';
  if (activation) return 'activation-observed';
  if (log.press === 'acknowledged' && log.release === 'not_sent') return 'contact-active';
  return 'uncertain';
}

// The transport acknowledgement and the event witness answer different
// questions. Never convert evidence from one channel into the other.
export function gestureSubmitEvidence(log:Readonly<MouseReceipt>|undefined, settlement?: GestureSettlement){
  if(!log)return;
  const cancel=log.release==='cleanup'&&log.pointer_type==='touch';
  const click=log.trusted_click&&log.stage==='verified'&&log.press==='acknowledged'&&
    log.release==='normal'&&log.release_acknowledged;
  const effect=log.cleanup_click?'unexpected_click':
    log.click_without_ack?'click_without_ack':
    click?'click_observed':cancel&&log.cancel_observed?'cancel_observed':
    log.press==='not_sent'?'not_sent':'unknown';
  return {
    pointer:log.pointer_type??'mouse',
    terminal_command:log.release==='not_sent'?'none':cancel?'cancel':log.release==='cleanup'?'off_target_release':'release',
    acknowledged:log.release_acknowledged,effect,commit_state:gestureCommitState(log, settlement),automatic_retry:false,
  } as const;
}

type MousePort = {
  touch?: boolean;
  readOnlyRecheck?: boolean;
  tapChain?: object;
  activation?: 'mouseup';
  request: WebBrowserTransport['request'];
  stage(phase: 'arm' | 'pressed' | 'allow' | 'finish' | 'cancel'): Promise<unknown>;
  recheck(): Promise<boolean>;
  beforeSend(): void;
  fresh(): boolean;
};

/** One press attempt, exactly one release attempt after crossing its boundary.
 * Neither a lost reply nor a failed observation can authorize another click.
 * Cleanup uses the original transport even if normal reads have expired. */
export async function dispatchBoundMouse(point: ButtonPoint, port: MousePort, log: MouseReceipt) {
  const touch = port.touch === true;
  const onUp = port.activation === 'mouseup';
  // Blink latches the click count on press. A mouseup-only activation
  // needs no click, including when the released target remains mounted.
  const clickCount = onUp ? 0 : 1;
  if (onUp && touch) return 'refused';
  if (touch) log.pointer_type = 'touch';
  let armed = false, pressed = false, releasing = false, terminated = false;
  const send = async (down: boolean, cleanup = false) => {
    const response = touch ? await port.request('Input.dispatchTouchEvent', {
      type: down ? 'touchStart' : cleanup ? 'touchCancel' : 'touchEnd',
      touchPoints: down ? [{id:0,x:point.x,y:point.y,radiusX:1,radiusY:1,force:0.5}] : [],
      modifiers: 0,
    }) : await port.request('Input.dispatchMouseEvent', {
      type: down ? 'mousePressed' : 'mouseReleased',
      x: cleanup ? -8 : point.x, y: cleanup ? -8 : point.y,
      button: 'left', buttons: down ? 1 : 0, clickCount, pointerType: 'mouse', modifiers: 0,
    });
    if (!response || typeof response !== 'object' || Array.isArray(response) ||
        Object.keys(response).length !== 0) throw new Error('Invalid mouse acknowledgement');
  };
  // Both the deadline and the ordinary failure path own the same terminal
  // attempt. Reserve it synchronously, even if the acknowledgement is lost.
  let cleanup: Promise<void> | undefined;
  const cancel = () => {
    if (!pressed || releasing || cleanup) return;
    log.release = 'cleanup';
    cleanup = send(false, true).then(() => { log.release_acknowledged = true; }, () => {});
  };
  const finishContact = reserveContact(port.request);
  const tap = port.tapChain && {chain:port.tapChain, point};
  let verified = false;
  const sawEnd = (info: Record<string,unknown>) => {
    if (info.contact_ended !== true || info.event !== undefined || info.trusted !== undefined ||
        info.activation !== undefined || info.cancel_observed !== undefined) return false;
    if (info.cleanup_click !== undefined && (touch || releasing || info.cleanup_click !== true)) return false;
    if (touch) return releasing && info.pointer_type === 'touch' && info.x === point.x && info.y === point.y;
    if (!finishContact || info.pointer_type !== 'mouse' || !pressed || (!releasing && !cleanup)) return false;
    return info.x === (releasing ? point.x : -8) && info.y === (releasing ? point.y : -8);
  };
  try {
    const gap = touch && finishContact && waitForContact(port.request, tap);
    if (gap) {
      await gap;
      // Invalidate even a previously prepared binding if the page or the
      // state preflight changed while another controller's tap settled.
      if (!await port.recheck() || !port.fresh()) return 'refused';
    }
    // Start the mouse budget before arming. The renderer starts its own
    // clock during arm, so a delayed arm reply cannot extend that window.
    const mouseDeadline = !touch && finishContact ? performance.now() + mouseArmMs : Infinity;
    armed = true;
    if (await port.stage('arm') !== true || !port.fresh() || performance.now() >= mouseDeadline) return 'refused';
    port.beforeSend();
    log.stage = 'press';
    log.press = 'unknown';
    pressed = true;
    // Treat elapsed time on the host as an additional veto. A slow
    // acknowledgement must not turn a short tap into an intentional hold.
    const deadline = touch ? performance.now() + 350 : mouseDeadline;
    const validate = async () => {
      await send(true);
      log.press = 'acknowledged';
      log.stage = 'recheck';
      if (performance.now() >= deadline) return false;
      if (port.readOnlyRecheck && contactReads()) {
        // Only independent renderer reads can overlap. Both must finish
        // before the renderer revalidates the current target and permits up.
        const evidence = await Promise.allSettled([port.stage('pressed'), port.recheck()]);
        if (!evidence.every(r => r.status === 'fulfilled' && r.value === true)) return false;
      } else if (await port.stage('pressed') !== true ||
          performance.now() >= deadline || !await port.recheck()) return false;
      return performance.now() < deadline && await port.stage('allow') === true;
    };
    const valid = await checkContact(port.request, deadline, validate, cancel);
    if (!valid || cleanup || !port.fresh() || performance.now() >= deadline) return 'uncertain';
    log.stage = 'release';
    log.release = 'normal';
    releasing = true;
    await send(false);
    log.release_acknowledged = true;
    log.stage = 'receipt';
    const receipt = await port.stage('finish');
    armed = false;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return 'uncertain';
    if (sawEnd(receipt as Record<string,unknown>)) {
      terminated = log.contact_ended = true;
      return 'uncertain';
    }
    const { event, trusted, x, y, elapsed, pointer_type, activation, contact_ended, cleanup_click, cancel_observed } =
      receipt as Record<string, unknown>;
    if (contact_ended !== undefined || cleanup_click !== undefined || cancel_observed !== undefined) return 'uncertain';
    if (event !== 'observed' || activation !== port.activation || trusted !== true || x !== point.x || y !== point.y ||
        pointer_type !== (touch ? 'touch' : undefined) ||
        elapsed !== null && (typeof elapsed !== 'number' || !Number.isSafeInteger(elapsed) || elapsed < 0)) return 'uncertain';
    if (onUp) log.trusted_mouseup = true;
    else log.trusted_click = true;
    terminated = true;
    verified = true;
    log.stage = 'verified';
    return { event, elapsed };
  } catch (error) {
    if (!pressed) throw error;
    return 'uncertain';
  } finally {
    if (armed) {
      cancel();
      if (cleanup) await cleanup;
      try {
        const observation = await port.stage('cancel');
        if (observation && typeof observation === 'object' && !Array.isArray(observation)) {
          const info = observation as Record<string,unknown>;
          if (touch && log.release === 'cleanup' && info.cancel_observed === true && info.cleanup_click !== true) {
            terminated = true;
            log.cancel_observed = true;
          }
          if (sawEnd(info)) terminated = log.contact_ended = true;
          else if (log.release === 'normal' && !log.release_acknowledged && info.event === 'observed' &&
              info.contact_ended === undefined && info.cleanup_click === undefined && info.cancel_observed === undefined &&
              info.trusted === true && info.x === point.x && info.y === point.y &&
              info.pointer_type === (touch ? 'touch' : undefined) && info.activation === port.activation) {
            terminated = true;
            if (onUp) log.mouseup_without_ack = true;
            else log.click_without_ack = true;
          }
        }
        if (log.release === 'cleanup' && observation && typeof observation === 'object' &&
            'cleanup_click' in observation && observation.cleanup_click === true) log.cleanup_click = true;
      } catch { /* The in-page guard expires independently. */ }
    }
    if (finishContact) {
      const ended = !pressed || terminated;
      if (!ended) log.contact_unresolved = true;
      finishContact(ended, touch && releasing, touch && verified ? tap : undefined);
    }
  }
}

const mouseArmMs = 1500;

// This observer runs in a dedicated Chromium world. Only a matching trusted
// mouse stream counts. A synthetic click, a stray event or an extra click
// invalidates the proof. A failed release cannot undo effects of pointerdown.
export const mouseSource = String.raw`(el,p,current,onClick,onUp=false) => {
  const types=['pointerdown','mousedown','pointerup','mouseup','click'];
  let active=false, cleanupClick=false, allowed=false, bad=false, index=0, timer, pointer, elapsed=null, expiry;
  // The physical end can survive a changed page or a missing reply.
  // Never infer a click or application success from this witness.
  let downId,ended,ambiguous=false;
  const close=()=>{
    if (!active) return;
    active=false;
    clearTimeout(timer);
    for (const type of types) window.removeEventListener(type,record,true);
  };
  const record=e=>{
    if (!active) return;
    const cleanup=e.isTrusted && e.clientX===-8 && e.clientY===-8;
    if (cleanup && e.type==='click') cleanupClick=true;
    const atPoint=e.clientX===p.x && e.clientY===p.y;
    if (e.isTrusted && (e.type==='pointerdown'||e.type==='pointerup')) {
      const primary=e.pointerType==='mouse' && e.isPrimary===true && e.button===0 &&
        Number.isSafeInteger(e.pointerId) && e.pointerId>0;
      if (e.type==='pointerdown') {
        if (downId!==undefined || !primary || !atPoint || e.buttons!==1 || !e.target || !el.contains(e.target)) ambiguous=true;
        else downId=e.pointerId;
      } else if (!primary || e.pointerId!==downId || e.buttons!==0 || ended || !atPoint&&!cleanup) {
        ambiguous=true;
      } else ended={contact_ended:true,pointer_type:'mouse',x:e.clientX,y:e.clientY};
    }
    if (!e.isTrusted || !atPoint && !cleanup) {bad=true;return;}
    let valid=false;
    try {
      valid=!cleanup && !bad && !ambiguous && performance.now()<expiry && types[index]===e.type &&
        el.contains(e.target) && e.button===0 && e.buttons===(index<2?1:0) &&
        !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey &&
        (index<2 || allowed) && current(e.type);
      if (valid && (index===0 || index===2)) {
        if (index===0) pointer=e.pointerId;
        valid=e.pointerType==='mouse' && e.isPrimary && pointer===e.pointerId;
      }
      if (valid && index===4) valid=!onUp && e.detail===1 && e.pointerType==='mouse' && e.pointerId===pointer;
    } catch { valid=false; }
    if (!valid) {
      bad=true;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    index++;
    if (index===(onUp?4:5)) elapsed=onClick();
  };
  return phase=>{
    if (phase==='arm') {
      if (active || downId!==undefined || bad || !current()) return false;
      active=true;
      expiry=performance.now()+${mouseArmMs};
      for (const type of types) window.addEventListener(type,record,true);
      timer=setTimeout(close,3000);
      return true;
    }
    if (phase==='finish' || phase==='cancel') {
      const complete=active && allowed && !bad && !ambiguous && ended && index===(onUp?4:5);
      close();
      if (complete) return {event:'observed',trusted:true,x:p.x,y:p.y,elapsed,...(onUp?{activation:'mouseup'}:{})};
      // A second read after a lost finish may disclose termination only.
      const end=!ambiguous && ended;
      if (phase==='cancel' && cleanupClick) return {...end,cleanup_click:true};
      return end || false;
    }
    if (!active || bad || allowed || index!==2 || performance.now()>=expiry || !current()) return false;
    if (phase==='pressed') return true;
    if (phase!=='allow') return false;
    allowed=true;
    return true;
  };
}`;
