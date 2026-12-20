export function validCalculation(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p))
        return false;
    const exact = (...keys) => Object.keys(p).length === keys.length && keys.every(k => Object.hasOwn(p, k));
    if (p.from === 'shapes')
        return exact('from', 'op', 'shape') && p.op === 'count' && (p.shape === 'square' || p.shape === 'circle');
    if (p.from === 'expression')
        return exact('from', 'op') && (p.op === 'calculate' || p.op === 'solve');
    if (p.from === 'column')
        return exact('from', 'op', 'column') && typeof p.column === 'string' &&
            /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]{0,39}$/u.test(p.column) && p.column.trim() === p.column &&
            !p.column.includes('  ') && ['sum', 'mean', 'minimum', 'maximum', 'count'].includes(p.op);
    return (p.from === 'paragraph' || p.from === 'textarea') && exact('from', 'op', 'index') && p.op === 'word' &&
        (p.index === 'last' || Number.isSafeInteger(p.index) && p.index > 0 && p.index <= 256);
}
export function parseCalculation(body) {
    const solve = /^(solve for x|solve the math problem|calculate the expression) and (?:type|enter) (?:your answer|the result) (?:into|in) (?:the textbox|"([^"]+)")$/iu.exec(body) ??
        /^(解出 ?x|计算算式)，将结果填入(?:文本框|「([^」]+)」)$/iu.exec(body);
    const word = /^(?:find|take) the (last|first|[1-9]\d{0,2}(?:st|nd|rd|th)) word (?:in|from) the (paragraph|text ?area), (?:type|enter) (?:that|it) into (?:the textbox|the text field|"([^"]+)")$/iu.exec(body);
    const zhWord = /^将(段落|文本区)中(?:的)?(最后一个|第[1-9]\d{0,2}个)单词填入(?:文本框|「([^」]+)」)$/u.exec(body);
    const column = /^(?:calculate|find) the (sum|mean|count|minimum|maximum) of column "([^"]+)" and (?:enter|type) (?:it|the result) (?:into|in) "([^"]+)"$/iu.exec(body) ??
        /^计算「([^」]+)」列的(总和|平均值|数量|最小值|最大值)，填入「([^」]+)」$/u.exec(body);
    const count = /^(?:type|enter) the (?:total )?number of (?:visible )?(blocks|squares|circles) (?:into|in) (?:the textbox|the text field|"([^"]+)")$/iu.exec(body) ??
        /^count the (?:visible )?(blocks|squares|circles) and (?:type|enter) the (?:result|total) (?:into|in) (?:the textbox|"([^"]+)")$/iu.exec(body) ??
        /^数出(?:可见的)?(方块|正方形|圆形|圆点)(?:的)?总数并填入(?:文本框|「([^」]+)」)$/u.exec(body);
    let program, target = '';
    if (solve) {
        program = { from: 'expression', op: /^(?:solve for|解出)/iu.test(solve[1]) ? 'solve' : 'calculate' };
        target = solve[2] ?? '';
    }
    else if (word || zhWord) {
        const m = (word ?? zhWord);
        const position = m[word ? 1 : 2].toLowerCase();
        const n = Number.parseInt(position.replace(/^第/u, ''), 10);
        const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
        if (word && Number.isFinite(n) && !position.endsWith(suffix))
            return null;
        const index = ['last', '最后一个'].includes(position) ? 'last' : position === 'first' ? 1 : n;
        program = { from: /^(paragraph|段落)$/iu.test(m[word ? 2 : 1]) ? 'paragraph' : 'textarea', op: 'word', index };
        target = m[3] ?? '';
    }
    else if (count) {
        program = { from: 'shapes', op: 'count', shape: /^(circles|圆形|圆点)$/iu.test(count[1]) ? 'circle' : 'square' };
        target = count[2] ?? '';
    }
    else if (column) {
        const names = ['总和', '平均值', '数量', '最小值', '最大值'];
        const ops = ['sum', 'mean', 'count', 'minimum', 'maximum'];
        const zh = body.startsWith('计算');
        const op = ops[zh ? names.indexOf(column[2]) : ops.findIndex(v => v === column[1].toLowerCase())];
        program = { from: 'column', op, column: column[zh ? 1 : 2] };
        target = column[3];
    }
    else
        return null;
    return validCalculation(program) ? { source: 'derived', program, target } : null;
}
// This kernel is serialized into the isolated world as well as executed
// over independently checked observations in the host. Keep it closed.
// Fractions are exact. Reject non-linear equations, non-unique solutions,
// excessive precision and intermediate values outside the bounded domain.
export function derive(p, input) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 24 ||
        p.from !== 'column' && p.from !== 'shapes' && input.length !== 1 || Array.from(input).some(v => typeof v !== 'string' || !v || v.length > 4096))
        return null;
    if (p.from === 'shapes') {
        if (input.length > 4 || input.some(v => !/^[1-9]\d?$/u.test(v)))
            return null;
        const total = input.reduce((n, v) => n + Number(v), 0);
        return total <= 40 ? String(total) : null;
    }
    if (p.op === 'word') {
        const text = input[0];
        if (/[\p{C}\p{Zl}\p{Zp}]/u.test(text.replace(/[\t\n\r]/g, '')) ||
            /password|passcode|captcha|secret|credential|creditcard|token|account|privatekey|socialsecurity|验证码|密码|密钥|账号|银行卡/iu.test(text.normalize('NFKC').replace(/[^\p{L}]/gu, '')))
            return null;
        const words = text.trim().split(/\s+/u).map(w => w.replace(/^[("'“‘]+|[.,!?;:)"'”’。！？，；：]+$/gu, ''));
        // An ambiguous token before the answer also changes the requested ordinal.
        if (words.length > 256 || words.some(w => w.length > 64 ||
            !/^\p{L}[\p{L}\p{M}]*(?:[-']\p{L}[\p{L}\p{M}]*)*$/u.test(w)))
            return null;
        return words[p.index === 'last' ? words.length - 1 : p.index - 1] ?? null;
    }
    const fail = () => { throw Error('Unsupported computation'); };
    const rat = (a, b = 1n) => {
        if (!b || a.toString().length > 90 || b.toString().length > 90)
            return fail();
        if (b < 0n) {
            a = -a;
            b = -b;
        }
        let u = a < 0n ? -a : a, v = b;
        while (v) {
            const r = u % v;
            u = v;
            v = r;
        }
        return [a / u, b / u];
    };
    const decimal = (s) => {
        if (!/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/u.test(s))
            return fail();
        const [whole, fraction = ''] = s.split('.');
        return rat(BigInt(whole + fraction), 10n ** BigInt(fraction.length));
    };
    const add = ([a, b], [c, d], sign = 1n) => rat(a * d + sign * b * c, b * d);
    const mul = ([a, b], [c, d]) => rat(a * c, b * d);
    const div = ([a, b], [c, d]) => rat(a * d, b * c);
    const format = ([n, d]) => {
        const scale = 1000000n;
        if (scale % d)
            return null;
        const v = (n < 0n ? -n : n) * (scale / d);
        if (v / scale >= 1000000000000000n)
            return null;
        const tail = String(v % scale).padStart(6, '0').replace(/0+$/u, '');
        return (n < 0n ? '-' : '') + String(v / scale) + (tail ? '.' + tail : '');
    };
    try {
        if (p.from === 'column') {
            const numbers = input.map(decimal);
            if (p.op === 'count')
                return String(numbers.length);
            if (p.op === 'maximum' || p.op === 'minimum') {
                return format(numbers.reduce((a, b) => (add(a, b, -1n)[0] > 0n) === (p.op === 'maximum') ? a : b));
            }
            if (p.op !== 'sum' && p.op !== 'mean')
                return null;
            const sum = numbers.reduce((a, b) => add(a, b));
            return format(p.op === 'mean' ? div(sum, rat(BigInt(numbers.length))) : sum);
        }
        if (p.from !== 'expression' || input[0].length > 192)
            return null;
        const s = input[0].replace(/−/gu, '-').replace(/[×·]/gu, '*').replace(/÷/gu, '/');
        const tokens = s.match(/\d+(?:\.\d+)?|[x()+*/=\-]/gu);
        if (!tokens || tokens.length > 64 || tokens.join('') !== s.replace(/ /g, '') || /\d +\d/u.test(s))
            return null;
        const list = tokens.map(t => p.op === 'calculate' && t === 'x' ? '*' : t);
        let i = 0, depth = 0, operations = 0, variables = 0;
        const peek = () => list[i];
        const scale = (a, k) => [mul(a[0], k), mul(a[1], k)];
        const atom = () => {
            let sign = 1n;
            if (peek() === '-') {
                i++;
                sign = -1n;
            }
            const v = list[i++];
            if (v === '(') {
                if (++depth > 8)
                    return fail();
                const items = expression();
                if (list[i++] !== ')')
                    return fail();
                depth--;
                return scale(items, rat(sign));
            }
            if (v === 'x') {
                variables++;
                return [rat(sign), rat(0n)];
            }
            if (!v)
                return fail();
            const n = mul(decimal(v), rat(sign));
            if (peek() === 'x') {
                variables++;
                i++;
                return [n, rat(0n)];
            }
            return [rat(0n), n];
        };
        const product = () => {
            let a = atom();
            while (peek() === '*' || peek() === '/') {
                const op = list[i++], b = atom();
                operations++;
                if (op === '/') {
                    if (b[0][0])
                        return fail();
                    a = scale(a, div(rat(1n), b[1]));
                }
                else {
                    if (a[0][0] && b[0][0])
                        return fail();
                    a = b[0][0] ? scale(b, a[1]) : scale(a, b[1]);
                }
            }
            return a;
        };
        const expression = () => {
            let a = product();
            while (peek() === '+' || peek() === '-') {
                const sign = list[i++] === '+' ? 1n : -1n, b = product();
                operations++;
                a = [add(a[0], b[0], sign), add(a[1], b[1], sign)];
            }
            return a;
        };
        const a = expression();
        if (p.op === 'calculate') {
            if (peek() === '=')
                i++;
            return i === list.length && operations > 0 && !variables ? format(a[1]) : null;
        }
        if (p.op !== 'solve' || list[i++] !== '=')
            return null;
        const b = expression();
        return i === list.length && variables ? format(div(add(b[1], a[1], -1n), add(a[0], b[0], -1n))) : null;
    }
    catch {
        return null;
    }
}
