"""Offline dual-endpoint diagnostic. No omissions or predictions for foreign IDs."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path


def score(root, manifest, rows):
    if not __debug__:
        raise RuntimeError('Run without -O')
    layout = {r['id']: r for r in manifest['manifest']}
    predictions = {r['id']: r for r in rows}
    assert len(layout) == len(rows) == len(predictions) == len(manifest['manifest']) == 250
    assert set(layout) == set(predictions) == {p.stem for p in (root/'tasks').glob('*.json')}
    scores = defaultdict(Counter)
    tasks = sha256()
    for uid, image in sorted(layout.items()):
        assert (root/'images'/(uid+'.jpg')).is_file()
        assert sha256((root/'images'/(uid+'.jpg')).read_bytes()).hexdigest() == image['image_sha256']
        raw = (root/'tasks'/(uid+'.json')).read_bytes()
        tasks.update(raw)
        task, = json.loads(raw)
        assert task['image_id'] == uid and task['domain'] == 'text_highlight' and task['ordered'] is False
        a, b = task['start_bbox'], task['end_bbox']
        r = predictions[uid]
        assert set(r) == {'id','parsed','caret','centers','edges'} and type(r['parsed']) is bool
        assert (r['caret'] is None) == (r['centers'] is None) == (r['edges'] is None)
        split = 'dev' if sha256(uid.encode()).digest()[0] < 64 else 'remainder'
        row = Counter(total=1, parsed=int(r['parsed']), proposed=int(r['caret'] is not None))
        if r['caret'] is not None:
            assert r['parsed']
            def hit(point, rect):
                x, y = point
                assert type(x) is type(y) is int and 0 <= x < image['width'] and 0 <= y < image['height']
                return rect[0] <= x <= rect[2] and rect[1] <= y <= rect[3]
            for key in ['centers','edges','caret']:
                p, q = r[key]
                direct = hit(p,a) and hit(q,b)
                reverse = hit(q,a) and hit(p,b)
                row[key] = int(direct or reverse)
                row[key+'_reverse_only'] = int(reverse and not direct)
                row[key+'_start'] = int(hit(p,a))
                row[key+'_end'] = int(hit(q,b))
            row['edge_wins'] = int(row['caret'] > row['edges'])
            row['edge_losses'] = int(row['caret'] < row['edges'])
            row['wins'] = int(row['caret'] > row['centers'])
            row['losses'] = int(row['caret'] < row['centers'])
        for group in ['all',split,'type/'+task['metadata']['selection_type']]:
            scores[group].update(row)
    return dict(scores=scores, tasks_sha256=tasks.hexdigest())


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    for flag in ['root','manifest','predictions','out']:
        parser.add_argument('--'+flag,required=True,type=Path)
    args=parser.parse_args()
    result=score(args.root,json.loads(args.manifest.read_bytes()),
                 [json.loads(line) for line in args.predictions.read_bytes().splitlines()])
    with args.out.open('x',encoding='utf8',newline='\n') as f:
        print(json.dumps(result,indent=2,sort_keys=True),file=f)
    print(dict(result['scores']['all']))
