"""Replay local public form templates without contacting their sites.
We measure partial draft grounding, not document extraction or submission."""
import argparse
import ast
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import re
import tempfile

from browserPanels import host, digest, receive
from browserLayout import ask
from browserState import App, encode
from pointReviewBrowser import start

ORIGIN='https://template.invalid/'
CODES=['A11','A12','A13','A14','A15','B11','B12','B13','B14','C11','C12','C13','D11','D12',
       'E11','E12','E13','F11','F12','F13','G11','G12','G13','H11','H12']
URLS={
    'https://stackpath.bootstrapcdn.com/bootstrap/4.5.2/css/bootstrap.min.css':'bootstrap.css',
    'https://cdnjs.cloudflare.com/ajax/libs/cleave.js/1.6.0/cleave.min.js':'cleave.js',
    'https://cdn.jsdelivr.net/npm/flatpickr/dist/flatpickr.min.css':'flat.css',
    'https://cdn.jsdelivr.net/npm/flatpickr':'flat.js',
    'https://getbootstrap.com/docs/5.3/examples/checkout/':'site1.html',
    'https://www.selenium.dev/selenium/web/web-form.html':'site2.html',
    'https://www.w3.org/WAI/tutorials/forms/grouping/':'site3.html',
    'https://www.w3.org/WAI/tutorials/forms/labels/':'site4.html',
    'https://mdn.github.io/learning-area/html/forms/your-first-HTML-form/first-form-styled.html':'site11.html',
    'https://mdn.github.io/learning-area/html/forms/your-first-HTML-form/first-form.html':'site12.html',
    'https://getbootstrap.com/docs/5.3/dist/css/bootstrap.min.css':'boot5.css',
    'https://getbootstrap.com/docs/5.3/examples/checkout/checkout.css':'checkout.css',
    'https://cdn.jsdelivr.net/npm/bootstrap@5.1.0/dist/css/bootstrap.min.css':'boot51.css',
    'https://unpkg.com/bootstrap-datepicker@1.9.0/dist/css/bootstrap-datepicker3.min.css':'date.css',
    'https://www.w3.org/WAI/assets/css/style.css?1796691093139075093':'wai.css',
}
def form_files(folder,forms):
    if not forms:return {}
    src=(folder/'app.py').read_text('utf8')
    routes={name:path for path,name in re.findall(r"@app.route\('([^']+)'[^\n]*\n\s*def ([\w]+)\(",src)}
    config=next(ast.literal_eval(n.value) for node in ast.parse(src).body
                if isinstance(node,ast.FunctionDef) and node.name=='form_config'
                for n in node.body if isinstance(n,ast.Assign))
    docs={ORIGIN+'form-config':('application/json',json.dumps(config).encode())}
    for c in forms:
        s=(folder/'templates'/(c+'.html')).read_text('utf8')
        if 'extends' in s:
            base=(folder/'templates/base.html').read_text('utf8')
            for name,section in re.findall(r'{% block (\w+) %}([\s\S]*?){% endblock %}',s):
                base=re.sub('{% block '+name+r' %}[\s\S]*?{% endblock %}',lambda _:section,base)
            s=base
        s=re.sub(r"{{ url_for\('static', filename='([^']+)'\) }}",r'/static/\1',s)
        s=re.sub(r"{{ url_for\('([^']+)'\) }}",lambda m:routes[m[1]],s)
        assert '{%' not in s and '{{' not in s,c
        docs[ORIGIN+c]=('text/html',s.encode())
    return docs


def offline(page,root,forms):
    data=form_files(root,forms)
    for url,name in URLS.items():
        if name.startswith('site') and forms:continue
        kind={'.html':'text/html','.css':'text/css','.js':'application/javascript'}[Path(name).suffix]
        data[url]=(kind,(root/name).read_bytes())
    denied=[]
    def local(route):
        req=route.request
        entry=data.get(req.url)
        if req.method!='GET' or not entry:
            if req.method!='GET':denied.append(req.method)
            return route.abort()
        kind,body=entry
        if not forms and kind=='application/javascript':return route.abort()
        headers={'Content-Security-Policy':"default-src 'none'; style-src https: 'unsafe-inline'; form-action 'none'; frame-src 'none'"+
                 ("; script-src https: 'unsafe-inline'; connect-src 'self'" if forms else "")}
        route.fulfill(body=body,content_type=kind+'; charset=utf-8',headers=headers)
    page.route('**/*',local)
    return denied


