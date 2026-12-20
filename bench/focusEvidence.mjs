// Two independent checks. Replay a combined decision without a service,
// or measure the incremental focus view on a frozen disagreement cohort.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const load = file => import(pathToFileURL(resolve(process.argv[2],file)).href);
const { locateScreenTarget, isPointEndpoint } = await load('vlm/pointGrounding.js');
const { getSharp } = await load('_legacyDeps.js');
const { focusView } = await load('vlm/focusView.js');
const hash = body => createHash('sha256').update(body).digest('hex');
const live = globalThis.fetch;
const offline = 'http://127.0.0.1:17271/v1/chat/completions';
const out = value => process.stdout.write(JSON.stringify(value) + '\n');

for await (const line of createInterface({ input:process.stdin, crlfDelay:Infinity })) {
  const { image, instruction: target, saved, proposal, size, replay } = JSON.parse(line);
  const buffer = Buffer.from(image,'base64');
  const endpoint = saved || replay ? offline : process.env.DSH_POINT_ENDPOINT;
  assert(isPointEndpoint(endpoint));
  const config = { endpoint, target, timeoutMs:30000 };
  try {
    let calls = 0;
    if (saved) {
      assert.equal(saved.frame,hash(buffer));
      assert.equal(saved.instruction,hash(target));
      const recovered = saved.context.evidence === 'context-agreement';
      const trace = recovered ? [...saved.base,...saved.extra] : saved.base;
      globalThis.fetch = async (url, init) => {
        const record = trace[calls++];
        assert.equal(url,endpoint);
        assert.equal(record.digest,hash(init.body));
        return Response.json({choices:[{finish_reason:'stop',message:{content:record.text}}]});
      };
      const r = await locateScreenTarget(buffer,{...config,verify:'consensus'});
      assert.equal(trace.length,calls);
      const output = r.ok ? [r.point.x,r.point.y] : r.reason;
      const expected = recovered ? saved.focus : saved.context;
      assert.deepEqual(output,expected.output);
      const evidence = r.evidence ?? null;
      assert.equal(evidence,recovered && r.ok ? 'consensus-agreement' : expected.evidence);
      out({output,calls,evidence});
      continue;
    }

    const sharp = await getSharp();
    const { width,height } = await sharp(buffer).metadata();
    assert.deepEqual([width,height],size);
    const point = {x:proposal[0],y:proposal[1]};
    const view = await focusView(sharp,buffer,width,height,point,AbortSignal.timeout(30000));
    if (!view) {
      out({frame:hash(buffer), output:'frame', calls});
      continue;
    }
    let sample;
    globalThis.fetch = async (url, init) => {
      assert.equal(++calls,1);
      assert.equal(url,endpoint);
      const digest = hash(init.body);
      if (replay) {
        assert.equal(digest,replay.sample.digest);
        sample = replay.sample;
      } else {
        const res = await live(url,init);
        assert(res.ok);
        const {choices} = await res.json();
        assert(choices.length===1 && choices[0].finish_reason==='stop' && choices[0].message.tool_calls==null);
        sample = {digest,text:choices[0].message.content};
      }
      return Response.json({choices:[{finish_reason:'stop',message:{content:sample.text}}]});
    };
    const result = await locateScreenTarget(view.png,{...config,verify:false});
    assert(result.ok || result.reason==='refused');
    const distance = Math.min(24,Math.max(4,Math.min(width,height)*.015));
    const output = result.ok ? view.confirms(result.point,distance) ? proposal : 'disagreement' : result.reason;
    out({frame:hash(buffer),output,calls,sample});
  } finally { globalThis.fetch=live; }
}
