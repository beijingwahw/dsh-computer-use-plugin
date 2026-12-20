const pointOps = ['center', 'midpoint', 'perpendicular', 'bisector'];
const angleOp = (op) => op === 'perpendicular' || op === 'bisector';
export const toleranceOf = (s) => 'tolerance' in s ? s.tolerance : undefined;
export function validSpatial(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s) || !Object.hasOwn(s, 'op'))
        return false;
    const keys = Object.keys(s);
    if (!Object.hasOwn(s, 'tolerance') && 'tolerance' in s)
        return false;
    if (s.op !== 'move') {
        if (!pointOps.includes(s.op))
            return !('tolerance' in s) && keys.length === 1 && ['horizontal', 'vertical', 'ring', 'place'].includes(s.op);
        const limit = toleranceOf(s);
        if (!Object.hasOwn(s, 'tolerance'))
            return keys.length === 1 && limit === undefined;
        return keys.length === 2 && typeof limit === 'number' && Math.round(limit * 100) / 100 === limit && limit >= .01 && limit <= 1;
    }
    return keys.every(k => ['op', 'shape', 'direction', 'pixels'].includes(k)) &&
        Object.hasOwn(s, 'shape') && Object.hasOwn(s, 'direction') && (s.shape === 'circle' || s.shape === 'item') &&
        ['up', 'down', 'left', 'right'].includes(s.direction) &&
        (!Object.hasOwn(s, 'pixels') || Number.isSafeInteger(s.pixels) && s.pixels >= 8 && s.pixels <= 512);
}
export function parseSpatial(goal) {
    if (typeof goal !== 'string' || goal.length > 220 || /\p{C}/u.test(goal))
        return null;
    const suffix = /(?:,? (?:and |then )?(?:press|click) (Submit|"[^"]+")|\. Press Submit when done|，(?:然后)?点击「([^」]+)」)[.。]?$/iu.exec(goal);
    if (!suffix)
        return null;
    const label = suffix[2] ?? (suffix[1]?.startsWith('"') ? suffix[1].slice(1, -1) : 'Submit');
    if (!/^(?:Submit|Apply|Check|Done|提交|应用|核对|完成|确认)$/u.test(label))
        return null;
    const task = goal.slice(0, suffix.index);
    const accuracy = /(?: within |，误差不超过)(0\.[0-9]{1,2}|1(?:\.0{1,2})?) *(px|像素|degrees?|°|度)$/iu.exec(task);
    const raw = accuracy ? task.slice(0, accuracy.index) : task;
    const move = /^drag the (circle|item) (left|right|up|down)(?: by ([1-9]\d{0,2}) (?:pixels|px))?$/iu.exec(raw);
    const zh = /^将(圆形|图形)向(左|右|上|下)拖动(?:([1-9]\d{0,2})像素)?$/u.exec(raw);
    let spatial;
    if (move || zh) {
        const m = (move ?? zh);
        const directions = ['left', 'right', 'up', 'down'];
        const direction = directions[zh ? '左右上下'.indexOf(m[2]) : directions.findIndex(k => k === m[2].toLowerCase())];
        spatial = { op: 'move', shape: /^(?:circle|圆形)$/iu.test(m[1]) ? 'circle' : 'item', direction, ...(m[3] ? { pixels: Number(m[3]) } : {}) };
    }
    else if (/^(?:drag the circle (?:into|to the center of) the rectangle|将圆形拖到矩形(?:框)?(?:的)?中心|将圆形拖入矩形框)$/iu.test(raw))
        spatial = { op: 'place' };
    else if (/^(?:draw a horizontal line (?:that runs )?through the dot|过标记点画水平线)$/iu.test(raw))
        spatial = { op: 'horizontal' };
    else if (/^(?:draw a vertical line (?:that runs )?through the dot|过标记点画垂直线)$/iu.test(raw))
        spatial = { op: 'vertical' };
    else if (/^(?:draw a circle centered (?:around|on) the marked point(?: by dragging the mouse)?|以标记点为圆心画圆)$/iu.test(raw))
        spatial = { op: 'ring' };
    else if (/^(?:(?:find and )?click (?:on )?the center of the circle|点击圆心)$/iu.test(raw))
        spatial = { op: 'center' };
    else if (/^(?:(?:find and )?click (?:on )?the (?:shortest )?mid-?point between the two points|点击两点的中点)$/iu.test(raw))
        spatial = { op: 'midpoint' };
    else if (/^(?:add a third point to create a right angle|以蓝点为顶点补出直角)$/iu.test(raw))
        spatial = { op: 'perpendicular' };
    else if (/^(?:create a line that bisects the angle evenly in two|作角平分线)$/iu.test(raw))
        spatial = { op: 'bisector' };
    else
        return null;
    if (accuracy) {
        if (!(spatial.op === 'center' || spatial.op === 'midpoint' || spatial.op === 'perpendicular' || spatial.op === 'bisector') ||
            angleOp(spatial.op) === /^(?:px|像素)$/iu.test(accuracy[2]))
            return null;
        spatial = { ...spatial, tolerance: Number(accuracy[1]) };
    }
    return validSpatial(spatial) ? { role: 'button', label, spatial } : null;
}
export const separation = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const middle = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const round = ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) });
const inside = (r, p, m = 0) => p.x >= r.x + m && p.y >= r.y + m && p.x <= r.x + r.w - m && p.y <= r.y + r.h - m;
const scale = (p, q, t) => ({ x: p.x + q.x * t, y: p.y + q.y * t });
const vector = (p, q) => ({ x: (q.x - p.x) / separation(p, q), y: (q.y - p.y) / separation(p, q) });
const room = (r, p, d) => Math.min(d.x === 0 ? Infinity : ((d.x > 0 ? r.x + r.w : r.x) - p.x) / d.x, d.y === 0 ? Infinity : ((d.y > 0 ? r.y + r.h : r.y) - p.y) / d.y);
export function planStroke(spec, scene) {
    if (!validSpatial(spec) || !scene || !scene.box || !Array.isArray(scene.marks))
        return null;
    const { box: r, marks, width, height } = scene;
    const valid = (b) => b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w >= 0 && b.h >= 0 &&
        b.x >= 0 && b.y >= 0 && b.x + b.w <= width && b.y + b.h <= height;
    if (![width, height].every(n => Number.isSafeInteger(n) && n >= 60 && n <= 16384) || !valid(r) ||
        r.w < 48 || r.h < 48 || r.w > 1600 || r.h > 1200 || !marks.length || marks.length > 5 ||
        Array.from(marks).some(m => !valid(m) || !inside(r, m, -.1) || !inside(r, { x: m.x + m.w, y: m.y + m.h }, -.1) ||
            !['circle', 'line', 'rect', 'polygon'].includes(m.kind) || typeof m.blue !== 'boolean' ||
            m.kind === 'circle' && Math.abs(m.w - m.h) > .5))
        return null;
    const dots = marks.filter(m => m.kind === 'circle'), lines = marks.filter(m => m.kind === 'line');
    const mark = spec.op === 'place' ? (dots[0] ?? marks[0]) : marks[0], c = middle(mark), origin = round(c);
    const path = (points, aim, center = c, radius = 0, vertex) => {
        if (!points.length || points.length > 65 || points.some((p, i) => !inside(r, p, 4) ||
            !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y) || i && separation(p, points[i - 1]) < 1))
            return null;
        const tolerance = toleranceOf(spec);
        if (tolerance !== undefined) {
            const fit = pointError(spec, scene, points[0]);
            if (!fit || fit.value > tolerance)
                return null;
        }
        return { points, aim, center, radius, vertex, distance: separation(aim, center) };
    };
    if (spec.op === 'place') {
        const target = marks.find(m => m.kind === 'rect');
        if (marks.length !== 2 || dots.length !== 1 || !target || mark.w < 12 ||
            Math.min(target.w, target.h) < mark.w + 8 || inside(target, c, -mark.w / 2 - 3))
            return null;
        const goal = middle(target), length = separation(c, goal);
        if (length < 16 || length > 640 || !inside(r, goal, mark.w / 2 + 4))
            return null;
        const n = Math.min(60, Math.ceil(length / 6)), d = vector(c, goal);
        return path(Array.from({ length: n + 1 }, (_, i) => round(scale(origin, d, length * i / n))), goal);
    }
    if (spec.op === 'move') {
        if (marks.length !== 1 || mark.kind === 'line' || spec.shape === 'circle' && mark.kind !== 'circle' || Math.min(mark.w, mark.h) < 12)
            return null;
        const d = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } }[spec.direction];
        const available = room(r, c, d) - (d.x ? mark.w : mark.h) / 2 - 4;
        const length = spec.pixels ?? Math.min(72, Math.floor(available * .74), Math.max(18, Math.round(Math.min(r.w, r.h) * .26)));
        if (length < 8 || length > available)
            return null;
        const n = Math.min(36, Math.max(4, Math.ceil(length / 6)));
        return path(Array.from({ length: n + 1 }, (_, i) => round(scale(origin, d, length * i / n))), scale(c, d, length));
    }
    if (spec.op === 'center') {
        return marks.length === 1 && dots.length === 1 && mark.w >= 16 ? path([origin], c) : null;
    }
    if (dots.length + lines.length !== marks.length || dots.some(m => m.w < 4 || m.w > 22))
        return null;
    if (spec.op === 'midpoint') {
        if (marks.length !== 2 || dots.length !== 2)
            return null;
        const b = middle(dots[1]);
        if (separation(c, b) < Math.max(24, mark.w * 2, dots[1].w * 2))
            return null;
        const mid = { x: (c.x + b.x) / 2, y: (c.y + b.y) / 2 };
        return path([round(mid)], mid, mid);
    }
    if (spec.op === 'perpendicular' || spec.op === 'bisector') {
        const count = spec.op === 'perpendicular' ? 1 : 2, blue = dots.filter(m => m.blue);
        if (dots.length !== count + 1 || blue.length !== 1 || lines.length !== count)
            return null;
        const v = middle(blue[0]), others = dots.filter(m => !m.blue).map(middle);
        const edges = new Set();
        for (const line of lines) {
            const e = line.ends;
            if (!Array.isArray(e) || e.length !== 2 || !Array.from(e).every(p => p && inside(r, p)))
                return null;
            const i = others.findIndex(p => separation(p, v) > 18 &&
                (separation(e[0], v) < 1.25 && separation(e[1], p) < 1.25 || separation(e[1], v) < 1.25 && separation(e[0], p) < 1.25));
            if (i < 0 || edges.has(i))
                return null;
            edges.add(i);
        }
        const a = vector(v, others[0]);
        let d = { x: -a.y, y: a.x };
        if (count === 2) {
            const b = vector(v, others[1]);
            if (separation(a, b) < .16 || separation(a, { x: -b.x, y: -b.y }) < .1)
                return null;
            d = vector({ x: 0, y: 0 }, { x: a.x + b.x, y: a.y + b.y });
        }
        // Enumerate integer points along the dominant axis of each admissible
        // ray. At a fixed axis coordinate the closest direction lies on one
        // of the two pixels bracketing the exact intersection. Avoid short
        // arms that would amplify subpixel placement noise.
        const directions = count === 1 ? [d, { x: -d.x, y: -d.y }] : [d];
        const span = Math.min(600, Math.max(...directions.map(u => room(r, v, u) - 7)));
        const minLength = Math.max(15, span * .55);
        let best, error = Infinity, length = 0;
        for (const u of directions) {
            const axis = Math.abs(u.x) >= Math.abs(u.y) ? 'x' : 'y';
            const other = axis === 'x' ? 'y' : 'x';
            const max = Math.min(span, room(r, v, u) - 7);
            if (max < minLength)
                continue;
            const sign = Math.sign(u[axis]);
            for (let j = 0; j <= Math.ceil(max * Math.abs(u[axis])) + 1; j++) {
                const k = Math.round(v[axis]) + sign * j;
                const t = (k - v[axis]) / u[axis];
                if (t < minLength - 1 || t > max + 1)
                    continue;
                const raw = v[other] + t * u[other];
                for (const neighbor of [Math.floor(raw), Math.ceil(raw)]) {
                    const p = axis === 'x' ? { x: k, y: neighbor } : { x: neighbor, y: k };
                    const len = separation(v, p);
                    if (len < minLength - .71 || len > max + .71 || !inside(r, p, 6) || others.some(o => separation(p, o) < 12))
                        continue;
                    const loss = separation(u, vector(v, p));
                    if (loss < error - 1e-12 || Math.abs(loss - error) <= 1e-12 && len > length) {
                        error = loss;
                        length = len;
                        best = p;
                    }
                }
            }
        }
        return best && error < .017 ? path([best], best, v, 0, v) : null;
    }
    if (marks.length !== 1 || dots.length !== 1)
        return null;
    if (spec.op === 'ring') {
        const radius = Math.min(120, Math.floor(.82 * Math.min(c.x - r.x, c.y - r.y, r.x + r.w - c.x, r.y + r.h - c.y)), Math.floor(Math.min(r.w, r.h) * .28));
        if (radius < 15 || radius < mark.w + 4)
            return null;
        const n = Math.min(60, Math.max(24, Math.ceil(radius * Math.PI / 4)));
        const points = Array.from({ length: n + 1 }, (_, i) => round(scale(c, { x: Math.cos(2 * Math.PI * i / n), y: Math.sin(2 * Math.PI * i / n) }, radius)));
        return path(points, points[n], c, radius);
    }
    const horizontal = spec.op === 'horizontal', d = horizontal ? { x: 1, y: 0 } : { x: 0, y: 1 };
    const length = horizontal ? r.w : r.h, margin = Math.max(7, Math.min(24, length * .08));
    const u = horizontal ? r.x : r.y;
    const start = Math.ceil(u + margin), end = Math.floor(u + length - margin), mid = horizontal ? origin.x : origin.y;
    if (Math.min(mid - start, end - mid) < 6)
        return null;
    const points = [];
    for (const [a, b] of [[start, mid], [mid, end]]) {
        const n = Math.min(28, Math.ceil((b - a) / 4));
        for (let i = 0; i < n; i++)
            points.push(round(scale(origin, d, a - mid + (b - a) * i / n)));
    }
    points.push(round(scale(origin, d, end - mid)));
    return path(points, points[points.length - 1]);
}
export function pointError(spec, scene, marker) {
    if (!finite(marker) || !pointOps.includes(spec.op))
        return null;
    const dots = scene.marks.filter(m => m.kind === 'circle');
    const centers = dots.map(middle);
    if (!centers.every(finite))
        return null;
    if (spec.op === 'center')
        return dots.length === 1 ? { unit: 'px', value: separation(marker, centers[0]) } : null;
    if (spec.op === 'midpoint') {
        if (dots.length !== 2)
            return null;
        const [a, b] = centers;
        return { unit: 'px', value: separation(marker, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }) };
    }
    const vertices = dots.filter(m => m.blue);
    const rest = dots.filter(m => !m.blue).map(middle);
    if (vertices.length !== 1 || rest.length !== (spec.op === 'perpendicular' ? 1 : 2))
        return null;
    const v = middle(vertices[0]);
    if ([marker, ...rest].some(p => separation(p, v) < 1))
        return null;
    const angle = (a, b) => {
        const x = a.x - v.x, y = a.y - v.y, u = b.x - v.x, w = b.y - v.y;
        return Math.atan2(Math.abs(x * w - y * u), x * u + y * w) * 180 / Math.PI;
    };
    const left = angle(rest[0], marker);
    if (spec.op === 'perpendicular')
        return { unit: 'deg', value: Math.abs(left - 90) };
    const right = angle(rest[1], marker), total = angle(rest[0], rest[1]);
    if (total <= 0 || total >= 180 || Math.abs(left + right - total) > 1e-6)
        return null;
    return { unit: 'deg', value: Math.abs(left - right) / 2 };
}
export function measuredError(spec, scene, points) {
    if (!Array.isArray(points) || points[0]?.kind !== 'circle')
        return null;
    const marker = middle(points[0]), e = pointError(spec, scene, marker);
    if (!e || !Number.isFinite(e.value))
        return null;
    let worst = e.value, segment;
    if (e.unit === 'deg') {
        const ends = points[1]?.ends;
        if (points.length !== 2 || points[1]?.kind !== 'line' || !Array.isArray(ends) || ends.length !== 2 || !Array.from(ends).every(finite))
            return null;
        const [p, q] = separation(marker, ends[0]) < separation(marker, ends[1]) ? ends : [ends[1], ends[0]];
        const v = middle(scene.marks.find(m => m.kind === 'circle' && m.blue));
        if (!close(p, marker, 1.25) || !close(q, v, 1.25))
            return null;
        const actual = pointError(spec, scene, { x: v.x + p.x - q.x, y: v.y + p.y - q.y });
        if (!actual || !Number.isFinite(actual.value))
            return null;
        segment = actual.value;
        worst = Math.max(worst, segment);
    }
    const limit = toleranceOf(spec);
    const round = (n) => Math.ceil(n * 1e6) / 1e6;
    return { unit: e.unit, marker: round(e.value), worst: round(worst),
        ...(segment === undefined ? {} : { segment: round(segment) }), ...(limit === undefined ? {} : { limit, within: worst <= limit }) };
}
const finite = (v) => v && Number.isFinite(v.x) && Number.isFinite(v.y);
const close = (a, b, limit) => finite(a) && finite(b) && separation(a, b) <= limit;
// Verify the rendered object itself. Delivering input is insufficient.
// Return the worst geometric residual, in viewport CSS pixels.
export function checkEffect(spec, scene, path, result) {
    const { moved, curve, points } = result;
    const { aim, center, radius } = path;
    if (spec.op === 'move' || spec.op === 'place') {
        const src = spec.op === 'place' ? scene.marks.find(m => m.kind === 'circle') : scene.marks[0];
        if (!moved || !src || moved.kind !== src.kind || !close(middle(moved), aim, 1.1) ||
            Math.abs(moved.w - src.w) > .05 || Math.abs(moved.h - src.h) > .05)
            return null;
        if (spec.op === 'place') {
            const box = scene.marks.find(m => m.kind === 'rect');
            if (!box || moved.x < box.x || moved.y < box.y || moved.x + moved.w > box.x + box.w || moved.y + moved.h > box.y + box.h)
                return null;
        }
        return separation(middle(moved), aim);
    }
    if (path.points.length === 1) {
        if (!Array.isArray(points) || !points.length || points[0]?.kind !== 'circle' || !Number.isFinite(points[0].w) || !Number.isFinite(points[0].h) ||
            points[0].w < 3 || points[0].w > 22 || Math.abs(points[0].h - points[0].w) > .05)
            return null;
        const marker = middle(points[0]);
        // A marker must cover the actual chosen point, allowing for device
        // rounding and small cursor hot-spot offsets in drawing applications.
        if (!close(marker, aim, Math.min(3.6, points[0].w / 2 + .5)))
            return null;
        if (path.vertex && points.length !== 2)
            return null;
        const links = points.slice(1);
        const targets = path.vertex ? [path.vertex] : scene.marks.map(middle);
        if (links.length && (spec.op === 'center' || links.length !== targets.length))
            return null;
        const used = new Set();
        for (const link of links) {
            const e = link?.ends;
            if (link?.kind !== 'line' || !e || e.length !== 2)
                return null;
            const k = targets.findIndex(t => close(e[0], marker, 1.25) && close(e[1], t, 1.25) || close(e[1], marker, 1.25) && close(e[0], t, 1.25));
            if (k < 0 || used.has(k))
                return null;
            used.add(k);
        }
        const metric = measuredError(spec, scene, points);
        if (!metric || metric.within === false)
            return null;
        return separation(marker, aim);
    }
    if (!Array.isArray(curve) || curve.length !== 65 || !Array.from(curve).every(finite))
        return null;
    const start = path.points[0], end = path.points[path.points.length - 1];
    if (!close(curve[0], start, 2) || !close(curve[64], end, 2))
        return null;
    if (spec.op === 'ring') {
        let worst = 0;
        for (const [i, p] of curve.entries()) {
            const a = i * Math.PI / 32;
            if (!close(p, { x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) }, Math.max(5, radius * .15)))
                return null;
            worst = Math.max(worst, Math.abs(separation(p, center) - radius));
        }
        return worst <= Math.min(5, radius * .24) ? worst : null;
    }
    const horizontal = spec.op === 'horizontal';
    const errors = curve.map(p => Math.abs(horizontal ? p.y - center.y : p.x - center.x));
    if (Math.max(...errors) > 1.1 || curve.some((p, i) => i > 0 &&
        (horizontal ? p.x <= curve[i - 1].x : p.y <= curve[i - 1].y)))
        return null;
    return Math.max(...errors);
}