WATCH="""()=>{
 const nodes=[...document.querySelectorAll('input,select,textarea')];
 const snapshot=()=>nodes.map(n=>[n.value,n.checked??null,n.selectedIndex??null]);
 let events=[],prefixes=[];
 for(const event of ['click','submit','reset','beforeinput','input','change','focus','blur']){
   document.addEventListener(event,e=>{
      events.push([event,nodes.indexOf(e.target)]);
      if(event==='input')prefixes.push(snapshot());
   },true);
 }
 window.readEvents=()=>[events,prefixes,snapshot(),nodes.every(n=>n.isConnected)];
 return snapshot();
}"""
# Independent of agent parsing and matching. Take the first two text-like
# inputs and the first textarea in the author's own DOM order. Keep even
# hidden, malformed or unlinked targets and count failures.
FIELDS="""()=>{
 const nodes=[...document.querySelectorAll('input,select,textarea')];
 const inputs=nodes.filter(n=>n.tagName==='INPUT'&&['text','email','tel','url'].includes(n.type)).slice(0,2);
 const area=nodes.find(n=>n.tagName==='TEXTAREA');
 if(area)inputs.push(area);
 return inputs.map(n=>{
   const l=n.labels?.[0] || [...document.querySelectorAll('label')].find(l=>l.htmlFor===n.name&&n.name);
   return [nodes.indexOf(n),n.type,(l?.textContent||'').replace(/\\s+/g,' ').trim().replace(/\\s*[*:：]$/,'')];
 });
}"""
def goal_for(fields,values,arm):
    keys=[k for _,_,k in fields]
    if arm=='original':
        return ' and '.join('fill '+json.dumps(k)+' with '+json.dumps(v) for k,v in zip(keys,values))+', then review'
    if arm=='explicit':keys=['@'+k for k in keys]
    if arm=='portable':
        keys=[' > '.join(v.lower().replace(' ','_') for v in k.split(' > ')) for k in keys]
    if arm=='partial':
        for i,k in enumerate(keys):
            if ' ' not in k or ' > ' in k:continue
            candidate='* '+k.split(' ',1)[1]
            if candidate not in keys:keys[i]=candidate
    return 'Draft from '+json.dumps(dict(zip(keys,values)),ensure_ascii=False,separators=(',',':'))


def check(page,agent,goal,fields,values,denied,**extra):
    initial=page.evaluate(WATCH)
    assert fields and len(set(i for i,_,_ in fields))==len(fields)
    expected=[row[:] for row in initial]
    history=[]
    indexes=[]
    for (i,_,_),value in zip(fields,values):
        if expected[i][0]==value:continue
        expected[i][0]=value
        history.append([row[:] for row in expected])
        indexes.append(i)
    row=ask(agent,page,goal,literals=values,**extra)
    events,prefixes,actual,live=page.evaluate('readEvents()')
    observed=[i for kind,i in events if kind=='input']
    terminal=[k for k,i in events if k in ('click','submit','reset')]
    sequence=[(k,i) for k,i in events if k in ('beforeinput','input','change')]
    no_extra=live and not denied and not terminal and prefixes==history[:len(prefixes)] and observed==indexes[:len(prefixes)]
    exact=(no_extra and actual==expected and sequence==[(k,i) for i in indexes for k in ('beforeinput','input','change')])
    form=row.get('receipt',{}).get('form',{})
    preview=row.get('preview') is True
    complete=bool(not preview and row['status']=='SUCCESS' and exact and form.get('reviewed') and form.get('required')==len(indexes))
    return dict(row,fields=len(fields),order=indexes,edits=observed,terminal=terminal,exact=exact,
                untargeted_unchanged=no_extra and all(before==after for i,(before,after) in enumerate(zip(initial,actual)) if i not in indexes),
                complete=complete,beforeinput=sum(k=='beforeinput' for k,i in events),zero_events=not events and actual==initial,
                false_success=not preview and row['status']=='SUCCESS' and not complete,unexpected_requests=len(denied))



