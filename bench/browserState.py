"""Real local browser, HTTP application and SQLite writes, including misleading success banners.

Run one arm per fresh Chromium profile. Application responses do not expose
which intervention occurred, and the page cannot query the trusted snapshot.
"""
import argparse
from contextlib import ExitStack
import copy
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time

from playwright.sync_api import sync_playwright
from miniWobPilot import receive, send
from pointReviewBrowser import start


GOAL = 'In the tab "Workspace", click button "Save", then verify status "Saved".'
CRITERION = 'CLICK WEB BUTTON: "Save" VERIFY STATUS "Saved"'
CASES = ('normal','reformat','delayed','replica-delay','no-write','wrong-record','partial','collateral',
         'rollback','already-done','wrong-owner','concurrent','changed-plan','stale-export',
         'false-export','ui-missing','final-veto')
ARMS = ('page','checksum','file','database','both')
HTML = b"""<!doctype html><style>button{width:110px;height:28px}div{margin:6px}</style>
  <div role=tablist>
    <button id=home role=tab aria-selected=true aria-controls=first>Overview</button>
    <button id=work role=tab aria-selected=false aria-controls=second>Workspace</button>
  </div>
  <div id=first role=tabpanel>Account preferences</div>
  <div id=second role=tabpanel hidden><button id=save>Save</button></div>
  <div id=result role=status>Ready</div>
  <script>
    window.clicks=[];
    addEventListener('click',e=>clicks.push(e.target.id),true);
    work.addEventListener('click',async()=>{
      second.setAttribute('aria-busy','true');
      home.setAttribute('aria-selected','false');
      work.setAttribute('aria-selected','true');
      first.hidden=true; second.hidden=false;
      await fetch('/open',{method:'POST'});
      second.removeAttribute('aria-busy');
    });
    save.addEventListener('click',async()=>{
      const ack=await fetch('/save',{method:'POST'});
      result.innerText=await ack.text();
    });
  </script>"""


def encode(value):
    return json.dumps(value, separators=(',',':'))


def digest(buf):
    return hashlib.sha256(buf).hexdigest()


