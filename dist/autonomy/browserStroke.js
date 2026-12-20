import { checkEffect, measuredError, middle, separation } from './browserSpatial.js';
export const strokeLog = () => ({ press: 'not_sent', moves: 0, corrected: false, release: 'not_sent',
    acknowledged: false, events: false, geometry: false, pixels: false });
const finite = (v) => v && Number.isFinite(v.x) && Number.isFinite(v.y);
const close = (a, b, limit) => finite(a) && finite(b) && separation(a, b) <= limit;
// A drag is one authorized action. Only a bounded translation correction
// based on observed feedback may change its waypoints. Never retry input.
export async function dispatchStroke(spec, scene, path, port, log) {
    const { points } = path;
    let pressed = false, releasing = false, armed = false;
    const send = async (type, p) => {
        const ack = await port.request('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left',
            buttons: type === 'mouseReleased' ? 0 : 1, clickCount: points.length === 1 && type !== 'mouseMoved' ? 1 : 0, pointerType: 'mouse', modifiers: 0 });
        if (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).length)
            throw new Error('Invalid pointer acknowledgement');
    };
    try {
        armed = true;
        const armedOK = port.refinement ? await port.stage('refine', points) :
            port.recheckPress ? await port.stage('arm', points, port.nominal ?? null, true) :
                port.nominal ? await port.stage('arm', points, port.nominal) : await port.stage('arm', points);
        if (armedOK !== true || !port.live())
            return false;
        port.beforeSend();
        pressed = true;
        log.press = 'unknown';
        let last = points[0];
        await send('mousePressed', last);
        log.press = 'acknowledged';
        for (let i = 1; i < points.length; i++) {
            if (!port.live())
                return false;
            let p = points[i];
            if ((spec.op === 'move' || spec.op === 'place') && i > 1) {
                const b = await port.stage('check', i, p);
                if (!b || !finite(middle(b)))
                    return false;
                const m = middle(b), src = spec.op === 'place' ? scene.marks.find(m => m.kind === 'circle') : scene.marks[0];
                const dx = Math.round(path.center.x + last.x - points[0].x - m.x);
                const dy = Math.round(path.center.y + last.y - points[0].y - m.y);
                if (Math.hypot(dx, dy) > Math.min(12, Math.max(src.w, src.h) * .28) ||
                    i > 2 && !close(m, { x: path.center.x + points[i - 1].x - points[0].x, y: path.center.y + points[i - 1].y - points[0].y }, 1.1))
                    return false;
                p = { x: p.x + dx, y: p.y + dy };
                if (dx || dy)
                    log.corrected = true;
            }
            const r = scene.box;
            if (!finite(p) || p.x < r.x + 3 || p.y < r.y + 3 || p.x >= r.x + r.w - 3 || p.y >= r.y + r.h - 3 ||
                !await port.check(p) || !await port.stage('check', i, p) || !port.live())
                return false;
            await send('mouseMoved', p);
            last = p;
            log.moves++;
        }
        if (!port.live() || !await port.check(last) || port.recheckPress && !await port.recheckPress() || await port.stage('up') !== true || !port.live())
            return false;
        releasing = true;
        log.release = 'normal';
        await send('mouseReleased', last);
        log.acknowledged = true;
        const feedback = await port.stage('finish');
        if (!feedback || typeof feedback !== 'object' || !port.live())
            return false;
        log.events = true;
        const metric = measuredError(spec, scene, feedback.points);
        if (metric)
            log.relation = metric;
        // An intermediate result may exceed the requested tolerance only when
        // the verifier can propose a fresh, separately bound placement.
        const provisional = port.readPlacement && !port.refinement && port.recheckPress;
        const error = checkEffect(provisional ? { op: spec.op } : spec, scene, path, feedback);
        if (error === null || !Number.isFinite(error))
            return false;
        log.error_px = Math.round(error * 1000) / 1000;
        if (port.observePoint && log.calibration) {
            const marker = feedback.points?.[0];
            log.calibration.consistent = !!marker && port.observePoint(middle(marker));
            if (!log.calibration.consistent)
                return false;
        }
        if (port.readPlacement && (!feedback.points || !port.readPlacement(feedback.points)))
            return false;
        log.geometry = true;
        return true;
    }
    catch {
        return false;
    }
    finally {
        if (pressed && !releasing) {
            log.release = 'cleanup';
            try {
                await send('mouseReleased', { x: -8, y: -8 });
                log.acknowledged = true;
            }
            catch { /* never duplicate release */ }
        }
        if (armed)
            try {
                await port.stage('close');
            }
            catch { /* in-page timer also expires */ }
    }
}
