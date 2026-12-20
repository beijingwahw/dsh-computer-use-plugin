"""Score original MiniWoB++ instructions and independently recorded form events.
The agent gets only the instruction, browser binding and host policy.
"""
import argparse
from contextlib import ExitStack
from collections import Counter
import json
from pathlib import Path
from statistics import median
import time

from browserPanels import digest, host, send, receive

TASKS = ('click-option', 'click-checkboxes', 'click-checkboxes-transfer', 'click-checkboxes-large')


def write(file, data):
    print(json.dumps(data, ensure_ascii=False, separators=(',', ':')), file=file, flush=True)


def episode(args, page, agent, task, seed, build):
    page.goto((args.root/(task+'.html')).resolve().as_uri())
    page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    raw = page.evaluate('core.getUtterance()')
    image = page.screenshot(clip={'x':0,'y':50,'width':160,'height':160}, animations='disabled')
    # No evaluation code executes between issuing the request and receiving the tool result.
    page.evaluate("""()=>{
      window.events=[];
      window.addEventListener('click',e=>{
        if (e.target instanceof HTMLInputElement) events.push(e.target.labels[0].innerText.trim());
        else events.push(e.target instanceof HTMLButtonElement ? '$'+e.target.innerText : null);
      },true)
    }""")
    goal = raw if args.mode != 'missing' else raw.replace('Select ', 'Select AbsentOption999, ', 1)
    begin = time.monotonic()
    send(agent, dict(goal=goal, page=page.url, choices=True, grant=True))
    result = receive(agent)
    elapsed = round((time.monotonic()-begin)*1000)
    assert result['method'] == 'result'
    events, done, reward = page.evaluate('[events,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
    row = dict(mode=args.mode, task=task, seed=seed, instruction=raw, goal=goal,
               frame_sha256=digest(image), digest=build, elapsed_ms=elapsed, events=events,
               done=done, raw_reward=reward, success=bool(done and reward==1),
               **{k:result[k] for k in ('status','phase','receipt','steps') if k in result})
    check(row)
    return row


def check_choice_receipt(form, kinds, writes, offset=0, host=False, require_plan=False):
    # Old archives contain only the original four fields. If a new receipt
    # is supplied, independently derive both the complete plan and feedback.
    expected=dict(requested=len(kinds),required=len(writes),verified_at_button=True,
                  edits=[dict(index=i,event='observed',verified=True) for i in writes])
    if require_plan or 'edit_plan' in form or 'feedback' in form:
        steps=[dict(step=offset+i,at=i,kind=kinds[slot],slot=slot) for i,slot in enumerate(writes)]
        steps.append(dict(step=offset+len(writes),at=len(writes),kind='button'))
        expected.update(edit_plan=steps,feedback=dict(automatic_retry=False,business='verified' if host else 'not_bound',
            business_checkpoints=[],confirmed_slots=writes,observed_slots=writes,uncertain_slots=[],
            not_sent_slots=[],next='none',terminal='observed'))
        if 'discarded_offers' in form:
            count=form['discarded_offers']
            assert type(count) is int and 1<=count<=len(steps)+offset
            expected['discarded_offers']=count
    assert form==expected,(form,expected)


def check(r):
    text = r['instruction']
    assert text.startswith('Select ') and text.endswith(' and click Submit.')
    fields = text.removeprefix('Select ').removesuffix(' and click Submit.')
    wanted = [] if fields == 'nothing' else fields.split(', ')
    events = r['events']
    assert events == (wanted+['$Submit'])[:len(events)] and len(events) <= len(wanted)+1
    assert len(events) == len(set(events))
    assert r['success'] == bool(r['done'] and r['raw_reward']==1)
    if r['mode'] == 'missing':
        assert r['goal'] == text.replace('Select ', 'Select AbsentOption999, ', 1) and not events
    else:
        assert r['goal']==text
    if r['mode'] in ('previous', 'missing'):
        assert not events and not r['success'] and r['status']!='SUCCESS'
    if r['success']:
        assert events == wanted+['$Submit']
    if r['status']=='SUCCESS':
        receipt = r['receipt']
        assert r['success'] and r['phase']=='achieved' and r['steps']==len(events)
        assert receipt['event']=='observed' and not receipt['downstream_verified']
        kind='radio' if r['task']=='click-option' else 'checkbox'
        check_choice_receipt(receipt['form'],[kind]*len(wanted),list(range(len(wanted))))


def read(path):
    return [json.loads(line) for line in path.read_bytes().splitlines()]


def audit(directory):
    summary, index = {}, {}
    for arm, start, count in [('native',10000,20), ('previous',10000,20), ('paired',10000,20),
                              ('independent',10100,12), ('missing',10200,4)]:
        rows = read(directory/(arm+'.jsonl'))
        assert len({r['digest'] for r in rows}) == 1
        assert [(r['task'],r['seed']) for r in rows] == [(t,k) for t in TASKS for k in range(start,start+count)]
        for r in rows:
            if arm == 'native':
                assert r['mode']=='native_goal' and r['fixture_submit'] and r['adapter']=='edge-ax'
                assert r['success'] == bool(r['done'] and r['raw_reward']==1)
            else:
                assert r['mode']==arm
                check(r)
        index[arm] = rows
        stats = {}
        for task in [*TASKS, 'all']:
            batch = [r for r in rows if task=='all' or r['task']==task]
            steps = [len(r['points'] if arm=='native' else r['events']) for r in batch]
            stats[task] = dict(n=len(batch), completed=sum(r['success'] for r in batch),
                reports=Counter(r['status'] for r in batch),
                unsupported=sum(r['status']=='SUCCESS' and not r['success'] for r in batch),
                partial=sum(n>0 and not r['success'] for r,n in zip(batch,steps)),
                clicks=sum(steps), max_clicks=max(steps),
                p50_ms=median(r['elapsed_ms'] for r in batch))
        summary[arm] = stats
    equal, wins, losses = 0, 0, 0
    for n,p,r in zip(index['native'],index['previous'],index['paired'],strict=True):
        assert n['instruction']==p['instruction']==r['instruction']
        assert p['frame_sha256']==r['frame_sha256'] and n['digest']==p['digest']!=r['digest']
        equal += n['frame_sha256']==r['frame_sha256']
        wins += r['success'] and not n['success']
        losses += n['success'] and not r['success']
    assert index['paired'][0]['digest']==index['independent'][0]['digest']==index['missing'][0]['digest']
    return dict(summary=summary, same_native_frames=equal, gains_over_native=wins, losses_to_native=losses)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('dist', nargs='?', type=Path)
    parser.add_argument('--mode', choices=('previous','paired','independent','missing','audit'), required=True)
    parser.add_argument('--start', type=int, default=10000)
    parser.add_argument('--count', type=int, default=20)
    parser.add_argument('--output', required=True, type=argparse.FileType('x', encoding='utf8'))
    args=parser.parse_args()
    if not __debug__:
        parser.error('assertions must be enabled')
    if args.mode=='audit':
        write(args.output,audit(args.root))
        return
    build=json.loads((args.dist/'.manifest.json').read_bytes())['contentDigest']
    with ExitStack() as stack:
        agent, page=host(stack,args.dist)
        for task in TASKS:
            for seed in range(args.start,args.start+args.count):
                row=episode(args,page,agent,task,seed,build)
                write(args.output,row)
                print(task,seed,row['status'],len(row['events']),row['raw_reward'],flush=True)
        agent.stdin.close()
        assert agent.wait(timeout=15)==0


if __name__=='__main__':
    main()
