import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {parsePanelAction,safePanelPrompt,unsafePanelText,validPanelAction} from '../src/autonomy/browserPanelAction.ts';
import {parseBrowserGoal,createBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick,panelStep,type BrowserClick} from '../src/autonomy/browserTarget.ts';
import {createAutonomousRunTool} from '../src/tools/autonomousRun.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';
import type {Config} from '../src/config.ts';
import type {WebBrowserTransport} from '../src/autonomy/webBrowser.ts';

const page='https://example.invalid/profile';
const goal='Switch to tab "Review", then click button "Next".';
const query={role:'button',label:'Next',panel:{kind:'tabs',name:'Review',button:'Next'}} as const;
const native={...query,reachCheck:true,nativeInput:true};

test('panel goals express a transition, distinct from within-panel search and generic buttons',()=>{
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.deepEqual(parseBrowserGoal('切换到「Review」标签页，然后点击「Next」按钮。'),query);
  assert.deepEqual(parsePanelAction('Expand the section below and click submit.')?.panel,{kind:'sections',button:'Submit'});
  assert.deepEqual(parsePanelAction('展开「详情」折叠区。')?.panel,{kind:'sections',name:'详情'});
  assert.deepEqual(parsePanelAction('Click on Tab #3.')?.panel,{kind:'tabs',name:'Tab #3'});
  assert.equal(parseBrowserGoal('In tab "Review", click button "Next".')?.route?.within,'Review');
  assert.equal(parseBrowserGoal('Click button "Next".')?.panel,undefined);
  for(const s of ['Switch to tab "Review" twice.','Expand','Expand section "".','Open tab " Review".',
    'Expand section, click everything','Click on Tab #0.','Switch to tab "a\u200bb".',
    'Switch to tab "Review", then click button "Next", then click button "Yes".'])assert.equal(parseBrowserGoal(s),null,s);
  assert.ok(!validPanelAction({kind:'tabs'},'Expand section'));
  assert.ok(!validPanelAction({...query.panel,role:'link'} as typeof query.panel,'Next'));
  assert.ok(!validPanelAction(query.panel,'Other'));
  assert.ok(unsafePanelText('Ｄｅｌｅｔｅ'));
  assert.ok(safePanelPrompt('Details Next'));
  for(const s of [null,{},'','a'.repeat(4097),'Transfer funds','Delete archive'])assert.ok(!safePanelPrompt(s));
});

function fixture(fault=''){
  const events:string[]=[];
  const env={released:0,stopped:false,reads:0};
  const point={x:100,y:80,width:500,height:200};
  const box={x:.1,y:.2,w:.2,h:.4,point};
  const port:WebBrowserTransport={
    async request(method,p={}){
      env.reads++;
      const button=p.objectId==='button';
      const obj=(objectId:string)=>({result:{objectId}});
      const val=(value:unknown)=>({result:{value}});
      if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',loaderId:'doc',url:page}}};
      if(method==='Page.createIsolatedWorld')return {executionContextId:4};
      if(method==='Runtime.evaluate'){new Script(String(p.expression));return obj('header')}
      if(method==='Runtime.releaseObjectGroup'){env.released++;return {}}
      if(method==='Runtime.callFunctionOn'){
        const fn=String(p.functionDeclaration);
        if(fn.includes('this.panelHeader'))return obj('h');
        if(fn.includes('this.panelBody'))return obj('p');
        if(fn.includes('this.panelDepth'))return val(fault==='depth'?9:1);
        if(fn.includes('this.panelParent'))return obj(button?'p':'group');
        if(fn.includes('this.panelEvidence'))return val({modern:false,name:fault==='title'?'Other':'Review'});
        if(fn.includes('this.panelPrompt'))return val(fault==='danger'?'Delete this?':'Next');
        if(fn.includes('this.panelActive'))return val(fault!=='revert');
        if(fn.includes('this.proof'))return val(button?{...box,kind:'button'}:
          {...box,kind:'tab',navigation:{name:'Review',index:1,count:2}});
        if(fn.includes('this.current'))return val(true);
        if(fn.includes('this.node'))return obj(button?'b':'h');
        if(fn.includes('this===f'))return val(true);
        if(fn.includes('this.mouse')){
          const phase=(p.arguments as {value:string}[])[0].value;
          return val(phase==='finish'?{event:'observed',trusted:true,x:100,y:80,elapsed:null}:true);
        }
        if(fn.includes('this.confirm'))return val(fault==='conflict'?'conflict':true);
        if(fn.includes('this.next'))return obj('watch');
        if(fn.includes('this.sample'))return fault==='missing'?val(null):obj('button');
        if(fn.includes('this.close')){env.stopped=true;return {}}
      }
      if(method==='DOM.describeNode')return {node:{backendNodeId:({h:7,p:9,b:10,group:11} as Record<string,number>)[String(p.objectId)]}};
      if(method==='DOM.resolveNode')return {object:{objectId:String(p.backendNodeId)}};
      if(method==='DOMDebugger.getEventListeners'){
        const id=Number(p.objectId);
        const direct=id===7||id===10;
        assert.equal(p.depth,direct?-1:1);
        const bad=id===11 && (fault==='ancestor'||fault==='late' && events.length===1) ||
          id===9 && fault==='button-parent' && events.length===3;
        return {listeners:direct||bad?[{type:'click',backendNodeId:id,handler:{objectId:'listener'}}]:[]};
      }
      if(method==='Accessibility.getPartialAXTree'){
        const id=p.backendNodeId;
        const active=events.length>=2||fault==='race' && events.length===1;
        return {nodes:[{backendDOMNodeId:id,ignored:false,properties:id===7?[{name:'selected',value:{value:active}}]:[],
          role:{value:id===7?'tab':id===9?'tabpanel':'button'},
          name:{value:id===10?'Next':id===9&&fault==='panel-name'?'Other':'Review'}}]};
      }
      if(method==='DOM.getNodeForLocation')return {frameId:'main',backendNodeId:events.length>=2?10:7};
      if(method==='Input.dispatchMouseEvent'){events.push(p.type+' '+p.x);return {}}
      throw Error('Unexpected '+method);
    },async close(){},
  };
  return {events,env,open:(q:BrowserClick=native)=>prepareBrowserClick(q,page,port.request,1500,()=>false)};
}
const ctx=(criterion:string,step=0)=>({spec:{goal,successCriteria:[criterion]},
  snapshot:{width:500,height:200,popups:[]},history:Array(step).fill({})} as unknown as PolicyContext);

