"""Independent event/state checks on a local mixed form. No live websites."""
import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import sqlite3
import tempfile
from unittest.mock import patch

from playwright.sync_api import sync_playwright
import browserState as service
from browserChoices import send, receive, write
from pointReviewBrowser import start


GOAL='Check "Digest", uncheck "Ads", select radio "Weekly", then click button "Save", then verify status "Saved".'
ZH='勾选「摘要」，取消勾选「广告」，选择单选项「每周」，然后点击「保存」按钮，然后确认状态「已保存」'
HTML="""<!doctype html><meta charset="utf-8">
<style>label {line-height:28px} button{width:110px;height:28px}</style>
<form id="prefs">
<label id="first"><input type="checkbox" id="digest" name="digest">Digest</label><br>
<input type="checkbox" id="ads" name="ads" checked><label for="ads">Ads</label><br>
<label><input type="radio" id="daily" name="period" value="daily" checked>Daily</label>
<label><input type="radio" id="weekly" name="period" value="weekly">Weekly</label><br>
<label><input type="checkbox" id="other" name="protected" checked>PRIVATE-CONTROL</label><br>
<button type="button" id="save">Save</button>
</form>
<div role="status" id="out">Ready</div>
<script>
window.audit=[];
addEventListener('click',e=>audit.push(e.target.id),true);
window.vector=()=>[digest.checked,ads.checked,daily.checked,weekly.checked,other.checked];
window.good=()=>JSON.stringify(vector())==='[true,false,false,true,true]';
save.onclick=()=>{if(good())out.innerText="Saved"};
</script>"""
FINAL = [True,False,False,True,True]
EVENTS = ['digest','ads','weekly','save']