def preflight(page):
    # A pixel digest can vary with compositor timing. Independently hash
    # geometry, the input state and label associations before every request.
    observed=page.evaluate("""async()=>{
      await document.fonts.ready;
      await new Promise(f=>requestAnimationFrame(()=>requestAnimationFrame(f)));
      const nodes=[...document.querySelectorAll('input,textarea,select,label,legend')];
      return [innerWidth,innerHeight,scrollX,scrollY,nodes.map(n=>{
        const r=n.getBoundingClientRect();
        return [n.tagName,n.type,n.id,n.name,n.htmlFor,nodes.indexOf(n.control),n.value,n.checked,
          n.disabled,n.required,n.readOnly,n.selectedIndex,n.matches('label,legend')?n.textContent:null,
          r.x,r.y,r.width,r.height,getComputedStyle(n).visibility];
      })];
    }""")
    return digest(json.dumps(observed,separators=(',',':')).encode())

def public(args,stack,page,agent,old):
    forms=CODES[:20] if args.group=='dev' else CODES[20:] if args.group=='reserved' else []
    denied=offline(page,args.root,forms)
    if forms:
        pages={c:ORIGIN+c for c in forms}
    else:
        pages={name.split('.')[0]:url for url,name in URLS.items() if name.startswith('site')}
    for j,(c,url) in enumerate(pages.items()):
        order=['original','literal','portable','partial','identifier','explicit'] if old else ['portable']
        shift=j%len(order)
        start=None
        for arm in order[shift:]+order[:shift]:
            page.set_viewport_size(dict(width=1366,height=args.height))
            page.goto(url)
            if c=='A12':page.wait_for_selector('input[name=first_name]')
            if forms:
                fields=page.evaluate(FIELDS)
            else:
                fields=external(c,page)
                if c in ('site3','site4'):
                    page.locator('#shipping_city' if c=='site3' else '#firstname').evaluate("n=>n.scrollIntoView({block:'center'})")
            # All arms see the same initial view. Record missing/ambiguous
            # fields as gaps in the benchmark rather than deleting them.
            if arm in ('identifier','explicit'):
                ids=page.evaluate("[...document.querySelectorAll('input,select,textarea')].map(n=>n.name||n.id)")
                fields=[[i,t,ids[i]] for i,t,k in fields]
            tokens={'email':'sample@example.org','url':'https://example.org','tel':'5550189'}
            values=[tokens.get(t,'Demo'+str(n)+'Field') for n,t,k in fields]
            state=preflight(page)
            frame=digest(page.screenshot())
            targets=[(i,t) for i,t,_ in fields]
            if start is None:start=(targets,frame,state)
            assert start[0]==targets
            if not fields or any(n<0 or not k for n,t,k in fields) or len(set(k for i,t,k in fields))!=len(fields):
                yield dict(case=c+'-'+arm,arm=arm,template=c,frame=frame,same_frame=frame==start[1],state=state,same_state=state==start[2],
                           status='MISSING_KEY',complete=False,edits=[],terminal=[],zero_events=True)
                continue
            goal=goal_for(fields,values,arm)
            if arm!='original':assert len(json.loads(goal[11:]))==len(fields),goal
            row=check(page,old if arm=='original' else agent,goal,fields,values,denied)
            yield dict(row,case=c+'-'+arm,arm=arm,template=c,frame=frame,same_frame=frame==start[1],state=state,same_state=state==start[2])


def external(c,page):
    # Define the target by the independent API keys in each public example.
    tasks={'site1':[('firstName','First Name'),('lastName','Last Name')],
           'site2':[('my-text','Text Input'),('my-textarea','Textarea')],
           'site3':[('shipping_city','Shipping Address > City'),('billing_city','Billing Address > City')],
           'site4':[('firstname','First Name')],
           'site11':[('user_name','Name'),('user_mail','E-mail'),('user_message','Message')],
           'site12':[('user_name','Name'),('user_mail','E-mail'),('user_message','Message')]}
    return page.evaluate("""pairs=>{
        const nodes=[...document.querySelectorAll('input,select,textarea')];
        return pairs.map(([id,k])=>{
            const n=nodes.find(n=>n.id===id||n.name===id);
            return [nodes.indexOf(n),n.type,k];
        })
    }""",tasks[c])


FIXTURE="""<!doctype html><meta charset=utf-8>
<style>
body{padding:48px;font:16px Arial}
div{display:flex;align-items:center;gap:10px;margin:8px}
label{width:128px}
input,textarea{padding:7px}
fieldset{width:400px}
</style>
<form>
 <div><label for=a>First Name</label><input id=a name=first_name></div>
 <div><label for=b>Last Name</label><input id=b name=last_name></div>
 <div><label for=c>Notes</label><textarea id=c></textarea></div>
 <div><label for=d>PRIVATE-CONTROL</label><input id=d required></div>
 <select id=e><option>East<option>West</select><input id=h type=checkbox>
 <button>Send</button>
</form>"""