test('reject mixed permissions and forged capabilities before any input',async()=>{
  const f=fixture();
  for(const q of [query,{...native,expectedStatus:'OK'},{...native,route:{kind:'tabs' as const}},
    {...native,dialog:{close:false}},{...native,nativeInput:false},{...native,reachCheck:false}]){
    await assert.rejects(f.open(q),/Invalid browser target request/);
  }
  assert.equal(f.env.reads,0);
  const a=await f.open();
  assert.equal(panelStep(a,query.panel,'Next'),0);
  assert.ok(!createBrowserGoal(goal,query,a,Infinity,undefined,1).canOffer());
  assert.ok(!createBrowserGoal(goal,query,{...a},Infinity).canOffer());
  assert.ok(!createBrowserGoal('Switch to tab "Review".',query,a,Infinity).canOffer());
  assert.ok(!createBrowserGoal('Click button "Next".',{role:'button',label:'Next'},a,Infinity).canOffer());
  const s=createBrowserGoal(goal,query,a,Infinity);
  const {action}=await s.decide(ctx(s.criterion));
  const policy=s.constitution({check(){return {allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'ok'}}});
  const context={goalText:goal} as Parameters<typeof policy.check>[1];
  assert.ok(policy.check(action,context).allowed);
  for(const bad of [{...action,target:{...action.target!,center:{x:90,y:80}}},{...action,payload:{...action.payload,presses:2}},
    {...action,payload:{...action.payload,evidence:'button'}}]){
    assert.ok(!s.validBoundAction(bad));
    assert.ok(!policy.check(bad,context).allowed);
  }
  await a.release();
  assert.equal(panelStep(a,query.panel,'Next'),null);
  assert.equal(await s.activate(()=>{}),'refused');
  assert.deepEqual(f.events,[]);
  assert.equal(f.env.released,1);
  assert.ok(f.env.stopped);
});

test('an active panel is an intermediate observation, the next action requires a new offer',async()=>{
  for(const fault of ['','button-parent']){
    const f=fixture(fault),a=await f.open();
    const s=createBrowserGoal(goal,query,a,Infinity);
    const act=await s.decide(ctx(s.criterion));
    assert.equal(act.action.target?.label,'Review');
    assert.equal(await s.activate(()=>{}),'advanced');
    assert.equal(s.verifiedSequenceCount(0),1);
    assert.ok(s.report().panel?.active_verified);
    assert.ok(!s.proves(s.criterion));
    assert.equal(await s.activate(()=>{}),'refused');
    const next=await s.decide(ctx(s.criterion,1));
    assert.equal(next.action.target?.label,'Next');
    assert.equal(await s.activate(()=>{}),fault?'uncertain':'observed');
    assert.equal(s.proves(s.criterion),!fault);
    assert.equal(s.report().panel?.entries[1].verified,!fault);
    assert.deepEqual(f.events,['mousePressed 100','mouseReleased 100','mousePressed 100',fault?'mouseReleased -8':'mouseReleased 100']);
    await a.release();
  }
});

test('mismatched state, event path and late reversals stop at the last verified step',async()=>{
  for(const fault of ['ancestor','title','depth']){
    const f=fixture(fault);
    await assert.rejects(f.open());
    assert.deepEqual(f.events,[]);
    assert.equal(f.env.released,1);
  }
  for(const fault of ['late','race','panel-name','danger','revert','conflict','missing']){
    const f=fixture(fault),a=await f.open();
    const s=createBrowserGoal(goal,query,a,Infinity);
    await s.decide(ctx(s.criterion));
    const cleanup=['race','late'].includes(fault);
    assert.equal(await s.activate(()=>{}),cleanup?'uncertain':'incomplete');
    assert.equal(s.report().panel?.active_verified,['danger','missing'].includes(fault));
    assert.ok(!s.proves(s.criterion));
    assert.equal(await s.activate(()=>{}),'refused');
    assert.deepEqual(f.events,['mousePressed 100',cleanup?'mouseReleased -8':'mouseReleased 100']);
    await a.release();
  }
});

test('the tool cannot enable panel or sequence permissions, even for an otherwise valid request',async()=>{
  const grants={autonomyBrowserPanelActions:true,autonomyBrowserExplore:true,autonomyBrowserSequence:true};
  for(const name of Object.keys(grants)){
    let calls=0;
    const tool=createAutonomousRunTool({autonomyEnabled:true,...grants,[name]:false} as Config,{
      webBrowserDriver:{endpoint:'http://127.0.0.1:1',targetId:'a',expectedPageUrl:page,
        fetch:async()=>{calls++;throw Error('unexpected');}},
    });
    assert.equal(JSON.parse(await tool.execute({goal,browser_goal:'execute',...grants})).status,'FAILED');
    assert.equal(calls,0);
  }
});
