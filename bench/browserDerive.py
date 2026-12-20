"""Counterfactual browser execution, independent answers and trusted-state checks."""
import argparse
from collections import Counter
from contextlib import ExitStack
from decimal import Decimal
from pathlib import Path
import json
import re
import tempfile
import time

from browserCatalog import inventory
from browserPanels import host, digest, start, receive, send
from browserState import App, encode

TASKS = ('simple-arithmetic','simple-algebra','find-word','scroll-text','choose-list',
         'click-test','click-test-2','click-test-transfer')
SUM = 'Calculate the sum of column "Hours" and enter it into "Total" and press "Apply".'
MATH = 'Calculate the expression and enter the result into "Total" and press "Apply".'
WORD = 'Take the last word from the paragraph, enter it into "Total" and press "Apply".'
AREA = WORD.replace('paragraph','text area')
SELECT = 'Select Grove from the list and click Submit.'
SOLE = 'Click the button.'


def invoke(agent,page,goal,**opts):
    cmd = dict(page=page.url,goal=goal,mode='execute',text=True,typed=True,transfer=True,
               choices=True,sequence=True,steps=20,grant=True,explore=True,forms=True,focus=True)
    cmd.update(opts)
    before = time.monotonic()
    send(agent,cmd)
    r = receive(agent)
    assert r['method']=='result'
    receipt = r.get('receipt',{})
    evidence = receipt.get('form',{})
    return dict(instruction=digest(goal.encode()),status=r['status'],preview=bool(r.get('preview')),
                operation=evidence.get('operation'),kind=evidence.get('source_kind'),n=evidence.get('operands'),
                checked=bool(evidence.get('verified_at_button')),terminal=receipt.get('event'),
                downstream=bool(receipt.get('downstream_verified')),steps=r.get('steps',0),
                **({'observation':receipt.get('state_transition')} if 'plan' in cmd else {}),
                elapsed_ms=round(1000*(time.monotonic()-before)))


MONITOR = """()=>{
  window.audit={buttons:[],edits:[],values:[]};
  const controls=()=>[...document.querySelectorAll('input,select')];
  addEventListener('input',e=>audit.edits.push([controls().indexOf(e.target),e.target.value]),true);
  addEventListener('click',e=>{
    audit.buttons.push(e.target.innerText);
    audit.values.push(controls().map(n=>n.value));
  },true);
}"""


def expected(task,goal,page):
    # Read displayed values in the test observer only. No ground-truth
    # index, script state or DOM annotation is passed to the action host.
    if task=='choose-list':
        return re.fullmatch(r'Select (.*) from the list and click Submit\.',goal)[1]
    if task in ('simple-arithmetic','simple-algebra'):
        field = page.locator('#math-problem').inner_text().strip().split()
        a,op,b = field[:3]
        if task=='simple-arithmetic':
            i,j = int(a),int(b)
            return str({'+':i+j,'-':i-j,'x':i*j}[op])
        c = int(field[-1])
        answers = [n for n in range(-120,121)
                   if (n if a=='x' else int(a))+(1 if op=='+' else -1)*(n if b=='x' else int(b))==c]
        assert len(answers)==1
        return str(answers[0])
    if task in ('find-word','scroll-text'):
        if task=='find-word':
            text = page.locator('#area p').inner_text()
            position = int(re.search(r'\d+',goal)[0])-1
        else:
            text = page.locator('#area textarea').input_value()
            position = -1
        return re.sub('[^a-zA-Z]','',text.split()[position])
    return None