def mixed(stack, context, dist, out):
    page=context.new_page()
    cdp=context.new_cdp_session(page)
    agent=start(stack,'browserGoal.mjs',dist)
    assert receive(agent)['ready']
    # Expected prefix length is independent of the tool's receipt.
    before={
        'normal':('',4), 'chinese':('',4), 'preview':('',0), 'off':('',0), 'deny':('',0),
        'budget':('',0), 'dry':('',0), 'partial':('digest.checked=true',3),
        'correct':('digest.checked=true;ads.checked=false;weekly.checked=true',1),
        'duplicate':('first.after(first.cloneNode(true))',0),
        'ambiguous':('first.insertAdjacentHTML("afterend","<label><input type=checkbox>Digest</label>")',0),
        'caption':('first.style.opacity="0"',0), 'indeterminate':('ads.indeterminate=true',0),
        'disabled':('weekly.disabled=true',0), 'fake':('weekly.setAttribute("role","switch")',0),
        'invalid':('ads.setAttribute("aria-invalid","true")',0), 'submit':('save.type="submit"',0),
        'two-groups':('weekly.setAttribute("form","missing")',0),
        'missing':('weekly.parentElement.remove()',0), 'conflict':('',0),
        'stale':('out.innerText="Saved"',0), 'extra':('save.after(save.cloneNode(true))',0),
        'cancel':('digest.onclick=e=>e.preventDefault()',1),
        'revert':('digest.onchange=()=>setTimeout(()=>digest.checked=false,35)',1),
        'collateral':('digest.onchange=()=>other.checked=false',1),
        'premature':('digest.onchange=()=>out.innerText="Saved"',1),
        'change-handler':('digest.onchange=()=>ads.oninput=()=>{}',1),
        'button-handler':('ads.onchange=()=>save.onclick=()=>{}',2),
        'missing-status':('save.onclick=()=>{}',4),
        'danger':('first.lastChild.data="Delete"',0),
    }
    # Insert changes after CDP checks, immediately before the isolated-world commit.
    changes={
        'replace-next':(1,'ads.replaceWith(ads.cloneNode(true))'),
        'move-first':(1,'digest.style.marginLeft="10px"'),
        'swap-label':(2,'first.replaceWith(first.cloneNode(true))'),
        'same-caption':(2,'const lab=ads.labels[0];lab.replaceWith(lab.cloneNode(true))'),
        'switch-group':(3,'weekly.name="other"'),
        'change-value':(3,'weekly.value="daily"'),
        'button-node':(4,'save.replaceWith(save.cloneNode(true))'),
        'button-value':(4,'save.value="Other"'),
        'button-action':(4,'save.type="submit"'),
        'sibling':(4,'other.checked=false'),
        'final-reset':(4,'prefs.reset()'),
        'modal':(4,'out.setAttribute("aria-modal","true")'),
        'extra-choice':(4,'prefs.insertAdjacentHTML("beforeend","<label><input type=checkbox>New</label>")'),
    }
    losses={'lost-first':1,'lost-radio':3,'lost-button':4,'lost-confirmation':1}
    for case in [*before,*changes,*losses]:
        setup,expected = before.get(case,('',losses.get(case,changes.get(case,(1,''))[0]-1)))
        url='https://example.invalid/choices/'+case
        html=HTML
        if case=='chinese':
            for a,b in [('Saved','已保存'),('Save','保存'),('Digest','摘要'),('Weekly','每周'),('Ads','广告')]:
                html=html.replace(a,b)
        page.route(url,lambda r:r.fulfill(content_type='text/html; charset=utf-8',body=html),times=1)
        page.goto(url)
        if setup:
            page.evaluate('()=>{'+setup+'}')
        goal={'chinese':ZH,'danger':GOAL.replace('Digest','Delete'),
              'conflict':GOAL.replace('uncheck "Ads"','select radio "Daily"')}.get(case,GOAL)
        send(agent,dict(goal=goal,page=url,grant=case!='deny',choices=case!='off',
            mode='preview' if case=='preview' else 'execute',steps=3 if case=='budget' else 10,dry=case=='dry'))
        commits=releases=0
        injected=False
        identical=None
        # The remaining controls are rechecked on each dispatch. The CDP
        # transcript grows quadratically. Keep the event and write limits.
        for _ in range(800):
            msg=receive(agent)
            method=msg['method']
            if method=='result':
                break
            params=msg.get('params',{})
            fn=params.get('functionDeclaration','')
            commit=method=='Runtime.callFunctionOn' and 'this.commit(' in fn
            commits+=int(commit)
            releases+=int(method=='Runtime.releaseObjectGroup')
            if commit and case in changes and commits==changes[case][0]:
                old=page.screenshot()
                page.evaluate('()=>{'+changes[case][1]+'}')
                identical=old==page.screenshot()
                injected=True
            value=cdp.send(method,params)
            lost=(case=='lost-confirmation' and 'this.confirm()' in fn and value['result'].get('value') is True
                  or commit and case!='lost-confirmation' and losses.get(case)==commits)
            if lost:
                assert not injected
                injected=True
            send(agent,{'error':True} if lost else {'value':value})
        else:
            raise AssertionError('CDP budget')
        events=page.evaluate('audit')
        actual=page.evaluate('vector()') if case!='missing' else None
        ok=case in ('normal','chinese','partial','correct')
        want=EVENTS[-expected:] if case in ('partial','correct') else EVENTS[:expected]
        print(case,msg['status'],events,flush=True)
        assert events==want and commits<=expected+int(case in changes),(case,events,msg)
        assert injected==(case in changes or case in losses) and releases==int(case not in ('off','dry'))
        assert (msg['status']=='SUCCESS')==(ok or case=='preview'),(case,msg)
        if ok:
            receipt=msg['receipt']
            assert actual==FINAL and receipt['status_verified'] and receipt['form']['verified_at_button']
            assert receipt['form']['required']==expected-1 and not receipt['downstream_verified']
        if case=='button-handler':
            feedback=msg['receipt']['form']['feedback']
            assert feedback['interrupted']==dict(at=3,check='handlers')
            assert feedback['confirmed_slots']==[0,1] and feedback['not_sent_slots']==[2]
        if case=='preview':
            assert msg['preview'] and msg['indices']==[0,1,2] and msg['required']==4
        if case in losses:
            receipt=msg['receipt']
            assert receipt['event']==('uncertain' if case=='lost-button' else 'not_sent')
            if case in ('lost-radio','lost-first'):
                assert receipt['form']['edits'][-1]['event']=='uncertain'
        write(out,dict(case=case,events=events,actual=actual,commits=commits,identical=identical,
                       status=msg['status'],receipt=msg.get('receipt'),releases=releases))
    agent.stdin.close()
    assert agent.wait(timeout=15)==0


