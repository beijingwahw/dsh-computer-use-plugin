"""Check frozen find_text coordinates in two disposable, offline Chromium editors.

Only public fixture pixels, hashes and instructions go to the packaged tool.
The oracle sees offsets after a real browser click, never to adjust that click.
"""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tempfile

MARK = '|'
ROWS = [('maple', 'river', 'garden'), ('cedar', 'winter', 'trail'),
        ('olive', 'summer', 'forest'), ('birch', 'autumn', 'stone')]
FONTS = [('Arial', 22), ('Georgia', 28), ('Consolas', 24)]
SMALL = [('lilac', 'willow', 'hill'), ('field', 'cliff', 'bridge'),
         ('lime', 'letter', 'ridge'), ('mint', 'milk', 'mill')]


def fixtures():
    for tag in ('textarea', 'div'):
        for font, size in FONTS + [('Arial', 12), ('Georgia', 14), ('Calibri', 16)]:
            small = size <= 16
            for i, (a, b, c) in enumerate(SMALL if small else ROWS):
                text = f'The {a} path near the {b} leads toward the {c} along a second {a} path.'
                pos = text.index(b)
                cases = [
                    ('before', f'Position before "{b}"', pos),
                    ('after', f'Position after "{c}"', text.index(c) + len(c)),
                    ('inside', f'Between "{b[1]}" and "{b[2]}" in "{b}"', pos + 2),
                    ('first', f'Before the first "{a}"', text.index(a)),
                    ('second', f'After the second "{a}"', text.rindex(a) + len(a)),
                    ('ambiguous', f'Before "{a}"', None),
                    ('missing', 'Position after "ocean"', None),
                    ('out_of_range', f'After the third "{a}"', None),
                ]
                for kind, goal, expected in cases:
                    width = (195 if i%2 else 315) if small else (410 if i%2 else 800)
                    yield dict(tag=tag, font=font, size=size, width=width,
                               text=text, kind=kind, goal=goal, expected=expected)


def render(page, t):
    tag = t['tag']
    html = f"""<!doctype html><meta charset="UTF-8"><style>
    body{{margin:61px 50px;background:#eef0f2}}
    #e{{display:block;box-sizing:border-box;resize:none;border:1px solid #949494;
    width:{t['width']}px;height:304px;padding:20px;white-space:pre-wrap;
    font:{t['size']}px/1.6 {t['font']};color:#141414;background:white}}
    </style><{tag} contenteditable="plaintext-only" spellcheck="false" id="e">{t['text']}</{tag}>"""
    page.set_content(html)
    page.evaluate("""()=>{
        const e=document.querySelector('#e');
        window.log=[];
        for (const name of ['mousedown','mouseup','click','input'])
          e.addEventListener(name,event=>log.push(name==='input'?
            [name,event.isTrusted,event.inputType]:[name,event.isTrusted,event.clientX,event.clientY]));
        window.observe=()=>{
            const text=e.value??e.textContent,s=getSelection();
            const range=()=>{
                const r=s.getRangeAt(0).cloneRange();
                r.setStart(e,0);
                return r.toString().length;
            };
            const offset=document.activeElement!==e?null:e.matches('textarea')?
                (e.selectionStart===e.selectionEnd?e.selectionStart:null):
                (s.rangeCount===1&&s.isCollapsed&&e.contains(s.focusNode)?range():null);
            return {offset,text,events:log};
        };
    }""")
    assert page.evaluate('observe().text') == t['text']
    return page.screenshot(scale='css')


def probe(page, t, prediction):
    if prediction is None:
        assert page.evaluate('observe().events') == []
        return None
    assert set(prediction) == {'point'}
    p = prediction['point']
    assert set(p) == {'x','y'} and all(0 <= v < 1 for v in p.values())
    page.mouse.click(p['x'] * 1024, p['y'] * 768)
    start = page.evaluate('observe()')
    assert start['text'] == t['text']
    if start['offset'] is None:
        return dict(start=start)
    page.keyboard.insert_text(MARK)
    inserted = page.evaluate('observe()')
    page.keyboard.press('Control+z')
    undo = page.evaluate('observe()')
    return dict(start=start, inserted=inserted, undo=undo)


