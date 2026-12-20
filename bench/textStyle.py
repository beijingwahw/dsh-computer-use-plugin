"""Paired pages with identical words, swapping only typographic emphasis."""
import argparse
from contextlib import ExitStack
from hashlib import sha256
import json
from pathlib import Path
import tempfile

from browserPanels import host,start,receive
from browserHighlight import ask,observe,WATCH

STYLES={
    'red':'color:#d22a30',
    'blue':'color:#1548c6',
    'green':'color:#088739',
    'underlined':'text-decoration:underline',
    'strikethrough':'text-decoration:line-through',
    'bold':'font-weight:700',
    'italic':'font-style:italic',
    'bold red':'font-weight:700;color:#d22a30',
    'yellow highlight':'background:#ffe42e',
    'cyan highlight':'background:#20eaea',
}
FONTS=['Arial','Georgia','Consolas']
FORMATS=[(660,22),(834,28),(760,24)]


TRANSFER=[
    ('Tahoma',627,19,'We crossed the ','meadow',' on foot today.',13),
    ('Times New Roman',812,31,'Late in the ','summer',' we found a path.',31),
    ('Verdana',720,23,'The old ','orchard',' was near the hill.',18),
]


FRESH=[
    ('Segoe UI',610,17,'Follow the ','trail',' to the coast.',16),
    ('Cambria',850,29,'The new ','lighthouse',' is on the right.',24),
    ('Calibri',694,26,'Ask at the ','desk',' before the gate.',14),
]
PALETTE={
    'red':'color:#cc3557','blue':'color:#396eda','green':'color:#239956',
    'bold red':'font-weight:700;color:#cc3557',
    'yellow highlight':'background:#ffea54','cyan highlight':'background:#4dcfdf',
}


def documents(negative,transfer=False,fresh=False):
    for i,(style,css) in enumerate(STYLES.items()):
        for j,font in enumerate(FONTS):
            w,size=FORMATS[j]
            prefix,word,suffix,gap='The river passes the ','garden',' before sunset.',22
            if transfer:
                font,w,size,prefix,word,suffix,gap=TRANSFER[j]
            if fresh:
                font,w,size,prefix,word,suffix,gap=FRESH[j]
                css=PALETTE.get(style,css)
            dark=j==2
            bg,fg=('#1b2130','#ececf5') if dark else ('#fff','#17191e')
            if fresh:
                bg,fg=('#202428','#f4f2ec') if dark else ('#fffaf2','#2e242a')
            if dark and 'highlight' in style:
                css+=';color:#161922'
            goal=f'Highlight the {style} text and click Submit.'
            for case in (['none','both','swap','duplicate'] if negative else ['upper','lower']):
                script=''
                if case in ['swap','duplicate']:
                    edit='spans[0].className="";' if case=='swap' else ''
                    script=f"""window.addEventListener('mouseup',()=>{{
                    {edit}spans[1].className="mark";
                    }},{{once:true}});"""
                body=''.join('<p>'+prefix+'<span class="'+('mark' if case=='both' or
                    case in ('upper','swap','duplicate') and k==0 or case=='lower' and k==1 else '')+
                    '">'+word+'</span>'+suffix+'</p>' for k in range(2))
                html=f"""<!doctype html><meta charset="utf-8">
                <style>body{{color:{fg};background:{bg};margin:30px;font:{size}px/1.6 {font}}}
                p{{margin:{gap}px 0}}.mark{{{css}}}button{{font:18px Arial;padding:10px 32px}}</style>
                <p>Field notes from the northern valley.</p>
                {body}
                <p>We will return in the morning.</p>
                <button type="button">Submit</button>
                <script>
                const spans=[...document.querySelectorAll('span')];
                window.saved=[];
                document.querySelector('button').onclick=()=>{{
                  const s=getSelection();
                  saved.push([spans.findIndex(p=>p.contains(s.anchorNode)),s.toString()]);
                }};
                {script}
                </script>"""
                yield dict(style=style,face=font,case=case,width=w,goal=goal,html=html,word=word,
                           id=('fresh-' if fresh else 'new-' if transfer else '')+f'{i:02}-{j}-{case}',target=int(case=='lower'))


