import { prepareBrowserClick, type BrowserClick } from '../src/autonomy/browserTarget.ts';
import { Script } from 'node:vm';
import type { PolicyDecision } from '../src/autonomy/policyEngine.ts';
import type { createBrowserGoal } from '../src/autonomy/browserGoal.ts';

export function approveEdit(session:ReturnType<typeof createBrowserGoal>,action:PolicyDecision['action']){
  return session.constitution({check:()=>({allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'ok'})})
    .check(action,{goalText:session.sessionGoal,stepsTaken:session.step,consecutiveNoEffect:0}).allowed;
}

/** Exercise the actual driver and private per-world scope, with just the CDP
 * transport simulated. The same callbacks drive tab and direct form tests. */
export async function preparedEdits(query:BrowserClick,log:(id:number,kind:string)=>void,mode='normal',
  nav?:{kind:'tab'|'section';name:string}){
  const text=query.text;
  const fields=(text??query.choices)!.fields;
  const types=fields.map(f=>f.kind??'textbox');
  const initial=fields.map(()=>false);
  const writes=fields.flatMap((f,i)=>'checked' in f && !f.checked?[]:[i]);
  const url='https://example.invalid/form';
  const proof=(at:number)=>({
    kind:types[writes[at]]??'button',x:.1+at*.25,y:.1,w:.2,h:.1,
    point:{x:100+125*at,y:60,width:500,height:400},
    form:{at,initial,...(text?{domains:types}:{types})},
  });
  const send=async(method:string,p:any={})=>{
    if(method==='Page.getFrameTree')return {frameTree:{frame:{url,id:'frame',loaderId:'loader'}}};
    if(method==='Page.createIsolatedWorld')return {executionContextId:42};
    if(method==='Runtime.evaluate'){
      // Parse the assembled isolated world, including all nested templates.
      new Script(p.expression);
      return {result:{objectId:nav?'watch':'0'}};
    }
    if(method==='Runtime.callFunctionOn'){
      const fn=p.functionDeclaration,i=p.arguments?.[0]?.value;
      const at=Number(p.objectId);
      const obj=(objectId:string)=>({result:{objectId}});
      const ret=(value:unknown)=>({result:{value}});
      if(fn.includes('this.sample()'))return obj(p.objectId==='watch'||mode==='repeat'?'nav':'0');
      if(fn.includes('this.proof'))return ret(p.objectId==='nav'?
        {kind:nav!.kind,x:.1,y:.1,w:.2,h:.1,navigation:{name:nav!.name,index:1,count:2}}:
        proof(mode==='skipped-field'?1:at));
      if(fn.includes('this.preserved(')){
        if(fn.includes('.el}'))return obj(String(16+i));
        return ret({...proof(0),kind:types[i],x:.8+i*.025,w:.02,point:{x:810+i*25,y:60,width:1000,height:400}});
      }
      if(fn.includes('this.plannedNode('))return obj(String(10+i));
      if(fn.includes('this.plannedProof('))return ret(proof(i));
      if(fn.includes('this.node'))return obj(String(p.objectId==='nav'?9:10+at));
      if(fn.includes('this.current()')||fn.includes('this.close()'))return ret(true);
      if(fn.includes('this.edit(')||fn.includes('this.commit(')){
        if(p.objectId==='nav')log(-1,nav!.kind);
        else log(at,proof(at).kind);
        return ret(mode==='loss'||mode==='lost'?'uncertain':'observed');
      }
      if(fn.includes('this.confirm()'))return ret(mode==='unstable'||mode==='conflict'?'conflict':true);
      if(fn.includes('this.next()')){
        if(mode==='missing')return {result:{type:'undefined'}};
        if(mode==='broken')throw Error('Detached');
        if(p.objectId==='nav')return obj('watchForm');
        return obj(mode==='drift'?'0':String(at+1));
      }
    }
    if(method==='DOM.describeNode')return {node:{backendNodeId:Number(p.objectId)}};
    if(method==='DOM.resolveNode')return {object:{objectId:'main'}};
    if(method==='DOMDebugger.getEventListeners')return {listeners:[]};
    if(method==='DOM.getNodeForLocation')return {frameId:'frame',backendNodeId:p.x>=800?16+Math.round((p.x-810)/25):10+Math.round((p.x-100)/125)};
    if(method==='Accessibility.getPartialAXTree'){
      const i=p.backendNodeId-10;
      const slot=i>=6?i-6:writes[i];
      return {nodes:[{backendDOMNodeId:p.backendNodeId,ignored:false,role:{value:types[slot]??'button'},
        name:{value:fields[slot]?.label??query.label},properties:[]}]};
    }
    if(method==='Runtime.releaseObjectGroup')return {};
    throw new Error(method+' '+p.functionDeclaration);
  };
  return prepareBrowserClick(text?{...query,reachCheck:true}:query,url,send,3000,()=>false);
}