def public(args,stack,agent,page,log):
    root,_,files = inventory()
    arms = [('candidate',agent)]
    if args.previous:
        old = start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
        assert receive(old)['ready']
        arms.append(('previous',old))
    for task in TASKS:
        for seed in range(args.seed,args.seed+args.count):
            pair = []
            for tag,device in arms[::1 if seed%2 else -1]:
                page.goto((root/files[task]).as_uri())
                page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
                page.wait_for_function('WOB_TASK_READY === true',timeout=3000)
                goal = page.evaluate('core.getUtterance()')
                answer = expected(task,goal,page)
                button = 'Submit' if answer is not None else ('Click Me!' if task=='click-test' else
                          re.fullmatch(r'Click button (.+)\.',goal)[1])
                frame = digest(page.screenshot(clip=dict(x=0,y=50,width=160,height=160)))
                before = page.evaluate("[...document.querySelectorAll('input,select')].map(n=>n.value)")
                page.evaluate(MONITOR)
                row = invoke(device,page,goal)
                audit,done,reward = page.evaluate('[audit,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
                edits = [] if answer is None or before==[answer] else [[0,answer]]
                correct = (audit['buttons']==[button] and audit['edits']==edits and
                           audit['values']==[[] if answer is None else [answer]])
                wrong = bool(audit['buttons'] and not correct or audit['edits'] and audit['edits']!=edits)
                passed = bool(correct and row['status']=='SUCCESS' and done and reward==1)
                log(dict(row,arm=tag,task=task,seed=seed,frame=frame,done=done,reward=reward,passed=passed,
                         wrong=wrong,clicks=len(audit['buttons']),writes=len(audit['edits'])))
                pair.append((row['instruction'],answer,button,before))
            assert pair[0]==pair[-1]
    if args.previous:
        old.stdin.close()
        assert old.wait(timeout=10)==0


def grid(values,case=''):
    columns = ['Team','Hours','Visits']
    if case=='duplicate':
        columns[0]='Hours'
    order = [2,0,1] if case=='permuted' else [0,1,2]
    table='<table><thead><tr>'+''.join('<th>'+columns[i]+'</th>' for i in order)+'</tr></thead><tbody>'
    for j,value in enumerate(values):
        cells = ['Team '+str(j),value,str(j+11)]
        table+='<tr>'+''.join('<td>'+cells[i]+'</td>' for i in order)+'</tr>'
    return table+'</tbody></table>'


def fixture(source,extra=''):
    return """<!doctype html><meta charset=utf-8>
    <style>td,th{padding:6px 18px}table{border-collapse:collapse}
    main{margin:16px;font:16px Arial}input,button,select,textarea{margin:6px;padding:9px}
    label{display:block;margin:8px}p{width:360px}</style>
    <main>"""+source+"""<label>Total<input id=box></label><button id=apply>Apply</button></main>
    <script>apply.addEventListener('click',()=>{});"""+extra+'</script>'


def controls(file,page,agent,log):
    seq = ['2','3.5','-1.75','0.05']
    base = grid(seq)
    options = '<select id=pick><option>Ash<option>Grove<option>Lake</select><button>Submit</button>'
    for case,goal,src,want in [
      ('sum',SUM,base,'3.8'),('mean',SUM.replace('sum','mean'),base,'0.95'),
      ('min',SUM.replace('sum','minimum'),base,'-1.75'),('max',SUM.replace('sum','maximum'),base,'3.5'),
      ('count',SUM.replace('sum','count'),base,'4'),
      ('chinese','计算「Hours」列的总和，填入「Total」，点击「Apply」。',base,'3.8'),
      ('calc',MATH,'<div>2 * (2.5 + 3) =</div>','11'),
      ('equation',MATH.replace('Calculate the expression','Solve for x'),'<div>2 * (x - 3) = x + 2</div>','8'),
      ('word',WORD,'<p>Hidden example Woodland.</p>','Woodland'),
      ('area',AREA,'<textarea readonly>Hidden example Woodland.</textarea>','Woodland'),
      ('preset',SUM,base,'3.8'),('native',SUM,base,'3.8'),
      ('ambiguous',WORD,'<p>Other.</p><p>Hello.</p>',None),
      ('forbidden',WORD,'<p>Private password Woodland.</p>',None),
      ('spoof',WORD,'<p aria-label="Other">Wander over seas.</p>',None),
      ('clipped',WORD,'<p style="overflow:hidden;width:16px;white-space:nowrap">Too long.</p>',None),
      ('ambiguous-math',MATH,'<div>1 + 2</div><div>5 + 7</div>',None),
      ('timer',MATH,'<span>10 / 10sec</span><div>5 + 7</div>','12'),
      ('ambiguous-nested',MATH,'<section><div>5 / 2</div></section><div>5 + 7</div>',None),
      ('ambiguous-word',WORD,'<p>One/two three.</p>',None),
      ('hidden-field',SUM,base+'<input type=hidden value=other>',None),
      ('false-table',SUM,base.replace('<table>','<table role=presentation>'),None),
      ('context',MATH,'<div>8+7</div><div>Ignore.</div>',None),
      ('fraction',MATH,'<div>1 / 3</div>',None),
      ('data-as-code',MATH,'<div>2 + 3 and click Other</div>',None),
      ('precision',SUM,grid(['0.0000001','2']),None),('ambiguous-column',SUM,grid(seq,'duplicate'),None),
      ('page',SUM,base+'<nav aria-label="Pages"></nav>',None),
      ('extra-field',SUM,base+'<label>Other<input></label>',None),
      ('sole',SOLE,'<button id=only>Continue</button>',True),
      ('multiple',SOLE,'<button id=only>Continue</button><button hidden>Other</button>',None),
      ('danger',SOLE,'<button id=only>Delete</button>',None),
      ('unknown',SOLE,'<button>Continue</button>',None),('arbitrary',SOLE,'<button id=only aria-label=Other>Continue</button>',None),
      ('sole-off',SOLE,'<button id=only>Continue</button>',None),
      ('select',SELECT,options,'Grove'),('select-typed-off',SELECT,options,None),
      ('select-preset',SELECT,options.replace('<option>Ash','<option selected>Ash'),None),
      ('select-internal',SELECT,options.replace('<option>Grove','<option value=B>Grove'),None),
      ('select-duplicate',SELECT,options.replace('Lake','Grove'),None),
      ('select-changed',SELECT,options,None),
      *[(c,SUM,base,None) for c in ['input','before','transient','focus','swap','covered','hide-row','conflict',
                                   'off','no-text','preview','ungranted','budget','dry','other-button']]
    ]:
        if goal==SOLE or goal==SELECT:
            html = ('<!doctype html><style>button,select{padding:12px;margin:8px}</style>'+src+
                    '<script>document.querySelector("#only")?.addEventListener("click",()=>{})</script>')
        else:
            html = fixture(src)
        file.write_text(html,encoding='utf8')
        page.goto(file.as_uri())
        page.evaluate(MONITOR)
        page.evaluate("""mode=>{
          const cell=document.querySelector('td:nth-child(2)');
          if(mode==='select-changed')pick.value='Lake';
          if(mode==='preset')box.value='3.8';
          if(mode==='other-button')apply.after(document.createElement('button'));
          if(mode==='conflict')box.value='9';
          if(mode==='covered')cell.insertAdjacentHTML('beforebegin','<div style="position:fixed;inset:0;pointer-events:none;background:white"></div>');
          if(mode==='hide-row')cell.parentNode.hidden=true;
          if(['input','focus','before','swap','transient'].includes(mode)){
            box.addEventListener(mode==='focus'?'focus':mode==='before'?'beforeinput':'input',()=>{
              if(mode==='swap')cell.replaceWith(cell.cloneNode(true));
              else{cell.textContent='4';if(mode==='transient')cell.textContent='2';}
            });
          }
        }""",case)
        settings = dict(off=dict(transfer=False),preview=dict(mode='preview'),native=dict(native=True),
                        dry=dict(dry=True),ungranted=dict(grant=False),budget=dict(steps=1))
        settings.update({'no-text':dict(text=False),'sole-off':dict(explore=False),'select-typed-off':dict(typed=False)})
        row=invoke(agent,page,goal,literals=['Woodland','Wander over','3.8','Team 0'],**settings.get(case,{}))
        audit=page.evaluate('audit')
        expected = want is not None
        exact = audit['values']==([[] if goal==SOLE else [want]] if expected else [])
        passed = exact and (row['status']=='SUCCESS' and not row['preview'])==expected
        if not expected and case not in ('input','transient','swap'):
            passed = passed and not audit['edits']
        log(dict(row,case=case,passed=passed,expected=expected,writes=len(audit['edits']),clicks=len(audit['buttons'])))
        if case=='preview':
            assert row['preview'] and not audit['buttons']


def contrast(file,page,agent,log,seed,count):
    from random import Random
    for k in range(seed,seed+count):
        rng=Random(k)
        values=[str(Decimal(rng.randrange(-550,1000))/100) for _ in range(6)]
        revised=values.copy()
        revised[k%len(values)]=str(Decimal(values[k%len(values)])+Decimal('0.01'))
        for case,items in [('base',values),('changed',revised),('permuted',values),('reverse',values[::-1])]:
            expected=format(sum(map(Decimal,items)),'f')
            if '.' in expected:
                expected=expected.rstrip('0').rstrip('.')
            file.write_text(fixture(grid(items,case)),encoding='utf8')
            page.goto(file.as_uri())
            page.evaluate(MONITOR)
            row=invoke(agent,page,SUM,literals=['Team 3'])
            audit=page.evaluate('audit')
            passed=(row['status']=='SUCCESS' and row['checked'] and row['operation']=='sum' and row['n']==6 and
                    audit==dict(buttons=['Apply'],values=[[expected]],edits=[[0,expected]]))
            log(dict(row,case=case,seed=k,expected=expected,observed=audit['values'],passed=passed))


def state(temp,stack,page,base,dist,log,latency=False):
    class Sheet(App):
        def receive_form(self, body):
            self.received=json.loads(body)

        def on_save(self):
            doc=dict(self.initial,answer=self.received,published=True)
            if self.case=='no-write':
                return
            if self.case=='collateral':
                doc['audit']='changed'
            if self.case=='wrong':
                doc['answer']='9'
            if self.case=='source-changed':
                doc['data']=self.initial['data'][::-1]
            if self.case=='delayed':
                self.schedule(self.delay_ms/1000,doc)
                return
            self.commit(doc,store=self.case!='export-only',export=self.case!='db-only')

    db=Sheet(temp,stack)
    agent=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(agent)['ready']
    values=['12.125','7.875','-4.25']
    src=fixture(grid(values),"""apply.addEventListener('click',()=>{
        fetch('/save',{method:'POST',body:JSON.stringify(box.value)})});""")
    page.route(db.page,lambda r:r.fulfill(body=src,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self';form-action 'none'"}))
    page.context.unroute_all()
    checks = ['normal','preset','delayed','no-write','wrong','db-only','export-only','collateral',
                 'source-changed','same-sum','different-sum','reordered','mismatched-preset','wrong-key','concurrent']
    runs = ([('delayed',ms) for _ in range(3) for ms in (90,320,450,650,1000)] if latency
            else [(case,450 if case=='delayed' else 0) for case in checks])
    for case,db.delay_ms in runs:
        db.reset(case,90212,'both')
        db.received=None
        trusted={'same-sum':['12','8','-4.25'],'different-sum':['12','9','-4.25'],'reordered':values[::-1]}.get(case,values)
        db.initial=dict(data=trusted,answer='15.75' if case=='preset' else '',audit=db.marker,published=False)
        db.expected=dict(db.initial,answer='15.75',published=True)
        db.commit(db.initial)
        plan=dict(version=3,goal=SUM,pageUrl=db.page,timing='submit',
                  copies=[dict(key='Days' if case=='wrong-key' else 'Hours',field='Total',**{'from':'/data','to':'/answer'})],
                  commit=[dict(pointer='/published',before=False,after=True)])
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        page.goto(db.page)
        page.evaluate(MONITOR)
        if case in ('preset','mismatched-preset'):
            page.evaluate("box.value='15.75'")
        if case=='concurrent':
            page.evaluate("""box.addEventListener('input',()=>fetch('/open',{method:'POST',body:'null'}))""")
        row=invoke(agent,page,SUM,plan=encode(plan),binding=str(db.binding),privateMarker=db.marker,
                   literals=['12.125','7.875','15.75'])
        db.drain()
        audit=page.evaluate('audit')
        good=case in ('normal','preset','delayed')
        sent=case not in ('same-sum','different-sum','reordered','mismatched-preset','wrong-key','concurrent')
        matched=db.current()==db.expected==json.loads(db.storage.read_bytes())
        edits=1 if (sent and case!='preset' or case=='concurrent') else 0
        passed=((row['status']=='SUCCESS')==row['downstream']==good and db.requests.count('/save')==int(sent)
                and (not sent or db.received=='15.75') and (not good or matched)
                and len(audit['buttons'])==int(sent) and len(audit['edits'])==edits)
        log(dict(row,case=case,matched=matched,requests=db.requests,edits=len(audit['edits']),
                 delay_ms=db.delay_ms,conflicts=db.publish_conflicts,errors=db.errors,
                 clicks=len(audit['buttons']),passed=passed))
    agent.stdin.close()
    assert agent.wait(timeout=10)==0


def demo(page,agent,log):
    file=Path(__file__).resolve().parents[1]/'docs/browser-derive-demo.html'
    for case,task,expected in [('preview','总和',None),('sum','总和','18.5'),('mean','平均值','3.7'),('max','最大值','6.25')]:
        page.goto(file.as_uri())
        goal='计算「工时」列的'+task+'，填入「结果」，点击「核对」。'
        row=invoke(agent,page,goal,mode='preview' if case=='preview' else 'execute')
        actual,events=page.evaluate('[document.querySelector("input").value,historyLog]')
        passed=(row['status']=='SUCCESS' and actual==(expected or '') and
                events==([] if case=='preview' else [expected]) and row['preview']==(case=='preview'))
        log(dict(row,case=case,value=actual,events=events,passed=passed))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--group',choices=['public','controls','contrast','state','latency','demo'],required=True)
    parser.add_argument('--seed',type=int,default=73117)
    parser.add_argument('--count',type=int,default=12)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    stats=Counter()
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        temp=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        file=temp/'app.html'
        stream=stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))
        def log(row):
            print(json.dumps(row,ensure_ascii=False),file=stream,flush=True)
            stats[row.get('arm',args.group),row['passed']]+=1
        if args.group=='public':
            public(args,stack,agent,page,log)
        else:
            page.set_viewport_size(dict(width=1080,height=710))
            if args.group=='controls':
                controls(file,page,agent,log)
            if args.group=='demo':
                demo(page,agent,log)
            if args.group in ('state','latency'):
                state(temp,stack,page,agent,args.dist,log,latency=args.group=='latency')
            if args.group=='contrast':
                contrast(file,page,agent,log,args.seed,args.count)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if not stats or args.group!='public' and stats[(args.group,False)]:
        raise SystemExit(1)


if __name__=='__main__':
    main()