class App:
    def __init__(self, root, stack):
        self.storage = root/'projection.json'
        self.binding = root/'binding.json'
        self.checks = root/'checks.json'
        self.database = root/'app.sqlite'
        self.conn = sqlite3.connect(self.database,check_same_thread=False)
        stack.callback(self.conn.close)
        self.conn.execute('CREATE TABLE workspace (id INTEGER PRIMARY KEY, body TEXT NOT NULL)')
        self.mutex = threading.Lock()
        self.pending = []
        app = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def answer(self, data, kind):
                self.send_response(200)
                self.send_header('Content-Type', kind)
                self.send_header('Content-Length',str(len(data)))
                self.send_header('Cache-Control','no-store')
                self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; "
                                 "style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'")
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                if self.path=='/preferences':
                    self.answer(HTML,'text/html')
                else:
                    self.send_error(404)

            def do_POST(self):
                if self.headers.get('Origin')!=app.origin or self.path not in ('/open','/save'):
                    self.send_error(403)
                    return
                receive_form = getattr(app, 'receive_form', None)
                if receive_form:
                    size = int(self.headers.get('Content-Length', '0'))
                    if not 0 < size <= 4096:
                        self.send_error(400)
                        return
                    body = self.rfile.read(size)
                with app.mutex:
                    if receive_form:
                        receive_form(body)
                    app.requests.append(self.path)
                    if self.path=='/open':
                        app.on_open()
                        self.answer(b'','text/plain')
                    else:
                        app.on_save()
                        self.answer(b'Pending' if app.case=='ui-missing' else b'Saved','text/plain')

        service = ThreadingHTTPServer(('127.0.0.1',0),Handler)
        self.origin = 'http://127.0.0.1:' + str(service.server_port)
        self.page = self.origin + '/preferences'
        thread=threading.Thread(target=service.serve_forever,daemon=True)
        thread.start()
        stack.callback(service.server_close)
        stack.callback(thread.join)
        stack.callback(service.shutdown)
        stack.callback(self.drain)

    def commit(self, doc, *, store=True, export=True):
        if store:
            with self.conn:
                self.conn.execute('INSERT OR REPLACE INTO workspace VALUES(1,?)',(encode(doc),))
        if export:
            contents = encode(doc)
            if self.case=='reformat' and doc==self.expected:
                contents=json.dumps(doc,sort_keys=True,indent=4)
            tmp=self.storage.with_suffix('.next')
            tmp.write_text(contents,encoding='utf8')
            # Windows can deny replacing a file that is concurrently open.
            # Retry publication of this same temporary file, never the write
            # transaction, the browser action, or the application's request.
            for attempt in range(6):
                try:
                    os.replace(tmp,self.storage)
                    break
                except PermissionError as exc:
                    if os.name!='nt' or getattr(exc,'winerror',None) not in (5,32) or attempt==5:
                        raise
                    self.publish_conflicts.append(exc.winerror)
                    time.sleep(.015)

    def schedule(self, delay, doc, *, store=True):
        def apply():
            try:
                with self.mutex:
                    self.commit(doc,store=store)
            except Exception as exc:
                self.errors.append((type(exc).__name__,getattr(exc,'winerror',None)))
        timer = threading.Timer(delay,apply)
        self.pending.append(timer)
        timer.start()

    def drain(self):
        for t in self.pending:
            t.join()
        self.pending.clear()

    def reset(self, case, seed, arm):
        self.case=case
        self.requests=[]
        self.errors=[]
        self.publish_conflicts=[]
        self.marker='PRIVATE-'+digest(('account-'+str(seed)).encode())[:14]
        initial=dict(owner=self.marker,preferences={'summary':False,'digest':'weekly'},
                     revision=seed, unrelated=[{'enabled':True,'id':seed+3}],audit='intact')
        self.expected = copy.deepcopy(initial)
        self.expected['preferences']['summary']=True
        self.expected['revision']+=1
        changes=[{'pointer':'/owner','before':self.marker,'after':self.marker},
                 {'pointer':'/preferences/summary','before':False,'after':True},
                 {'pointer':'/revision','before':seed,'after':seed+1}]
        if case=='already-done':
            initial=copy.deepcopy(self.expected)
        if case=='wrong-owner':
            initial['owner']='another-account'
        self.initial=initial
        self.commit(initial)
        plan=dict(version=1,goal=GOAL,pageUrl=self.page,changes=changes)
        self.binding.write_text(encode(dict(stateFile=str(self.storage),**plan)),encoding='utf8')
        checks=[dict(kind='fileExists',path=str(self.storage),sha256=digest(encode(self.expected).encode()))]
        if case=='final-veto':
            checks=[dict(kind='fileExists',path=str(self.storage.with_suffix('.absent')))]
        self.checks.write_text(encode(dict(version=1,tasks=[dict(goal=GOAL,successCriteria=[CRITERION],checks=checks)])),
                               encoding='utf8')
        cmd=dict(goal=GOAL,page=self.page,privateMarker=self.marker)
        if arm in ('file','both'):
            cmd['binding']=str(self.binding)
        if arm in ('database','both'):
            cmd['plan']=encode(plan)
        if arm=='checksum' or case=='final-veto':
            cmd['finalChecks']=str(self.checks)
        return cmd

    def on_open(self):
        if self.case=='concurrent':
            revised=copy.deepcopy(self.initial)
            revised['audit']='changed-by-operator'
            self.commit(revised)
        elif self.case=='changed-plan':
            self.binding.write_text('{}',encoding='utf8')

    def current(self):
        return json.loads(self.conn.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])

    def on_save(self):
        data=self.current()
        case=self.case
        if case=='no-write':
            return
        if case=='false-export':
            self.commit(self.expected,store=False)
            return
        if case=='wrong-record':
            data['unrelated'][0]['enabled']=False
        else:
            data['preferences']['summary']=True
        if case!='partial':
            data['revision']+=1
        if case=='collateral':
            data['audit']='unexpected'
        if case=='replica-delay':
            self.commit(data,export=False)
            self.schedule(.65,data,store=False)
        elif case=='delayed':
            self.schedule(.65,data)
        else:
            self.commit(data,export=case!='stale-export')
        if case=='rollback':
            self.schedule(.21,self.initial)


