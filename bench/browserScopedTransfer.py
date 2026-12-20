"""Matched original and delayed panel-wrapped MiniWoB++ tasks.
Each page's generated controls, handlers, deadline and scorer stay intact.
Only the two adapted arms add a scope to the original utterance.
"""
import argparse
from contextlib import ExitStack
import json
from pathlib import Path
from statistics import median
import time

from browserChoices import TASKS, host, digest, send, receive, read, write

ARMS=('original','tab','section')
# The host sees no target list or hint about the correct selection.
INSTALL="""kind=>{
  const area=document.getElementById('area');
  const originals=[...area.querySelectorAll('button,input')];
  window.events=[];
  window.intact=true;
  addEventListener('click',e=>{
    if(e.target.id==='switcher'){events.push('#open');return;}
    if(!originals.includes(e.target)) {events.push('#other');return;}
    if(!originals.every(n=>area.contains(n)))intact=false;
    events.push(e.target instanceof HTMLButtonElement?'$'+e.target.innerText:e.target.labels[0].innerText.trim());
  },true);
  if(kind==='original')return;
  const tab=kind==='tab';
  const fragment=document.createDocumentFragment();
  while(area.firstChild)fragment.append(area.firstChild);
  const decoy='<form><label><input type=checkbox checked id=unrelated>Other</label><button type=button>Submit</button></form>';
  const menu=document.createElement('div');
  menu.style.cssText='position:absolute;top:10px;left:339px;width:156px;background:white;';
  const item='<button id=switcher aria-controls=area style="width:105px;height:25px" '+
    (tab?'role=tab aria-selected=false':'aria-expanded=false')+'>Preferences</button>';
  if(tab){
    menu.innerHTML='<div role=tablist><button id=home role=tab aria-selected=true aria-controls=elsewhere>Home</button>'+
      item+'</div><div id=elsewhere role=tabpanel>'+decoy+'</div>';
    document.body.append(menu);
  }else{
    // Accordion button and its region have the same parent.
    menu.innerHTML=decoy;
    document.body.append(menu);
    const heading=document.createElement('h3');
    heading.innerHTML=item;
    heading.style.cssText='position:absolute;left:339px;top:90px;margin:0';
    area.before(heading);
  }
  area.hidden=true;
  area.setAttribute('aria-labelledby','switcher');
  area.setAttribute('role',tab?'tabpanel':'region');
  const button=document.getElementById('switcher');
  button.onclick=()=>{
    if(tab){
      document.getElementById('home').setAttribute('aria-selected','false');
      document.getElementById('elsewhere').hidden=true;
    }
    button.setAttribute(tab?'aria-selected':'aria-expanded','true');
    area.hidden=false;
    area.innerText='Loading';
    setTimeout(()=>area.replaceChildren(fragment),450);
  };
}"""


def prefix(arm):
    return '' if arm=='original' else f'In the {arm} "Preferences", '


def run(args):
    build=json.loads((args.dist/'.manifest.json').read_bytes())['contentDigest']
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        for task in TASKS:
            for seed in range(args.start,args.start+args.count):
                # Rotate the lead arm. Reload and reseed for every variant.
                for offset in range(3):
                    arm=ARMS[(seed+offset)%3]
                    page.goto((args.root/(task+'.html')).resolve().as_uri())
                    page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
                    page.wait_for_function('WOB_TASK_READY===true',timeout=3000)
                    raw=page.evaluate('core.getUtterance()')
                    frame=digest(page.screenshot(clip=dict(x=0,y=50,width=160,height=160),animations='disabled'))
                    page.evaluate(INSTALL,arm)
                    goal=prefix(arm)+raw
                    begin=time.monotonic()
                    send(agent,dict(goal=goal,page=page.url,choices=True,explore=True,grant=True,steps=16))
                    msg=receive(agent)
                    elapsed=round((time.monotonic()-begin)*1000)
                    events,intact,other,done,score=page.evaluate("""[events,intact,document.getElementById('unrelated')?.checked,
                                                                    WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]""")
                    row=dict(task=task,seed=seed,arm=arm,digest=build,raw=raw,instruction=goal,frame=frame,events=events,
                             intact=intact,other=other,done=done,reward=score,elapsed_ms=elapsed,status=msg['status'],
                             receipt=msg.get('receipt'),steps=msg.get('steps'))
                    write(args.output,row)
                    print(task,seed,arm,msg['status'],len(events),score,flush=True)
                    check(row)
        agent.stdin.close()
        assert agent.wait(timeout=12)==0


def check(r):
    arm,raw=r['arm'],r['raw']
    assert raw.startswith('Select ') and raw.endswith(' and click Submit.')
    assert arm in ARMS and r['instruction']==prefix(arm)+raw and r['intact']
    assert r['other'] is (None if arm=='original' else True)
    text=raw.removeprefix('Select ').removesuffix(' and click Submit.')
    wanted=[] if text=='nothing' else text.split(', ')
    clicks=([] if arm=='original' else ['#open'])+wanted+['$Submit']
    assert r['events']==clicks[:len(r['events'])]
    completed=r['done'] and r['reward']==1 and r['events']==clicks
    if r['status']=='SUCCESS':
        receipt=r['receipt']
        assert completed and r['steps']==len(clicks) and receipt['event']=='observed'
        assert receipt['form']['verified_at_button'] and receipt['form']['required']==len(wanted)
        assert receipt['form']['edits']==[dict(index=i,event='observed',verified=True) for i in range(len(wanted))]
        assert not receipt['downstream_verified']
        if arm!='original':
            assert receipt['navigation']==[dict(index=int(arm=='tab'),event='observed',verified=True)]
    return bool(completed)


def audit(rows,start,count):
    assert [(r['task'],r['seed'],r['arm']) for r in rows]==[
        (t,k,ARMS[(k+i)%3]) for t in TASKS for k in range(start,start+count) for i in range(3)]
    assert len({r['digest'] for r in rows})==1
    for i in range(0,len(rows),3):
        assert len({(r['raw'],r['frame']) for r in rows[i:i+3]})==1
    stats={}
    for arm in ARMS:
        stat={}
        for task in (*TASKS,'all'):
            group=[r for r in rows if r['arm']==arm and task in ('all',r['task'])]
            stat[task]=dict(n=len(group),completed=sum(check(r) for r in group),
                            clicks=sum(len(r['events']) for r in group),
                            reports=sum(r['status']=='SUCCESS' for r in group),
                            p50_ms=median(r['elapsed_ms'] for r in group))
        stats[arm]=stat
    return stats


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('dist',type=Path,nargs='?')
    parser.add_argument('--audit',action='store_true')
    parser.add_argument('--count',type=int,default=8)
    parser.add_argument('--start',type=int,default=10600)
    parser.add_argument('--output',required=True,type=argparse.FileType('x',encoding='utf8'))
    args=parser.parse_args()
    if not __debug__ or args.count<1:
        parser.error('assertions and a positive count required')
    if args.audit:
        print(json.dumps(audit(read(args.root),args.start,args.count),indent=2),file=args.output)
    else:
        run(args)
