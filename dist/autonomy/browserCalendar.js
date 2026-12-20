import { fieldValue } from './browserFields.js';
export const maxMonthTurns = 18;
export function validCalendar(q) {
    return !!q && typeof q === 'object' && !Array.isArray(q) && Object.hasOwn(q, 'iso') && Object.hasOwn(q, 'order') &&
        Object.keys(q).length === 2 && typeof q.iso === 'string' && fieldValue('date', q.iso) === q.iso &&
        ['mdy', 'dmy', 'iso'].includes(q.order);
}
export function parseCalendar(goal, order) {
    if (typeof goal !== 'string' || goal.length > 120 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const m = /^Select ([\d/-]+) as the date and (?:hit|click|press) (submit|Submit|Apply|Done)\.?$/u.exec(goal) ??
        /^Choose ([\d/-]+) from the calendar and (?:click|press) (Submit|Apply|Done)\.?$/u.exec(goal) ??
        /^选择日期「?([\d年月日/-]+)」?，点击「(提交|应用|完成|Submit|Apply|Done)」。?$/u.exec(goal);
    if (!m || goal.startsWith('选择日期「') !== goal.includes('」，'))
        return null;
    const iso = fieldValue('date', m[1], order);
    if (!iso)
        return null;
    const calendar = { iso, order: order === 'mdy' || order === 'dmy' ? order : 'iso' };
    return { role: 'button', calendar, label: m[2] === 'submit' ? 'Submit' : m[2] };
}
const en = 'January February March April May June July August September October November December'.split(' ');
const weeks = ['Su Mo Tu We Th Fr Sa', 'Sun Mon Tue Wed Thu Fri Sat', '日 一 二 三 四 五 六',
    '周日 周一 周二 周三 周四 周五 周六'].map(s => s.split(' '));
// Read the complete Gregorian grid, including the weekday alignment and
// blanks. The page supplies captions only. It never computes the destination.
export function nextMonth(q, r, prior) {
    if (!validCalendar(q) || !r || typeof r.year !== 'string' || typeof r.month !== 'string' ||
        !/^(?!0000)\d{4}年?$/u.test(r.year) || !Array.isArray(r.week) || r.week.length !== 7 ||
        !Array.isArray(r.cells) || r.cells.length < 4 || r.cells.length > 6 ||
        Array.from(r.cells).some(row => !Array.isArray(row) || row.length !== 7))
        return null;
    const y = Number(r.year.slice(0, 4));
    const m = /^(?:[1-9]|1[0-2])月$/u.test(r.month) ? parseInt(r.month, 10) - 1 : en.indexOf(r.month);
    if (m < 0)
        return null;
    const labels = weeks.find(a => a.includes(r.week[0]));
    if (!labels)
        return null;
    const first = labels.indexOf(r.week[0]);
    if (!labels.every((_, i) => r.week[i] === labels[(first + i) % 7]))
        return null;
    const when = new Date(0);
    when.setUTCFullYear(y, m, 1);
    const offset = (when.getUTCDay() + 7 - first) % 7;
    when.setUTCFullYear(y, m + 1, 0);
    const length = when.getUTCDate();
    for (let i = 0; i < r.cells.length * 7; i++) {
        const n = i - offset + 1;
        if (r.cells[Math.floor(i / 7)][i % 7] !== (n > 0 && n <= length ? String(n) : ''))
            return null;
    }
    if (length + offset > r.cells.length * 7)
        return null;
    const [year, month, day] = q.iso.split('-').map(Number);
    const serial = y * 12 + m;
    const delta = year * 12 + month - 1 - serial;
    const remaining = 2 + Math.abs(delta);
    if (remaining > maxMonthTurns + 2 || prior &&
        (prior.stage !== 'previous' && prior.stage !== 'next' || remaining !== prior.remaining - 1 ||
            serial !== prior.serial + (prior.stage === 'previous' ? -1 : 1)))
        return null;
    return Object.freeze({ serial, remaining, stage: delta === 0 ? 'pick' : delta < 0 ? 'previous' : 'next',
        slot: delta === 0 ? offset + day - 1 : -1 });
}
