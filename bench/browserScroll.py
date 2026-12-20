"""Real viewport scrolling. No page resizing or test-side reveal during a run."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import tempfile

from browserRecord import (CODES, FIELDS, FIXTURE, ORIGIN, URLS, autosave, check, digest, external, goal_for,
                           host, offline, preflight, receive, start)

# Observation only. Track every movement and which fields had actually
# appeared in the viewport before the first edit, including prefilled ones.
WATCH="""indices=>{
 const nodes=[...document.querySelectorAll('input,select,textarea')];
 const seen=new Set(), offsets=[], edits=[];
 let top=scrollY, first=null;
 function sample(){
   if(top!==scrollY){top=scrollY;offsets.push(top)}
   for(const i of indices){
     const n=nodes[i],r=n.getBoundingClientRect();
     if(r.y>=0&&r.bottom<=innerHeight&&r.x>=0&&r.right<=innerWidth)seen.add(i);
   }
 }
 sample();
 document.addEventListener('scroll',sample);
 document.addEventListener('beforeinput',e=>{
   sample();
   first??=seen.size;
   const r=e.target.getBoundingClientRect();
   edits.push(r.y>=0&&r.bottom<=innerHeight&&e.target===document.activeElement);
 },true);
 window.travel=()=>{sample();return [offsets,edits,first??seen.size,innerWidth,innerHeight]};
}"""


def run(page,agent,goal,fields,values,denied,**opts):
    page.evaluate(WATCH,[i for i,t,k in fields])
    row=check(page,agent,goal,fields,values,denied,**dict(dict(explore=True,steps=24),**opts))
    offsets,visible,seen,width,height=page.evaluate('travel()')
    scan=row.get('receipt',{}).get('viewport_scan')
    valid=(not row['false_success'] and row['untargeted_unchanged'] and all(visible) and not row['terminal'] and
           not row['unexpected_requests'] and (not visible or seen==len(fields)))
    if row['complete'] and goal.startswith(('Scroll','滚动')):
        valid=valid and scan and scan['verified']==scan['scrolls']==len(offsets) and seen==len(fields) and (
            row['steps']==len(offsets)+len(row['edits'])+1 and all(
                m['event']=='observed' and m['verified'] for m in scan['entries']))
    return dict(row,offsets=offsets,visible=visible,seen=seen,width=width,height=height,passed=bool(valid))


def public(args,stack,agent,page):
    old=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(old)['ready']
    forms=args.group=='public'
    denied=offline(page,args.root,CODES if forms else [])
    pages={c:ORIGIN+c for c in CODES} if forms else {
        name.split('.')[0]:url for url,name in URLS.items() if name.startswith('site')}
    page.set_viewport_size(dict(width=1366,height=args.height))
    for j,(code,url) in enumerate(pages.items()):
        arms=['previous','strict','scroll']
        baseline=None
        for arm in arms[j%3:]+arms[:j%3]:
            page.goto(url)
            if code=='A12':page.wait_for_selector('input[name=first_name]')
            state=preflight(page)
            frame=digest(page.screenshot())
            fields=page.evaluate(FIELDS) if forms else external(code,page)
            assert fields and len(set(k for i,t,k in fields))==len(fields)
            tokens={'email':'sample@example.org','url':'https://example.org','tel':'5550189'}
            values=[tokens.get(t,'Demo'+str(n)+'Field') for n,t,k in fields]
            if not baseline:baseline=(state,frame,fields)
            assert (state,fields)==(baseline[0],baseline[2])
            goal=goal_for(fields,values,'portable')
            if arm=='scroll':goal=goal.replace('Draft from','Scroll and draft from')
            row=run(page,old if arm=='previous' else agent,goal,fields,values,denied)
            if arm!='scroll':assert not row['offsets']
            assert row['height']==args.height and row['width']==1366
            yield dict(row,case=code+'-'+arm,template=code,arm=arm,state=state,frame=frame,same_frame=frame==baseline[1])
    old.stdin.close()
    assert old.wait(timeout=10)==0


def controls(stack,agent,page):
    page.set_viewport_size(dict(width=850,height=400))
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=root/'long.html'
    path.write_text(FIXTURE+'<style>div+div{margin-top:560px}</style>',encoding='utf8')
    cases={
        'ordered':'','reverse':'','zh':'','preset':"b.value='LastDemo'",'done':"a.value='FirstDemo';b.value='LastDemo';c.value='NotesDemo'",
        'midway':'scrollTo(0,510)','single-view':"document.body.insertAdjacentHTML('beforeend','<style>div+div{margin-top:0}</style>')",
        'scoped':"""const f=document.createElement('fieldset');c.parentNode.before(f);
                    f.innerHTML='<legend>Team</legend>';f.append(c.parentNode);""",
        'preview':'','short':'','permission':'','approval':'','strict':'','dry':'',
        'conflict':"c.value='Unrelated'",'secret':"c.name='password'",'ambiguous':"d.labels[0].textContent='Notes'",
        'oversize':"c.style.height='460px'",'sticky':"c.style.position='sticky'",
        'snap':"document.documentElement.style.scrollSnapType='y mandatory'",
        'nested':"document.forms[0].style='height:350px;overflow:auto'",
        'covered':"""const cover=document.createElement('div');document.body.append(cover);
            const r=c.getBoundingClientRect();cover.style='background:black;position:absolute;z-index:3;pointer-events:none;margin:0;width:220px;height:65px;left:'+r.x+'px;top:'+r.y+'px'""",
        'caption':"""const cover=document.createElement('div');document.body.append(cover);
            const r=c.labels[0].getBoundingClientRect();cover.style='background:black;position:absolute;z-index:3;pointer-events:none;margin:0;width:125px;height:35px;left:'+r.x+'px;top:'+r.y+'px'""",
        'disabled-late':"document.onscroll=()=>{c.disabled=true}",
        'replaced':"document.onscroll=()=>c.replaceWith(c.cloneNode(true))",
        'restored':"document.onscroll=()=>{c.disabled=true;c.disabled=false}",
        'handler':"document.onscroll=()=>c.addEventListener('input',()=>{})",
        'drift':"document.addEventListener('scroll',()=>scrollTo(0,12),{once:true})",
        'focus':"document.onscroll=()=>d.focus({preventScroll:true})",
        'canceled':"a.addEventListener('beforeinput',e=>e.preventDefault())",
        'after-first':"a.addEventListener('input',()=>setTimeout(()=>c.disabled=true,40))",
    }
    for case,script in cases.items():
        page.goto(path.as_uri())
        page.evaluate('()=>{'+script+'}')
        preflight(page)
        fields=[[0,'text','First Name'],[1,'text','Last Name'],[2,'textarea','Team > Notes' if case=='scoped' else 'Notes']]
        values=['FirstDemo','LastDemo','NotesDemo']
        if case=='reverse':fields.reverse();values.reverse()
        goal=goal_for(fields,values,'portable')
        if case!='strict':goal=goal.replace('Draft from','Scroll and draft from')
        if case=='zh':goal=goal.replace('Scroll and draft from ','滚动并从记录填写草稿，')
        opts={'permission':dict(explore=False),'approval':dict(grant=False),'short':dict(steps=8),
              'preview':dict(mode='preview'),'dry':dict(dry=True)}.get(case,{})
        row=run(page,agent,goal,fields,values,[],**opts)
        good=case in ('ordered','reverse','zh','preset','done','midway','single-view','scoped')
        stationary=case in ('preview','short','permission','approval','strict','dry','conflict','secret','ambiguous',
                            'oversize','sticky','snap','nested','single-view')
        passed=row['passed'] and row['complete']==good and (not stationary or not row['offsets'])
        # Two injected page actions are explicitly observable side effects.
        # Require exactly that focus transfer or detachment and zero inputs.
        if case in ('replaced','focus'):
            events,_,actual,live=page.evaluate('readEvents()')
            expected=[['focus',3]] if case=='focus' else []
            current=page.evaluate("[...document.querySelectorAll('input,select,textarea')].map(n=>[n.value,n.checked??null,n.selectedIndex??null])")
            passed=(row['status']=='FAILED' and events==expected and current==actual and not row['edits']
                    and live==(case=='focus') and len(row['offsets'])==1 and not row['false_success'])
        elif case=='preview':
            passed=passed and row.get('preview') and row['required_steps']==9 and row['viewport_scan']==dict(
                scrolls=5,preflight=3,paint_deferred=True)
        elif not good and case!='dry':passed=passed and row['status']!='SUCCESS'
        if case=='after-first':passed=passed and row['edits']==[0]
        elif case=='canceled':passed=passed and row['beforeinput']==1 and not row['edits']
        elif not good and case not in ('replaced','focus'):passed=passed and row['zero_events']
        yield dict(row,case=case,passed=bool(passed))


def demo(page,agent):
    file=Path(__file__).resolve().parents[1]/'docs/browser-scroll-demo.html'
    fields=[[0,'text','项目名称'],[2,'textarea','展览简介'],[1,'text','场地 > 城市']]
    values=['春日手记','植物与城市的季节观察','杭州']
    for w,h in [(1366,720),(1120,1000),(768,840),(375,812),(320,640)]:
        page.set_viewport_size(dict(width=w,height=h))
        for case in ['preview','execute','preset','conflict']:
            page.goto(file.as_uri())
            if case in ('preset','conflict'):
                page.locator('#city').evaluate('(el,v)=>el.value=v','杭州' if case=='preset' else '宁波')
            preflight(page)
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            goal=page.locator('#draft').text_content()
            row=run(page,agent,goal,fields,values,[],mode='preview' if case=='preview' else 'execute')
            if case=='preview':
                passed=row.get('preview') and row['viewport_scan']['preflight']>0 and not row['offsets'] and row['zero_events']
            elif case=='conflict':passed=row['status']=='FAILED' and not row['offsets'] and row['zero_events']
            else:passed=row['complete'] and len(row['edits'])==(2 if case=='preset' else 3)
            yield dict(row,case=f'{w}-{case}',passed=bool(passed and row['passed']))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--group',choices=['public','sites','controls','autosave','demo'],required=True)
    parser.add_argument('--height',type=int,default=720)
    args=parser.parse_args()
    assert __debug__
    with ExitStack() as stack,args.out.open('x',encoding='utf8',newline='\n') as out:
        agent=None
        if args.group=='autosave':rows=autosave(stack,args.dist,scroll=True)
        else:
            agent,page=host(stack,args.dist)
            if args.group=='demo':rows=demo(page,agent)
            elif args.group in ('public','sites'):rows=public(args,stack,agent,page)
            else:rows=controls(stack,agent,page)
        counts=Counter()
        errors=[]
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            counts[row.get('arm','case'),row['status']]+=1
            if not row['passed']:errors.append(row['case'])
        if agent:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
        print(counts,errors)
        assert not errors

if __name__=='__main__':
    main()
