import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as source from '../src/autonomy/policyEngine';
import type { SnapshotElement } from '../src/autonomy/worldSnapshot';

const release: typeof source = createRequire(import.meta.url)('../dist/autonomy/policyEngine.js');
function item(label:string,x:number,y:number,role='button',interactive:boolean|null=true): SnapshotElement {
  return {label,role,interactive,confidence:0.97,source:'local',
    bbox:{x0:x,y0:y,x1:x+80,y1:y+20}, center:{x:x+40,y:y+10}};
}
const word = (label:string,x:number,y=10) => item(label,x,y,'unknown',null);

for (const [version, {PolicyEngine}] of Object.entries({source, release})) {
  const decide = async (goal:string,elements:SnapshotElement[],first=goal) => {
    const {action} = await new PolicyEngine({useVlmWhenUncertain:false}).decide({
      spec:{goal,successCriteria:[first]},snapshot:{elements,width:2000,height:1000,textDigest:'',popups:[]},
      goal:{},history:[],
    } as unknown as source.PolicyContext);
    return action.kind === 'click' ? action.target?.center : null;
  };
  test(version+' | weak text permits one budgeted inspection and cannot itself trigger a click',async()=>{
    const engine = new PolicyEngine({useVlmWhenUncertain:false});
    const weak={...word('打印',130),confidence:0.46};
    const make=(goal:string)=>({
      spec:{goal, successCriteria:[goal]},goal:{},history:[],
      snapshot:{elements:[weak],width:800,height:500,textDigest:'',popups:[]},
    } as unknown as source.PolicyContext);
    const ctx=make('打印完成');
    const {action}=await engine.decide(ctx);
    assert.equal(action.kind,'inspect');
    assert.deepEqual(action.payload?.region,weak.bbox);
    ctx.history.push({action,outcome:'no_effect'});
    assert.equal((await engine.decide(ctx)).action.kind,'escalate');
    const spent=make('打印完成');
    spent.observationBudget={version:1,enabled:true,secretSafe:true,remainingActions:0} as source.PolicyContext['observationBudget'];
    assert.equal((await engine.decide(spent)).action.payload?.reason,'observation-budget');
    assert.equal((await engine.decide(make('Click "打印"'))).action.kind,'escalate');
    assert.equal((await engine.decide(make('预览完成'))).action.kind,'escalate');
    assert.equal(await decide('Click "出口标记"',[word('出口标牌',30)]),null);
    assert.equal(await decide('出口标记',[word('入口标牌',30)]),null);
    assert.equal(await decide('出口标记',[word('出口标牌',30)]),null);
    assert.deepEqual(await decide('出口标记',[word('出口标牌',30),word('出口标记',230)]),word('出口标记',230).center);
  });
  test(version+' | unquoted select and choose captions keep visible UI requests on the click path',async()=>{
    const sans=word('Sans',820,495), bold=word('Bold',906,494);
    assert.deepEqual(await decide('Select Sans Bold in the font chooser for the review notes.',[sans,bold]),sans.center);
    const item=word('Northstar briefing',300,200);
    assert.deepEqual(await decide('Choose the Northstar briefing in the playlist.',[item]),item.center);
  });
  test(version+' | ordinal positions follow one complete row, including disabled peers',async()=>{
    const a=item('Test',40,50), b=item('Test',140,50), c=item('Test',340,50);
    for (const goal of ['Click the second "Test" button from the left.',
      '从右往左点第二个“Test”按钮。','三个“Test”按钮里只点中间那个。',
      'Click the middle of the three buttons marked "Test".']) {
      assert.deepEqual(await decide(goal,[c,b,{...a,interactive:false}]),b.center,goal);
      assert.equal(await decide(goal,[b,a,{...c,interactive:true,bbox:b.bbox,center:b.center}]),null,goal);
      assert.equal(await decide(goal,[c,{...b,interactive:false},a]),null,goal);
      assert.equal(await decide(goal,[c,b,item('Test',40,130)]),null,goal);
      assert.equal(await decide(goal,[c,b,word('Test',40,50)]),null,goal);
    }
    assert.equal(await decide('三个“Test”按钮里只点中间那个。',[a,b]),null);
    assert.equal(await decide('Click the third “Test” button from the left.',[b,a]),null);
    assert.equal(await decide('从左往右点第三个“Test”按钮。',[b,a],'Click "Test"'),null);
  });
  test(version+' | unequal column and unsupported conditions cannot fall through to ranking',async()=>{
    const a=item('试听',40,35),b=item('试听',40,95),c=item('试听',40,170);
    assert.deepEqual(await decide('从下往上点击第二个“试听”按钮。',[c,b,a]),b.center);
    assert.deepEqual(await decide('Click the last matching "试听" button, reading from top to bottom.',[b,c,a]),c.center);
    assert.equal(await decide('从上往下点第四个“试听”按钮，不够四个就停。',[c,a,b]),null);
    assert.equal(await decide('从上往下点第四个“试听”按钮，不够四个就停。',[a],'Click "试听"'),null);
    assert.equal(await decide('从上往下点第二个“试听”按钮，不够三个就停。',[b,c,a]),null);
    assert.equal(await decide('从上往下点第二个“试听”按钮，只在已验证时。',[a,b]),null);
  });
  test(version+' | descriptive clicks retain type, full label, and filename extensions',async()=>{
    const tab=item('周报',40,90,'tab'),link=item('周报',40,120,'link');
    assert.deepEqual(await decide('请点开“周报”这个选项卡。',[link,tab]),tab.center);
    assert.equal(await decide('点开“周报”这个选项卡。',[link]),null);
    assert.deepEqual(await decide('Click the link to the 周报.',[tab,link]),link.center);
    const field=item('User name',30,120,'input'),button=item('User name',30,160);
    for (const goal of ['Click the User name text field.','Click inside the User name field so I can type.']) {
      assert.deepEqual(await decide(goal,[button,field]),field.center,goal);
      assert.equal(await decide(goal,[button]),null,goal);
    }
    for (const goal of ['Click the filename “报告 2.txt”.','点一下名为“报告 2.txt”的文件。']) {
      const doc=item('报告 2.txt',30,150,'link'),backup=item('报告 2.txt.bak',30,200,'link');
      assert.deepEqual(await decide(goal,[backup,doc]),doc.center,goal);
      assert.equal(await decide(goal,[backup]),null);
    }
    const head=word('Zoom',25),tail=word('out',110);
    for (const goal of ['Click the words “Zoom out” on the page.','点页面上写着“Zoom out”的地方。','Click where it says Zoom out.']) {
      assert.deepEqual(await decide(goal,[tail,head]),head.center,goal);
      assert.equal(await decide(goal,[tail,head,word('now',195)]),null);
    }
  });
  test(version+' | contextual target requires an isolated, unambiguous caption',async()=>{
    const target=word('Outline',120);
    for (const goal of ['Select Outline in the display list.', 'Open the Outline page to review the notes.',
      'Choose Outline as the display style.', 'Mark Outline as a default.']) {
      assert.deepEqual(await decide(goal,[target,word('Display',30,80)]),target.center,goal);
      assert.equal(await decide(goal,[target,word('Preview',210)]),null);
      assert.equal(await decide(goal,[target,word('Outline',120,80)]),null);
    }
    assert.equal(await decide('Choose Outline or Cancel as the display style.',[target]),null);
    assert.equal(await decide('Open the Outline page to delete the notes.',[target]),null);
    assert.equal(await decide('Open the Outline sheet.',[target]),null);
    assert.deepEqual(await decide('Browse for the archive.',[word('Browse',115)]),word('Browse',115).center);
    assert.equal(await decide('Edit this entry.',[word('Edit',115),word('Edit',250)]),null);
    assert.equal(await decide('Edit this entry and publish it.',[word('Edit',115)]),null);
  });
}
