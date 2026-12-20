"""Paired public episodes, independent browser controls and pinned offline DataTables.

Run with python bench/browserPages.py --help. Only URLs, instructions and
permissions go to the policy. The event monitor evaluates rendered outcomes.
"""
import argparse
import base64
from contextlib import ExitStack
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tempfile
import time

from browserPanels import host, start, receive, send, digest


def run(agent, page, goal, **opts):
    command = dict(page=page.url, goal=goal, sequence=True, explore=True, text=True,
                   grant=True, steps=20, pages=True)
    command.update(opts)
    began = time.monotonic()
    send(agent, command)
    r = receive(agent)
    assert r['method'] == 'result'
    return dict(status=r['status'], phase=r.get('phase'), preview=r.get('preview'),
                proof=r.get('receipt', {}).get('pagination', r.get('pagination')),
                downstream=r.get('receipt', {}).get('downstream_verified', False),
                elapsed_ms=round(1000*(time.monotonic()-began)), steps=r.get('steps', 0),
                instruction=digest(goal.encode()))


def require_verified(row):
    proof = row['proof']
    assert proof['target_observed'] and len(proof['entries']) == row['steps']
    assert proof['entries'][-1]['stage'] == 'open'
    assert all(e['verified'] and e['event'] == 'observed' for e in proof['entries'])


