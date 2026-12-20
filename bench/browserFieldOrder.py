"""Compare label binding across four independent versions of 16 seven-field forms.

From the repository root, use --dist dist --out a-new-path.jsonl. Assertions
evaluate the complete batch so a failed trial does not hide later cases.
"""
import argparse
import json
import random
import tempfile
import time
from contextlib import ExitStack
from datetime import date, timedelta
from pathlib import Path
from browserFields import WATCH, ask
from browserPanels import host



def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--dist', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--repeat', type=int, default=1, choices=range(1, 21))
    parser.add_argument('--seed', type=int)
    args = parser.parse_args()
    seeds = [args.seed] if args.seed is not None else list(range(61720,61736))
    with ExitStack() as stack, args.out.open('x', encoding='utf-8', newline='\n') as out:
        agent, page = host(stack, args.dist.absolute())
        page.set_viewport_size(dict(width=940, height=740))
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        for trial, seed in enumerate(seeds*args.repeat):
            rng = random.Random(seed)
            day = date(2027, 1, 1) + timedelta(days=rng.randrange(2200))
            hour, minute = rng.randrange(24), rng.randrange(60)
            stamp = f'{hour:02d}:{minute:02d}'
            ampm = f'{hour % 12 or 12}:{minute:02d} {"PM" if hour >= 12 else "AM"}'
            sector, code = f'Wing {seed}', f'R{seed}'
            kinds = ['date','time','month','number','datetime-local','select','textbox']
            names = [f'{x} {seed}' for x in ('Visit','Start','Period','Count','Pickup','Room','Club')]
            values = [str(day), stamp, str(day)[:7], str(rng.randrange(1,99)),
                      f'{day}T{stamp}', code, f'Orchid {seed}']
            clauses, nodes = [], []
            for i, (kind, name, val) in enumerate(zip(kinds,names,values)):
                if kind == 'select':
                    clause = f'Select "{name}" option "{sector}" with value "{code}"'
                    node = (f'<select id=f{i}><option value="">Choose</option>'
                            f'<option value="R9">Annex</option><option value="{code}">{sector}</option></select>')
                else:
                    request = ampm if kind == 'time' else val
                    tag = '' if kind == 'textbox' else kind + ' '
                    clause = f'Fill {tag}"{name}" with "{request}"'
                    node = f'<input id=f{i} type={"text" if kind=="textbox" else kind}>'
                nodes.append(f'<label for=f{i}>{name}</label>{node}')
                clauses.append(clause)
            order = rng.sample(range(7), 7)
            goal = ' and '.join(clauses[i] for i in order) + ' and press "Save", then verify status "Saved".'
            perm = rng.sample(range(7), 7)
            assert perm != list(range(7))
            for arm in ('natural','permuted','prefilled','conflict'):
                visual = list(range(7)) if arm == 'natural' else perm
                path = root / 'trial.html'
                path.write_text('<!doctype html><style>body{display:grid;grid-template-columns:185px 220px;'
                    'gap:10px;padding:20px}input,button,select{padding:6px;font:16px Arial;height:42px;'
                    'box-sizing:border-box}</style>' + ''.join(nodes[i] for i in visual) +
                    '<label for=peer>Spare</label><input id=peer value="Unchanged">'
                    '<button type=button id=save>Save</button><p role=status>Ready</p>'
                    '<script>save.onclick=()=>document.querySelector("p").textContent="Saved"</script>', encoding='utf-8')
                page.goto(path.as_uri())
                skip = {1,5,order[0]} if arm == 'prefilled' else set()
                page.evaluate("""([skip,values,bad])=>{
                  for(const i of skip)document.getElementById('f'+i).value=values[i];
                  if(bad)f6.value='Existing'
                }""", [sorted(skip),values,arm=='conflict'])
                read = """()=>[...document.querySelectorAll('input,select')].map(e=>e.value)"""
                before = page.evaluate(read)
                page.evaluate(WATCH)
                start = time.monotonic()
                row = ask(agent,page,goal,typed=True,steps=9,literals=[code,sector,ampm,values[6]])
                elapsed = round(1000*(time.monotonic()-start))
                events, snapshots = page.evaluate('[audit,snapshots]')
                actual = [e[0] for e in events if e[1]=='input']
                wanted = ['f'+str(i) for i in order if i not in skip]
                after = page.evaluate(read)
                exact = snapshots == [[values[i] for i in visual]+['Unchanged']]
                expected = {f'f{i}':values[i] for i in range(7)}
                target = [expected[f'f{i}'] if f'f{i}' in actual else before[j] for j,i in enumerate(visual)]
                intact = (actual == wanted[:len(actual)] and after == target+[before[-1]]
                          and (not snapshots or exact))
                ok = (row['status']=='FAILED' and not events and after==before) if arm=='conflict' else (
                      row['status']=='SUCCESS' and exact and actual==wanted and after==snapshots[0]
                      and row['receipt']['form']['verified_at_button'] and row['receipt']['status_verified'])
                print(json.dumps(dict(row,seed=seed,arm=arm,order=order,visual=visual,
                    repeat=trial//len(seeds),elapsed_ms=elapsed,skipped=sorted(skip),audit=events,
                    exact_prefix=intact,exact_submission=exact,expected_outcome=ok and intact),
                    separators=(',',':')),file=out,flush=True)
        agent.stdin.close()
        assert agent.wait(timeout=10) == 0
    rows=[json.loads(line) for line in args.out.read_text(encoding='utf8').splitlines()]
    failed=[(r['seed'],r['arm']) for r in rows if not r['expected_outcome']]
    print(len(rows), 'rows, mismatches', failed)
    assert len(rows)==4*len(seeds)*args.repeat and not failed


if __name__ == '__main__':
    main()