def persisted(stack, context, root, dist, out, arm):
    # Reuse the isolated HTTP/SQLite fixture, replacing only its client page
    # and binding. The save POST is conditional on the full selection vector.
    html=HTML.replace('save.onclick=()=>{if(good())out.innerText="Saved"}',"""
      digest.onchange=()=>fetch('/open',{method:'POST'});
      save.onclick=async()=>{
        if(good()) out.innerText=await (await fetch('/save',{method:'POST'})).text();
      }""").encode()
    stack.enter_context(patch.object(service,'HTML',html))
    stack.enter_context(patch.object(service,'GOAL',GOAL))
    app=service.App(root,stack)
    page=context.new_page()
    port=int((root/'profile/DevToolsActivePort').read_text().splitlines()[0])
    target=context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    agent=start(stack,'browserGoal.mjs',dist,port,target,*([app.database] if arm!='file' else []))
    assert receive(agent)['ready']
    for case in ('normal','delayed','no-write','collateral','rollback','concurrent','changed-plan',
                 'wrong-owner','already-done','ui-missing','stale-export','false-export'):
        cmd=app.reset(case,442,arm)
        page.goto(app.page)
        send(agent,dict(cmd,grant=True,choices=True))
        msg=receive(agent)
        app.drain()
        events,vector,banner=page.evaluate('[audit,vector(),out.innerText]')
        with app.mutex:
            db=sqlite3.connect(app.database.as_uri()+'?mode=ro',uri=True)
            try:
                actual=json.loads(db.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
            finally:
                db.close()
            export=json.loads(app.storage.read_bytes())
            requests=list(app.requests)
        count=0 if case in ('wrong-owner','already-done') else 1 if case=='concurrent' or case=='changed-plan' and arm!='database' else 4
        print(case,msg['status'],events,flush=True)
        assert not app.errors and events==EVENTS[:count]
        assert requests==([] if count==0 else ['/open'] if count==1 else ['/open','/save'])
        if count==4:
            assert vector==FINAL
        ok=msg['status']=='SUCCESS'
        expected=(case in ('normal','delayed') or case=='false-export' and arm=='file'
                  or case in ('changed-plan','stale-export') and arm=='database')
        assert ok==expected and ok==bool(msg.get('receipt',{}).get('downstream_verified'))
        if ok:
            assert banner=='Saved' and (arm=='database' or export==app.expected)
            assert arm=='file' or actual==app.expected
        write(out,dict(case=case,arm=arm,events=events,requests=requests,actual=vector,status=msg['status'],banner=banner,
            database_matches=actual==app.expected,export_matches=export==app.expected,receipt=msg.get('receipt')))
    agent.stdin.close()
    assert agent.wait(timeout=15)==0


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('dist',type=Path)
    parser.add_argument('--mode',choices=('mixed','persisted'),required=True)
    parser.add_argument('--arm',choices=('file','database','both'),default='file')
    parser.add_argument('--output',required=True,type=argparse.FileType('x',encoding='utf8'))
    args=parser.parse_args()
    if not __debug__:
        parser.error('assertions must be enabled')
    with ExitStack() as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-choices-')))
        pw=stack.enter_context(sync_playwright())
        context=pw.chromium.launch_persistent_context(root/'profile',channel='msedge',headless=True,
            viewport={'width':520,'height':320}, device_scale_factor=1,
            args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
                  '--disable-background-networking','--no-first-run'])
        stack.callback(context.close)
        if args.mode=='mixed':
            context.route('**/*',lambda r:r.abort())
            mixed(stack,context,args.dist,args.output)
        else:
            persisted(stack,context,root,args.dist,args.output,args.arm)


if __name__=='__main__':
    main()