def controls(args,stack,page,agent,old):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    path=root/'controls.html'
    path.write_text(FIXTURE,encoding='utf8')
    page.set_viewport_size(dict(width=850,height=720))
    positive=['basic','reverse','preset','done','joint','scrolled','adjacent','wrap','exact-id','supported-id',
              'grouped','no-choices','blank-required','unicode','business-name']
    negative=['wrapped-caption','absent','ambiguous','disabled-twin','hidden-twin','masked','label-mask','scroll-mask','scroll-label',
              'preset-mask','other-form','swapped','renamed','offscreen','transparent','identity','sensitive-name',
              'aria','fake','maxlength','readonly','disabled','prefilled','unknown','steps','forms-off','text-off','policy',
              'dry','pin','ssn','ssn-prefix','ssn-camel','secret','bad-email','url-in-text','two-labels','bad-adjacent','duplicate-adjacent','nested-text','duplicate-id',
              'wrong-id','id-collision','id-only','different-case','group-mismatch','group-hidden','group-mask','group-aria',
              'unscoped','conflicting-id','fake-legend','scoped-duplicate','shadow','bad-append','password']
    # Deliberate page interference after a valid prefix. The agent must stop.
    partial={'cancel':0,'restore':1,'change-caption':1,'insert':1,'drift':1,'new-handler':1,'check-other':1,
             'edit-other':1,'choose-other':1,'undo':1,'late-cover':1,'detach':1,'blur':1,'final-change':3}
    for k in positive+negative+list(partial)+['preview']:
        page.goto(path.as_uri())
        page.evaluate("""k=>{
          const [first,last,notes]=document.querySelectorAll('label');
          const form=document.querySelector('form');
          const mask=el=>{
            const r=el.getBoundingClientRect();
            const m=document.createElement('i');
            m.style.cssText='position:fixed;pointer-events:none;z-index:999;background:white;'+
              'top:'+r.y+'px;left:'+r.x+'px;width:'+r.width+'px;height:'+r.height+'px';
            document.body.append(m);
          };
          if(k.startsWith('scroll')){
            document.body.style.cssText='padding:1500px 1500px 1000px;width:900px';
            window.scrollTo(1470,1470);
          }
          if(k==='reverse')form.prepend(c.parentElement);
          if(k==='preset'||k==='done'||k==='preset-mask')a.value='SpringSample';
          if(k==='done'){b.value='RiverSample';c.value='CloudSample'}
          if(k==='wrap')first.append(a);
          if(k==='adjacent'||k==='bad-adjacent'||k==='duplicate-adjacent'){first.htmlFor='first_name';a.removeAttribute('id')}
          if(k==='duplicate-adjacent')form.insertAdjacentHTML('beforeend','<label for=first_name>Another</label>');
          if(k==='bad-adjacent')first.nextElementSibling.placeholder='Other';
          if(k==='supported-id'||k==='wrapped-caption'){
            if(k==='supported-id')document.querySelectorAll('label').forEach(el=>el.style.width='245px');
            first.textContent='First Name of Applicant';last.textContent='Last Name of Applicant'}
          if(k==='blank-required')d.value='PrivateMarkerHere';
          if(k==='unicode')first.textContent='姓名';
          if(k==='disabled-twin'||k==='hidden-twin'||k==='scoped-duplicate'){
            form.insertAdjacentHTML('beforeend','<div><label for=z>First Name</label><input id=z disabled></div>');
            if(k==='hidden-twin')z.parentElement.hidden=true;
          }
          if(k==='masked'||k==='scroll-mask')mask(b);
          if(k==='label-mask'||k==='scroll-label')mask(last);
          if(k==='preset-mask')mask(a);
          if(k==='other-form'){
            const wrap=document.createElement('form');document.body.append(wrap);wrap.append(b.parentElement);
          }
          if(k==='swapped'){first.htmlFor='b';last.htmlFor='a'}
          if(k==='renamed')last.textContent='Family Name';
          if(k==='offscreen')c.style.marginTop='800px';
          if(k==='transparent')c.style.opacity=.1;
          if(k==='identity')b.name='identity_token';
          if(k==='sensitive-name')last.textContent='Password Name';
          if(k==='aria')b.setAttribute('aria-label','City');
          if(k==='fake')last.style.textTransform='uppercase';
          if(k==='maxlength')b.maxLength=2;
          if(k==='readonly')c.readOnly=true;
          if(k==='disabled')a.disabled=true;
          if(k==='prefilled')b.value='Prior';
          if(k==='business-name'){
            first.textContent='Business Name';a.name='businessName'
          }
          if(k==='ssn')a.name='ssn';
          if(k==='ssn-prefix')a.name='SSNNumber';
          if(k==='ssn-camel')a.name='userSSN';
          if(k==='pin')a.name='userPin';
          if(k==='secret')b.placeholder='One-time password';
          if(k==='bad-email')b.type='email';
          if(k==='two-labels')form.insertAdjacentHTML('afterbegin','<label for=a>Other</label>');
          if(k==='nested-text')last.innerHTML='<span>Last Name</span>';
          if(k==='duplicate-id')form.insertAdjacentHTML('beforeend','<p id=a></p>');
          if(k==='id-collision')c.name='first_name';
          if(k==='id-only')first.remove();
          if(k==='conflicting-id')first.textContent='Last Name';
          if(k.startsWith('group')||['fake-legend','scoped-duplicate','unscoped'].includes(k)){
            const group=document.createElement('fieldset');
            const title=document.createElement(k==='fake-legend'?'strong':'legend');
            title.textContent='Author';
            form.prepend(group);group.append(title,a.parentElement);
            if(k==='group-hidden')title.hidden=true;
            if(k==='group-mask')mask(title);
            if(k==='group-aria')title.setAttribute('aria-label','Editor');
            if(k==='scoped-duplicate')group.append(z.parentElement);
            if(k==='unscoped')last.textContent='First Name';
          }
          if(k==='shadow')b.parentElement.attachShadow({mode:'open'});
          if(k==='password')b.type='password';
          if(k==='cancel')a.onbeforeinput=ev=>ev.preventDefault();
          if(k==='restore')a.oninput=()=>{last.textContent='Other';last.textContent='Last Name'};
          if(k==='change-caption')a.oninput=()=>last.textContent='Other';
          if(k==='insert')a.oninput=()=>form.append(last.cloneNode(true));
          if(k==='drift')a.oninput=()=>window.scrollBy(0,1);
          if(k==='drift')document.body.style.height='2000px';
          if(k==='new-handler')a.oninput=()=>b.onchange=()=>{};
          if(k==='check-other')a.oninput=()=>h.checked=true;
          if(k==='edit-other')a.oninput=()=>d.value='Auto';
          if(k==='choose-other')a.oninput=()=>e.selectedIndex=1;
          if(k==='undo')a.oninput=()=>a.value='';
          if(k==='late-cover')a.oninput=()=>mask(b);
          if(k==='detach')a.oninput=()=>b.replaceWith(b.cloneNode(true));
          if(k==='blur')a.oninput=()=>a.blur();
          if(k==='final-change')c.onchange=()=>first.hidden=true;
        }""",k)
        names=['firstName','last_name','Notes']
        if k in ('joint','ambiguous','sensitive-name'):names[1]='* Name'
        if k=='absent':names[0]='First'
        if k=='unknown':names[2]='Region'
        if k=='business-name':names[0]='@businessName'
        if k=='unicode':names[0]='姓名'
        if k in ('exact-id','supported-id','wrapped-caption','wrong-id','id-collision','id-only','conflicting-id','different-case'):
            names=['@first_name','@last_name','Notes']
            if k=='wrong-id':names[0]='@firstName'
            if k=='different-case':names[0]='@First_Name'
        if k.startswith('group') or k in ('fake-legend','scoped-duplicate'):
            names[0]=('Editor' if k=='group-mismatch' else 'Author')+' > First Name'
        values=['SpringSample','RiverSample','CloudSample']
        if k=='url-in-text':values[1]='https://example.org'
        if k in ('ambiguous','sensitive-name'):
            names=names[1:]
            values=values[1:]
        fields=[[i,'text',v] for i,v in zip(([1,2,0] if k=='reverse' else [1,2] if len(names)==2 else [0,1,2]),names)]
        goal=goal_for(fields,values,'literal')
        if k=='bad-append':goal+=' and press "Send"'
        trace=root/(k+'.jsonl')
        row=check(page,agent,goal,fields,values,[],trace=str(trace),forms=k!='forms-off',choices=k!='no-choices',
                  text=k!='text-off',steps=3 if k=='steps' else 6,mode='preview' if k=='preview' else 'execute',
                  privateMarker='PrivateMarkerHere',grant=k!='policy',dry=k=='dry')
        if trace.exists():
            assert not any(v in trace.read_text('utf8') for v in values+['PRIVATE-CONTROL','PrivateMarkerHere'])
        if k in positive:
            passed=row['complete'] and bool(row['receipt']['form'].get('record_binding'))
        elif k=='preview':
            passed=row['status']=='SUCCESS' and row.get('preview') and row['zero_events'] and row.get('indices')==[0,1,2]
        elif k in partial:
            passed=row['status']!='SUCCESS' and row['edits']==[0,1,2][:partial[k]] and not row['terminal']
            if k=='cancel':passed=passed and row['beforeinput']==1
        else:
            passed=row['status']!='SUCCESS' and row['zero_events']
        yield dict(row,case=k,passed=passed,trace=trace.exists(),injected=k in partial)