def crossed():
    """Fix the frame, vary one requested attribute, and rotate the order."""
    palette=['font-weight:700;color:#b02631','color:#b02631',
             'font-weight:700;color:#2459cf','color:#2459cf']
    for j,(font,size,word) in enumerate([('Arial',21,'cedar'),('Georgia',24,'pine'),
                                         ('Trebuchet MS',22,'willow'),('Verdana',19,'spruce')]):
        for turn in range(4):
            order=[(k+turn)%4 for k in range(4)]
            body=''.join(f'<p>They planted a <span style="{palette[k]}">{word}</span> near the stream.</p>'
                         for k in order)
            html=f"""<!doctype html><meta charset="utf-8">
            <style>body{{background:#fff;color:#202020;margin:30px;font:{size}px/1.55 {font}}}
            p{{margin:17px 0}}button{{font:18px Arial;padding:10px 32px}}</style>
            {body}<button type="button">Submit</button>
            <script>
            const spans=[...document.querySelectorAll('span')];
            window.saved=[];
            document.querySelector('button').onclick=()=>{{
              const s=getSelection();
              saved.push([spans.findIndex(p=>p.contains(s.anchorNode)),s.toString()]);
            }};
            </script>"""
            for i,style in enumerate(('bold red','bold blue','red','blue','bold','bold green')):
                yield dict(id=f'mix-{j}-{turn}-{i}',word=word,face=font,case='mix',width=760,
                           html=html,style=style,goal=f'Highlight the {style} text and click Submit.',
                           target=order.index(2*i) if i<2 else -1)


def collect(args):
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        base=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:]) if args.previous else None
        if base:
            assert receive(base)['ready']
        folder=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        path=folder/'fixture.html'
        out=stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))
        if args.frames:
            args.frames.mkdir(exist_ok=True)
        n=0
        cases=crossed() if args.mix else documents(args.negative,args.transfer,args.fresh)
        for i,record in enumerate(cases):
            html=record.pop('html')
            path.write_text(html,encoding='utf8')
            arms=[('candidate',agent)]
            if base:
                arms.append(('previous',base))
                if i%2:
                    arms.reverse()
            for arm,pipe in arms:
                page.set_viewport_size(dict(width=record['width'],height=430))
                page.goto(path.as_uri())
                page.evaluate(WATCH)
                text=page.locator('body').inner_text()
                boxes=page.evaluate("""()=>[...document.querySelectorAll('span')].map(s=>{
                    const r=s.getBoundingClientRect();
                    return [r.x,r.y,r.right,r.bottom];
                })""")
                frame=page.screenshot(scale='css')
                if args.frames and arm=='candidate':
                    file=args.frames/(record['id']+'.png')
                    file.write_bytes(frame)
                meta=dict(arm=arm,text=sha256(text.encode()).hexdigest(),boxes=boxes,
                          frame=sha256(frame).hexdigest())
                result={} if args.capture else dict(ask(page,pipe,record['goal']),**observe(page))
                row=dict(record,**meta,**result)
                print(json.dumps(row),file=out,flush=True)
                n+=1
        for pipe in [agent,base]:
            if pipe:
                pipe.stdin.close()
                assert pipe.wait(timeout=10)==0
        print(n,'episodes')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    layout=parser.add_mutually_exclusive_group()
    layout.add_argument('--transfer',action='store_true')
    layout.add_argument('--fresh',action='store_true')
    layout.add_argument('--mix',action='store_true')
    parser.add_argument('--negative',action='store_true')
    parser.add_argument('--frames',type=Path)
    parser.add_argument('--capture',action='store_true')
    parser.add_argument('--out',type=Path,required=True)
    collect(parser.parse_args())
