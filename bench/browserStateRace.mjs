import assert from 'node:assert/strict';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const { bindBrowserState } = await import(pathToFileURL(resolve(process.argv[2],'autonomy/browserState.js')).href);
const dir = await fs.mkdtemp(join(tmpdir(),'state-read-'));
const goal = 'Click button "Save"';
const page = 'https://example.invalid/local';
const file = join(dir,'snapshot.json'), plan = join(dir,'plan.json');
const change = { pointer:'/saved',before:false,after:true };
const base = { version:1, goal, pageUrl:page, stateFile:file, changes:[change] };
const open = fs.open;
try {
  for (const mode of ['stable-update','before','post-state','post-plan','stale','conflicting']) {
    const stage = mode==='before' ? 'preflight' : 'final';
    await fs.writeFile(file,'{"saved":false}');
    await fs.writeFile(plan,JSON.stringify(base));
    const state=await bindBrowserState(plan,undefined,goal,page,performance.now()+10000,'isolated');
    assert.ok(state);
    const replace = async (path,data) => {
      await fs.writeFile(path+'.tmp',data);
      await fs.rename(path+'.tmp',path);
    };
    let injections=0;
    try {
      if (stage==='final') {
        assert.equal(await state.preflight(),true);
        if (mode==='stable-update'||mode==='post-plan') await replace(file,'{"saved":true}');
      }
      // Exactly between the first stat and open on this temporary fixture.
      const watched = mode==='post-plan' ? plan : file;
      fs.open=async function(path,...args){
        if (path===watched && mode!=='stable-update' && injections===0) {
          injections++;
          await replace(path, mode==='post-plan' ? '{}' : mode==='stale' ? '{"saved":false}' :
             mode==='conflicting' ? '{"saved":true,"extra":true}' : '{"saved":true}');
        }
        return open.call(fs,path,...args);
      };
      syncBuiltinESMExports();
      if (stage==='preflight') assert.equal(await state.preflight(),false);
      else await state.reconcile();
      const receipt=state.report();
      console.log(JSON.stringify({mode,stage,injections,receipt}));
      assert.equal(injections,mode==='stable-update'?0:1);
      assert.equal(receipt.status,mode==='stable-update'?'matched':'unavailable');
    } finally {
      fs.open=open;
      syncBuiltinESMExports();
      state.close();
    }
  }
} finally {
  await fs.rm(dir,{recursive:true,force:true});
}