def run(dist):
    from playwright.sync_api import sync_playwright
    tasks = list(fixtures())
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge',headless=True)
        try:
            page = browser.new_page(viewport=dict(width=1024,height=768),offline=True)
            root = Path(tmp)
            manifest = root/'input.jsonl'
            with manifest.open('x',encoding='utf8',newline='\n') as f:
                for i,t in enumerate(tasks):
                    frame = render(page,t)
                    (root/f'{i:04d}.png').write_bytes(frame)
                    print(json.dumps(dict(id=f'pbt_{i:04d}',image=sha256(frame).hexdigest(),goal=t['goal'])),file=f)
            tool = Path(__file__).with_name('textPointerTool.mjs')
            output = subprocess.check_output(['node',str(tool),str(dist),str(root),str(manifest)],timeout=600)
            predictions = list(map(json.loads,output.splitlines()))
            assert len(predictions) == len(tasks)
            for i,(t,r) in enumerate(zip(tasks,predictions)):
                assert r['id'] == f'pbt_{i:04d}' and r['image'] == sha256(render(page,t)).hexdigest()
                yield dict(task=t,tool=r,probe=probe(page,t,r['out']))
        finally:
            browser.close()


def audit(rows):
    tasks = list(fixtures())
    assert len(rows) == len(tasks) == 384
    groups = defaultdict(Counter)
    frames = {}
    for i,row in enumerate(rows):
        assert set(row) == {'task','tool','probe'} and row['task'] == tasks[i]
        t, r, attempt = row['task'], row['tool'], row['probe']
        assert set(r) == {'id','captures','image','out'} and r['captures'] == 1
        assert r['id'] == f'pbt_{i:04d}' and len(bytes.fromhex(r['image'])) == 32
        assert frames.setdefault(i//8,r['image']) == r['image']
        expected = t['expected']
        counts = Counter(positive=int(expected is not None),negative=int(expected is None))
        if r['out'] is None:
            assert attempt is None
            counts['abstain' if expected is not None else 'rejected'] += 1
        else:
            assert set(r['out']) == {'point'} and set(r['out']['point']) == {'x','y'}
            assert all(type(v) in [float,int] and 0<=v<1 for v in r['out']['point'].values())
            start = attempt['start']
            offset = start['offset']
            assert start['text'] == t['text']
            if offset is not None:
                assert type(offset) is int and 0 <= offset <= len(t['text'])
                p = r['out']['point']
                clicks = [[k,True,int(p['x']*1024),int(p['y']*768)] for k in ('mousedown','mouseup','click')]
                assert start['events'] == clicks
                edited,undo = attempt['inserted'],attempt['undo']
                assert edited['events'] == clicks+[['input',True,'insertText']]
                assert edited['text'] == t['text'][:offset]+MARK+t['text'][offset:]
                assert edited['offset'] == offset+1
                assert undo['events'] == edited['events']+[['input',True,'historyUndo']]
                assert undo['text'] == t['text']
                counts['edit_and_undo'] += 1
            else:
                assert set(attempt) == {'start'}
            key = 'false_proposal' if expected is None else 'correct' if offset == expected else 'wrong'
            counts[key] += 1
        band = 'small' if t['size'] <= 16 else 'regular'
        for k in ['all', t['tag'], t['font'], t['kind'], str(t['width']), band, band+'/'+t['kind']]:
            groups[k].update(counts)
    # Identical pixels across editor implementations are one visual case.
    assert len(set(frames.values())) == 24
    assert all(frames[i]==frames[i+24] for i in range(24))
    for a,b in zip(rows[:192],rows[192:]):
        assert a['tool']['out']==b['tool']['out']
        if a['probe'] is not None:
            assert a['probe']['start']['offset']==b['probe']['start']['offset']
    return {k:dict(v) for k,v in groups.items()}


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Keep assertions enabled')
    cli = argparse.ArgumentParser()
    cli.add_argument('records', type=Path)
    cli.add_argument('--dist', type=Path, help='Generate new records with the unpacked plugin')
    cli.add_argument('--out',type=Path)
    args = cli.parse_args()
    if args.dist:
        with args.records.open('x',encoding='utf8',newline='\n') as f:
            for row in run(args.dist):
                print(json.dumps(row,separators=(',',':')),file=f,flush=True)
    result = audit(list(map(json.loads,args.records.read_bytes().splitlines())))
    print(result['all'])
    if args.out:
        with args.out.open('x', encoding='utf8', newline='\n') as f:
            print(json.dumps(result,indent=2,sort_keys=True),file=f)