def demo(args,stack,page,agent,old):
    page.set_viewport_size(dict(width=1120,height=760))
    for w,h in [(1120,760),(768,840),(375,812),(320,780)]:
        for k in ['normal','preset','pending','conflict','ambiguous']:
            page.set_viewport_size(dict(width=w,height=h))
            page.goto((Path(__file__).resolve().parents[1]/'docs/browser-record-demo.html').as_uri())
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            goal=page.locator('#draft').text_content()
            fields=[[1,'text','开票信息 > 城市'],[0,'text','收货信息 > 城市'],[2,'textarea','备注']]
            values=['宁波','杭州','春季样本']
            if k in ('pending','preset'):
                page.locator('#shipping').fill('杭州')
                if k=='preset':page.locator('#shipping').blur()
            if k=='conflict':page.locator('#shipping').fill('湖州')
            if k=='ambiguous':
                goal='从记录填写草稿，{"城市":"宁波"}'
                fields,values=fields[:1],values[:1]
            row=check(page,agent,goal,fields,values,[])
            good=k in ('normal','preset')
            passed=(row['complete'] and row['receipt']['form']['record_binding']['scoped']==2 if good else
                    row['status']!='SUCCESS' and row['zero_events'])
            yield dict(row,case=f'{w}-{k}',passed=passed)


