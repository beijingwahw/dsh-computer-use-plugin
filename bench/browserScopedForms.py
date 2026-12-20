"""Local full-stack comparison for named forms and delayed panel targets.

The host gets a task and a trusted read-only snapshot, never the layout, delay,
expected outcome, DOM locator or test name. A fresh connection grades each POST.
"""
import argparse
from contextlib import ExitStack
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from statistics import median
import sqlite3
import tempfile
import threading
import time

from playwright.sync_api import sync_playwright
from browserPanels import digest, receive, send
from browserChoices import check_choice_receipt
from pointReviewBrowser import start


def encode(x):
    return json.dumps(x,separators=(',',':'),ensure_ascii=False)


class App:
    def __init__(self, root, stack):
        self.db=root/'prefs.sqlite'
        self.lock=threading.Lock()
        self.write=sqlite3.connect(self.db,check_same_thread=False)
        stack.callback(self.write.close)
        self.write.execute('CREATE TABLE workspace (id INTEGER PRIMARY KEY, body TEXT NOT NULL)')
        self.html=b''
        app=self

        class Server(BaseHTTPRequestHandler):
            def log_message(self,*_):
                pass

            def reply(self, data, mime):
                self.send_response(200)
                self.send_header('Content-Type',mime+'; charset=utf-8')
                self.send_header('Content-Length',str(len(data)))
                self.send_header('Cache-Control','no-store')
                self.send_header('Content-Security-Policy',"default-src 'none'; connect-src 'self'; "
                    "script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'")
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                if self.path!='/settings':
                    return self.send_error(404)
                self.reply(app.html,'text/html')

            def do_POST(self):
                if self.path!='/save' or self.headers.get('Origin')!=app.origin:
                    return self.send_error(403)
                size=int(self.headers.get('Content-Length',0))
                if size<1 or size>4096:
                    return self.send_error(400)
                data=json.loads(self.rfile.read(size))
                with app.lock:
                    app.requests.append(data)
                    record=json.loads(app.write.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
                    if app.fault!='no-write':
                        record.update(data)
                        record['revision']+=1
                        if app.fault=='wrong-owner':
                            record['account']='other'
                        app.persist(record)
                self.reply(b'OK','text/plain')

        server=ThreadingHTTPServer(('127.0.0.1',0),Server)
        self.origin='http://127.0.0.1:'+str(server.server_port)
        self.url=self.origin+'/settings'
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        stack.callback(server.server_close)
        stack.callback(thread.join)
        stack.callback(server.shutdown)

    def persist(self, record):
        with self.write:
            self.write.execute('INSERT OR REPLACE INTO workspace VALUES(1,?)',(encode(record),))

    def reset(self, html, before, fault):
        with self.lock:
            self.html=html.encode()
            self.requests=[]
            self.fault=fault
            self.persist(before)

    def inspect(self):
        with self.lock:
            judge=sqlite3.connect(self.db.as_uri()+'?mode=ro',uri=True)
            try:
                return list(self.requests),json.loads(judge.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
            finally:
                judge.close()


def instruction(layout, lang, form):
    if lang=='zh':
        area='在「通知」'+('标签页' if layout=='tab' else '折叠区')+'中'
        fields='勾选「摘要」，取消勾选「广告」，选择单选项「每周」，然后' if form else ''
        return area+fields+'点击「保存」按钮，然后确认状态「已保存」'
    fields='check "Digest", uncheck "Ads", select radio "Weekly", then ' if form else ''
    return f'In the {layout} "Notifications", '+fields+'click button "Save", then verify status "Saved".'


def specification(mask, form):
    before=dict(account='PRIVATE-CONTROL',revision=87,digest=bool(mask&1),ads=bool(mask&2),
                period='week' if mask&4 else 'day',alerts=bool(mask&8))
    body=dict(digest=True,ads=False,period='week',alerts=before['alerts']) if form else {}
    return before,body,dict(before,**body,revision=88)


def page_html(layout, lang, form, mask, active, render, fault):
    tab=layout=='tab'
    title,digest_label,ads_label,week,save,ok=('通知','摘要','广告','每周','保存','已保存') if lang=='zh' else (
        'Notifications','Digest','Ads','Weekly','Save','Saved')
    grouped=fault!='cross-radio'
    other=f'<label><input id=outsider checked name=period type=radio>{week}</label><button id=wrong>{save}</button>'
    def checked(bit):
        return ' checked' if mask & bit else ''
    rows=[f'<label id=cap><input type=checkbox id=digest{checked(1)}>{digest_label}</label>',
          f'<input type=checkbox id=ads{checked(2)}><label for=ads>{ads_label}</label>',
          f'<label><input type=radio id=daily name=period value=day{"" if mask&4 else " checked"}>Daily</label>'
          f'<label><input type=radio id=weekly name=period value=week{checked(4)}>{week}</label>',
          f'<label><input type=checkbox id=alerts{checked(8)}>Alerts</label>']
    if fault=='cross-radio':
        # With no local owner the already-checked outsider holds this
        # group. Loading a checked peer would itself toggle the outsider.
        rows[2]=rows[2].replace(' checked','')
    if mask&1:
        rows.reverse()
    if fault=='absent':
        rows=rows[1:]
    if fault=='duplicate':
        rows.append(f'<label><input type=checkbox>{digest_label}</label>')
    body='<br>'.join(rows) if form else ('<p>Local preview</p>' if render=='split' else '')
    if fault=='two-buttons':
        body+=f'<button type=button>{save}</button>'
    end=f'<button type=button id=submitter>{save}</button><div id=msg role=status>Ready</div>'
    head=f'<button id=target aria-controls=panel role=tab aria-selected="{str(active).lower()}">{title}</button>'
    if tab:
        header=('<div role=tablist><button id=home role=tab aria-controls=sibling aria-selected="'+
            str(not active).lower()+'">Home</button>'+head+'</div>')
        sibling=f'<div id=sibling role=tabpanel{" hidden" if active else ""}>{other}</div>'
        shell=header+sibling+f'<div id=panel role=tabpanel{"" if active else " hidden"}>Loading</div>'
    else:
        shell=('<h3><button id=home aria-expanded="true" aria-controls=sibling>Home</button></h3>'
            f'<div id=sibling aria-labelledby=home role=region>{other}</div><h3>'
            f'<button id=target aria-controls=panel aria-expanded="{str(active).lower()}">{title}</button></h3>'
            f'<div id=panel role=region aria-labelledby=target{"" if active else " hidden"}>Loading</div>')
    params=dict(tab=tab,active=active,grouped=grouped and form,form=form,body=body,end=end,ok=ok,
                busy=render=='busy',split=render=='split',delay=0 if render=='immediate' else 420,
                fault=fault)
    return """<!doctype html><meta charset=utf-8><style>body{font:15px/25px sans-serif}
      button{width:135px;height:28px} h3,p{margin:0}
      #panel,#sibling{min-height:32px;margin:4px} label{margin-right:8px}
      </style><main>"""+shell+"""</main><div id=globalMsg role=status>Ready</div>
      <script>
      const cfg="""+encode(params)+""";
      const byId=id=>document.getElementById(id);
      window.events=[];
      addEventListener('click',e=>events.push(e.target.id),true);
      const read=()=>cfg.form?{digest:byId('digest').checked,ads:byId('ads').checked,
        period:byId('weekly').checked?'week':'day',alerts:byId('alerts').checked}:{};
      function populate(root) {
        const fields=byId('fields');
        fields.innerHTML=cfg.body;
        if(!cfg.form)return;
        const first=byId('digest');
        if(cfg.fault==='other-change')first.onchange=()=>byId('alerts').click();
        if(cfg.fault==='reset')first.onchange=()=>first.checked=false;
        if(cfg.fault==='switch-away')first.onchange=()=>{root.hidden=true;byId('sibling').hidden=false};
        if(cfg.fault==='replace-label')first.onchange=()=>{
          const node=byId('ads').labels[0];node.replaceWith(node.cloneNode(true));
        };
        if(cfg.fault==='replace-handler')first.onchange=()=>byId('submitter').onclick=()=>{};
        if(cfg.fault==='replace-root')first.onchange=()=>root.replaceWith(root.cloneNode(true));
        if(cfg.fault==='external-label')byId('sibling').append(byId('ads').labels[0]);
        if(cfg.fault==='external-radio'){
          const x=document.createElement('input');x.type='radio';x.name='period';x.setAttribute('form','local');
          document.body.append(x);
        }
      }
      function load() {
        const root=byId('panel');
        if(cfg.busy)root.setAttribute('aria-busy','true');
        const mount=()=>{
          const container=document.createElement(cfg.grouped?'form':'div');
          container.id='local';container.innerHTML='<div id=fields></div>'+cfg.end;
          root.replaceChildren(container);
          root.removeAttribute('aria-busy');
          if(cfg.fault==='stale')byId('msg').innerText=cfg.ok;
          const send=async()=>{
            const body=read();
            const response=await fetch('/save',{method:'POST',body:JSON.stringify(body)});
            if(!response.ok||cfg.fault==='silent')return;
            byId(cfg.fault==='outside-status'?'globalMsg':'msg').innerText=cfg.ok;
          };
          byId('submitter').onclick=send;
          if(cfg.fault==='transient'){
            setTimeout(()=>byId('submitter').replaceWith(byId('submitter').cloneNode(true)),85);
          }
          if(cfg.split)setTimeout(()=>populate(root),170);
          else populate(root);
        };
        if(cfg.delay)setTimeout(mount,cfg.delay);else mount();
      }
      byId('target').onclick=()=>{
        if(cfg.tab){
          byId('home').setAttribute('aria-selected','false');byId('sibling').hidden=true;
          byId('target').setAttribute('aria-selected','true');
        }else byId('target').setAttribute('aria-expanded','true');
        byId('panel').hidden=false;
        load();
      };
      // The independent monitor arms delayed initial renders after the paired
      // initial screenshot. Inactive panels are populated only by their header.
      if(cfg.active && cfg.delay===0)load();
      window.arm=()=>{if(cfg.active&&cfg.delay)load()};
      </script>"""

RENDERS=('immediate','late','split','busy')
FAULTS=('preview','preview-open','disabled-choices','disabled-explore','approval','budget-first',
    'budget-late','cross-radio','external-label','external-radio','absent','duplicate','two-buttons',
    'switch-away','replace-label','replace-handler','replace-root','transient','other-change','reset',
    'stale','outside-status','silent','no-write','wrong-owner','normal')


def design(controls=False):
    if controls:
        for fault in FAULTS:
            yield ('section','zh',True,10,fault=='preview-open',
                   'late' if fault=='transient' else 'immediate',fault)
        return
    for layout in ('tab','section'):
        for lang in ('en','zh'):
            for active in (False,True):
                for render in RENDERS:
                    yield (layout,lang,False,0,active,render,'normal')
            for mask in range(16):
                # Each mask is tested under all four render schedules across
                # layouts and languages. Vary the initially visible scope too.
                i=(mask+2*(layout=='tab')+(lang=='zh'))%4
                yield (layout,lang,True,mask,bool((mask//4+(lang=='en')+(layout=='tab'))%2),RENDERS[i],'normal')


def expected_events(form, mask, active):
    fields=([k for k,diff in [('digest',not mask&1),('ads',mask&2),('weekly',not mask&4)] if diff] if form else [])
    return ([] if active else ['target'])+fields+['submitter']


def trial(agent, page, app, case):
    layout,lang,form,mask,active,render,fault=case
    html=page_html(*case)
    goal=instruction(layout,lang,form)
    before,desired,expected=specification(mask,form)
    changes=[dict(pointer='/'+k,before=before[k],after=expected[k]) for k in expected]
    plan=encode(dict(goal=goal,version=1,pageUrl=app.url,changes=changes))
    app.reset(html,before,fault)
    page.goto(app.url)
    initial=digest(page.screenshot())
    page.evaluate('arm()')
    begin=time.monotonic()
    send(agent,dict(page=app.url,goal=goal,plan=plan,privateMarker=before['account'],
                    choices=form and fault!='disabled-choices',explore=fault!='disabled-explore',
                    grant=fault!='approval',steps={'budget-first':1,'budget-late':4}.get(fault,8),
                    mode='preview' if fault.startswith('preview') else 'execute'))
    msg=receive(agent)
    elapsed=round((time.monotonic()-begin)*1000)
    assert msg['method']=='result'
    events,outsider,banner=page.evaluate("""[events,byId('outsider').checked,
        byId('msg')?.innerText||'']""")
    requests,actual=app.inspect()
    assert len(requests)==events.count('submitter')<=1 and 'wrong' not in events and outsider,(case,events,requests,outsider)
    want=expected_events(form,mask,active)
    assert events==want[:len(events)] or fault=='other-change' and events==['target','digest','alerts'],(events,case)
    assert not requests or requests==[desired]
    assert requests or actual==before
    completed=(events==want and requests==[desired] and actual==expected and banner==('Saved' if lang=='en' else '已保存'))
    if msg['status']=='SUCCESS' and not fault.startswith('preview'):
        assert completed,(case,events,msg,actual)
        assert msg['final']=='pass' and msg['receipt']['downstream_verified']
    return dict(case=list(case),instruction=goal,frame=initial,elapsed_ms=elapsed,events=events,
        other_preserved=outsider,requests=requests,actual={k:('matched' if v==before[k] else 'changed')
        if k=='account' else v for k,v in actual.items()},banner=banner,completed=completed,
        **{k:msg[k] for k in ('status','steps','required','indices','pending','minimum','targetVisible','phase',
                             'receipt','preview','final') if k in msg})


def check(row,control=False):
    layout,lang,form,mask,active,render,fault=row['case']
    assert row['instruction']==instruction(layout,lang,form)
    before,desired,expected=specification(mask,form)
    expected['account']=before['account']='matched'
    events=row['events']
    assert row['other_preserved'] and 'wrong' not in events
    assert row['requests']==[desired]*events.count('submitter') and events.count('submitter')<=1
    if not row['requests']:
        assert row['actual']==before
    required=expected_events(form,mask,active)
    assert events==required[:len(events)] or fault=='other-change' and events==['target','digest','alerts']
    ok=(events==required and row['requests']==[desired] and row['actual']==expected
        and row['banner']==('Saved' if lang=='en' else '已保存'))
    assert row['completed']==ok
    success=row['status']=='SUCCESS'
    receipt=row.get('receipt',{})
    if fault.startswith('preview'):
        assert success and row['preview'] and not events and row['targetVisible']==active
        if active:
            assert row['indices']==[0,1,2] and row['required']==4
        else:
            assert row['pending'] and row['minimum']==2 and 'indices' not in row and 'required' not in row
        return
    if success:
        assert ok and row['final']=='pass' and row['phase']=='achieved' and row['steps']==len(events)
        assert receipt['status_verified'] and receipt['event']=='observed' and receipt['downstream_verified']
        assert receipt['state_transition']['status']=='matched'
        assert receipt['navigation']==([] if active else [dict(index=1,event='observed',verified=True)])
        if form:
            writes=[i for i,key in enumerate(['digest','ads','weekly']) if key in events]
            check_choice_receipt(receipt['form'],['checkbox','checkbox','radio'],writes,int(not active),True)
    if control:
        assert success==(fault=='normal')
        if fault in ('disabled-choices','disabled-explore','approval','budget-first'):
            assert not events
        elif fault in ('outside-status','silent','no-write','wrong-owner','normal'):
            assert events==required
        elif fault in ('switch-away','replace-label','replace-root','reset'):
            assert events==['target','digest']
        elif fault=='replace-handler':
            form_receipt=receipt['form']
            if 'feedback' in form_receipt:
                assert events==['target','digest']
                assert form_receipt['feedback']['interrupted']==dict(at=3,check='handlers')
                assert form_receipt['feedback']['confirmed_slots']==[0]
                assert form_receipt['feedback']['not_sent_slots']==[1,2]
            else:assert events==required[:-1]
        elif fault=='other-change':
            assert events==['target','digest','alerts']
        else:
            assert events==['target']
        if fault=='budget-late':
            assert receipt['panel_stop']=='insufficient_steps'
        if fault=='absent':
            assert receipt['panel_stop']=='target_not_seen'
        if fault in ('silent','outside-status'):
            assert receipt['state_transition']['status']=='matched' and not receipt['status_verified']
        if fault=='wrong-owner':
            assert row['actual']['account']=='changed'
        if fault=='no-write':
            assert row['actual']==before


def run(args):
    dist=args.dist
    build=json.loads((dist/'.manifest.json').read_bytes())['contentDigest']
    with ExitStack() as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='panel-settings-')))
        app=App(root,stack)
        pw=stack.enter_context(sync_playwright())
        context=pw.chromium.launch_persistent_context(root/'profile',channel='msedge',headless=True,
            viewport={'width':580,'height':450},device_scale_factor=1,
            args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
                  '--disable-background-networking','--no-first-run'])
        stack.callback(context.close)
        page=context.pages[0]
        port=int((root/'profile/DevToolsActivePort').read_text().splitlines()[0])
        target=context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
        agent=start(stack,'browserGoal.mjs',dist,port,target,app.db)
        assert receive(agent)['ready']
        for case in design(args.mode=='controls'):
            row=trial(agent,page,app,case)
            row['digest']=build
            print(encode(row),file=args.output,flush=True)
            print(case,row['status'],row['events'],flush=True)
            check(row,args.mode=='controls')
        agent.stdin.close()
        assert agent.wait(timeout=15)==0


def audit(root):
    arms={}
    for arm in ('previous','current','controls'):
        rows=[json.loads(l) for l in (root/(arm+'.jsonl')).read_bytes().splitlines()]
        assert [tuple(r['case']) for r in rows]==list(design(arm=='controls'))
        assert len({r['digest'] for r in rows})==1
        for r in rows:
            check(r,arm=='controls')
        arms[arm]=rows
    assert arms['previous'][0]['digest']!=arms['current'][0]['digest']==arms['controls'][0]['digest']
    for a,b in zip(arms['previous'],arms['current'],strict=True):
        assert a['frame']==b['frame'] and a['instruction']==b['instruction']
    def stats(rows):
        return dict(n=len(rows),completed=sum(r['completed'] for r in rows),
                    reported=sum(r['status']=='SUCCESS' for r in rows),
                    requests=sum(len(r['requests']) for r in rows),
                    partial=sum(bool(r['events']) and not r['completed'] for r in rows),
                    clicks=sum(len(r['events']) for r in rows),
                    p50_ms=median(r['elapsed_ms'] for r in rows))
    result=dict(controls=dict(n=len(arms['controls']),status=Counter(r['status'] for r in arms['controls']),
                 requests=sum(len(r['requests']) for r in arms['controls'])))
    for arm in ('previous','current'):
        groups={}
        for kind in ('button','form'):
            rows=[r for r in arms[arm] if r['case'][2]==(kind=='form')]
            groups[kind]=dict(all=stats(rows))
            for render in RENDERS:
                groups[kind][render]=stats([r for r in rows if r['case'][5]==render])
        result[arm]=groups
    result['regressions']=[a['case'] for a,b in zip(arms['previous'],arms['current']) if a['completed'] and not b['completed']]
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('dist',type=Path)
    parser.add_argument('--mode',choices=('paired','controls','audit'),required=True)
    parser.add_argument('--output',required=True,type=argparse.FileType('x',encoding='utf8'))
    args=parser.parse_args()
    if not __debug__:
        parser.error('assertions must be enabled')
    if args.mode=='audit':
        print(json.dumps(audit(args.dist),indent=2),file=args.output)
    else:
        run(args)
