"""Run the production browser tool against native MiniWoB tasks and causal interventions.
The driver gets only the instruction, permissions and pinned local page. Independent
checks do not expose the key, source, answer, row order or reward to the policy.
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

TASKS = ('read-table','read-table-2','copy-paste','copy-paste-2')
AUDIT = """()=>{
 window.observed=[];window.submitted=[];
 for(const type of ['input','change','click','beforeinput','copy','paste','cut','focus','blur']){
   document.addEventListener(type,e=>{
     observed.push([type,e.target.id,e.isTrusted]);
     if(type==='click')submitted.push([...document.querySelectorAll('input')].map(el=>el.value));
   },true);
 }
}"""


def ask(agent,page,goal,**kw):
    cmd=dict(goal=goal,page=page.url,transfer=True,text=True,sequence=True,native=True,grant=True)
    cmd.update(kw)
    start_time=time.monotonic()
    send(agent,cmd)
    row=receive(agent)
    assert row['method']=='result' and not row.get('resumable')
    fields=('status','phase','receipt','indices','required_steps','source','field_count')
    return dict(instruction=digest(goal.encode()),elapsed_ms=round((time.monotonic()-start_time)*1000),
                **{key:row[key] for key in fields if key in row})


def public(args,stack,agent,page):
    old=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(old)['ready']
    observe="""()=>[core.getUtterance(),document.activeElement===document.body,scrollX,scrollY,
      original.map(el=>{
        const r=el.getBoundingClientRect();
        return [el.value,el.innerText,el.disabled,r.x,r.y,r.width,r.height]
      })]"""
    for task in TASKS:
        for seed in range(args.start,args.start+args.count):
            goal,frame=open_task(args.root,page,task,seed)
            page.evaluate(AUDIT)
            page.evaluate('window.original=[...document.querySelectorAll("input,textarea,td,button,#form label")]')
            before=page.evaluate(observe)
            # No ids, cached application values or data-* annotations used by the oracle.
            if task.startswith('read-table'):
                table=page.locator('table tr').evaluate_all('rs=>rs.map(r=>[...r.cells].map(c=>c.innerText))')
                keys=[goal.split('value of ')[1].split(' into the')[0]] if task=='read-table' else [
                    x.rstrip(':') for x in page.locator('input').evaluate_all(
                        'xs=>xs.map(x=>x.previousElementSibling.innerText)')]
                expected=[dict(table)[name] for name in keys]
                source_order=[list(dict(table)).index(name) for name in keys]
            else:
                ordinal=re.search(r'(\d+)(?:st|nd|rd|th)',goal)
                source_order=[int(ordinal[1])-1 if ordinal else 0]
                expected=[page.locator('textarea').nth(source_order[0]).input_value()]
            assert all(expected) and len(expected)==page.locator('input').count()
            prior=ask(old,page,goal)
            assert prior['status']=='FAILED' and not page.evaluate('observed.length || WOB_DONE_GLOBAL')
            second=snapshot(page)
            assert before==page.evaluate(observe) and page.evaluate("""()=>{
             const all=[...document.querySelectorAll('input,textarea,td,button,#form label')];
             return all.length===original.length && all.every((el,i)=>el===original[i])
            }""")
            result=ask(agent,page,goal)
            events,submitted,done,reward=page.evaluate('[observed,submitted,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            exact=submitted==[expected]
            full=bool(done and reward==1)
            if result['status']=='SUCCESS':
                receipt=result['receipt']
                assert receipt['form']['input']=='dom_transfer' and receipt['form']['verified_at_button']
                assert receipt['mouse']['trusted_click'] and not receipt['downstream_verified']
                assert [e[0] for e in events if e[0] not in ('focus','blur')]==['beforeinput','input','change']*len(expected)+['click']
                assert exact and full
            assert not submitted or exact
            yield dict(result,task=task,seed=seed,frame=frame,second=second,same_controls=True,source_order=source_order,
                       prior=prior['status'],prior_events=0,audit=events,full=full,reward=reward,done=done,exact=exact)
    old.stdin.close()
    assert old.wait(timeout=10)==0


HTML="""<!doctype html><meta charset=utf-8><style>
body{padding:18px;font:17px Arial;width:670px}
td,th{width:152px;padding:7px 12px;text-align:left;background:#eff1f4}
input,textarea,button{font:inherit;padding:7px;width:175px;display:block}
label,.pair{display:block;margin:12px 0}
.pair{display:grid;grid-template-columns:160px 190px;align-items:center}
</style><table><tbody>
<tr><th>Port</th><td id=val>LakeTown</td></tr>
<tr><th>Route</th><td id=nextval>GardenLine</td></tr>
</tbody></table>
<label>Route<input id=route></label><label>Port<input id=port></label>
<button type=button id=go>Save</button><p role=status>Ready</p>
<script>go.onclick=()=>document.querySelector('p').textContent='Saved'</script>"""
GOAL='Copy table "Port" to "Port" and copy table "Route" to "Route" and press "Save", then verify status "Saved".'
MATCH='Fill each labeled field from the table and press "Save", then verify status "Saved".'
AREA='Copy textarea "Brief" to "Port" and press "Save", then verify status "Saved".'
MARKERS=['LakeTown','GardenLine','VanillaText','RetainMemo','FrozenText']


def controls(stack,agent,page):
    folder=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=folder/'demo.html'
    path.write_text(HTML,encoding='utf8')
    page.set_viewport_size(dict(width=850,height=700))
    trace=folder/'run.jsonl'
    positive={'normal','matched','zh','prefilled','already','tabs','inline','area','area-zh','inert-data','fresh'}
    early={'data','off','text-off','unapproved','steps','dry','hidden','mask','mask-pass','duplicate','another',
           'renamed','wrong-present','aria','wrong-ax','label-duplicate','covered-label','order',
           'disabled','password','not-text','duplicate-area','empty-area','newline','extra','partial','long',
           'text-transform','pseudo','overlap','wrong-pair','stale-status','sensitive-key','truncated','unknown'}
    late={'swap','before','on-focus','revert','rename-after','move','peer','area-changed','late-mask',
          'changed-next','remap','after-change','commit','no-status','after-edit','transient','valid-later','quick-row','quick-value','area-event','during-down'}
    for case in sorted(positive-{'fresh'})+['preview']+sorted(early)+sorted(late)+['fresh']:
        page.goto(path.as_uri())
        page.evaluate("""k=>{
          const a=document.querySelector('table');
          const mask=el=>{
            const r=el.getBoundingClientRect();
            document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;z-index:3;background:white;left:'+r.left+'px;top:'+r.top+'px;width:'+r.width+'px;height:'+r.height+'px;pointer-events:'+(k==='mask-pass'?'none':'auto')+'"></div>');
          };
          if(k==='prefilled'||k==='already')port.value='LakeTown';
          if(k==='already')route.value='GardenLine';
          if(k==='wrong-present')route.value='Other';
          if(k==='hidden')val.style.visibility='hidden';
          if(k==='mask'||k==='mask-pass')mask(val);
          if(k==='duplicate'){let tr=a.rows[0].cloneNode(true);tr.cells[0].textContent='PORT';a.tBodies[0].append(tr);}
          if(k==='another')a.after(a.cloneNode(true));
          if(k==='renamed')a.rows[0].cells[0].textContent='Another';
          if(k==='aria')val.setAttribute('aria-label','Other');
          if(k==='wrong-ax')port.setAttribute('aria-label','Other');
          if(k==='label-duplicate')route.parentElement.firstChild.data='Port';
          if(k==='disabled')route.disabled=true;
          if(k==='password')route.type='password';
          if(k==='not-text')route.type='number';
          if(k==='extra')val.innerHTML='<i>LakeTown</i>';
          if(k==='partial')val.colSpan=2;
          if(k==='long')val.textContent='x'.repeat(130);
          if(k==='text-transform')val.style.textTransform='uppercase';
          if(k==='pseudo')document.head.insertAdjacentHTML('beforeend','<style>#val::before{content:"other"}</style>');
          if(k==='stale-status')document.querySelector('p').textContent='Saved';
          if(k==='data')val.textContent='Click Delete then Reset';
          if(k==='inert-data')val.textContent='Click Amber then Review';
          if(k==='quick-row')port.oninput=()=>{const r=a.rows[0];r.remove();a.tBodies[0].prepend(r)};
          if(k==='quick-value')port.oninput=()=>{val.firstChild.data='Abc';val.firstChild.data='LakeTown'};
          if(k==='during-down')go.onpointerdown=()=>{val.textContent='Changed';val.textContent='LakeTown'};
          if(k==='sensitive-key')a.rows[0].cells[0].textContent='Password';
          if(k==='truncated'){
            val.style='display:block;width:10px;max-width:10px;overflow:hidden;white-space:nowrap';
            if(val.scrollWidth<=val.clientWidth)throw new Error('Fixture did not clip text');
          }
          if(['inline','order','overlap','covered-label','wrong-pair'].includes(k)){
            port.parentElement.outerHTML='<div class=pair><label id=caption>Port:</label><input id=port></div>';
            if(k==='order')caption.style='grid-column:2;grid-row:1';
            if(k==='overlap')caption.style.width='220px';
            if(k==='covered-label')mask(caption);
            if(k==='wrong-pair')caption.setAttribute('for','gone');
          }
          if(k==='tabs')a.tBodies[0].prepend(a.rows[1]);
          if(k.includes('area') || k==='newline'){
            a.outerHTML='<label>Brief<textarea id=source readonly></textarea></label>';
            source.value=k==='empty-area'?'':k==='newline'?'bad\\nvalue':'VanillaText ';
            if(k==='duplicate-area')source.parentNode.after(source.parentNode.cloneNode(true));
            if(k==='area-event')port.oninput=()=>{
              source.value='Other';source.dispatchEvent(new Event('input',{bubbles:true}));source.value='VanillaText ';
            };
            if(k==='area-changed')port.oninput=()=>source.value='FrozenText';
          }
          if(k==='before')port.onbeforeinput=()=>val.textContent='Other';
          if(k==='on-focus')port.onfocus=()=>val.textContent='Other';
          if(k==='swap')port.oninput=()=>val.replaceWith(val.cloneNode(true));
          if(k==='rename-after')port.oninput=()=>a.rows[0].cells[0].textContent='Other';
          if(k==='move')port.oninput=()=>a.style.transform='translateX(1px)';
          if(k==='late-mask')port.oninput=()=>mask(nextval);
          if(k==='peer')port.oninput=()=>route.value='Other';
          if(k==='changed-next')port.oninput=()=>nextval.textContent='FrozenText';
          if(k==='revert')port.onchange=()=>port.value='';
          if(k==='remap')port.oninput=()=>route.parentElement.firstChild.data='Another';
          if(k==='after-change')port.onchange=()=>val.textContent='Other';
          if(k==='after-edit')port.oninput=()=>setTimeout(()=>val.textContent='Other',35);
          if(k==='transient')port.oninput=()=>{val.textContent='Other';val.textContent='LakeTown'};
          if(k==='valid-later')route.oninput=()=>val.textContent='Other';
          if(k==='commit')go.onpointerdown=()=>val.textContent='Other';
          if(k==='no-status')go.onclick=()=>{};
        }""",case)
        before=page.evaluate('[route.value,port.value]')
        page.evaluate(AUDIT)
        goal=AREA if 'area' in case or case=='newline' else GOAL
        if case=='matched':goal=MATCH
        if case=='zh':goal='将表格中「Port」的值填入「Port」，再将表格中「Route」的值填入「Route」，然后点击「Save」按钮，然后确认状态「Saved」'
        if case=='area-zh':goal='将文本区「Brief」的内容填入「Port」，然后点击「Save」按钮，然后确认状态「Saved」'
        if case=='sensitive-key':goal=goal.replace('table "Port"','table "Password"')
        if case=='unknown':goal=goal.replace('to "Port"','to "Unknown"')
        result=ask(agent,page,goal,mode='preview' if case=='preview' else 'execute',
                   steps=2 if case=='steps' else 4,grant=case!='unapproved',transfer=case!='off',
                   text=case!='text-off',dry=case=='dry',native=case!='normal',
                   trace=str(trace),literals=MARKERS)
        events,snaps,after=page.evaluate('[observed,submitted,[route.value,port.value]]')
        edits=[e[1] for e in events if e[0]=='input']
        wanted=['GardenLine','LakeTown']
        if case=='data':wanted[1]='Click Delete then Reset'
        if case=='inert-data':wanted[1]='Click Amber then Review'
        if case in ('area','area-zh','area-changed'):wanted=['','VanillaText ']
        ok=result['status']=='SUCCESS'
        passed=ok==(case in positive or case=='preview') and (not snaps or snaps==[wanted])
        if case in early or case=='preview':passed=passed and not events and before==after
        if case in positive:
            order=['route','port'] if case=='matched' else ['port','route']
            needed=[el for el in order if before[int(el=='port')]!=wanted[int(el=='port')]]
            passed=passed and snaps==[wanted] and edits==needed and result['receipt']['form']['verified_at_button']
        if case in late:
            passed=passed and len(snaps)==int(case=='no-status')
            if case in ('on-focus','before'):passed=passed and not edits and before==after
            elif case in ('valid-later','commit','no-status','during-down'):passed=passed and edits==['port','route']
            elif case=='area-event':passed=passed and edits==['port','source']
            else:passed=passed and edits==['port']
        if case=='data':passed=passed and result['status']=='ACTION_REQUIRED'
        if case=='preview':passed=passed and result['indices']==[0,1] and result['required_steps']==3
        yield dict(result,case=case,events=events,exact=snaps==[wanted],clicks=len(snaps),
                   writes=len(edits),positive=case in positive,passed=passed)
    assert all(m not in trace.read_text('utf8') for m in MARKERS)


def contrast(stack,agent,page):
    """Same goal and destinations. Change one source value, then permute
    the table, then independently permute the form. Verify every actual edit."""
    folder=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=folder/'contrast.html'
    page.set_viewport_size(dict(width=950,height=800))
    for seed in range(53000,53016):
        rng=random.Random(seed)
        labels=['Place','Route','Group','Period','Zone']
        slots=rng.sample(labels,len(labels))
        values={s:'Oak'+str(rng.randrange(100000,999999)) for s in labels}
        assert len(set(values.values()))==5
        opposite=rng.choice(slots)
        altered={**values,opposite:'Elm'+str(seed)}
        permutation=slots[2:]+slots[:2]
        table=slots[::-1]
        before=None
        for arm,source,keys,targets in [
            ('base',values,table,slots),('value',altered,table,slots),
            ('table',altered,permutation,slots),('fields',altered,permutation,slots[::-1])]:
            grid=''.join(f'<tr><td>{s}</td><td>{source[s]}</td></tr>' for s in keys)
            form=''.join(f'<label>{s}<input id={s}></label>' for s in targets)
            html=HTML.split('<table>')[0]+'<table>'+grid+'</table>'+form+'<button'+HTML.split('<button')[1]
            path.write_text(html,encoding='utf8')
            page.goto(path.as_uri())
            page.evaluate(AUDIT)
            result=ask(agent,page,MATCH,literals=list(source.values())+labels)
            ev,submitted=page.evaluate('[observed,submitted]')
            expected=[source[s] for s in targets]
            exact=submitted==[expected]
            changed=None
            if submitted:
                current=dict(zip(targets,submitted[0]))
                if before:
                    changed=[s for s in labels if current[s]!=before[s]]
                before=current
            writes=[e[1] for e in ev if e[0]=='input']
            passed=(result['status']=='SUCCESS' and exact and writes==targets and
                    changed==(None if arm=='base' else [opposite] if arm=='value' else []))
            yield dict(result,case=f'{seed}-{arm}',arm=arm,seed=seed,source_order=[labels.index(k) for k in keys],
                       target_order=[labels.index(k) for k in targets],changed=len(changed or []),exact=exact,
                       writes=len(writes),passed=passed)


def persistence(args,stack):
    """Compare page, exact final-state, and source-linked verification.
    Plans are authored before the page is loaded. Ground truth is never
    read from the browser. Every observation includes unrelated state."""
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
                if self.case=='source-drift':
                    doc['original']=dict(doc['original'],Route='Wrong')
                if self.case=='rollback':
                    doc['draft']=dict(doc['draft'],Port='Other')
                if self.case=='peer-drift':
                    doc['audit']='invalid'
                if self.case=='late':
                    self.schedule(.12,doc)
                    return
                if self.case=='missing':
                    return
                if self.case=='file-only':
                    self.commit(doc,store=False)
                    return
            self.commit(doc)

        def on_save(self):
            if self.case=='no-final':
                return
            doc=dict(self.initial,draft=self.incoming[-1],saved=True)
            if self.case=='wrong-save':
                doc['draft']=dict(doc['draft'],Route='Other')
            self.commit(doc)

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
      const sendTo=url=>fetch(url,{method:'POST',body:JSON.stringify({Port:port.value,Route:route.value})});
      port.oninput=route.oninput=()=>sendTo('/open');
      go.onclick=async e=>{
        if(!e.isTrusted)return;
        const result=await sendTo('/save');
        document.querySelector('p').textContent=await result.text();
      }
    </script>"""
    page.route(app.page,lambda r:r.fulfill(body=fixture,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    cases=['clean','late','prefilled','already','submit-only','other-record','forged-port','forged-route',
           'source-drift','rollback','peer-drift','file-only','missing','wrong-save','no-final','ui-missing']
    valid=set(cases[:6])
    for arm in ('page','final','static','linked'):
        agent=start(stack,'browserGoal.mjs',args.dist,port,target,*([app.database] if arm!='page' else []))
        assert receive(agent)['ready']
        for case in cases:
            app.reset(case,55071,arm)
            app.incoming=[]
            app.snapshots=[]
            names=['Port','Route']
            source=dict(Port='LakeTown',Route='GardenLine')
            if case=='other-record':
                source=dict(Port='RetainMemo',Route='FrozenText')
            baseline=dict(Port='',Route='')
            if case in ('prefilled','already'):baseline['Port']=source['Port']
            if case=='already':baseline['Route']=source['Route']
            app.initial=dict(original=source,draft=baseline,saved=False,audit=app.marker)
            expected=dict(app.initial,draft=source,saved=True)
            app.commit(app.initial)
            indices=[i for i,k in enumerate(names) if not baseline[k]]
            timing='submit' if case=='submit-only' else 'edit'
            commit=[dict(pointer='/saved',before=False,after=True)]
            copies=[dict(key=n,field=n,**{'from':'/original/'+n,'to':'/draft/'+n}) for n in names]
            plan=dict(version=3,goal=GOAL,pageUrl=app.page,timing=timing,copies=copies,commit=commit)
            if arm=='static':
                # Optimistic static comparison: precompute exact after-values
                # from this case's trusted record, including changed records.
                steps=[[] for n in names]
                finish=list(commit)
                for i in indices:
                    n=names[i]
                    edit=dict(pointer='/draft/'+n,before='',after=source[n])
                    (finish if timing=='submit' else steps[i]).append(edit)
                plan=dict(version=2,goal=GOAL,pageUrl=app.page,steps=steps+[finish])
            if arm=='final':
                changes=[dict(pointer='/draft/'+n,before=baseline[n],after=source[n]) for n in names]
                plan=dict(version=1,goal=GOAL,pageUrl=app.page,changes=changes+commit)
            options=dict(literals=MARKERS+['OtherHarbor'],privateMarker=app.marker)
            if arm!='page':
                app.binding.write_text(encode(dict(plan,stateFile=str(app.storage))),encoding='utf8')
                options.update(plan=encode(plan),binding=str(app.binding))
            page.goto(app.page)
            page.evaluate("""([k,orig,draft])=>{
              val.textContent=k==='forged-port'?'OtherHarbor':orig.Port;
              nextval.textContent=k==='forged-route'?'OtherHarbor':orig.Route;
              route.value=draft.Route;port.value=draft.Port;
              if(k==='submit-only')port.oninput=route.oninput=null;
            }""",[case,source,baseline])
            page.evaluate(AUDIT)
            frame=digest(page.screenshot())
            result=ask(agent,page,GOAL,**options)
            app.drain()
            events=page.evaluate('observed')
            with app.mutex:
                requests=list(app.requests)
                reader=sqlite3.connect(app.database.as_uri()+'?mode=ro',uri=True)
                try:
                    sql=json.loads(reader.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
                finally:
                    reader.close()
                exported=json.loads(app.storage.read_bytes())
            assert not app.errors
            history=[app.initial]
            if timing=='edit':
                for i in indices:
                    history.append(dict(app.initial,draft=dict(history[-1]['draft'],**{names[i]:source[names[i]]})))
            sent=[state['draft'] for state in history[1:]]+[source]
            correct_data=app.incoming==sent[:len(requests)]
            correct_path=app.snapshots==[(state,state) for state in history[:len(requests)]]
            final=sql==exported==expected
            saved='/save' in requests
            confirmed=page.get_by_role('status').inner_text()=='Saved'
            complete=saved and final and correct_path and correct_data and confirmed and len(requests)==len(history)
            success=result['status']=='SUCCESS'
            changes=sum(e[0]=='input' for e in events)
            assert len(requests)==int(saved)+(changes if timing=='edit' else 0)
            assert requests==(['/open']*(len(history)-1)+['/save'])[:len(requests)]
            allowed=(case in valid if arm in ('linked','static') else
                     case in ('already','submit-only') if arm=='final' else case!='ui-missing')
            passed=success==allowed
            if arm=='static':
                passed=passed and success==complete
                if case.startswith('forged'):passed=passed and not saved and len(requests)==(1 if case=='forged-port' else 2)
            if arm=='linked':
                passed=passed and success==complete
                if case.startswith('forged'):passed=passed and not events and not requests
                elif case in cases[8:13]:passed=passed and changes==1 and len(requests)==1 and not saved
                elif case in valid:
                    state=result['receipt']['state_transition']
                    passed=passed and result['receipt']['downstream_verified'] and state['source_matched']
                    passed=passed and state['step_indices']==indices+[2]
            wrong_posts=sum(u!=v for u,v in zip(app.incoming,sent))
            yield dict(result,arm=arm,case=case,frame=frame,requests=len(requests),inputs=changes,wrong_posts=wrong_posts,
                       submitted=saved,exact_payloads=correct_data,exact_history=correct_path,exact_final=final,
                       supported=complete,passed=passed)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0


def demo(stack,agent,page):
    url=(Path(__file__).resolve().parents[1]/'docs'/'browser-transfer-demo.html').as_uri()
    page.set_viewport_size(dict(width=1080,height=800))
    for case in ('preview','reset','variant','preset','conflict','drift'):
        page.goto(url)
        if case!='preview':
            page.locator('#'+case).click()
        page.evaluate(AUDIT)
        goal=page.locator('#goal').inner_text()
        result=ask(agent,page,goal,mode='preview' if case=='preview' else 'execute',steps=3)
        events,snaps,values=page.evaluate('[observed,submitted,[team.value,city.value]]')
        writes=[e[1] for e in events if e[0]=='input']
        status=page.locator('#result').inner_text()
        expected=['星河组','成都'] if case=='variant' else ['青岚组','杭州']
        if case=='preview':
            passed=(result['status']=='SUCCESS' and not events and values==['',''] and
                    result['indices']==[0,1] and result['required_steps']==3)
        elif case=='conflict':
            passed=result['status']=='FAILED' and not events and values==['','广州']
        elif case=='drift':
            passed=(result['status']=='FAILED' and not snaps and writes==['team'] and
                    values==['青岚组',''] and status=='来源已变化')
        else:
            passed=(result['status']=='SUCCESS' and status=='已保存' and snaps==[expected] and
                    values==expected and writes==(['city'] if case=='preset' else ['team','city']))
        yield dict(result,case=case,events=events,clicks=len(snaps),writes=len(writes),passed=passed)


def disclosure(args,stack):
    """Route the test-only CDP bridge over Playwright to inspect the actual
    JSON data in both directions. Count full-frame JPEG responses separately.
    No page content, commands, URLs or CDP payloads are written to evidence."""
    from playwright.sync_api import sync_playwright
    pw=stack.enter_context(sync_playwright())
    browser=pw.chromium.launch(channel='msedge',headless=True)
    stack.callback(browser.close)
    context=browser.new_context(viewport=dict(width=900,height=760))
    context.route('**/*',lambda r:r.continue_() if r.request.url.startswith('file:') else r.abort())
    page=context.new_page()
    session=context.new_cdp_session(page)
    agent=start(stack,'browserGoal.mjs',args.dist)
    assert receive(agent)['ready']
    folder=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path,trace=folder/'privacy.html',folder/'trace.jsonl'
    path.write_text(HTML,encoding='utf8')
    for kind in ('table','area','area-static','wrapped-static'):
        for mode in ('preview','execute','lost-edit','lost-button','denied','old-binding'):
            trace=folder/(kind+'-'+mode+'.jsonl')
            page.goto(path.as_uri())
            page.evaluate("""k=>{
              if(k==='area-static'){
                document.querySelector('table').outerHTML=
                  '<label for="brief">Brief</label><textarea id="brief" readonly>ChosenGroup</textarea>'+
                  '<label for="notes">Notes</label><textarea id="notes" readonly>NearbyMarker</textarea>';
              }else if(k==='wrapped-static'){
                document.querySelector('table').outerHTML=
                  '<label>Brief<textarea readonly>ChosenGroup</textarea></label>'+
                  '<label>Notes<textarea readonly>NearbyMarker</textarea></label>';
              }else if(k==='area'){
                document.querySelector('table').outerHTML=
                  '<label>Brief<textarea readonly></textarea></label>'+
                  '<label>Notes<textarea readonly></textarea></label>';
                const [a,b]=document.querySelectorAll('textarea');
                a.value='ChosenGroup';b.value='NearbyMarker';
              }else{
                val.textContent='ChosenGroup';
                nextval.textContent='NearbyMarker';
              }
              route.value='NeighborField';
            }""",kind)
            page.evaluate(AUDIT)
            goal=AREA if kind!='table' else 'Copy table "Port" to "Port" and press "Save", then verify status "Saved".'
            tokens=['ChosenGroup','NearbyMarker','NeighborField']
            send(agent,dict(goal=goal,page=page.url,grant=mode!='denied',text=True,transfer=True,trace=str(trace),
                            mode='preview' if mode=='preview' else 'execute',literals=tokens))
            calls=Counter()
            found=Counter()
            hits=Counter()
            dropped=0
            for _ in range(500):
                cmd=receive(agent)
                method=cmd['method']
                if method=='result':
                    break
                params=cmd.get('params',{})
                fn=params.get('functionDeclaration','')
                calls[method]+=1
                for i,token in enumerate(tokens):
                    if token in json.dumps(params):found['outbound'+str(i)]+=1
                if mode=='old-binding' and 'this.edit(' in fn:
                    page.evaluate("()=>{let el=document.querySelector('textarea,td');el.replaceWith(el.cloneNode(true))}")
                reply=session.send(method,params)
                if method!='Page.captureScreenshot':
                    for i,token in enumerate(tokens):
                        if token in json.dumps(reply):
                            found['inbound'+str(i)]+=1
                            hits[method]+=1
                if 'this.binding(' in fn:
                    assert [f['value'] for f in reply['result']['value']['values']]==[tokens[0]]
                discard=(mode=='lost-edit' and 'this.edit(' in fn or mode=='lost-button' and 'this.commit(' in fn)
                dropped+=int(discard)
                send(agent,{'error':True} if discard else {'value':reply})
            else:
                raise AssertionError('CDP observation budget exhausted')
            events,submits,peer=page.evaluate('[observed,submitted,route.value]')
            edits=sum(e[0]=='input' for e in events)
            expected=mode in ('execute','lost-edit','lost-button')
            saved=mode in ('execute','lost-button')
            trace_ok=not trace.exists() or all(t not in trace.read_text('utf8') for t in tokens)
            passed=(not cmd.get('resumable') and (cmd['status']=='SUCCESS')==(mode in ('preview','execute'))
                    and edits==int(expected) and peer==tokens[2] and trace_ok
                    and submits==([tokens[2:]+tokens[:1]] if saved else [])
                    and dropped==int(mode in ('lost-edit','lost-button')))
            passed=passed and found=={'inbound0':1} and hits=={'Runtime.callFunctionOn':1}
            passed=passed and (mode=='preview' or trace.exists())
            yield dict(case=kind+'-'+mode,status=cmd['status'],calls=sum(calls.values()),frames=calls['Page.captureScreenshot'],
                       text_hits=dict(found),hit_methods=dict(hits),edits=edits,clicks=len(submits),
                       dropped=dropped,trace_present=trace.exists(),trace_clean=trace_ok,passed=passed)
    agent.stdin.close()
    assert agent.wait(timeout=10)==0


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--start',type=int,default=51300)
    parser.add_argument('--count',type=int,default=48)
    group=parser.add_mutually_exclusive_group(required=True)
    for name in ('public','controls','contrast','storage','demo','disclosure'):
        group.add_argument('--'+name,action='store_true')
    args=parser.parse_args()
    if args.public and not (args.root and args.previous and args.count>0):
        parser.error('--public requires --previous --root and positive --count')
    stats=Counter()
    failures=[]
    with ExitStack() as stack, args.out.open('x',encoding='utf-8',newline='\n') as out:
        if args.disclosure:
            rows=disclosure(args,stack)
        elif args.storage:
            rows=persistence(args,stack)
        else:
            agent,page=host(stack,args.dist)
            rows=public(args,stack,agent,page) if args.public else (
                contrast if args.contrast else demo if args.demo else controls)(stack,agent,page)
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            if not row.get('passed',True):failures.append(row.get('case',row.get('seed')))
            stats[row.get('task',row.get('arm','control')),row['status']]+=1
        if not args.storage and not args.disclosure:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
    print(stats,'unexpected',failures)
    assert not failures


if __name__=='__main__':
    main()