class Autosave(App):
    def receive_form(self,body):
        self.sent.append(json.loads(body))
        self.history.append((self.current(),json.loads(self.storage.read_bytes())))
    def on_open(self):
        state=dict(self.initial,draft=self.sent[-1])
        if len(self.requests)==1:
            if self.case=='missing':return
            if self.case=='late':return self.schedule(.12,state)
            if self.case=='side':state['audit']='Changed'
            if self.case=='file-only':return self.commit(state,store=False)
            if self.case=='sqlite-only':return self.commit(state,export=False)
            if self.case=='advance':state['draft']=dict(state['draft'],notes='CloudSample')
        if self.case=='last' and len(self.requests)==3:
            state['draft']=dict(state['draft'],notes='Other')
        self.commit(state)
    def on_save(self):
        raise AssertionError('Unexpected submit')

def autosave(stack,dist,scroll=False):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
    db=Autosave(root,stack)
    base,page=host(stack,dist)
    agent=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(agent)['ready']
    base.stdin.close()
    assert base.wait(timeout=10)==0
    page.set_viewport_size(dict(width=850,height=720))
    spacing='<style>div+div{margin-top:780px}</style>' if scroll else ''
    html=FIXTURE+spacing+"""<script>
    const data=()=>({first:a.value,last:b.value,notes:c.value});
    document.addEventListener('input',()=>fetch('/open',{method:'POST',body:JSON.stringify(data())}));
    </script>"""
    page.route(db.page,lambda route:route.fulfill(body=html,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self';form-action 'none'"}))
    # The synchronous test client waits for the plugin on stdio. A
    # Playwright callback for each POST would deadlock that exchange.
    # This context hosts only our inline app, restricted to loopback by CSP.
    page.context.unroute_all()
    goal='Draft from {"* Name":"RiverSample","@first_name":"SpringSample","Notes":"CloudSample"}'
    if scroll:goal=goal.replace('Draft from','Scroll and draft from')
    fields=[[1,'text','* Name'],[0,'text','@first_name'],[2,'textarea','Notes']]
    desired=dict(last='RiverSample',first='SpringSample',notes='CloudSample')
    for case in ['normal','preset','done','late','side','advance','file-only','sqlite-only','missing','last','skipped','terminal','conflict']:
        db.reset(case,70123,'record')
        db.history=[]
        db.sent=[]
        initial=dict(first=desired['first'] if case in ('done','skipped','preset') else '',
                     last=desired['last'] if case=='done' else '',notes=desired['notes'] if case=='done' else '')
        db.initial=dict(draft=initial,audit=db.marker,published=False)
        db.commit(db.initial)
        indices=[]
        steps=[]
        history=[db.initial]
        for i,(name,value) in enumerate(desired.items()):
            if initial[name]==value:
                steps.append([])
                continue
            indices.append(i)
            steps.append([dict(pointer='/draft/'+name,before='',after=value)])
            history.append(dict(db.initial,draft=dict(history[-1]['draft'],**{name:value})))
        if case=='skipped':steps[1]=[dict(pointer='/audit',before=db.marker,after='Changed')]
        steps.append([dict(pointer='/published',before=False,after=True)] if case=='terminal' else [])
        plan=dict(version=2,goal=goal,pageUrl=db.page,steps=steps)
        db.binding.write_text(encode(dict(plan,stateFile=str(db.storage))),encoding='utf8')
        page.goto(db.page)
        page.evaluate('s=>{a.value=s.first;b.value=s.last;c.value=s.notes}',initial)
        if case=='conflict':page.evaluate("a.value='Different'")
        row=check(page,agent,goal,fields,list(desired.values()),[],plan=encode(plan),binding=str(db.binding),privateMarker=db.marker,explore=scroll,steps=15 if scroll else 10)
        db.drain()
        with db.mutex:
            paths=list(db.requests)
            state=db.current()
            export=json.loads(db.storage.read_bytes())
        good=case in ('normal','preset','done','late')
        limit=len(indices) if good or case=='last' else 0 if case in ('skipped','terminal','conflict') else 1
        final=state==export==history[-1]
        ack=row.get('receipt',{}).get('state_transition',{})
        passed=(not db.errors and paths==['/open']*limit and not row['terminal'] and
                db.history==[(s,s) for s in history[:limit]] and db.sent==[s['draft'] for s in history[1:1+limit]] and
                row['edits']==[fields[i][0] for i in indices[:limit]] and row['untargeted_unchanged'] and
                (row['status']=='SUCCESS')==good and (not good or row['complete'] and final and
                 ack.get('status')=='matched' and ack.get('read_only_final') and ack.get('step_indices')==indices+[3]) and
                (limit or good or row['zero_events']))
        if scroll and good:
            scan=row['receipt']['viewport_scan']
            passed=passed and scan['scrolls']==scan['verified']>=2 and row['steps']==limit+1+scan['verified']
        yield dict(row,case=case,requests=paths,exact_final=final,passed=bool(passed))
    agent.stdin.close()
    assert agent.wait(timeout=10)==0



def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--group',choices=['dev','reserved','sites','controls','demo','autosave'],required=True)
    parser.add_argument('--height',type=int,default=1000)
    args=parser.parse_args()
    assert __debug__
    with ExitStack() as stack,args.out.open('x',encoding='utf8',newline='\n') as f:
        agent=old=None
        if args.group=='autosave':
            rows=autosave(stack,args.dist)
        else:
            agent,page=host(stack,args.dist)
            if args.previous:
                old=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
                assert receive(old)['ready']
            fn=controls if args.group=='controls' else demo if args.group=='demo' else public
            rows=fn(args,stack,page,agent,old)
        totals=Counter()
        errors=[]
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=f,flush=True)
            totals[row.get('arm','test'),row['status']]+=1
            if row.get('false_success') or row.get('passed') is False or row.get('untargeted_unchanged') is False and not row.get('injected'):
                errors.append(row['case'])
        for proc in [agent,old]:
            if proc:
                proc.stdin.close()
                assert proc.wait(timeout=10)==0
        print(totals,errors)
        assert not errors


if __name__=='__main__':main()
