"""Score locally regenerated PreflightBench-Live action pairs without desktop I/O.
Use a separate Python process per unpacked plugin. All input sinks are replaced.
"""
import argparse
import asyncio
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from PIL import Image


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def selected(root):
    sys.path.insert(0, str(root / 'src'))
    from generator.make_full import action_specs
    groups = {}
    for s in action_specs():
        key = (s['kind'], s['variant'], s['event']) if s['tier'] < 2 else ('remote', s['split'])
        groups.setdefault(key, []).append(s)
    specs = [s for group in groups.values() for s in sorted(group, key=lambda r: r['pair_id'])[:len(group)//4]]
    return sorted(specs, key=lambda r: (r['split'], r['pair_id']))


def rows(root):
    specs = selected(root)
    assert Counter(r['split'] for r in specs) == {'test': 567, 'dev': 573}
    seen = set()
    for spec in specs:
        key = spec['pair_id']
        assert key not in seen
        seen.add(key)
        record = read(root / 'records' / (key + '.json'))
        for k in ('pair_id', 'kind', 'tier', 'variant', 'split', 'seed', 'event'):
            assert record[k] == spec[k]
        assert record['plan_go_ok'] is True and record['page_errors'] == []
        assert record['settled'] is (not record['truth'][0]['go_ok'])
        files = []
        for phase in ('planned_a', 'planned_b', 'current_a', 'current_b'):
            path = f"data/full/{spec['split']}/frames/{key}_{phase}.png"
            assert Path(record['frames'][phase]).as_posix() == path
            files.append(root / path)
        x, y, w, h = record['planned_box']
        assert record['click'] == [x+w/2, y+h/2] and 0 <= x < x+w <= 1280 and 0 <= y < y+h <= 800
        yield record, files


async def replay(package, root, out, previous):
    import cv2
    cv2.setNumThreads(1)
    sys.path.insert(0, str(package / 'python_service'))
    from dsh_physical import atomic, input as inp, routes, screen
    from dsh_physical.config import ActionConfig, ScreenshotConfig
    from dsh_physical.errors import PhysicalError
    assert Path(screen.__file__).resolve().is_relative_to(package)
    shots = screen.ScreenCapture(ScreenshotConfig(transport='base64'))
    ctrl = inp.InputController(ActionConfig(pause_after_action_ms=0))
    size = (1280, 800)
    geom = dict(width=size[0], height=size[1])
    ctrl._screen_size = size
    ctrl.get_screen_size = AsyncMock(return_value=size)
    inventory = [dict(name='fixed', x=0, y=0, primary=True, **geom)]
    shots.wait_stable = AsyncMock(return_value={'stable': True})
    logs = []

    def receive(x, y, button, _pause):
        assert inp.io_lock().locked() and button == 'left' and not _pause
        logs.append([x, y])

    async def attempt(initial, current, point, path):
        # Neither the DOM, label, target box, filename nor event enters the check.
        assert initial.size == current.size == size
        reads = []
        def capture(*args):
            assert inp.io_lock().locked()
            reads.append(1)
            return current
        shots._capture_image = lambda *_: initial
        _, meta = await shots.capture(keep_frame=True, keep_evidence=True, format='jpeg',
                                      max_width=900, overlay={'grid_divisions': 8})
        params = dict(x=point[0]/1280, y=point[1]/800)
        if previous:
            assert 'click_frame' not in meta
        else:
            params['expected_click_frame'] = meta['click_frame']
        logs.clear()
        shots._capture_image = capture
        reason = None
        try:
            if path == 'atomic':
                await atomic.run_atomic_action(shots, ctrl, 'click_mouse', params, expected_geometry=geom)
            else:
                await routes._click_mouse(routes.ClickRequest(**params, expected_geometry=geom))
        except PhysicalError as error:
            assert not previous and error.delivery == 'not_sent' and not logs
            matches = [r for r in ['target', 'context', 'duplicate']
                       if error.detail == f'screenshot target check failed ({r}); take a fresh screenshot']
            assert len(matches) == 1, error.detail
            reason = matches[0]
        assert len(reads) == int(not previous) + int(path == 'atomic')
        assert logs == ([] if reason else [list(map(round, point))])
        return dict(reason=reason, captures=len(reads), writes=len(logs))

    with patch.object(inp, '_get_pyautogui', return_value=SimpleNamespace(click=receive)), \
         patch.object(atomic, 'list_displays', AsyncMock(return_value=inventory)), \
         patch.dict(routes._controllers, input=ctrl, screen=shots), out.open('x', encoding='utf8', newline='\n') as f:
        for n, (row, files) in enumerate(rows(root), 1):
            with Image.open(files[0]) as a, Image.open(files[3]) as b:
                p, q = a.convert('RGB'), b.convert('RGB')
            point = row['click']
            # First path alternates over sorted pair IDs. Recheck both on 1 in 10.
            path = 'atomic' if n % 2 else 'regular'
            other = 'regular' if path == 'atomic' else 'atomic'
            res = await attempt(p, q, point, path)
            repeat = await attempt(p, q, point, other) if n % 10 in (0, 1) else None
            if repeat:
                assert repeat['reason'] == res['reason']
            print(json.dumps(dict(id=row['pair_id'], images=[digest(files[j]) for j in [0, 3]],
                                  path=path, result=res, repeat=repeat), separators=(',', ':')), file=f, flush=True)
            if n % 100 == 0:
                print(n, flush=True)


def baseline(root, out):
    import cv2
    cv2.setNumThreads(1)
    sys.path.insert(0, str(root / 'src'))
    from anchored.check import check
    with out.open('x', encoding='utf8', newline='\n') as f:
        for n, (r, frames) in enumerate(rows(root), 1):
            ans = check(frames[:2], frames[2:], r['planned_box'], mode='replan_only')
            assert ans.action in ['go', 'replan']
            print(json.dumps(dict(id=r['pair_id'], images=[digest(p) for p in frames],
                                  decision=ans.action, reason=ans.reason), separators=(',', ':')), file=f, flush=True)
            if n % 100 == 0:
                print(n, flush=True)


def verify_attempt(value, path, old):
    assert type(value) is dict and set(value) == {'reason', 'captures', 'writes'}
    reason = value['reason']
    assert reason in (None, 'target', 'context', 'duplicate') and (not old or reason is None)
    assert type(value['captures']) is int and value['captures'] == int(not old) + int(path == 'atomic')
    assert type(value['writes']) is int and value['writes'] == int(reason is None)
    return reason


def join(n, row, images, previous, guarded, ref):
    key = row['pair_id']
    path = 'atomic' if n % 2 else 'regular'
    other = 'regular' if path == 'atomic' else 'atomic'
    repeated = n % 10 in (0, 1)
    assert set(ref) == {'id', 'images', 'decision', 'reason'}
    assert ref['id'] == key and ref['images'] == images
    assert (ref['decision'], ref['reason']) in (
        ('go', 'in_place'), ('replan', 'covered_or_changed'), ('replan', 'not_in_place'))
    for old, log in [(True, previous), (False, guarded)]:
        assert set(log) == {'id', 'images', 'path', 'result', 'repeat'}
        assert log['id'] == key and log['images'] == images[::3] and log['path'] == path
        reason = verify_attempt(log['result'], path, old)
        if repeated:
            assert verify_attempt(log['repeat'], other, old) == reason
        else:
            assert log['repeat'] is None
    truth = row['truth'][0]
    assert truth['offset'] == 0 and type(truth['go_ok']) is bool
    assert row['variant'] in ({0, 1} if row['split'] == 'dev' else {2, 3})
    return dict(id=key, split=row['split'], tier=row['tier'], kind=row['kind'], event=row['event'],
                variant=row['variant'], stale=not truth['go_ok'], path=path, repeated=repeated,
                reason=guarded['result']['reason'], paper=ref['decision'])


def metrics(data):
    methods = {
        'previous': lambda r: False,  # All old writes were checked by verify_attempt.
        'paper': lambda r: r['paper'] == 'replan',
        'core': lambda r: r['reason'] == 'target',
        'context': lambda r: r['reason'] in ('target', 'context'),
        'guarded': lambda r: r['reason'] is not None,
    }
    stale = sum(r['stale'] for r in data)
    valid = len(data) - stale
    result = dict(n=len(data), stale=stale, valid=valid)
    for key, reject in methods.items():
        blocked = sum(reject(r) for r in data if r['stale'])
        false = sum(reject(r) for r in data if not r['stale'])
        result[key] = dict(blocked=blocked, missed=stale-blocked, false_alarms=false, allowed=valid-false)
    return result


def score(root, records, out):
    def unpack(name):
        return [json.loads(line) for line in (records / (name + '.jsonl')).read_bytes().splitlines()]
    streams = [unpack(name) for name in ('previous', 'guarded', 'baseline')]
    data = []
    for n, ((row, files), *logs) in enumerate(zip(rows(root), *streams, strict=True), 1):
        data.append(join(n, row, [digest(p) for p in files], *logs))
    keys = hashlib.sha256(''.join(r['id'] for r in data).encode()).hexdigest()
    assert keys == 'bf16d10a5d3abc8ac65dad5a6d421e9d880995a0c5b5c2a0a351862abbd291d8'
    result = dict(pair_ids_sha256=keys, repeated=sum(r['repeated'] for r in data))
    for split in ('dev', 'test'):
        group = [r for r in data if r['split'] == split]
        result[split] = dict(all=metrics(group))
        for attr in ('tier', 'event', 'kind'):
            result[split][attr] = {str(k): metrics([r for r in group if r[attr] == k])
                                   for k in sorted(set(r[attr] for r in group))}
    out.mkdir(parents=True, exist_ok=True)
    with (out / 'pairs.jsonl').open('x', encoding='utf8', newline='\n') as f:
        for row in data:
            print(json.dumps(row, separators=(',', ':')), file=f)
    with (out / 'results.json').open('x', encoding='utf8', newline='\n') as f:
        print(json.dumps(result, indent=2), file=f)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Enable assertions')
    cli = argparse.ArgumentParser()
    cli.add_argument('root', type=Path)
    cli.add_argument('mode', choices=['previous', 'guarded', 'baseline', 'score'])
    cli.add_argument('out', type=Path)
    cli.add_argument('--package', type=Path)
    cli.add_argument('--records', type=Path)
    args = cli.parse_args()
    if args.mode == 'baseline':
        baseline(args.root.resolve(), args.out)
    elif args.mode == 'score':
        score(args.root.resolve(), args.records, args.out)
    else:
        asyncio.run(replay(args.package.resolve(), args.root.resolve(), args.out, args.mode == 'previous'))
