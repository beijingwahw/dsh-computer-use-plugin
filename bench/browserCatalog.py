"""Fixed-policy audit of every MiniWoB++ 1.1.0 Gymnasium registration.

Inputs are read from a verified wheel installation. No task-specific planner,
field extractor, goal rewrite or access to the answer key. This is a local
browser_goal integration diagnostic, not a Gymnasium leaderboard submission.
"""
import argparse
import ast
from base64 import urlsafe_b64encode
from collections import Counter
from contextlib import ExitStack
import hashlib
import importlib.metadata
import json
from pathlib import Path
import re
import time
from urllib.parse import unquote, urlsplit

from browserPanels import host, start, receive, send, digest


def inventory():
    dist = importlib.metadata.distribution('miniwob')
    package = Path(dist.locate_file('miniwob')).resolve()
    root = package/'html'
    registry = package/'registration.py'
    verified = set()
    for entry in dist.files:
        file = Path(dist.locate_file(entry)).resolve()
        if not file.is_relative_to(root) and file != registry:
            continue
        actual = urlsafe_b64encode(hashlib.sha256(file.read_bytes()).digest()).decode().rstrip('=')
        if entry.hash.mode != 'sha256' or entry.hash.value != actual:
            raise ValueError('Changed MiniWoB asset')
        verified.add(file)
    if registry not in verified:
        raise ValueError('Registration omitted from RECORD')
    tasks = {}
    for call in ast.walk(ast.parse(registry.read_bytes())):
        if not isinstance(call,ast.Call) or not isinstance(call.func,ast.Name) or call.func.id!='register':
            continue
        name = ast.literal_eval(next(k.value for k in call.keywords if k.arg=='id'))
        task = re.fullmatch(r'miniwob/([\w.-]+)-v1',name)[1]
        path = task.replace('.','/')+'/wrapper.html' if task.startswith('flight.') else 'miniwob/'+task+'.html'
        if (root/path).resolve() not in verified or task in tasks:
            raise ValueError('Invalid registration')
        tasks[task] = path
    if dist.version!='1.1.0' or len(tasks)!=128:
        raise ValueError('This protocol is pinned to MiniWoB++ 1.1.0')
    return root,verified,tasks


