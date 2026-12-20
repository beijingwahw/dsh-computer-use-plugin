import { validBrowserText } from './browserText.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { protectedTerm } from './browserRecord.js';
export const pageLabel = 'Requested entry';
export const maxPages = 8;
function word(value) {
    return typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'()\-]{0,71}$/u.test(value) &&
        value.trim() === value && !value.includes('  ') && classifyClickRisk(value) === 'benign' &&
        !protectedTerm(value) && !/password|secret|token|creditcard|accountnumber|验证码|密码|密钥|银行卡|账号/iu.test(value.normalize('NFKC').replace(/[ _.\-]/gu, ''));
}
export function validPages(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.hasOwn(p, 'mode') ||
        !Object.keys(p).every(k => ['mode', ...(p.mode === 'extreme' ? ['column', 'order', 'action'] :
                p.mode === 'directory' ? ['name', 'field'] : ['term', 'button', p.mode === 'rank' ? 'rank' : 'name'])].includes(k)))
        return false;
    if (p.mode === 'extreme')
        return Object.keys(p).length === 4 && ['min', 'max'].includes(p.order) && word(p.column) && word(p.action);
    if (p.mode === 'directory')
        return Object.keys(p).length === 3 && word(p.name) && word(p.field);
    return Object.keys(p).length === 4 && (p.button === 'Search' || p.button === '搜索') &&
        word(p.term) && validBrowserText({ fields: [{ label: '', expected: p.term }] }) &&
        (p.mode === 'rank' ? Number.isSafeInteger(p.rank) && p.rank >= 1 && p.rank <= 96 : p.mode === 'named' && word(p.name));
}
export function parsePages(goal) {
    const classic = /^Use the textbox to enter "([^"]+)" and press "(Search)", then find and click the ([1-9]\d?)(st|nd|rd|th) search result\.?$/u.exec(goal);
    const rank = /^Search for "([^"]+)" and click result ([1-9]\d?)\.?$/u.exec(goal);
    const zh = /^搜索「([^」]+)」，点击第([1-9]\d?)条结果。?$/u.exec(goal);
    const named = /^Search for "([^"]+)" and click the result "([^"]+)"\.?$/u.exec(goal);
    const nameZh = /^搜索「([^」]+)」，点击结果「([^」]+)」。?$/u.exec(goal);
    const contact = /^Find (.+?) in the contact book and click on their (phone number|email|address)\.?$/u.exec(goal);
    const dir = /^Find "([^"]+)" in the directory and click "([^"]+)"\.?$/u.exec(goal) ??
        /^在目录中查找「([^」]+)」，点击「([^」]+)」。?$/u.exec(goal);
    const extreme = /^Across all pages, click "([^"]+)" in the row with the (highest|lowest) "([^"]+)"\.?$/u.exec(goal) ??
        /^跨页查找「([^」]+)」(最大|最小)的行，点击「([^」]+)」。?$/u.exec(goal);
    let pages;
    if (extreme) {
        const zh = extreme[2] === '最大' || extreme[2] === '最小';
        pages = { mode: 'extreme', column: extreme[zh ? 1 : 3], order: ['highest', '最大'].includes(extreme[2]) ? 'max' : 'min', action: extreme[zh ? 3 : 1] };
    }
    else if (classic) {
        const n = Number(classic[3]), ones = n % 10;
        const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ones === 1 ? 'st' : ones === 2 ? 'nd' : ones === 3 ? 'rd' : 'th';
        if (classic[4] !== suffix)
            return null;
        pages = { mode: 'rank', term: classic[1], button: classic[2], rank: n };
    }
    else if (rank || zh) {
        const [, term, n] = (rank ?? zh);
        pages = { mode: 'rank', term, button: rank ? 'Search' : '搜索', rank: Number(n) };
    }
    else if (named || nameZh) {
        const [, term, name] = (named ?? nameZh);
        pages = { mode: 'named', term, button: named ? 'Search' : '搜索', name };
    }
    else if (dir)
        pages = { mode: 'directory', name: dir[1], field: dir[2] };
    else if (contact)
        pages = { mode: 'directory', name: contact[1], field: contact[2] === 'phone number' ? 'Phone' : contact[2] };
    else
        return null;
    return validPages(pages) ? { role: 'link', label: pageLabel, pages } : null;
}
export function nextPage(query, history) {
    if (!validPages(query) || !history.length || history.length > maxPages * 2 - 1)
        return null;
    const visited = [];
    const extreme = query.mode === 'extreme';
    let tied = false;
    let target, prior, count = 0;
    for (const row of history) {
        const { number: n, rows, token, match, next, prev } = row;
        if (extreme ? (match < 0 || typeof row.tied !== 'boolean' || typeof row.score !== 'string' ||
            !/^(?:0|-?[1-9]\d{0,23})$/u.test(row.score)) : row.score !== undefined || row.tied !== undefined)
            return null;
        if (![n, rows, token, match].every(Number.isSafeInteger) || rows < 1 || rows > 12 || token <= 0 ||
            typeof next !== 'boolean' || typeof prev !== 'boolean' || prev !== (n > 1) || n < 1 || n > maxPages ||
            match < -1 || match >= rows || query.mode === 'rank' && match !== -1 ||
            (prior ? prior.kind === 'open' || prior.page !== n : n !== 1))
            return null;
        if (row.pages !== undefined && (!Array.isArray(row.pages) || !row.pages.includes(n) ||
            row.pages.some((k, i) => !Number.isSafeInteger(k) || k < 1 || k > 99 || i > 0 && k !== row.pages[i - 1] + 1) ||
            !next && row.pages.at(-1) !== n))
            return null;
        if (prior?.kind === 'back') {
            const old = visited[n - 1];
            if (!old || !target || old.token !== token || old.match !== match || old.score !== row.score || old.tied !== row.tied || old.next !== next || old.rows !== rows)
                return null;
        }
        else {
            if (n !== visited.length + 1 || visited.some(r => r.token === token))
                return null;
            visited.push(row);
            if (query.mode === 'rank') {
                const slot = query.rank - count - 1;
                if (slot < rows) {
                    prior = { kind: 'open', page: n, slot, remaining: 1 };
                    continue;
                }
                count += rows;
                if (!next || n === maxPages || query.rank - count > (maxPages - n) * 12)
                    return null;
                prior = { kind: 'forward', page: n + 1, slot: -1, remaining: 1 + Math.ceil((query.rank - count) / 12) };
                continue;
            }
            if (query.mode === 'extreme') {
                const delta = target ? BigInt(row.score) - BigInt(target.score) : 0n;
                if (!target || (query.order === 'max' ? delta > 0n : delta < 0n)) {
                    target = row;
                    tied = row.tied;
                }
                else if (delta === 0n)
                    tied = true;
            }
            else if (match !== -1) {
                if (target)
                    return null;
                target = row;
            }
            // Names are unique only after the last page. A match on the first
            // page is a hypothesis, never immediate permission to click.
            if (next) {
                if (n === maxPages)
                    return null;
                prior = { kind: 'forward', page: n + 1, slot: -1, remaining: 2 + (target && !extreme ? 1 : 0) };
                continue;
            }
        }
        if (!target || tied || n < target.number)
            return null;
        prior = n === target.number ? { kind: 'open', page: n, slot: target.match, remaining: 1 } :
            { kind: 'back', page: row.pages?.includes(target.number) ? target.number : n - 1, slot: -1, remaining: 2 };
    }
    return prior ?? null;
}
