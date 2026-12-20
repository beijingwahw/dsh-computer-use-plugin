export function parseField(s) {
    if (/\b(?:click|send|delete|pay|submit)\b|点击|发送|删除|支付|提交/u.test(s))
        return null;
    if (/\btotals block\b|汇总区/u.test(s))
        return /\b(?:email|date|phone|address)\b|日期|邮箱/u.test(s) ? null : 'summary';
    if (/\b(?:table|block of totals|line.item|discount|tax rate|tax percentage)\b|税率|折扣/u.test(s))
        return null;
    const keys = [];
    const ask = (field, test) => { if (test.test(s))
        keys.push(field); };
    ask('due', /\b(?:due date|payment date|date due)\b|到期日/u);
    ask('issued', /\b(?:issue date|invoice date|date the invoice was issued|date of issue)\b|开票日期/u);
    ask('number', /\binvoice (?:no|number|id)\b|发票号码/u);
    ask('email', /\b(?:email|e-mail)\b|邮箱/u);
    ask('phone', /\b(?:phone|telephone)\b|电话/u);
    ask('taxId', /\b(?:tax|vat) (?:id|identification|number)\b|税号/u);
    ask('cash', /\bcash (?:tendered|amount|received|paid)\b|实收现金|现金实收/u);
    ask('change', /\bchange (?:given|due|amount|returned)\b|找零/u);
    ask('subtotal', /\bsub[ -]?total\b|小计/u);
    if (/\b(?:total|grandtotal)\b|总计|合计金额/u.test(s.replace(/\bsub[ -]total\b/gu, '')))
        keys.push('total');
    ask('tax', /\b(?:tax|vat) amount\b|税额/u);
    ask('iban', /\biban\b/u);
    ask('bic', /\b(?:bic|swift)\b/u);
    const from = /\b(?:sender|supplier|from)\b|发件人|供应商|卖方/u.test(s);
    const to = /\b(?:recipient|customer|bill.to|buyer)\b|收件人|客户|买方/u.test(s);
    if (from && to)
        return null;
    if (from || to) {
        ask(from ? 'senderCity' : 'recipientCity', /\bcity\b|城市/u);
        ask(from ? 'senderZip' : 'recipientZip', /\b(?:postal|zip)\b|邮编/u);
        ask(from ? 'sender' : 'recipient', /\bblock\b|地址块|信息块/u);
    }
    return keys.length === 1 ? keys[0] : null;
}
const h = (b) => b.y1 - b.y0;
const cy = (b) => (b.y1 + b.y0) / 2;
const join = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const fold = (s) => s.normalize('NFD').toLowerCase().replace(/[^\p{L}\d]/gu, '');
const byX = (a, b) => a.bbox.x0 - b.bbox.x0;
const byY = (a, b) => cy(a.bbox) - cy(b.bbox) || byX(a, b);
const aligned = (a, b) => Math.abs(cy(a) - cy(b)) <= .65 * Math.max(h(a), h(b));
export function documentMode(rgb, width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width * height > 16000000 || rgb.length !== 3 * width * height)
        return null;
    // Detect one-pixel strokes by adjacent changes of opposite polarity.
    // Photographed receipts have more texture and wider, softer edges.
    let thin = 0, strong = 0, flat = 0, count = 0;
    for (let y = 0; y < height; y += 3) {
        let prior = 0, delta = 0;
        for (let x = 0, i = y * width * 3; x < width; x++, i += 3) {
            const tone = (rgb[i] * 77 + rgb[i + 1] * 150 + rgb[i + 2] * 29) >> 8;
            if (x) {
                const d = tone - prior;
                if (Math.abs(d) < 6)
                    flat++;
                if (Math.abs(d) > 46)
                    strong++;
                if (Math.abs(d) > 35 && Math.abs(delta) > 35 && delta * d < 0)
                    thin++;
                delta = d;
                count++;
            }
            prior = tone;
        }
    }
    const scale = Math.min(4, Math.floor(Math.sqrt(16000000 / (width * height))), Math.floor(8192 / Math.max(width, height)));
    if (scale > 1 && strong > count * .004 && thin > strong * .18 && flat > count * .88)
        return { scale, mode: '11', ink: true };
    return { scale: 1, mode: '6', ink: false };
}
// Normalize the polarity and contrast of small text using the dominant
// local paper tone. Preserve dimensions for mapping to the original screenshot.
export function documentInk(rgb, width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width * height > 16000000 || rgb.length !== 3 * width * height)
        return null;
    const out = Buffer.alloc(width * height);
    for (let y = 0; y < height; y += 20)
        for (let x = 0; x < width; x += 20) {
            const right = Math.min(width, x + 20), bottom = Math.min(height, y + 20);
            const hist = new Uint16Array(32);
            let peak = 0;
            for (let v = y; v < bottom; v++)
                for (let u = x; u < right; u++) {
                    const i = v * width + u, k = 3 * i;
                    const tone = (rgb[k] * 77 + rgb[k + 1] * 150 + rgb[k + 2] * 29) >> 8;
                    out[i] = tone;
                    const bucket = tone >> 3;
                    if (++hist[bucket] > hist[peak])
                        peak = bucket;
                }
            const bg = peak * 8 + 4;
            for (let v = y; v < bottom; v++)
                for (let u = x; u < right; u++) {
                    const i = v * width + u;
                    const delta = bg >= 135 ? bg - out[i] : out[i] - bg;
                    out[i] = 255 - Math.max(0, Math.min(255, Math.round((delta - 9) * 1.55)));
                }
        }
    return out;
}
function category(raw) {
    const k = fold(raw);
    if (/^(?:subtotal[es]?|subtota|subttl|subtotaal|soustotal|[zv]w?ischensumme|nettotal|net1amt|netsales|小计)$/u.test(k))
        return 'subtotal';
    if (/^(?:totale?|totaal|grandtotal|gesamt|totaldue|totalsales|totalbayar|forheretotal|合计|总计|应付金额)$/u.test(k))
        return 'total';
    if (/^(?:tax|taxamt|vat|tva|iva|mwst|btw|pb1|pbl|pajak|pajakresto|prest|税额|税金)\d{0,4}$/u.test(k))
        return 'tax';
    if (/^(?:cash|cashidr|paycash|tunai|tendered|cashtendered|paidcash|bayar|实收现金|实收|现金)$/u.test(k))
        return 'cash';
    if (/^(?:changed?|changes|changedue|kembali|kembalian|找零|找回)$/u.test(k))
        return 'change';
    return null;
}
const currency = /^(?:rp\.?|idr|usd|eur|gbp|[$£€¥])$/iu;
const amount = /^(?:rp\.?|idr|usd|eur|gbp|[$£€¥])?[-+]?\d[\d.,'’]*[$£€¥]?$/iu;
function totals(field, words) {
    const anchors = words.filter(w => category(w.text) || /^(?:sub|grand|net|pb|mw)$/u.test(fold(w.text)));
    if (anchors.length > 80)
        return null;
    const matches = [];
    for (const label of anchors) {
        const b = label.bbox;
        const right = words.filter(w => w.bbox.x0 >= b.x1 - h(b) * .12 && w !== label && aligned(b, w.bbox)).sort(byX);
        let key = category(label.text), start = 0, anchor = b;
        if (right.length && right[0].bbox.x0 - b.x1 < 1.6 * h(b)) {
            const pair = category(label.text + right[0].text);
            if (pair && (!amount.test(right[0].text) || fold(label.text) === 'pb')) {
                key = pair;
                anchor = join(b, right[0].bbox);
                start++;
            }
        }
        if (!key)
            continue;
        if (key === 'cash' && right.some(w => /^(?:change|back|discount|return)$/u.test(fold(w.text))))
            continue;
        if (key === 'total' && words.some(w => /^(?:sub|net)$/u.test(fold(w.text)) && w.bbox.x1 <= b.x0 && b.x0 - w.bbox.x1 < 1.6 * h(b) && aligned(w.bbox, b)))
            continue;
        const tail = right.slice(start);
        if (tail.some(t => category(t.text) && category(t.text) !== key))
            continue;
        if (tail.some(w => /^(?:items?|qty|quantity|points|units|oty|discount|savings|count|数量|件数)$/u.test(fold(w.text))))
            continue;
        const candidates = [];
        for (let i = 0; i < tail.length; i++) {
            const word = tail[i];
            if (!amount.test(word.text) || /[%°]/u.test(tail[i + 1]?.text?.[0] ?? ''))
                continue;
            if (key === 'tax' && tail[i + 1] && /^\d{1,2}$/u.test(word.text) && word.bbox.x0 - anchor.x1 < 1.4 * h(b))
                continue;
            let rect = word.bbox;
            if (i > 0 && currency.test(tail[i - 1].text) && rect.x0 - tail[i - 1].bbox.x1 < 2 * h(rect))
                rect = join(rect, tail[i - 1].bbox);
            while (i + 1 < tail.length && tail[i + 1].bbox.x0 - rect.x1 < .7 * h(rect) && /^[.,\d]+$/u.test(tail[i + 1].text)) {
                rect = join(rect, tail[++i].bbox);
            }
            if (h(rect) > .36 * h(b) && h(rect) < 2.35 * h(b) && Math.abs(cy(rect) - cy(b)) <= h(b) * .73)
                candidates.push(rect);
        }
        if (candidates.length > 1 && field === key)
            return null;
        if (candidates.length !== 1)
            continue;
        const value = candidates[0];
        if (matches.some(m => m.key === key && m.value.x0 === value.x0 && m.value.y0 === value.y0))
            continue;
        matches.push({ key, value, label: anchor });
    }
    if (field === 'summary') {
        const group = matches.filter(m => ['subtotal', 'tax', 'total'].includes(m.key));
        if (group.length !== 3 || new Set(group.map(m => m.key)).size !== 3)
            return null;
        const [one, two, three] = group.sort((a, b) => cy(a.value) - cy(b.value));
        if (one.key !== 'subtotal' || three.key !== 'total' || [two, three].some(t => Math.abs(t.label.x0 - one.label.x0) > 2 * h(one.label)) ||
            three.value.y0 - one.value.y1 > 7 * h(one.value))
            return null;
        return group.map(m => join(m.label, m.value)).reduce(join);
    }
    const group = matches.filter(m => m.key === field);
    return group.length === 1 ? group[0].value : null;
}
function address(field, words) {
    // Associate postal codes with nearby city names and the left edge of
    // the preceding lines. Use headers and contact details to assign roles.
    const codes = words.filter(w => /^\d{4,6}$/u.test(w.text));
    if (!codes.length || codes.length > 50)
        return null;
    const groups = [];
    for (const zip of codes) {
        const b = zip.bbox, size = h(b);
        const city = words.filter(w => aligned(b, w.bbox) && w.bbox.x0 >= b.x1 && w.bbox.x0 - b.x1 < 2.4 * size && /^\p{L}{2,}$/u.test(w.text)).sort(byX)[0];
        if (!city)
            continue;
        const line = join(b, city.bbox);
        const left = words.filter(w => Math.abs(w.bbox.x0 - b.x0) < size * .78 && w.bbox.y1 <= b.y0 && b.y0 - w.bbox.y1 < 10 * size).sort(byY).reverse();
        if (left.length > 32)
            continue;
        const address = [line];
        let top = b;
        let heading = '';
        for (const word of left) {
            const a = word.bbox;
            if (aligned(a, top) || cy(top) - cy(a) > size * 2.9 || h(a) > size * 2.4)
                continue;
            const cells = words.filter(w => aligned(a, w.bbox) && w.bbox.x0 > a.x0 && w.bbox.x0 - a.x0 < 20 * size).sort(byX);
            let row = a;
            let name = word.text;
            for (const cell of cells) {
                if (cell.bbox.x0 - row.x1 > size * 1.55)
                    break;
                row = join(row, cell.bbox);
                name += cell.text;
            }
            if (/^(?:bill(?:ed)?to|to|recipient|customer|patient|addressee|rechnung.*an|factur(?:ar|eren).*|from|supplier|provider|sender|von|issuingauthority|买方|卖方|收件人|发件人)$/u.test(fold(name))) {
                heading = fold(name);
                break;
            }
            if (address.length >= 4 || name.includes('@') || /^(?:inv|date|due)/iu.test(name))
                break;
            address.push(row);
            top = a;
        }
        if (address.length < 2 && !heading)
            continue;
        const contact = words.filter(w => w.bbox.y0 >= b.y1 && w.bbox.y0 - b.y1 < size * 4 && Math.abs(w.bbox.x0 - b.x0) < size * 1.3 &&
            (w.text.includes('@') || /^\+\d/u.test(w.text)));
        const role = heading ? /^(?:from|supplier|provider|sender|von|issuingauthority|卖方|发件人)$/u.test(heading) ? 'sender' : 'recipient' : contact.length ? 'sender' : '';
        if (role === 'sender') {
            for (const w of contact) {
                let tail = w.bbox;
                for (const t of words.filter(t => t.bbox.x0 >= tail.x1 && aligned(t.bbox, tail)).sort(byX)) {
                    if (t.bbox.x0 - tail.x1 > size)
                        break;
                    tail = join(tail, t.bbox);
                }
                address.push(tail);
            }
        }
        groups.push({ zip: b, city: city.bbox, rect: address.reduce(join), role });
    }
    const role = field.startsWith('sender') ? 'sender' : 'recipient';
    let candidates = groups.filter(g => g.role === role);
    if (!candidates.length && groups.length === 2 && groups.some(g => g.role && g.role !== role))
        candidates = groups.filter(g => !g.role);
    if (candidates.length !== 1)
        return null;
    const g = candidates[0];
    return field.endsWith('City') ? g.city : field.endsWith('Zip') ? g.zip : g.rect;
}
function identifier(field, words) {
    const hits = [];
    for (const w of words) {
        const token = w.text;
        const b = w.bbox;
        if (field === 'number' && /^inv[-#]\d[\d-]{3,}$/iu.test(token))
            hits.push(b);
        if (field === 'taxId' && /^[A-Z]{2}[\dA-Z]{7,13}$/u.test(token) && token.replace(/\D/gu, '').length >= 6)
            hits.push(b);
        if (hits.length > 1)
            return null;
    }
    if (field === 'number' || field === 'taxId')
        return hits[0] ?? null;
    const re = field === 'email' ? /@/u : field === 'iban' ? /^[A-Z]{2}\d{2}/u : field === 'phone' ? /^\+\d/u : /^[A-Z]{6}[A-Z0-9]{2}/u;
    const starts = words.filter(w => re.test(w.text));
    if (starts.length > 32)
        return null;
    for (const first of starts) {
        const b = first.bbox;
        const row = words.filter(w => aligned(b, w.bbox)).sort(byX);
        const index = row.indexOf(first);
        if (field === 'bic') {
            if (row.some(w => /^(?:bic|swift)/iu.test(w.text) && w.bbox.x1 < b.x0) && /^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/u.test(first.text))
                hits.push(b);
            continue;
        }
        let value = first.text, rect = b;
        const before = row[index - 1];
        if (field === 'email' && value.startsWith('@') && before && b.x0 - before.bbox.x1 < h(b)) {
            value = before.text + value;
            rect = join(before.bbox, rect);
        }
        const next = field === 'email' ? /^[\w.-]+$/u : field === 'phone' ? /^[0-9()-]+$/u : /^[\dA-Z]{1,5}$/u;
        for (const w of row.slice(index + 1)) {
            if (w.bbox.x0 - rect.x1 > h(b) * 1.3 || !next.test(w.text))
                break;
            if (field === 'email' && /\.[a-z]{2,}$/iu.test(value))
                break;
            value += field === 'email' && /@[a-z]+$/iu.test(value) && /^(?:com|net|org|eu|io|de|fr)$/iu.test(w.text) ? '.' + w.text : w.text;
            rect = join(rect, w.bbox);
        }
        const valid = field === 'email' ? /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/iu : field === 'phone' ? /^\+[\d()-]{7,21}$/u : /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u;
        if (valid.test(value))
            hits.push(rect);
    }
    return hits.length === 1 ? hits[0] : null;
}
function date(field, words) {
    const values = words.filter(w => /^(?:\d{4}[-/.]\d\d[-/.]\d\d|\d\d[-/.]\d\d[-/.]\d{4})$/u.test(w.text));
    if (!values.length || values.length > 12)
        return null;
    const due = /^(?:due|duedate|scadenza|echeance|fallig|vervaldatum|vencimiento|到期日)$/u;
    const issued = /^(?:issued|issuedate|invoicedate|开票日期)$/u;
    const tagged = values.map(w => {
        const left = words.filter(v => v.bbox.x1 <= w.bbox.x0 && aligned(w.bbox, v.bbox) && w.bbox.x0 - v.bbox.x1 < 18 * h(w.bbox)).sort(byX).slice(-3);
        const kind = left.some(t => due.test(fold(t.text))) ? 'due' : left.some(t => issued.test(fold(t.text))) ? 'issued' : '';
        return { kind, box: w.bbox };
    });
    const matches = tagged.filter(t => t.kind === field);
    if (matches.length)
        return matches.length === 1 ? matches[0].box : null;
    // A footer may repeat the due date well below the paired dates.
    // Require a second nearby date in the same column for this fallback.
    if (values.length > 2 && field === 'issued' && values.slice(2).every(t => t.text === values[1].text &&
        t.bbox.y0 - values[1].bbox.y1 > 5 * h(t.bbox)) && values[0].text !== values[1].text &&
        Math.abs(values[0].bbox.x0 - values[1].bbox.x0) < h(values[0].bbox) &&
        values[1].bbox.y0 - values[0].bbox.y1 < 4 * h(values[0].bbox) && !tagged[0].kind)
        return values[0].bbox;
    const untagged = tagged.filter(t => !t.kind);
    if (values.length === 2 && untagged.length === 1)
        return untagged[0].box;
    if (values.length === 1 && field === 'issued')
        return untagged[0]?.box ?? null;
    if (values.length !== 2 || untagged.length !== 2)
        return null;
    if (aligned(values[0].bbox, values[1].bbox))
        values.sort(byX);
    return values[field === 'due' ? 1 : 0].bbox;
}
export function locateField(field, words, width, height, ink) {
    const ordered = [...words].sort(byY);
    const amount = field === 'subtotal' || field === 'total' || field === 'tax' || field === 'cash' || field === 'change' || field === 'summary';
    const box = amount ? totals(field, ordered) :
        field.startsWith('sender') || field.startsWith('recipient') ? address(field, ordered) :
            field === 'issued' || field === 'due' ? date(field, ordered) : identifier(field, ordered);
    if (!box)
        return null;
    const size = h(box);
    const block = field === 'sender' || field === 'recipient' || field === 'summary';
    // Fixed-length digits provide a local size estimate independent of
    // ascenders or a noisy bounding box extending into the line above.
    const widthOfDigit = field === 'due' || field === 'issued' ? (box.x1 - box.x0) / 10 :
        field.endsWith('Zip') ? (box.x1 - box.x0) / (ordered.find(t => t.bbox === box)?.text.length ?? 5) : 0;
    const letterPad = field.endsWith('City') && ordered.find(t => t.bbox === box)?.text.match(/[gjpqy]/u) ? .28 : .44;
    const pad = block ? .075 : !ink ? .15 : widthOfDigit ? Math.min(.58, Math.max(.04, (widthOfDigit * 2.45 / size - 1) / 2)) :
        field === 'total' || field === 'subtotal' || field === 'email' ? .26 : field.endsWith('City') ? letterPad : .36;
    const px = block ? .025 : ink ? .145 : .18;
    return { box: { x0: Math.max(0, box.x0 - size * px) / width, x1: Math.min(width, box.x1 + size * px) / width,
            y0: Math.max(0, box.y0 - size * pad) / height, y1: Math.min(height, box.y1 + size * pad) / height } };
}
// Both proposals are in the same normalized frame. Never average competing
// rows. If one box bleeds into a neighbouring row, prefer the tighter fit.
export function reconcileFields(first, second) {
    if (!first || !second)
        return first ?? second;
    const a = first.box, b = second.box;
    const dx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const dy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (dx < .55 * Math.min(a.x1 - a.x0, b.x1 - b.x0) || dy < .55 * Math.min(h(a), h(b)))
        return null;
    if (Math.max(h(a), h(b)) > 1.4 * Math.min(h(a), h(b)))
        return h(a) < h(b) ? first : second;
    return { box: { x0: (a.x0 + b.x0) / 2, y0: (a.y0 + b.y0) / 2, x1: (a.x1 + b.x1) / 2, y1: (a.y1 + b.y1) / 2 } };
}
