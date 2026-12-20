"""Independently score draft, explicit submit, and template-assisted search.
Use original public pages on a pinned, isolated local Edge instance. No gold
fields, hidden answers, reward or DOM data are passed to the executor.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import random
import re
import tempfile
import time

from browserPanels import host, digest, receive, send
from browserReach import open_task, snapshot
from pointReviewBrowser import start

SEARCH=dict(title='Movie Search',button='Submit',
            pattern='Search for {Genre} movies directed by {Director} from year {Year}.')
WATCH="""()=>{
 window.log=[];window.finals=[];window.prefixes=[];
 const nodes=window.original=Array.from(document.querySelectorAll('input'));
 const state=()=>nodes.map(n=>n.type==='text'?n.value:n.checked);
 window.captured=state;
 for(const type of ['click','beforeinput','input','change','focus','blur','submit']){
  document.addEventListener(type,e=>{
   const i=nodes.indexOf(e.target);
   log.push([type,i,e.isTrusted]);
   if(type==='click'&&i<0)finals.push(state());
   if(type==='input')prefixes.push(state());
  },true);
 }
}"""


def ask(agent,page,goal,**extra):
    cmd=dict(page=page.url,goal=goal,forms=True,text=True,choices=True,sequence=True,native=True,grant=True)
    cmd.update(extra)
    began=time.monotonic()
    send(agent,cmd)
    result=receive(agent)
    assert result['method']=='result' and not result.get('resumable')
    return dict(instruction=digest(goal.encode()),elapsed_ms=round(1000*(time.monotonic()-began)),
        **{key:result[key] for key in ('status','phase','steps','receipt','finish','form_types','button_input',
                                      'custom','indices','required_steps') if key in result})


def public(args,stack,agent,page):
    old=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(old)['ready']
    for arm in ('draft','explicit','mapped'):
        search=arm=='mapped'
        task='multi-orderings' if search else 'form-sequence-2'
        for seed in range(args.start,args.start+args.count):
            raw,frame=open_task(args.root,page,task,seed)
            goal=raw[:-1]+' and press Submit.' if arm=='explicit' else raw
            options={'template':json.dumps(SEARCH)} if search else {}
            page.evaluate(WATCH)
            if search:
                values=re.fullmatch(r'Search for (.+) movies directed by (.+) from year (\d+)\.',raw).groups()
                keys=['Genre','Director','Year']
                order=page.locator('th').all_inner_texts()
                assert sorted(order)==sorted(keys)
                indices=[order.index(k) for k in keys]
                desired=[dict(zip(keys,values))[k] for k in order]
            else:
                match=re.fullmatch(r'Check the (\d+)[a-z]+ radio button and enter the number "(-?\d+)" into the (\d+)[a-z]+ textbox\.',raw)
                radio,number,box=match.groups()
                indices=[int(radio)-1,2+int(box)]
                desired=[False,False,False,'','','']
                desired[indices[0]]=True
                desired[indices[1]]=number
            vector=page.evaluate('captured()')
            assert not any(vector)
            prior=ask(old,page,goal,**options)
            assert prior['status']=='FAILED' and not page.evaluate('log.length||WOB_DONE_GLOBAL')
            second=snapshot(page)
            assert page.evaluate("""()=>document.activeElement===document.body && !scrollX && !scrollY &&
                [...document.querySelectorAll('input')].every((n,i)=>original[i]===n)""")
            assert page.evaluate('captured()')==vector
            row=ask(agent,page,goal,**options)
            events,history,finals,actual,done,reward=page.evaluate('[log,prefixes,finals,captured(),WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            states=[]
            for i in indices:
                vector[i]=desired[i]
                states.append(vector[:])
            edits=[e[1] for e in events if e[0]=='input']
            exact=(actual==desired and history==states and edits==indices)
            draft=arm=='draft'
            terminal=(not done and not finals) if draft else (done and reward==1 and finals==[desired])
            receipt=row.get('receipt',{})
            form=receipt.get('form',{})
            evidence=(form.get('reviewed') and not form['verified_at_button'] and 'mouse' not in receipt) if draft else (
                form.get('verified_at_button') and receipt.get('mouse',{}).get('trusted_click'))
            ok=row['status']=='SUCCESS' and exact and terminal and bool(evidence)
            yield dict(row,case=f'{arm}-{seed}',arm=arm,task=task,seed=seed,frame=frame,second=second,
                prior=prior['status'],prior_events=0,indices_expected=indices,events=events,exact=exact,
                submitted=len(finals),done=done,reward=reward,full=bool(done and reward==1),passed=ok)
    old.stdin.close()
    assert old.wait(timeout=10)==0


def audit(args,stack,agent,page):
    """Score the local benchmark itself. Synthetic negative controls are
    generated by the evaluator in isolation and never attributed to the agent."""
    for seed in range(args.start,args.start+args.count):
        for mode in ('correct','wrong-radio','wrong-text','no-radio','extra-text'):
            goal,frame=open_task(args.root,page,'form-sequence-2',seed)
            radio,number,box=re.fullmatch(r'Check the (\d+)[a-z]+ radio button and enter the number "(-?\d+)" into the (\d+)[a-z]+ textbox\.',goal).groups()
            radio,box=int(radio)-1,int(box)-1
            if mode!='no-radio':
                page.locator('input[type=radio]').nth((radio+int(mode=='wrong-radio'))%3).check()
            page.locator('input[type=text]').nth(box).fill(str(int(number)+1) if mode=='wrong-text' else number)
            if mode=='extra-text':
                page.locator('input[type=text]').nth((box+1)%3).fill('0')
            actual=page.locator('input').evaluate_all("ns=>ns.map(n=>n.type==='text'?n.value:n.checked)")
            expected=[False,False,False,'','','']
            expected[radio]=True
            expected[3+box]=number
            page.locator('button').click()
            done,reward=page.evaluate('[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            exact=actual==expected
            full=bool(done and reward==1)
            yield dict(arm=mode,seed=seed,case=f'{seed}-{mode}',frame=frame,instruction=digest(goal.encode()),
                full=full,done=done,exact=exact,reward=reward,passed=bool(done and (exact==(mode=='correct'))))

HTML="""<!doctype html><meta charset=utf-8><style>
body{font:18px sans-serif;margin:32px}input,button{font:inherit;padding:5px}
input[type=radio],input[type=checkbox]{width:22px;height:22px}
label{display:inline-block;margin:10px 24px 10px 8px}th{padding:6px 16px}
</style>
<input id=am name=shift type=radio value=m><label for=am>Morning</label>
<input id=pm name=shift type=radio value=e><label for=pm>Evening</label><br>
<input id=memo type=checkbox><label id=lbl for=memo>Digest</label><br>
<label for=city>City</label><input id=city><br>
<label for=note>Note</label><input id=note value=PRIVATE-CONTROL><br>
<button type=button id=go>Save</button><p role=status>Ready</p>
<script>go.onclick=()=>document.querySelector('p').textContent='Saved';</script>"""
DRAFT='Select radio "Morning" and check "Digest" and fill "City" with "LakeTown"'
END=' and press "Save", then verify status "Saved".'
GOAL=DRAFT+END
MARKERS=['LakeTown','PRIVATE-CONTROL','Morning','Digest']
DESIRED=[True,False,True,'LakeTown','PRIVATE-CONTROL']


def controls(args,stack,agent,page):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=root/'index.html'
    path.write_text(HTML,encoding='utf8')
    page.set_viewport_size(dict(width=850,height=720))
    for case in ('normal','dom','draft','single','prefilled','done','done-review','off','reverse','dry','preview',
                 'disabled','forms-off','text-off','choice-off','no-grant','steps','review-steps','wrong-present',
                 'other-radio','alias','repeated','duplicate-radio','required','short','title','hidden','secret',
                 'password','disabled-button','destructive','extra','detached','restored','relabel','after-radio',
                 'peer','reverted','before','cancel','extra-event','late','swap-button','rebind','status-missing',
                 'draft-cancel','draft-peer','draft-late','ordinal','ordinal-reverse','ordinal-gaps','ordinal-hint',
                 'ordinal-index','ordinal-rtl','ordinal-names','ordinal-hidden','covered-label'):
        page.goto(path.as_uri())
        ordinal=case.startswith('ordinal')
        goal=GOAL
        opts=dict(literals=MARKERS,trace=str(root/(case+'.jsonl')))
        if case in ('dom','dry','preview','forms-off','text-off','choice-off','no-grant','steps'):
            opts.update({'dom':dict(native=False),'dry':dict(dry=True),'preview':dict(mode='preview'),
                'forms-off':dict(forms=False),'text-off':dict(text=False),'choice-off':dict(choices=False),
                'no-grant':dict(grant=False),'steps':dict(steps=3)}[case])
        if 'draft' in case or 'review' in case:goal=DRAFT+', then review.'
        if case=='review-steps':opts.update(steps=3)
        if case=='destructive':goal=DRAFT+' and press "Delete"'
        if case=='extra':goal+=' Then delete it.'
        if case=='single':goal='Fill "City" with "LakeTown", then review.'
        if case=='off':goal='Uncheck "Digest" and fill "City" with "LakeTown"'+END
        if case=='reverse':goal='Fill "City" with "LakeTown" and check "Digest" and select radio "Morning"'+END
        if ordinal:
            goal='选择第2个单选项，在第1个文本框中输入「123」，然后核对'
            if case=='ordinal-index':goal=goal.replace('第2','第3')
        page.evaluate("""k=>{
          if(k.startsWith('ordinal')){
            document.body.innerHTML='<div style="display:flex;gap:24px"><input id=a name=q type=radio value=1><input id=b name=q type=radio value=2></div><div style="display:flex;gap:24px"><input id=c><input id=d></div>';
            if(k==='ordinal-reverse')a.style.order=1;
            if(k==='ordinal-gaps')b.style.transform='translateY(52px)';
            if(k==='ordinal-hint')c.placeholder='City';
            if(k==='ordinal-rtl')d.dir='rtl';
            if(k==='ordinal-names')b.name='z';
            if(k==='ordinal-hidden')d.hidden=true;
            return;
          }
          if(k==='prefilled'||k.startsWith('done')){am.checked=true;city.value='LakeTown';}
          if(k.startsWith('done')||k==='off')memo.checked=true;
          if(k==='disabled')city.disabled=true;
          if(k==='wrong-present')city.value='Other';
          if(k==='other-radio')pm.checked=true;
          if(k==='alias')city.setAttribute('aria-label','Other');
          if(k==='repeated')note.labels[0].textContent='CITY';
          if(k==='duplicate-radio')pm.value=am.value;
          if(k==='required'){note.value='';note.required=true;}
          if(k==='short')city.maxLength=2;
          if(k==='title')city.title='Other';
          if(k==='hidden')memo.hidden=true;
          if(k==='covered-label'){
            const r=lbl.getBoundingClientRect();
            document.body.insertAdjacentHTML('beforeend','<div style="background:white;pointer-events:none;position:fixed;left:'+r.x+'px;top:'+r.y+'px;width:'+r.width+'px;height:'+r.height+'px"></div>');
          }
          if(k==='secret')note.name='password';
          if(k==='password')note.type='password';
          if(k==='disabled-button')go.disabled=true;
          if(k==='destructive')go.textContent='Delete';
          if(k==='detached')am.onchange=()=>city.replaceWith(city.cloneNode(true));
          if(k==='restored')am.onchange=()=>{const n=city.nextSibling;city.remove();n.before(window.oldcity)};
          if(k==='restored')window.oldcity=city;
          if(k==='relabel')memo.oninput=()=>{lbl.textContent='New';lbl.textContent='Digest'};
          if(k==='after-radio')am.oninput=()=>pm.checked=true;
          if(k==='peer'||k==='draft-peer')memo.oninput=()=>note.value='Other';
          if(k==='reverted')city.onchange=()=>city.value='';
          if(k==='before')city.onbeforeinput=()=>note.value='Other';
          if(k==='cancel'||k==='draft-cancel')city.onbeforeinput=e=>e.preventDefault();
          if(k==='extra-event')am.oninput=()=>note.dispatchEvent(new Event('change',{bubbles:true}));
          if(k==='late'||k==='draft-late')city.oninput=()=>setTimeout(()=>city.value='Other',20);
          if(k==='swap-button')memo.oninput=()=>go.replaceWith(go.cloneNode(true));
          if(k==='rebind')am.onchange=()=>go.onclick=()=>{};
          if(k==='status-missing')go.onclick=()=>{};
        }""",case)
        page.evaluate(WATCH)
        before=page.evaluate('captured()')
        row=ask(agent,page,goal,**opts)
        trace=Path(opts['trace'])
        if trace.exists():
            s=trace.read_text(encoding='utf8')
            assert not any(x in s for x in MARKERS)
        events,prefixes,finals,actual=page.evaluate('[log,prefixes,finals,captured()]')
        edits=[e[1] for e in events if e[0]=='input']
        wanted=dict(normal=[0,2,3],dom=[0,2,3],draft=[0,2,3],single=[3],prefilled=[2],
                    done=[],off=[2,3],reverse=[3,2,0],ordinal=[1,2])
        wanted['done-review']=[]
        if case in wanted:
            states=[]
            for i in wanted[case]:
                before[i]=([False,True,'123',''] if ordinal else DESIRED)[i] if case!='off' or i!=2 else False
                states.append(before[:])
            review=case in ('draft','single','done-review','ordinal')
            form=row.get('receipt',{}).get('form',{})
            passed=(row['status']=='SUCCESS' and edits==wanted[case] and states==prefixes and before==actual and
                    form.get('reviewed')==review and form.get('verified_at_button')!=review and
                    finals==([] if review else [actual]) and form.get('required')==len(edits))
        elif case=='preview':
            passed=(row['status']=='SUCCESS' and not events and actual==before and
                    row.get('required_steps')==4 and row.get('indices')==[0,1,2])
        elif case=='status-missing':
            passed=row['status']!='SUCCESS' and finals==[DESIRED] and edits==[0,2,3]
        else:
            stop={'detached':1,'restored':1,'relabel':2,'after-radio':1,'peer':2,'reverted':3,'before':2,'cancel':2,
                  'extra-event':1,'late':3,'swap-button':2,'rebind':1,'draft-cancel':2,'draft-peer':2,'draft-late':3}.get(case,0)
            passed=(row['status']!='SUCCESS' and not finals and edits==[0,2,3][:stop] and
                    (stop>0 or not events and actual==before))
        yield dict(row,case=case,events=events,edits=edits,submitted=len(finals),trace=trace.exists(),passed=passed)

def contrast(args,stack,agent,page):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=root/'catalog.html'
    page.set_viewport_size(dict(width=850,height=720))
    rng=random.Random(91475)
    cases=['custom','button','preset','done','missing-template','title','label','extra','repeated','aria',
           'sibling','impostor','hidden','covered','no-handler','multi-handler','wrong-role','stale-title',
           'changed-header','replaced','cursor','extra-clause','title-cover','mixed','peer']
    for n in range(12):
        zh=n%2
        title,button,pattern,names,values=(
            ('馆藏目录','查询','查找{地区}的{类别}，年份{年份}。',['地区','类别','年份'],
             [rng.choice(['西湖','栖霞','临安']),rng.choice(['游记','建筑','水文']),str(1950+n)]) if zh else
            ('Library','Find','Find {Topic} books by {Writer} from {Year}.',['Topic','Writer','Year'],
             [rng.choice(['Ecology','Geology','Sailing']),rng.choice(['Anne Smith','Green','Baker']),str(1950+n)]))
        spec=json.dumps(dict(title=title,button=button,pattern=pattern),ensure_ascii=False)
        slots=dict(zip(names,values))
        order=rng.sample(names,3)
        desired=[slots[k] for k in order]
        index=[order.index(k) for k in names]
        for case in (cases if n<2 else cases[:4]):
            goal=pattern.format(**slots)
            if case=='extra-clause':goal=goal[:-1]+('不要提交。' if zh else ' but do not submit.')
            tag='button' if case=='button' else 'div'
            rows=''.join(f'<tr><th>{k}</th><td><input></td></tr>' for k in order)
            fixture=HTML.split('<input')[0]+f"""<h2 id=head>{title}</h2><table id=grid>{rows}</table>
            <{tag} style="cursor:pointer;padding:12px;width:120px" id=go>{button}</{tag}>
            <p role=status>Ready</p><script>go.onclick=()=>document.querySelector('p').textContent='Found';</script>"""
            path.write_text(fixture,encoding='utf8')
            page.goto(path.as_uri())
            page.evaluate("""([k,desired,index])=>{
              const els=[...document.querySelectorAll('input')], hs=[...document.querySelectorAll('th')];
              const first=els[index[0]];
              if(k==='preset')els[index[1]].value=desired[index[1]];
              if(k==='done')els.forEach((e,i)=>e.value=desired[i]);
              if(k==='title')head.textContent='Other';
              if(k==='label')hs[2].textContent='Other';
              if(k==='extra')grid.tBodies[0].append(grid.rows[1].cloneNode(true));
              if(k==='repeated')hs[0].textContent=hs[1].textContent;
              if(k==='aria')hs[2].setAttribute('aria-label','Other');
              if(k==='sibling')go.insertAdjacentHTML('afterend','<button>Other</button>');
              if(k==='impostor')go.before(go.cloneNode(true));
              if(k==='hidden')hs[0].style.visibility='hidden';
              if(k==='covered'||k==='title-cover'){
                const r=(k==='covered'?go:head).getBoundingClientRect();
                document.body.insertAdjacentHTML('beforeend','<div style="pointer-events:none;position:fixed;z-index:3;background:white;inset:'+r.y+'px auto auto '+r.x+'px;width:'+r.width+'px;height:'+r.height+'px"></div>');
              }
              if(k==='multi-handler')go.addEventListener('click',()=>{});
              if(k==='no-handler')go.onclick=null;
              if(k==='wrong-role')go.setAttribute('role','button');
              if(k==='stale-title')first.onchange=()=>head.textContent='Other';
              if(k==='changed-header')first.oninput=()=>hs[0].textContent='Other';
              if(k==='replaced')first.oninput=()=>go.replaceWith(go.cloneNode(true));
              if(k==='cursor')go.style.cursor='auto';
              if(k==='mixed')els[0].type='checkbox';
              if(k==='peer')els[index[2]].value='Other';
            }""",[case,desired,index])
            page.evaluate(WATCH)
            frame=digest(page.screenshot())
            row=ask(agent,page,goal,template='' if case=='missing-template' else spec,literals=values)
            events,prefixes,finals,actual=page.evaluate('[log,prefixes,finals,captured()]')
            edits=[e[1] for e in events if e[0]=='input']
            want=[] if case=='done' else [index[0],index[2]] if case=='preset' else index
            if case in cases[:4]:
                form=row.get('receipt',{}).get('form',{})
                start=['','','']
                if case=='preset':start[index[1]]=desired[index[1]]
                history=[]
                for i in want:
                    start[i]=desired[i]
                    history.append(start[:])
                passed=(row['status']=='SUCCESS' and actual==desired and edits==want and history==prefixes and
                        finals==[desired] and page.get_by_role('status').inner_text()=='Found' and
                        form.get('custom_button')==(case!='button') and form.get('search_template')==True)
            else:
                partial=case in ('stale-title','changed-header','replaced')
                passed=row['status']!='SUCCESS' and not finals and (edits==index[:1] if partial else not events)
            yield dict(row,arm='zh' if zh else 'en',case=f'{n}-{case}',frame=frame,edits=edits,
                       submitted=len(finals),permutation=index,passed=passed)

def persistence(args,stack):
    """Compare a loopback autosave service with a separately declared transition
    per field. A review may observe the result but cannot publish a change."""
    import sqlite3
    from playwright.sync_api import sync_playwright
    from browserState import App, encode

    class Records(App):
        def receive_form(self,body):
            self.incoming.append(json.loads(body))
            self.snapshots.append((self.current(),json.loads(self.storage.read_bytes())))

        def on_open(self):
            doc=dict(self.initial,draft=self.incoming[-1])
            if len(self.requests)==1:
                if self.case=='jump':
                    doc['draft']=dict(doc['draft'],digest=True)
                if self.case=='peer':
                    doc['audit']='Other'
                if self.case=='file-only':
                    self.commit(doc,store=False)
                    return
                if self.case=='missing':
                    return
                if self.case=='late':
                    self.schedule(.12,doc)
                    return
            if self.case=='last-drift' and len(self.requests)==3:
                doc['draft']=dict(doc['draft'],city='Elsewhere')
            self.commit(doc)

        def on_save(self):
            if self.case=='no-final':
                return
            self.commit(dict(self.initial,draft=self.incoming[-1],saved=True))

    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    app=Records(root,stack)
    pw=stack.enter_context(sync_playwright())
    profile=root/'browser'
    ctx=pw.chromium.launch_persistent_context(profile,channel='msedge',headless=True,
            viewport=dict(width=850,height=720),device_scale_factor=1,
            args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
                  '--disable-background-networking','--no-first-run'])
    stack.callback(ctx.close)
    page=ctx.pages[0]
    port=int((profile/'DevToolsActivePort').read_text().splitlines()[0])
    target=ctx.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    print('Chromium',ctx.browser.version,'SQLite',sqlite3.sqlite_version,flush=True)
    fixture=HTML+"""<script>
      const sendTo=url=>fetch(url,{method:'POST',body:JSON.stringify({morning:am.checked,digest:memo.checked,city:city.value})});
      am.oninput=memo.oninput=city.oninput=()=>sendTo('/open');
      go.onclick=async e=>{
        if(!e.isTrusted)return;
        const result=await sendTo('/save');
        document.querySelector('p').textContent=await result.text();
      }
    </script>"""
    page.route(app.page,lambda r:r.fulfill(body=fixture,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    agent=start(stack,'browserGoal.mjs',args.dist,port,target,app.database)
    assert receive(agent)['ready']
    for draft in (True,False):
        arm='review' if draft else 'save'
        goal=DRAFT if draft else GOAL
        cases=['normal','prefilled','done','late','jump','peer','file-only','missing','last-drift',
               'skipped','terminal','version']+([] if draft else ['no-final','ui-missing'])
        for case in cases:
            app.reset(case,55817,arm)
            app.incoming=[]
            app.snapshots=[]
            names=['morning','digest','city']
            baseline=dict(morning=case in ('prefilled','done','skipped'),digest=case=='done',
                          city='LakeTown' if case in ('done','prefilled') else '')
            desired=dict(morning=True,digest=True,city='LakeTown')
            app.initial=dict(draft=baseline,saved=False,audit=app.marker)
            app.commit(app.initial)
            expected=dict(app.initial,draft=desired,saved=not draft)
            steps=[]
            history=[app.initial]
            indices=[]
            for i,k in enumerate(names):
                if baseline[k]==desired[k]:
                    steps.append([])
                    continue
                indices.append(i)
                steps.append([dict(pointer='/draft/'+k,before=baseline[k],after=desired[k])])
                history.append(dict(app.initial,draft=dict(history[-1]['draft'],**{k:desired[k]})))
            if case=='skipped':steps[0]=[dict(pointer='/audit',before=app.marker,after='Other')]
            ending=[dict(pointer='/saved',before=False,after=True)]
            steps.append(ending if draft==(case=='terminal') else [])
            plan=dict(version=2,goal=goal,pageUrl=app.page,steps=steps)
            if case=='version':
                plan=dict(version=1,goal=goal,pageUrl=app.page,changes=ending)
            app.binding.write_text(encode(dict(plan,stateFile=str(app.storage))),encoding='utf8')
            page.goto(app.page)
            page.evaluate('b=>{am.checked=b.morning;memo.checked=b.digest;city.value=b.city}',baseline)
            page.evaluate(WATCH)
            row=ask(agent,page,goal,plan=encode(plan),binding=str(app.binding),literals=MARKERS,privateMarker=app.marker)
            app.drain()
            events,finals=page.evaluate('[log,finals]')
            with app.mutex:
                requests=list(app.requests)
                sql=app.current()
                exported=json.loads(app.storage.read_bytes())
            assert not app.errors
            sent=[s['draft'] for s in history[1:]]+([] if draft else [desired])
            correct_data=app.incoming==sent[:len(requests)]
            correct_path=app.snapshots==[(state,state) for state in history[:len(requests)]]
            saved='/save' in requests
            final=sql==exported==expected
            changes=sum(e[0]=='input' for e in events)
            valid=case in cases[:4]
            passed=(row['status']=='SUCCESS')==valid and correct_path and correct_data
            passed=passed and len(finals)==int(saved) and requests==(['/open']*changes+['/save']*int(saved))
            if valid:
                state=row.get('receipt',{}).get('state_transition',{})
                passed=passed and saved!=draft and final and changes==len(indices) and state.get('status')=='matched'
                passed=passed and state.get('read_only_final',False)==draft and state.get('step_indices')==indices+[3]
            elif case in ('skipped','terminal','version'):
                passed=passed and not events and not requests
            elif case in ('no-final','ui-missing'):
                passed=passed and saved and len(requests)==4
            else:
                passed=passed and not saved and len(requests)==(3 if case=='last-drift' else 1)
            yield dict(row,arm=arm,case=arm+'-'+case,inputs=changes,requests=requests,submitted=saved,
                       exact_payloads=correct_data,exact_history=correct_path,exact_final=final,passed=passed)
    agent.stdin.close()
    assert agent.wait(timeout=10)==0

def demo(args,stack,agent,page):
    url=(Path(__file__).resolve().parents[1]/'docs/browser-form-demo.html').as_uri()
    page.set_viewport_size(dict(width=1024,height=760))
    for mode in ('empty','preset','conflict','drift'):
        for target in ('draft','saveGoal'):
            page.goto(url)
            page.locator(f'[data-mode="{mode}"]').click()
            goal=page.locator('#'+target).inner_text()
            page.evaluate(WATCH)
            frame=digest(page.screenshot())
            row=ask(agent,page,goal,literals=['杭州','苏州','宁波','上午','摘要'])
            events,finals,actual=page.evaluate('[log,finals,captured()]')
            edits=[e[1] for e in events if e[0]=='input']
            submitted=target=='saveGoal' and mode in ('empty','preset')
            expected=dict(empty=[0,2,3],preset=[2],conflict=[],drift=[0])[mode]
            state=dict(conflict=[False,False,False,'苏州'],drift=[True,False,False,'宁波']).get(mode,[True,False,True,'杭州'])
            passed=(edits==expected and actual==state and len(finals)==int(submitted) and
                    (page.get_by_role('status').inner_text()=='已保存')==submitted and
                    (row['status']=='SUCCESS')==(mode in ('empty','preset')))
            yield dict(row,case=mode+'-'+target,frame=frame,edits=edits,submitted=len(finals),passed=passed)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--start',type=int,default=47000)
    parser.add_argument('--count',type=int,default=16)
    parser.add_argument('--out',type=Path,required=True)
    group=parser.add_mutually_exclusive_group(required=True)
    for mode in ('public','audit','controls','contrast','persistence','demo'):
        group.add_argument('--'+mode,action='store_true')
    args=parser.parse_args()
    if args.public and (not args.previous or not args.root) or args.audit and not args.root or args.count<1:
        parser.error('Missing --previous, --root or invalid --count')
    stats=Counter()
    failed=[]
    with ExitStack() as stack,args.out.open('x',encoding='utf8',newline='\n') as out:
        if args.persistence:
            rows=persistence(args,stack)
        else:
            agent,page=host(stack,args.dist)
            fn=public if args.public else audit if args.audit else controls if args.controls else contrast if args.contrast else demo
            rows=fn(args,stack,agent,page)
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            stats[row.get('arm','control'),row.get('status','audit')]+=1
            if not row['passed']:failed.append(row['case'])
        if not args.persistence:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
    print(stats,'unexpected',failed)
    assert not failed


if __name__=='__main__':
    main()