def public(agent, page, root, task, seed):
    file = root/(task+'.html')
    page.goto(file.resolve().as_uri())
    page.evaluate("n => {Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal()}", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    raw = page.evaluate('core.getUtterance()')
    frame = digest(page.screenshot(clip=dict(x=0, y=50, width=160, height=160), animations='disabled'))
    page.evaluate("""() => {
      window.audit = [];
      window.addEventListener('input',()=>audit.push('edit'),true);
      window.addEventListener('click',e=>{
        const t=e.target;
        if(t.closest('#pagination'))audit.push('nav');
        else if(t.closest('#contact'))audit.push([document.querySelector('#contact h2').innerText,t.className]);
        else if(t.closest('#page-content'))audit.push([Number(document.querySelector('#pagination .active').innerText),
            [...document.querySelectorAll('#page-content a')].indexOf(t)]);
        else audit.push(t.innerText==='Search'?'search':'other');
      },true);
    }""")
    row = run(agent, page, raw)
    events, done, reward = page.evaluate('[audit,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
    hits = [v for v in events if type(v) is list]
    passed = bool(done and reward == 1 and row['status'] == 'SUCCESS')
    if task == 'search-engine':
        rank = int(re.search(r'click the (\d+)', raw).group(1))
        target = [(rank-1)//3+1, (rank-1)%3]
    else:
        name, field = re.fullmatch(r'Find (.+) in the contact book and click on their (.+)\.', raw).groups()
        target = [name, field.split()[0]]
    exact = hits == [target] and events[-1] == target
    row.update(task=task, seed=seed, frame=frame, source=digest(file.read_bytes()),
               reward=reward, done=done, events=len(events), nav=events.count('nav'), targets=len(hits),
               wrong=len([v for v in hits if v != target]), passed=passed and exact)
    assert 'other' not in events and (not hits or exact), row
    if passed:
        assert exact and len(events) == row['steps'] and not row['downstream']
        require_verified(row)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist', type=Path, default=Path('dist'))
    parser.add_argument('--previous', type=Path)
    parser.add_argument('--root', type=Path, help='MiniWoB++ html/miniwob directory')
    parser.add_argument('--vendor', type=Path, help='directory of three npm tarballs')
    parser.add_argument('--start', type=int, default=80141)
    parser.add_argument('--count', type=int, default=20)
    parser.add_argument('--group', required=True, choices=['public','tables','controls','demo','state'])
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    with ExitStack() as stack:
        agent, page = host(stack, args.dist)
        file = Path(stack.enter_context(tempfile.TemporaryDirectory()))/'test.html'
        out = stack.enter_context(args.out.open('x', encoding='utf-8', newline='\n'))
        def log(row):
            print(json.dumps(row, ensure_ascii=False), file=out, flush=True)
        arms = [('candidate',agent)]
        if args.group == 'public':
            if args.previous:
                old = start(stack, 'browserGoal.mjs', args.previous, *agent.args[-2:])
                assert receive(old)['ready']
                arms.append(('previous',old))
            for task in ['search-engine','phone-book']:
                for seed in range(args.start,args.start+args.count):
                    pair = []
                    for tag, device in arms[::1 if seed%2 else -1]:
                        row = public(device, page, args.root, task, seed)
                        log(dict(arm=tag,**row))
                        pair.append(row)
                    assert pair[0]['instruction'] == pair[-1]['instruction']
        else:
            page.set_viewport_size(dict(width=1100,height=720))
            if args.group == 'tables':
                tables(agent, page, args.vendor, file, log)
            elif args.group == 'controls':
                controls(agent, page, file, log)
            elif args.group == 'state':
                state(stack, agent, page, args.dist, log)
            else:
                demo(agent, page, log)
        for _, device in arms:
            device.stdin.close()
            assert device.wait(timeout=10) == 0


FIXTURE = """<!doctype html><meta charset="utf-8">
<style>body{font:16px Arial}article{margin:12px 0}button,input{margin:4px;padding:7px 14px}
h2{margin:2px}span{display:inline-block}nav{margin-top:18px}</style>
<main><div><input id=query type=text><button id=press>Search</button></div>
<section id=results></section><nav aria-label=pagination id=pager></nav></main>
<script>
const mode='CASE',dir=mode.startsWith('dir'),zh=mode==='chinese';
const pages=[['Atlas','Spruce'],['Island'],['Grove','Stone','Lake']];
window.events=[];window.hits=[];
if(dir)query.parentElement.remove();
else if(zh)press.textContent='搜索';
if(mode==='missing')pages[0][0]='Rowan';
if(mode==='duplicate')pages[2][2]='Atlas';
if(mode==='overlap')pages[2][0]='Island';
if(mode==='truncated')pages.splice(1);
if(mode==='limit')for(let j=3;j<9;j++)pages.push(['Item '+j]);
if(mode==='occupied')query.value='Existing';
if(mode==='dir-duplicate')pages[1][0]='Atlas';
if(mode==='dir-repeat')pages[0][1]='Atlas';
if(mode==='dangerous')pages[0][0]='Delete';
if(mode==='hidden')query.setAttribute('aria-hidden','true');
addEventListener('input',()=>events.push('edit'),true);
addEventListener('click',e=>events.push(e.target.closest('nav')?'nav':e.target.closest('article')?'hit':'search'),true);
const make=(name,fn)=>{
  const b=document.createElement('button');
  b.textContent=name;
  if(fn)b.addEventListener('click',fn);
  return b;
};
let current=0;
function draw(i){
  const back=i<current;
  current=i;
  results.replaceChildren();pager.replaceChildren();
  results.removeAttribute('aria-busy');
  const list=pages[i];
  for(const [k,name] of list.entries()){
    const row=document.createElement('article');
    if(dir)row.innerHTML='<h2>'+name+'</h2><div><span>Details:</span></div>';
    const chosen=dir?'Inspect':name;
    const action=make(chosen,()=>hits.push([i,k]));
    (dir?row.lastElementChild:row).append(action);
    if(mode==='changed'&&back)row.append('Revision');
    if(mode==='mislabel')action.setAttribute('aria-label','Other');
    if(mode==='external')action.setAttribute('formaction','about:blank');
    if(mode==='multi')action.addEventListener('click',()=>hits.push([-1,-1]));
    results.append(row);
  }
  function go(j){
    if(mode==='loop')return draw(i);
    if(mode==='skip')return draw(2);
    if(mode==='async'){
      results.setAttribute('aria-busy','true');
      setTimeout(()=>draw(j),210);return;
    }
    if(mode==='churn')setTimeout(()=>results.firstElementChild.append('moved'),60);
    draw(j);
  }
  if(i>0)pager.append(make(zh?'上一页':'Previous',()=>go(i-1)));
  for(let j=0;j<pages.length;j++){
    if(mode==='lost'&&i===1&&j===2)break;
    const b=make(String(j+1),()=>go(j));
    if(i===j)b.setAttribute('aria-current','page');
    pager.append(b);
  }
  if(i+1<pages.length&&!(mode==='lost'&&i===1))pager.append(make(zh?'下一页':'Next',()=>go(i+1)));
  if(mode==='occluded')document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;inset:0;background:white;pointer-events:none"></div>');
}
if(dir)draw(0);
else{
  const start=()=>draw(0);
  if(mode!=='unbound')press.addEventListener('click',start);
  if(mode==='swap')query.addEventListener('input',()=>{
    press.removeEventListener('click',start);press.addEventListener('click',()=>draw(0));
  });
  if(mode==='double')query.addEventListener('input',()=>query.dispatchEvent(new Event('change',{bubbles:true})));
}
</script>"""


def controls(agent, page, file, log):
    rank = 'Search for "GreenSeed" and click result 5.'
    named = 'Search for "GreenSeed" and click the result "Atlas".'
    directory = 'Find "Atlas" in the directory and click "Details".'
    cases = [
        ('rank', rank, [2,1]), ('async', rank, [2,1]),
        ('chinese', '搜索「GreenSeed」，点击第5条结果。', [2,1]),
        ('named', named, [0,0]), ('dir',directory,[0,0]),
        ('dir-cn','在目录中查找「Atlas」，点击「Details」。',[0,0]),
        ('rank-early',rank.replace('5','2'),[0,1]),
        ('dir-duplicate',directory,None), ('dir-repeat',directory,None),
        ('dangerous',rank.replace('5','1'),None), ('truncated',rank,None),
        ('sensitive',rank.replace('GreenSeed','password'),None),
        ('out-of-range',rank.replace('5','97'),None), ('budget',rank.replace('5','13'),None),
        ('boundary',rank,None), ('ungranted',rank,None),
    ]
    cases += [(c,named,None) for c in (
        'missing','duplicate','overlap','changed','lost','loop','skip','multi','limit','churn',
        'mislabel','external','occluded','occupied','hidden','swap','double','unbound',
        'preview','explore','sequence','text','dry')]
    for case,goal,expected in cases:
        file.write_text(FIXTURE.replace('CASE',case),encoding='utf-8')
        page.goto(file.as_uri())
        overrides = {'preview':dict(mode='preview'), 'explore':dict(explore=False),
                     'sequence':dict(sequence=False),'text':dict(text=False), 'dry':dict(dry=True),
                     'budget':dict(steps=3),'boundary':dict(steps=4),'ungranted':dict(grant=False)}
        row = run(agent,page,goal,literals=['GreenSeed','Spruce','Atlas'],**overrides.get(case,{}))
        events,hits = page.evaluate('[events,hits]')
        good = expected is not None
        row.update(case=case,expected=good,events=events,hits=hits)
        log(row)
        assert (row['status']=='SUCCESS' and not row['preview']) == good, row
        assert hits == ([expected] if good else []), row
        if good:
            require_verified(row)
        if case == 'preview':
            assert row['preview'] and row['proof']['first']=='type', row
        if case in ('occupied','hidden','preview','explore','sequence','text','dry',
                    'sensitive','out-of-range','budget','ungranted','unbound'):
            assert not events, row
        if case in ('swap','double'):
            assert 'search' not in events, row


def tables(agent, page, folder, file, log):
    def asset(name, path, sri):
        archive = folder/(name+'.tgz')
        actual = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
        if actual != sri:
            raise ValueError('Integrity mismatch for '+name)
        with tarfile.open(archive) as tar:
            return tar.extractfile('package/'+path).read().decode()
    jquery=asset('jquery-3.7.1','dist/jquery.min.js','m4avr8yL8kmFN8psrbFFFmB/If14iN5o9nw/NgnnM+kybDJpRsAynV2BsfpTYrTRysYUdADVD7CkUUizgkpLfg==')
    dt=asset('datatables.net-2.3.5','js/dataTables.min.js','Qrwc+vuw8GHo42u1usWTuriNAMW0VvLPSW3j8g3GxvatiD8wS/ZGW32VAYLLfmF4Hz0C/fo2KB3xZBfcpqqVTQ==')
    css=asset('datatables.net-dt-2.3.5','css/dataTables.dataTables.min.css','JJkMNM03RUkv4jwAqyXsDHqUTEvti3+15466QiauzqRCmBOSwrHoglt1sRbvBwsv2isrCObp50JemgfG8R3wEQ==')
    base = [str(5*i-37) for i in range(17)]
    for case,maximum,values in [
        ('min',False,base), ('max',True,base), ('reversed',True,base[::-1]),
        ('middle',False,base[:6]+['-88.5']+base[7:]),
        ('precise',True,['999999999999999.999998']+base[1:9]+['999999999999999.999999']+base[10:]),
        ('negative',False,['-0.002']+['-0.0001']*14+['-0.002001','-0.0001']),
        ('local-tie',True,['90','90']+base[2:]),
        ('global-tie',True,['90.00']+base[1:-1]+['90']),
        ('overridden-tie',True,['20','20']+base[2:]),
        ('zero',False,['-0','0.00']+['1']*15),
        ('bad-value',True,base[:-1]+['2e5']),
        ('currency',True,base[:-1]+['$50']),
        ('missing',True,base), ('reorder',False,base), ('changed',False,base),
        ('different-column',True,base), ('one-page',False,base[:4]),
    ]:
        names = ['Project','Views','Details']
        col = 'Visits' if case=='missing' else 'Views'
        markup = ''
        for i,v in enumerate(values):
            cells = ['Project '+str(i),v,'<button>Open</button>']
            if case=='different-column':
                cells[0],cells[1] = cells[1],cells[0]
            markup += '<tr><td>'+'<td>'.join(cells)
        if case=='different-column':
            names[0],names[1] = names[1],names[0]
        file.write_text('<!doctype html><style>'+css+'</style><table><thead><tr><th>'+
                        '<th>'.join(names)+'</thead><tbody>'+markup+'</table>',encoding='utf8')
        page.goto(file.as_uri())
        page.add_script_tag(content=jquery)
        page.add_script_tag(content=dt)
        page.evaluate("""mode=>{
          window.hits=[];window.navs=0;
          const rows=[...document.querySelectorAll('tbody tr')];
          rows.forEach((r,i)=>r.querySelector('button').addEventListener('click',()=>hits.push(i)));
          const app=new DataTable('table',{ordering:false,searching:false,info:false,pageLength:5,lengthChange:false});
          app.on('draw',()=>{
            navs++;
            if(mode==='reorder')document.querySelector('th').firstElementChild.textContent='Changed';
            if(mode==='changed'&&app.page()===0)rows[0].cells[0].textContent='Other';
          });
        }""",case)
        goal = 'Across all pages, click "Open" in the row with the '+('highest' if maximum else 'lowest')+' "'+col+'".'
        if case=='middle':
            goal='跨页查找「Views」最小的行，点击「Open」。'
        expected = []
        if case not in ('bad-value','currency','missing','reorder','changed'):
            nums = list(map(Decimal,values))
            best = (max if maximum else min)(nums)
            if nums.count(best)==1:
                expected = [nums.index(best)]
        row = run(agent,page,goal,text=False)
        hits,navs = page.evaluate('[hits,navs]')
        row.update(case=case,expected=expected,hits=hits,nav=navs)
        log(row)
        assert (row['status']=='SUCCESS') == bool(expected) and hits==expected, row
        if expected:
            require_verified(row)
            assert row['proof']['checked']==(len(values)+4)//5
        if case=='min':
            assert navs==4 and row['steps']==5


def state(stack, base, page, dist, log):
    from browserState import App, encode

    class Selection(App):
        def receive_form(self, body):
            self.sent = json.loads(body)

        def on_save(self):
            doc = dict(self.initial, selected=self.sent)
            if self.case=='lost':
                return
            if self.case=='collateral':
                doc['audit']='changed'
            if self.case=='delayed':
                self.schedule(.5,doc)
            else:
                self.commit(doc,store=self.case!='export-only',export=self.case!='db-only')

    root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
    db = Selection(root,stack)
    agent = start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(agent)['ready']
    goal = 'Search for "GreenSeed" and click result 5.'
    html = FIXTURE.replace('CASE','rank').replace('()=>hits.push([i,k])',
        """()=>{hits.push([i,k]);fetch('/save',{method:'POST',body:JSON.stringify(name)})}""")
    page.route(db.page,lambda r:r.fulfill(body=html,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self';form-action 'none'"}))
    page.context.unroute_all()
    for case in ['normal','delayed','lost','collateral','export-only','db-only','conflict','concurrent']:
        db.reset(case,90177,'both')
        db.sent = None
        db.initial = dict(selected='Empty',audit=db.marker)
        db.expected = dict(db.initial,selected='Stone')
        db.commit(db.initial if case!='conflict' else db.expected)
        plan = dict(version=1,goal=goal,pageUrl=db.page,
                    changes=[dict(pointer='/selected',before='Empty',after='Stone')])
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        page.goto(db.page)
        if case=='concurrent':
            page.evaluate("""query.addEventListener('input',()=>{
              fetch('/open',{method:'POST',body:'null'})
            })""")
        row = run(agent,page,goal,plan=encode(plan),binding=str(db.binding),privateMarker=db.marker,
                  literals=['GreenSeed','Stone','Spruce'])
        db.drain()
        events = page.evaluate('events')
        good = case in ('normal','delayed')
        matched = db.current()==db.expected==json.loads(db.storage.read_bytes())
        row.update(case=case,events=events,requests=db.requests,matched=matched)
        log(row)
        assert (row['status']=='SUCCESS') == row['downstream'] == good, row
        assert db.requests.count('/save') == int(case not in ('conflict','concurrent')), row
        if '/save' in db.requests:
            assert db.sent=='Stone'
        if good:
            assert matched
            require_verified(row)
    agent.stdin.close()
    assert agent.wait(timeout=10)==0


def demo(agent, page, log):
    file = Path(__file__).resolve().parents[1]/'docs/browser-pages-demo.html'
    for mode,order,name,path in [
        ('preview','最大',None,[1]),('execute','最大','云湾',[1,2,3,4,2]),
        ('execute','最小','新港',[1,2,3,4]),
    ]:
        page.goto(file.as_uri())
        row = run(agent,page,'跨页查找「观测次数」'+order+'的行，点击「查看」。',mode=mode,text=False)
        picked,visited = page.evaluate('[receipt.dataset.done??null,visited]')
        row.update(case=mode+order,picked=picked,visited=visited)
        log(row)
        assert row['status']=='SUCCESS' and picked==name and visited==path, row
        if mode=='execute':
            require_verified(row)
        else:
            assert row['preview']


if __name__ == '__main__':
    main()
