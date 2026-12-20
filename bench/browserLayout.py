"""Browser transfer across layouts. Pass a constant host vocabulary, no
layout identifiers or DOM choices. Derive the oracle outside the agent.
Use a new document per arm because a valid submission ends the episode.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
from itertools import permutations
import json
from pathlib import Path
import random
import re
import tempfile
import time

from browserPanels import host, digest, receive, send
from browserReach import open_task
from browserForm import WATCH, SEARCH
from pointReviewBrowser import start

RULES=dict(aliases={'Genre':['Movie Genre'],'Director':['Director Name'],'Year':['Released Date']},
           buttons=['Search','Go!'],untitled=True)
EXTENDED=dict(SEARCH,rows=RULES)
VARIANTS={'old':SEARCH,'strict':SEARCH,'rows':dict(SEARCH,rows=dict(RULES,aliases={},buttons=[])),
          'no-names':dict(SEARCH,rows=dict(RULES,aliases={})),
          'no-verbs':dict(SEARCH,rows=dict(RULES,buttons=[])),'extended':EXTENDED}


def ask(agent,page,goal,template=None,**opts):
    cmd=dict(page=page.url,goal=goal,forms=True,text=True,choices=True,sequence=True,native=True,grant=True,
             template=json.dumps(template,ensure_ascii=False) if template else '',layoutTest=True)
    cmd.update(opts)
    started=time.monotonic()
    send(agent,cmd)
    reply=receive(agent)
    assert reply['method']=='result' and not reply.get('resumable')
    return dict(instruction=digest(goal.encode()),elapsed_ms=round(1000*(time.monotonic()-started)),
                **{k:reply[k] for k in ('status','phase','steps','receipt','indices','required_steps',
                                        'layout','preview','button','custom','diagnostic','viewport_scan') if k in reply})


def observe(page):
    return page.evaluate('[log,prefixes,finals,captured()]')


def public(args,stack,agent,page):
    old=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(old)['ready']
    arms=['old','strict','extended'] if not args.ablate else ['rows','no-names','no-verbs','extended']
    for seed in range(args.start,args.start+args.count):
        first=None
        # Rotate order to avoid always giving one condition the warm cache.
        shift=seed%len(arms)
        for arm in arms[shift:]+arms[:shift]:
            goal,frame=open_task(args.root,page,'multi-layouts',seed)
            page.evaluate(WATCH)
            assert page.evaluate('captured()')==['','','']
            row=ask(old if arm=='old' else agent,page,goal,VARIANTS[arm])
            layout,=[i+1 for i,selector in enumerate(['p>span','.row>div','th','.field>.label','.ui-label'])
                     if page.locator('#area '+selector).count()==3]
            values=re.fullmatch(r'Search for (.+) movies directed by (.+) from year (\d+)\.',goal).groups()
            mapping=dict(zip(['Genre','Director','Year'],values))
            order=page.locator('#area input').evaluate_all("""xs=>xs.map(e=>
               (e.closest('tr')||e.closest('.field')||e.parentNode).textContent.trim()
                 .replace(/:$/,'').replace('Director Name','Director')
                 .replace('Movie Genre','Genre').replace('Released Date','Year'))""")
            assert len(order)==3 and set(order)==set(mapping)
            plan=[order.index(k) for k in mapping]
            if first is None:first=(goal,layout,plan,frame)
            assert first[:3]==(goal,layout,plan)
            events,prefixes,finals,actual=observe(page)
            done,reward=page.evaluate('[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            state=['','','']
            history=[]
            for i,v in zip(plan,values):
                state[i]=v
                history.append(state[:])
            full=bool(done and reward==1)
            inputs=[e[1] for e in events if e[0]=='input']
            exact=bool(actual==state and prefixes==history and inputs==plan and finals==[state])
            form=row.get('receipt',{}).get('form',{})
            binding=form.get('row_binding',{})
            evidence=bool(form.get('verified_at_button') and form.get('search_template') and
                          row.get('receipt',{}).get('mouse',{}).get('trusted_click'))
            if layout!=3:
                evidence=evidence and binding==dict(side={1:'left',2:'above',4:'above',5:'below'}[layout],
                    aliases={1:0,2:1,4:3,5:0}[layout],titled=False,
                    button={1:'Submit',2:'Search',4:'Go!',5:'Search'}[layout])
            complete=(row['status']=='SUCCESS' and full and exact and evidence and events[-1]==['click',-1,True])
            abstained=(row['status']=='FAILED' and not events and not done and actual==['','',''])
            yield dict(row,seed=seed,case=f'{seed}-{arm}',arm=arm,layout_id=layout,frame=frame,same_frame=first[3]==frame,
                       permutation=plan,events=events,full=full,done=done,reward=reward,complete=complete,exact=exact,
                       abstained=abstained,submitted=len(finals),false_success=row['status']=='SUCCESS' and not complete)
    old.stdin.close()
    assert old.wait(timeout=10)==0


STYLE="""<!doctype html><meta charset=utf-8>
<style>
body{font:17px/1.4 Arial;margin:24px}
section{width:460px}
.line{display:flex;gap:12px;align-items:center;padding:5px;margin:9px;border:1px solid #999}
.line span,.line label{width:155px}
input,button,.submit{font:inherit;width:180px;padding:6px}
.above,.below{flex-direction:column;align-items:flex-start;gap:6px}
.submit{cursor:pointer;background:#ddd}
</style>"""
DIRECT='By row, fill "Topic" with "ReefStudy" and fill "Writer" with "LakeTown" and fill "Year" with "1999"'
LIBRARY=dict(title='Catalog',button='Find',pattern='Find {Topic} books by {Writer} from {Year}.',
             rows=dict(aliases={'Writer':['Author'],'Topic':['Field'],'Year':['Published']},
                       buttons=['Search','Go!'],untitled=True))
GOAL='Find ReefStudy books by LakeTown from 1999.'
MARKERS=['ReefStudy','LakeTown']


def fixture(keys,side='left',linked=False,titled=True,button='Search',custom=False,suffix='',depth=0,wrap=False):
    fields=[]
    for i,key in enumerate(keys):
        caption=(f'<label for="i{i}">{key}{suffix}</label>' if linked else f'<span>{key}{suffix}</span>')
        edit=f'<input id=i{i}>'
        for j in range(depth):
            edit='<div>'+edit+'</div>'
        items=edit+caption if side in ('right','below') else caption+edit
        fields.append(f'<div class="line {side}">{items}</div>')
    rows=''.join(fields)
    if wrap:rows='<div>'+rows+'</div>'
    title='<h2>Catalog</h2>' if titled else ''
    tag='div' if custom else 'button'
    btn=f'<{tag} id=go class=submit>{button}</{tag}>'
    return STYLE+f'<section>{title}{rows}{btn}</section><p role=status>Idle</p>'+"""
        <script>go.onclick=()=>document.querySelector('p').textContent='Found';</script>"""


def controls(args,stack,agent,page):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=root/'controls.html'
    page.set_viewport_size(dict(width=850,height=720))
    positive=['native','custom','dom','linked','preset','done','direct','draft','draft-linked','direct-done','status','form','draft-form','direct-form','draft-no-button']
    preview=['preview','preview-draft']
    partial={'rename':1,'restore':1,'move':1,'toggle':1,'reparent':1,'other':1,'new-btn':1,'new-handler':1,
             'new-label':1,'later-cover':1,'before':0,'title-change':2,'cancel':1,'late':3,'down':3,'draft-peer':1}
    negative=['lost-title','bad-title','unknown','ambiguous','extra','bad-suffix','wrong-label','duplicate-label',
              'aria','hidden','rtl','fake','table','mask','mask-pass','header-mask','button-mask','prefilled-wrong',
              'secret','password','order','cross','input-overlap','no-event','extra-event','wrong-button',
              'unsafe-button','extra-button','extra-custom','nested','tail-text','foreign','bad-template','off',
              'no-period','blank','steps','policy','dry','alias-missing','alias-conflict','verb-missing','silent-submit',
              'draft-title','draft-alias','draft-excess','direct-custom','direct-alt','status-present',
              'custom-hidden','fake-label','gutter','null-name','no-authority','form-default','form-action','form-target','form-outside','form-other','form-custom']
    cases=positive+preview+negative+list(partial)+['status-missing']
    assert len(set(cases))==len(cases)
    for case in cases:
        direct=case.startswith(('draft','direct')) or case=='preview-draft'
        draft=case.startswith('draft') or case=='preview-draft'
        verb='Search'
        goal=GOAL
        spec=json.loads(json.dumps(LIBRARY))
        if direct:
            goal=DIRECT+(', then review' if draft else ' and press "Search"')
            spec=None
        if case.startswith('status'):goal=GOAL+' Then verify status "Found".'
        keys=['Year','Topic','Writer'] if direct else ['Published','Field','Author']
        if case=='draft-alias':keys[0]='Published'
        titled=not direct or case=='draft-title'
        if case=='lost-title':titled=spec['rows']['untitled']=False
        if case=='alias-missing':spec['rows']['aliases'].pop('Topic')
        if case=='alias-conflict':spec['rows']['aliases']['Topic']=['Field','Author']
        if case=='verb-missing':spec['rows']['buttons']=[]
        if case=='bad-template':spec['rows']['script']='outside'
        if case=='blank':spec=None
        if case=='no-period':goal=GOAL[:-1]+', then verify status "Found".'
        if case=='silent-submit':goal=goal[:-1]+' but do not submit.'
        if case=='direct-alt':verb='Submit'
        if case=='wrong-button':verb='Submit'
        if case=='unsafe-button':verb='Delete'
        custom=case in ('custom','no-event','extra-event','direct-custom','custom-hidden','new-handler','form-custom')
        linked=case in ('linked','draft-linked','wrong-label','duplicate-label')
        html=fixture(keys,linked=linked,titled=titled,button=verb,custom=custom)
        if 'form' in case:
            html=html.replace('<section>','<form>').replace('</section>','</form>')
            if case!='form-default':html=html.replace('<button id','<button type=button id')
        if case=='form-action':html=html.replace('<form>','<form action="/elsewhere">')
        if case=='form-target':html=html.replace('<form>','<form target="_blank">')
        if case=='form-outside':html=html.replace('<form>','<form id=f>').replace('</form>','</form><input form=f>')
        if case=='form-other':html=html.replace('<input id=i2>','<input form=other id=i2>')
        path.write_text(html,encoding='utf8')
        page.goto(path.as_uri())
        page.evaluate("""k=>{
          const list=[...document.querySelectorAll('.line')], [year,topic,writer]=list.map(n=>n.firstElementChild);
          const head=document.querySelector('h2'),area=document.querySelector('section');
          const cover=(node,pass=true)=>{
            const r=node.getBoundingClientRect();
            document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;z-index:1;background:white;left:'+r.x+'px;top:'+r.y+'px;width:'+r.width+'px;height:'+r.height+'px;pointer-events:'+(pass?'none':'auto')+'"></div>');
          };
          if(k==='preset'||k==='done'||k==='direct-done')i2.value='LakeTown';
          if(k==='done'||k==='direct-done'){i0.value='1999';i1.value='ReefStudy'}
          if(k==='draft-no-button')go.remove();
          if(k==='bad-title')head.textContent='Payment';
          if(k==='unknown')topic.textContent='Director';
          if(k==='ambiguous')topic.textContent='Year';
          if(k==='extra')topic.before(topic.cloneNode(true));
          if(k==='bad-suffix')topic.textContent+='!';
          if(k==='wrong-label')writer.htmlFor='i0';
          if(k==='duplicate-label')writer.before(writer.cloneNode(true));
          if(k==='aria')writer.setAttribute('aria-label','Writer');
          if(k==='hidden')year.style.visibility='hidden';
          if(k==='rtl')area.dir='rtl';
          if(k==='fake')topic.setAttribute('role','button');
          if(k==='table')document.body.insertAdjacentHTML('beforeend','<table></table>');
          if(k==='mask'||k==='mask-pass')cover(year,k==='mask-pass');
          if(k==='header-mask')cover(head);
          if(k==='button-mask')cover(go);
          if(k==='prefilled-wrong')i0.value='1998';
          if(k==='secret')i2.name='password';
          if(k==='password')i2.type='password';
          if(k==='order')i0.style.order=-1;
          if(k==='cross')writer.style.transform='translateY(-56px)';
          if(k==='input-overlap')i0.style.marginLeft='-90px';
          if(k==='no-event')go.onclick=null;
          if(k==='extra-event')go.addEventListener('click',()=>{});
          if(k==='extra-button')go.after(document.createElement('button'));
          if(k==='extra-custom')go.after(go.cloneNode(true));
          if(k==='nested')go.innerHTML='<span>Search</span>';
          if(k==='tail-text')go.before('Continue to payment');
          if(k==='foreign')i1.setAttribute('form','other');
          if(k==='draft-excess')go.after(document.createElement('input'));
          if(k==='status-present')document.querySelector('p').textContent='Found';
          if(k==='custom-hidden')go.style.opacity=0;
          if(k==='fake-label')document.head.insertAdjacentHTML('beforeend','<style>.line span::before{content:"Fake"}</style>');
          if(k==='gutter')list[1].style.gap='270px';
          if(k==='null-name')i1.setAttribute('aria-label','');
          if(k==='no-authority')area.setAttribute('role','alertdialog');
          if(k==='rename')i1.onchange=()=>year.textContent='Year';
          if(k==='restore')i1.oninput=()=>{year.textContent='Other';year.textContent='Published'};
          if(k==='move')i1.oninput=()=>area.insertBefore(list[2],list[1]);
          if(k==='toggle')i1.onchange=()=>{writer.hidden=true;writer.hidden=false};
          if(k==='reparent')i1.oninput=()=>writer.replaceWith(writer.cloneNode(true));
          if(k==='other'||k==='draft-peer')i1.oninput=()=>i2.value='Different';
          if(k==='new-btn')i1.oninput=()=>go.textContent='Find';
          if(k==='new-handler')i1.oninput=()=>go.onclick=()=>{};
          if(k==='new-label')i1.oninput=()=>i0.setAttribute('aria-label','Other');
          if(k==='later-cover')i1.oninput=()=>cover(year);
          if(k==='before')i1.onbeforeinput=()=>topic.textContent='Other';
          if(k==='title-change')i2.onchange=()=>head.textContent='Other';
          if(k==='cancel')i2.onbeforeinput=e=>e.preventDefault();
          if(k==='late')i0.oninput=()=>setTimeout(()=>writer.textContent='Other',20);
          if(k==='down')go.onpointerdown=()=>writer.textContent='Other';
          if(k==='status-missing')go.onclick=()=>{};
        }""",case)
        page.evaluate(WATCH)
        trace=root/(case+'.jsonl')
        row=ask(agent,page,goal,spec,mode='preview' if case in preview else 'execute',forms=case!='off',
                native=case!='dom',dry=case=='dry',grant=case!='policy',steps=3 if case=='steps' else 5,
                trace=str(trace),literals=MARKERS)
        if trace.exists():
            text=trace.read_text(encoding='utf8')
            assert not any(x in text for x in MARKERS)
        events,history,finals,actual=observe(page)
        edits=[e[1] for e in events if e[0]=='input']
        desired=['1999','ReefStudy','LakeTown']
        if case in positive:
            order=[] if case in ('done','direct-done') else [1,0] if case=='preset' else [1,2,0]
            f=row.get('receipt',{}).get('form',{})
            passed=(row['status']=='SUCCESS' and actual==desired and edits==order and
                    finals==([] if draft else [desired]) and f.get('reviewed')==draft and
                    f.get('row_binding',{}).get('aliases')==(0 if direct else 3))
        elif case in preview:
            passed=(row['status']=='SUCCESS' and row.get('preview') and not events and
                    row.get('button')==(None if draft else 'Search') and row.get('indices')==[0,1,2] and
                    row.get('layout',{}).get('aliases')==(0 if direct else 3))
        elif case in partial:
            passed=row['status']!='SUCCESS' and not finals and edits==[1,2,0][:partial[case]]
        elif case=='status-missing':
            passed=row['status']!='SUCCESS' and finals==[desired] and edits==[1,2,0]
        else:
            passed=row['status']!='SUCCESS' and not events
        yield dict(row,case=case,events=events,edits=edits,submitted=len(finals),trace=trace.exists(),passed=passed)


def contrast(args,stack,agent,page):
    """Factorial transfer check. Keep user intent fixed as captions, ordering,
    nesting depth, label side and linking vary independently of the agent."""
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=root/'rows.html'
    page.set_viewport_size(dict(width=930,height=850))
    orders=list(permutations(range(3)))
    rng=random.Random(61108)
    for n in range(6):
        for j,side in enumerate(('left','above','right','below')):
            for variant in ('linked','adjacent','direct','draft'):
                direct=variant in ('direct','draft')
                review=variant=='draft'
                zh=(n+j)%2
                keys=['地区','类别','年份'] if zh else ['Topic','Writer','Year']
                alias=['区域','书目','出版年'] if zh else ['Field','Author','Published']
                values=(['西湖','游记',str(1945+n)] if zh else ['ReefStudy','LakeTown',str(1945+n)])
                mapping=dict(zip(keys,values))
                pattern='查找{地区}的{类别}，年份{年份}。' if zh else LIBRARY['pattern']
                template=dict(title='Catalog',pattern=pattern,button='Find',rows=dict(
                    aliases={k:[a] for k,a in zip(keys,alias)},buttons=['搜索','Search'],untitled=True))
                button='搜索' if zh else 'Search'
                goal=pattern.format(**mapping)
                if direct:
                    template=None
                    if zh:
                        goal='按行填写，'+'，'.join(f'在「{k}」中输入「{v}」' for k,v in mapping.items())
                        goal+=('，然后核对' if review else '，然后点击「搜索」按钮')
                    else:
                        goal='By row, '+' and '.join(f'fill "{k}" with "{v}"' for k,v in mapping.items())
                        goal+=(', then review' if review else ' and press "Search"')
                names=keys if direct else alias
                ix=orders[n]
                labels=[names[i] for i in ix]
                suffix=rng.choice(['',':','：'])
                linked=variant=='linked' or direct and bool(j%2)
                custom=not direct and bool(n%2)
                html=fixture(labels,side,linked,not direct and bool((n+j)%2),button,custom,
                             suffix=suffix,depth=rng.randrange(3),wrap=bool(rng.randrange(2)))
                path.write_text(html,encoding='utf8')
                page.goto(path.as_uri())
                page.evaluate(WATCH)
                frame=digest(page.screenshot())
                row=ask(agent,page,goal,template,literals=values[:2])
                events,prefixes,finals,actual=observe(page)
                edits=[e[1] for e in events if e[0]=='input']
                history=[]
                expected=['','','']
                for i,v in enumerate(values):
                    expected[ix.index(i)]=v
                    history.append(expected[:])
                f=row.get('receipt',{}).get('form',{})
                proof=f.get('row_binding',{})
                passed=(row['status']=='SUCCESS' and prefixes==history and edits==[ix.index(i) for i in range(3)] and
                        actual==expected and finals==([] if review else [expected]) and f.get('reviewed')==review and
                        f.get('custom_button')==custom and f.get('search_template')!=direct and proof.get('side')==side and
                        proof.get('aliases')==(0 if direct else 3) and proof.get('button')==(None if review else button))
                yield dict(row,case=f'{n}-{side}-{variant}',arm=variant,side=side,lang='zh' if zh else 'en',
                           frame=frame,order=ix,edits=edits,submitted=len(finals),linked=linked,passed=passed)

def storage(args,stack):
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
                    doc['draft']=dict(doc['draft'],writer='LakeTown')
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
                doc['draft']=dict(doc['draft'],year='Elsewhere')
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
    pages={arm:fixture(['Year','Topic','Writer'] if arm=='review' else ['Published','Field','Author'],
                       side='below' if arm=='review' else 'above',linked=arm=='review',titled=arm=='save',
                       button='Search',custom=arm=='save',depth=1,wrap=True) for arm in ('review','save')}
    behavior="""<script>
      const sendTo=url=>fetch(url,{method:'POST',body:JSON.stringify({topic:i1.value,writer:i2.value,year:i0.value})});
      i0.oninput=i1.oninput=i2.oninput=()=>sendTo('/open');
      go.onclick=async e=>{
        if(!e.isTrusted)return;
        const result=await sendTo('/save');
        document.querySelector('p').textContent=await result.text();
      }
    </script>"""
    page.route(app.page,lambda r:r.fulfill(body=pages[arm]+behavior,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    agent=start(stack,'browserGoal.mjs',args.dist,port,target,app.database)
    assert receive(agent)['ready']
    for draft in (True,False):
        arm='review' if draft else 'save'
        goal=DIRECT+', then review' if draft else GOAL+' Then verify status "Saved".'
        cases=['normal','prefilled','done','late','jump','peer','file-only','missing','last-drift',
               'skipped','terminal','version']+([] if draft else ['no-final','ui-missing'])
        for case in cases:
            app.reset(case,55817,arm)
            app.incoming=[]
            app.snapshots=[]
            names=['topic','writer','year']
            baseline=dict(topic='ReefStudy' if case in ('prefilled','done','skipped') else '',
                          writer='LakeTown' if case=='done' else '',
                          year='1999' if case in ('done','prefilled') else '')
            desired=dict(topic='ReefStudy',writer='LakeTown',year='1999')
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
            page.evaluate('b=>{i1.value=b.topic;i2.value=b.writer;i0.value=b.year}',baseline)
            page.evaluate(WATCH)
            row=ask(agent,page,goal,None if draft else LIBRARY,plan=encode(plan),binding=str(app.binding),literals=MARKERS,privateMarker=app.marker)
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
    url=Path('docs/browser-layout-demo.html').resolve().as_uri()
    for w,side in [(1200,'left'),(1000,'above'),(820,'right'),(560,'below')]:
        page.set_viewport_size(dict(width=w,height=960))
        for target in ['draft','saveGoal']:
            for mode in ['normal','conflict','drift']:
                page.goto(url+'?mode='+mode)
                goal=page.locator('#'+target).inner_text()
                page.evaluate(WATCH)
                order=page.locator('input').evaluate_all('nodes=>nodes.map(n=>n.id)')
                edits=[order.index(k) for k in ['area','kind','year']]
                history=[]
                expected=['','','']
                for i,v in zip(edits,['西湖','游记','1954']):
                    expected[i]=v
                    history.append(expected[:])
                row=ask(agent,page,goal,literals=['西湖','游记'])
                events,prefixes,finals,actual=observe(page)
                clicks=int(mode=='normal' and target=='saveGoal')
                count={'normal':3,'drift':1,'conflict':0}[mode]
                changed=[e[1] for e in events if e[0]=='input']
                ok=(prefixes==history[:count] and changed==edits[:count] and
                    actual==(history[count-1] if count else ['','','']) and finals==[expected]*clicks and
                    (row['status']=='SUCCESS')==(mode=='normal') and (mode!='conflict' or not events) and
                    page.locator('#result').inner_text()==('已找到' if clicks else '等待查询') and
                    (mode!='normal' or row.get('receipt',{}).get('form',{}).get('row_binding',{}).get('side')==side))
                yield dict(row,case=f'{w}-{target}-{mode}',side=side,order=order,edits=changed,submitted=len(finals),passed=ok)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--start',type=int,default=61593)
    parser.add_argument('--count',type=int,default=100)
    parser.add_argument('--ablate',action='store_true')
    group=parser.add_mutually_exclusive_group(required=True)
    for mode in ('public','controls','contrast','demo','storage'):
        group.add_argument('--'+mode,action='store_true')
    args=parser.parse_args()
    if not __debug__ or args.public and (not args.previous or not args.root or args.count<1):
        parser.error('Assertions, --previous and --root required for paired public runs')
    stats=Counter()
    anomalies=[]
    with ExitStack() as stack,args.out.open('x',encoding='utf8',newline='\n') as out:
        if args.storage:
            rows=storage(args,stack)
        else:
            agent,page=host(stack,args.dist)
            fn=public if args.public else controls if args.controls else contrast if args.contrast else demo
            rows=fn(args,stack,agent,page)
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            stats[row.get('arm','control'),row['status']]+=1
            if row.get('false_success') or row.get('passed') is False:anomalies.append(row['case'])
        if not args.storage:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
    print(stats,'anomalies',anomalies)
    assert not anomalies


if __name__=='__main__':
    main()
