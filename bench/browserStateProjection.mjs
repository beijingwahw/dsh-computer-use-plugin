// Repeatable application state comparisons across insertions, removals,
// typed scalar replacements, object reordering, and unexpected side effects.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { projectState } = await import(pathToFileURL(resolve(process.argv[2],'autonomy/stateDelta.js')).href);
const text = JSON.stringify;
const key = value => value.replaceAll('~','~0').replaceAll('/','~1');
const scalars = [true,false,null,0,1,2,-9007199254740991,9007199254740991,'','1','a:b', '提醒/邮件', '🌏', 'a~b', 'A\nB'];
const stats = { plans:0, baselines:0, correct:0, conflicts:0, rejected:0 };

for (let seed=0;seed<1000;seed++) {
  const name = 'record~/'+String(seed);
  const path = '/workspaces/'+key(name);
  const start = scalars[seed%scalars.length];
  const after = scalars[(seed+5)%scalars.length];
  const old = { owner:seed, columns:[start,1], remove:'old', area:'fixed' };
  const updated = { area:'fixed', owner:seed, columns:[after,1], added:after };
  const preserved = { any:[true,false,null,42,String(seed)] };
  const pre = { workspaces:{ [name]:old }, preserved };
  const post = { preserved, workspaces:{ [name]:updated } };
  const changes = [
    {pointer:path+'/owner', before:seed, after:seed},
    {pointer:path+'/columns/0', before:start, after},
    {pointer:path+'/added', after},
    {pointer:path+'/remove', before:'old'},
  ];
  if (seed%2) changes.reverse();
  const p=projectState(text(pre),changes);
  assert.equal(p.fields,3);
  stats.plans++;
  assert.equal(p.compare(text(pre,null,2)),'baseline');
  stats.baselines++;
  assert.equal(p.compare(text(post,null,2)),'expected');
  stats.correct++;
  for (const extra of [
    {...post, preserved:{}},
    {...post, irrelevant:true},
    {...post, workspaces:{[name]:{...updated, owner:seed+1}}},
    {...post, workspaces:{[name]:{...updated, removed:'old'}}},
    {...post, workspaces:{[name]:{...updated, columns:[after,'1']}}},
    {...post, workspaces:{[name]:{...updated, columns:[after,1,true]}}},
    {...post, workspaces:{[name]:{...updated, columns:[start,1]}}},
    {workspaces:{[name]:updated}},
  ]) {
    assert.equal(p.compare(text(extra)),'conflict');
    stats.conflicts++;
  }
  const duplicated = changes.concat(changes[0]);
  assert.throws(()=>projectState(text(pre),duplicated));
  assert.throws(()=>projectState(text(post),changes));
  assert.throws(()=>p.compare('{"a":0,"a":1}'));
  stats.rejected+=3;
}
console.log(JSON.stringify(stats));