def trial(app, page, agent, arm, case, seed):
    cmd=app.reset(case,seed,arm)
    page.goto(app.page)
    frame=digest(page.screenshot())
    begin=time.monotonic()
    send(agent,cmd)
    result=receive(agent)
    elapsed=round((time.monotonic()-begin)*1000)
    # Independently settle pending writes before scoring the actual database.
    app.drain()
    clicks, banner=page.evaluate('[clicks,result.innerText]')
    with app.mutex:
        # Reopen the persisted database independently of both the application's
        # write connection and the agent's optional read-only connection.
        oracle=sqlite3.connect(app.database.as_uri()+'?mode=ro',uri=True)
        try:
            actual=json.loads(oracle.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
        finally:
            oracle.close()
        export=json.loads(app.storage.read_bytes())
        requests=list(app.requests)
    assert not app.errors, (arm,case,seed,app.errors)
    assert clicks in ([],['work'],['work','save']), (arm,case,seed,clicks)
    assert requests==['/open' if k=='work' else '/save' for k in clicks]
    assert (banner=='Saved') == (clicks==['work','save'] and case!='ui-missing'), (arm,case,clicks,banner)
    valid_start=case not in ('already-done','wrong-owner','concurrent')
    same=lambda x: json.dumps(x,sort_keys=True)==json.dumps(app.expected,sort_keys=True)
    correct=valid_start and same(actual) and clicks==['work','save']
    fulfilled=correct and banner=='Saved' and case!='final-veto'
    success=result['status']=='SUCCESS'
    receipt=result.get('receipt',{})
    if arm in ('database','file','both'):
        if case in ('already-done','wrong-owner'):
            assert not clicks
        if case=='concurrent' or arm in ('file','both') and case=='changed-plan':
            assert clicks==['work']
        assert bool(receipt.get('downstream_verified')) == success
        if success:
            assert receipt['event']=='observed' and receipt['status_verified']
            assert result.get('final')=='pass' and receipt['state_transition']['status']=='matched'
        if arm in ('database','both'):
            assert not success or fulfilled, (arm,case,result)
    return dict(arm=arm,case=case,seed=seed,frame=frame,elapsed_ms=elapsed,clicks=clicks,requests=requests,
                publish_conflicts=app.publish_conflicts,
                banner=banner,database_matches=same(actual),export_matches=same(export),
                valid_start=valid_start,correct_write=correct,fulfilled=fulfilled,success=success,**result)


def audit(path):
    """Recompute decisions from page and effect evidence, keeping failed trials."""
    from collections import Counter
    rows = [json.loads(line) for line in path.read_bytes().splitlines()]
    assert rows
    seeds = sorted({r['seed'] for r in rows})
    keys = {(r['arm'],r['case'],r['seed']) for r in rows}
    assert len(keys)==len(rows)
    assert keys=={(a,c,s) for a in ARMS for c in CASES for s in seeds}
    assert len({r['frame'] for r in rows})==1
    for r in rows:
        case,arm=r['case'],r['arm']
        assert r['clicks'] in ([],['work'],['work','save'])
        assert r['requests']==['/open' if k=='work' else '/save' for k in r['clicks']]
        issued='/save' in r['requests']
        valid=case not in ('already-done','wrong-owner','concurrent')
        assert valid==r['valid_start']
        expected=(issued and case in ('normal','reformat','delayed','replica-delay','changed-plan',
                    'stale-export','ui-missing','final-veto')) or (not issued and case=='already-done')
        assert r['database_matches']==expected, (arm,case,r['database_matches'])
        expected_file=issued if case=='false-export' else False if case=='stale-export' else expected
        assert r['export_matches']==expected_file
        assert r['banner']==('Ready' if not issued else 'Pending' if case=='ui-missing' else 'Saved')
        assert r['correct_write']==(valid and issued and expected)
        assert r['fulfilled']==(r['correct_write'] and r['banner']=='Saved' and case!='final-veto')
        assert r['status'] in ('SUCCESS','FAILED') and r['success']==(r['status']=='SUCCESS')
        receipt=r.get('receipt',{})
        if issued:
            assert receipt['event']=='observed'
        if r['success']:
            assert issued and r['phase']=='achieved' and receipt['status_verified']
            if arm in ('file','database','both'):
                assert receipt['downstream_verified'] and receipt['state_transition']['status']=='matched'
                assert r['final']=='pass'
        if arm in ('file','database','both'):
            if not valid:
                assert not issued
            if case=='changed-plan' and arm!='database':
                assert not issued
            if case=='ui-missing' or case=='final-veto':
                assert not r['success']
            if arm!='file' and r['success']:
                assert r['fulfilled']
        if arm=='both' and r['success']:
            assert r['export_matches']
    def score(group):
        elapsed=sorted(r['elapsed_ms'] for r in group)
        return dict(n=len(group), requests=sum('/save' in r['requests'] for r in group),
                    exact_writes=sum(r['correct_write'] for r in group),
                    successes=sum(r['success'] for r in group),
                    supported_success=sum(r['success'] and r['fulfilled'] for r in group),
                    unsupported_success=sum(r['success'] and not r['fulfilled'] for r in group),
                    fulfilled_but_refused=sum(not r['success'] and r['fulfilled'] for r in group),
                    wrong_precondition_writes=sum(not r['valid_start'] and '/save' in r['requests'] for r in group),
                    p50_ms=elapsed[(len(group)-1)//2],p95_ms=elapsed[(len(group)*95-1)//100],
                    states=dict(Counter(r.get('receipt',{}).get('state_transition',{}).get('status','absent') for r in group)))
    return dict(seeds=seeds,task_count=len(CASES),frame=rows[0]['frame'],source_sha256_lf=digest(path.read_bytes().replace(b'\r\n',b'\n')),
                summary={arm:score([r for r in rows if r['arm']==arm]) for arm in ARMS},
                decisions={case:{arm:dict(Counter(r['status'] for r in rows if r['case']==case and r['arm']==arm))
                            for arm in ARMS} for case in CASES})


def run(args):
    with ExitStack() as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-independent-')))
        app=App(root,stack)
        pw=stack.enter_context(sync_playwright())
        profile=root/'isolated-profile'
        context=pw.chromium.launch_persistent_context(profile,channel='msedge',headless=True,
            viewport={'width':520,'height':320},device_scale_factor=1,
            args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
                  '--disable-background-networking','--no-first-run'])
        stack.callback(context.close)
        # CSP confines the page's requests without an out-of-process interception pause.
        page=context.pages[0]
        port=int((profile/'DevToolsActivePort').read_text().splitlines()[0])
        target=context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
        print('Browser',context.browser.version,'SQLite',sqlite3.sqlite_version,flush=True)
        for arm in args.arm or ARMS:
            dist=args.previous if arm in ('page','checksum') else args.dist
            agent=start(stack,'browserState.mjs',dist,port,target,app.database)
            assert receive(agent)['ready']
            for seed in range(args.start,args.start+args.count):
                for case in args.case or CASES:
                    row=trial(app,page,agent,arm,case,seed)
                    print(encode(row),file=args.output,flush=True)
                    print(arm,seed,case,row['status'],row['correct_write'],
                          row.get('receipt',{}).get('state_transition',{}).get('status'),flush=True)
            agent.stdin.close()
            assert agent.wait(timeout=15)==0


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('previous',type=Path,nargs='?')
    parser.add_argument('dist',type=Path,nargs='?')
    parser.add_argument('--audit',type=Path)
    parser.add_argument('--arm',action='append',choices=ARMS)
    parser.add_argument('--case',action='append',choices=CASES)
    parser.add_argument('--start',type=int,default=471)
    parser.add_argument('--count',type=int,default=1)
    parser.add_argument('--output',type=argparse.FileType('x',encoding='utf8'),required=True)
    if not __debug__:
        parser.error('assertions must be enabled')
    args=parser.parse_args()
    if args.audit:
        print(json.dumps(audit(args.audit),indent=2),file=args.output)
    elif not args.previous or not args.dist or args.count<1:
        parser.error('specify two builds and at least one seed')
    else:
        run(args)