def episode(page, agent, url, seed, spatial=False, calibrate=False, figures=False, ranges=False, calendar=False, date_order='', reorder=False, highlight=False, dialogs=False, panels=False, multi=False, menus=False, number_order=False, card_choice=False, refine=False, visual_choices=False, choice_touch=False, placement=False, gesture_submit_touch=False, trees=False, point_search=False, visual_count=False, numeric_feedback=False, numeric_touch=False):
    page.goto(url,wait_until='load',timeout=8000)
    page.evaluate("""n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}""",seed)
    if numeric_touch:
        # Playwright's injected wait helper installs active window touch handlers.
        # Poll the same ready flag without creating competing pointer listeners.
        deadline = time.monotonic() + 4.5
        while not page.evaluate("WOB_TASK_READY === true"):
            if time.monotonic() >= deadline:
                raise TimeoutError('MiniWoB task readiness')
            page.wait_for_timeout(25)
    else:
        page.wait_for_function("WOB_TASK_READY === true", timeout=4500)
    goal = page.evaluate("""()=>{const u=core.getUtterance();return typeof u==='string'?u:u.utterance}""")
    if not isinstance(goal,str) or not goal.strip():
        return dict(outcome='empty-instruction',passed=False)
    page.evaluate("""()=>{
      window.eventCounts={click:0,input:0,change:0};
      for(const k of Object.keys(eventCounts))window.addEventListener(k,()=>eventCounts[k]++,true);
    }""")
    initial = page.evaluate('WOB_DONE_GLOBAL')
    send(agent,dict(page=page.url,goal=goal,multi=multi,trees=trees,pointSearch=point_search,visualCount=visual_count,numericFeedback=numeric_feedback,numericTouch=numeric_touch,menus=menus,numberOrder=number_order,cardChoice=card_choice,visualChoices=visual_choices,choiceTouch=choice_touch,gestureSubmitTouch=gesture_submit_touch,panels=panels,dialogs=dialogs,highlight=highlight,placement=placement,placementSubmit=placement,reorder=reorder,reorderSubmit=reorder,calendar=calendar,dateOrder=date_order,ranges=ranges,figures=figures,answers=figures,mode='execute',steps=20,grant=True,focus=True,spatial=spatial,calibrate=calibrate,refine=refine,
                    explore=True,sequence=True,choices=True,typed=True,text=True,transfer=True,forms=True))
    reply = receive(agent)
    if reply['method']!='result':
        raise RuntimeError('Unexpected agent response')
    page.wait_for_timeout(100)
    counts,done,reward = page.evaluate('[eventCounts,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
    success = reply['status']=='SUCCESS'
    full = not initial and done and reward==1
    outcome = ('full' if full and success else 'receipt-only' if success else 'reward-only' if full else
               'incomplete' if any(counts.values()) else 'unbound' if reply['summary']=='Browser binding unavailable.'
               else 'no-event')
    return dict(outcome=outcome,passed=outcome=='full',reported=success,done=done,reward=reward,
                events=counts,instruction=digest(goal.encode()),steps=reply.get('steps',0),
                **(dict(numeric=reply['receipt']['numeric']) if (reply.get('receipt') or {}).get('numeric') else {}),
                **(dict(tree=reply['receipt']['tree']) if (reply.get('receipt') or {}).get('tree') else {}),
                **(dict(region_scroll=reply['receipt']['region_scroll']) if (reply.get('receipt') or {}).get('region_scroll') else {}),
                **(dict(menu=(reply.get('receipt') or {}).get('menu')) if menus else {}),
                **(dict(panel=(reply.get('receipt') or {}).get('panel')) if panels else {}),
                **(dict(dialog=(reply.get('receipt') or {}).get('dialog')) if dialogs else {}),
                **(dict(highlight=(reply.get('receipt') or {}).get('highlight')) if highlight else {}),
                **(dict(gesture_submit=(reply.get('receipt') or {}).get('gesture_submit')) if gesture_submit_touch else {}),
                **(dict(placement=(reply.get('receipt') or {}).get('placement')) if placement else {}),
                **(dict(reorder=(reply.get('receipt') or {}).get('reorder')) if reorder else {}),
                **(dict(calendar=(reply.get('receipt') or {}).get('calendar')) if calendar else {}),
                **(dict(range=(reply.get('receipt') or {}).get('range')) if ranges else {}),
                **(dict(spatial=(reply.get('receipt') or {}).get('spatial')) if refine else {}),
                **(dict(visual_choices=(reply.get('receipt') or {}).get('visual_choices')) if visual_choices else {}),
                **(dict(card_choice=(reply.get('receipt') or {}).get('card_choice')) if card_choice else {}),
                **(dict(number_order=(reply.get('receipt') or {}).get('number_order')) if number_order else {}),
                **(dict(figure=(reply.get('receipt') or {}).get('figure')) if figures else {}),
                **(dict(calibration=(((reply.get('receipt') or {}).get('spatial') or {}).get('gesture') or {}).get('calibration'))
                   if calibrate else {}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--spatial',action='store_true',help='Enable spatial actions for both arms')
    parser.add_argument('--multi',action='store_true',help='Allow explicit set-valued fields for both arms')
    parser.add_argument('--trees',action='store_true',help='Allow pinned tree search for both arms')
    parser.add_argument('--menus',action='store_true',help='Allow explicit menu paths for both arms')
    parser.add_argument('--panels',action='store_true',help='Allow explicit panel activations for both arms')
    parser.add_argument('--dialogs',action='store_true',help='Allow explicit dialog actions for both arms')
    parser.add_argument('--highlight',action='store_true',help='Enable selection for both arms')
    parser.add_argument('--placement',action='store_true',help='Enable placement and implicit exercise submission for both arms')
    parser.add_argument('--reorder',action='store_true',help='Enable list reordering and implicit numeric exercise submission for both arms')
    parser.add_argument('--calendar',action='store_true',help='Enable calendar navigation for both arms')
    parser.add_argument('--date-order',choices=['mdy','dmy'],default='',help='Trusted slash convention, same for all tasks and both arms')
    parser.add_argument('--ranges',action='store_true',help='Enable closed-loop integer controls for both arms')
    parser.add_argument('--numeric-touch',action='store_true',help='Use single touch for numeric feedback and poll readiness without injected handlers')
    parser.add_argument('--numeric-feedback',action='store_true',help='Allow bounded numeric feedback on the isolated training pages')
    parser.add_argument('--visual-count',action='store_true',help='Verify visible uniform shape counts against local screenshots')
    parser.add_argument('--point-search',action='store_true',help='Compare local point corrections when refinement is enabled')
    parser.add_argument('--refine',action='store_true',help='Allow one verified correction on replaceable point boards')
    parser.add_argument('--gesture-submit-touch',action='store_true',help='Use one touch for a separately bound terminal button after a mouse gesture')
    parser.add_argument('--choice-touch',action='store_true',help='Request single-contact input for enabled choice boards')
    parser.add_argument('--visual-choices',action='store_true',help='Enable verified visual selection sets for both arms')
    parser.add_argument('--card-choice',action='store_true',help='Enable covered numeric card selection for both arms')
    parser.add_argument('--number-order',action='store_true',help='Enable explicitly requested ordered clicks for both arms')
    parser.add_argument('--figures',action='store_true',help='Enable visual selection and count answers for both arms')
    parser.add_argument('--calibrate',action='store_true',help='Use verified cross-episode point offsets for both arms')
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--seed',type=int,default=91673)
    parser.add_argument('--count',type=int,default=1)
    args = parser.parse_args()
    root,verified,tasks = inventory()
    with ExitStack() as stack:
        agent,page = host(stack,args.dist)
        origin = 'http://127.0.0.1:48291/'
        # Virtual loopback origin handles the FlightWoB iframe without
        # relaxing file restrictions or starting a network server.
        def local(route):
            url = route.request.url
            parts = urlsplit(url)
            path = (root/unquote(parts.path.lstrip('/'))).resolve()
            if url.startswith(origin) and path.is_relative_to(root) and path in verified:
                route.fulfill(path=path)
            else:
                route.abort()
        page.route('**/*',local)
        page.on('dialog',lambda dialog:dialog.dismiss())
        arms = [('candidate',agent)]
        if args.previous:
            previous = start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
            assert receive(previous)['ready']
            arms.append(('previous',previous))
        output = stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))
        results = Counter()
        for seed in range(args.seed,args.seed+args.count):
            for i,(task,path) in enumerate(sorted(tasks.items())):
                flight = task.startswith('flight.')
                page.set_viewport_size(dict(width=600,height=800) if flight else dict(width=500,height=320))
                for arm,device in arms[::1 if (seed+i)%2 else -1]:
                    try:
                        row = episode(page,device,origin+path,seed,args.spatial,args.calibrate,args.figures,args.ranges,args.calendar,args.date_order,args.reorder,args.highlight,args.dialogs,args.panels,args.multi,args.menus,args.number_order,args.card_choice,args.refine,args.visual_choices,args.choice_touch,args.placement,args.gesture_submit_touch,args.trees,args.point_search,args.visual_count,args.numeric_feedback,args.numeric_touch)
                    except Exception as exc:
                        if device.poll() is not None or page.is_closed():
                            raise
                        row = dict(outcome='error',exception=type(exc).__name__,passed=False)
                    results[arm,row['outcome']] += 1
                    line = dict(arm=arm,task=task,seed=seed,source=digest((root/path).read_bytes()),**row)
                    print(json.dumps(line),file=output,flush=True)
        for _,device in arms:
            device.stdin.close()
            assert device.wait(timeout=10)==0
        print(results)


if __name__=='__main__':
    main()
