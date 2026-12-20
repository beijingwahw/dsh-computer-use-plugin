import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {parseCalendar,validCalendar,nextMonth,type CalendarQuery,type CalendarReading} from '../src/autonomy/browserCalendar.ts';
import {calendarWorld} from '../src/autonomy/browserCalendarWorld.ts';
import {calendarBinding,prepareCalendar} from '../src/autonomy/browserCalendarDriver.ts';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick} from '../src/autonomy/browserTarget.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';

const goal='Select 02/29/2028 as the date and hit submit.';
const query=parseCalendar(goal,'mdy')!;
const q=query.calendar;

function grid(y:number,m:number,first=0):CalendarReading{
  const start=new Date(Date.UTC(y,m-1,1)),n=new Date(Date.UTC(y,m,0)).getUTCDate();
  const offset=(start.getUTCDay()+7-first)%7;
  const days='Su Mo Tu We Th Fr Sa'.split(' ');
  const cells=Array.from({length:Math.ceil((n+offset)/7)},(_,i)=>Array.from({length:7},(_,j)=>{
    const d=i*7+j+1-offset;
    return d>0&&d<=n?String(d):'';
  }));
  return {year:String(y),month:m+'月',week:days.map((_,i)=>days[(first+i)%7]),cells};
}

test('calendar grammar needs an explicit slash convention, a valid date and a named final action',()=>{
  new Script('('+calendarWorld+')');
  assert.deepEqual(parseBrowserGoal(goal,'mdy'),query);
  assert.deepEqual(q,{iso:'2028-02-29',order:'mdy'});
  assert.equal(parseCalendar('选择日期「2028年2月29日」，点击「应用」。')?.calendar.iso,q.iso);
  assert.equal(parseCalendar('Choose 2028-02-29 from the calendar and click Apply.')?.calendar.order,'iso');
  assert.equal(parseCalendar(goal),null);
  assert.equal(parseCalendar(goal,'dmy'),null);
  assert.equal(parseCalendar(goal.replace('02/29','02/04'),'dmy')?.calendar.iso,'2028-04-02');
  for(const bad of [goal+' again',goal+'\n',goal.replace('2028','2100'),goal.replace('submit','Pay'),
    '选择日期「2028-02-29，点击「提交」。','选择日期2028-02-29」，点击「提交」。',
    'Choose 2028-03-01 from the calendar','Select 2028-00-25 as the date and hit Submit.'])
    assert.equal(parseCalendar(bad,'mdy'),null,bad);
  for(const bad of [null,[],{},Object.create(q),{...q,order:'auto'},{...q,iso:'2028-02-30'},{...q,slot:3}])
    assert.equal(validCalendar(bad as CalendarQuery),false);
});

test('every Gregorian month in a 400-year cycle selects the final valid slot, including rotated week headers',()=>{
  for(let y=1800;y<2200;y++)for(let m=1;m<=12;m++){
    const g=grid(y,m,(m+y)%7),d=new Date(Date.UTC(y,m,0));
    const move=nextMonth({...q,iso:d.toISOString().slice(0,10)},g);
    assert.ok(move&&Object.isFrozen(move));
    assert.equal(move.stage,'pick');
    assert.equal(g.cells.flat()[move.slot],String(d.getUTCDate()));
    assert.equal(move.remaining,2);
  }
});

test('the successor must advance one month in the requested direction with a coherent complete grid',()=>{
  for(const sign of [-1,1]){
    let prior;
    for(let n=18;n>=0;n--){
      const d=new Date(Date.UTC(2028,1+n*sign,1));
      const g=grid(d.getUTCFullYear(),d.getUTCMonth()+1);
      const move=nextMonth(q,g,prior);
      assert.ok(move);
      assert.equal(move.stage,n?sign===1?'previous':'next':'pick');
      assert.equal(move.remaining,n+2);
      assert.equal(nextMonth(q,g,move),null);
      prior=move;
    }
  }
  const g=grid(2028,2);
  const p=nextMonth(q,grid(2027,12))!;
  assert.equal(nextMonth(q,g,p),null);
  assert.equal(nextMonth(q,grid(2027,11),p),null);
  assert.equal(nextMonth(q,grid(2029,9)),null);
  for(const change of [(r:CalendarReading)=>r.week.reverse(),(r:CalendarReading)=>r.cells.pop(),
    (r:CalendarReading)=>r.cells[0].shift(),(r:CalendarReading)=>r.cells[1][3]='29',
    (r:CalendarReading)=>r.cells[0][0]='31',(r:CalendarReading)=>r.year='2029',
    (r:CalendarReading)=>r.month='02月',(r:CalendarReading)=>r.week[2]='日']){
    const b=structuredClone(g);
    change(b);
    assert.equal(nextMonth(q,b),null);
  }
});

async function fixture(fault=''){
  const sent:string[]=[];
  let live=true,phase='open',samples=0;
  const reading=grid(2028,2),value=()=>phase==='submit'?(fault==='wrong'?'02/28/2028':'02/29/2028'):'';
  const box=(y:number)=>({x:.1,y:y/100,w:.6,h:.2,point:{x:40,y:y+10,width:100,height:100}});
  const end={...box(70),kind:'button'};
  const id=()=>phase==='open'?1:phase==='submit'?2:3;
  const a=await prepareCalendar(q,'Submit',{
    live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0)},async release(){live=false},
    async request(_,p){sent.push(String(p?.type));if(fault===p?.type)throw Error();return {}},
    async paint(){return fault!=='overlay'},
    async pin(i){
      const n=[1,2,id(),id(),id(),4,5,6,7][i];
      return {id:n,events:n===1?['focus']:['click'],verify:async()=>fault!=='changed'||sent.length===0};
    },
    async ax(n){
      const name=['','','Submit','29','','','2月','2028'][n];
      const role=n===1?'textbox':n>=6?'StaticText':'button';
      return [{ignored:false,backendDOMNodeId:n,role:{value:role},name:{value:name},value:{value:value()},
        properties:n===1?[{name:'readonly',value:{value:fault!=='writable'}}]:[]}];
    },
    async stage(method,...args){
      if(method==='sample'){
        phase=String(args[0]);
        samples++;
        return {caption:'',value:value(),...(phase==='read'?{reading,bounds:[fault==='unstable'?samples:0]}:{})};
      }
      if(method==='offer')return {caption:'',value:value(),legacy:false,child:false,parent:false,
        role:phase==='open'?'textbox':'button',name:phase==='open'?'':phase==='read'?'29':'Submit',
        proof:phase==='open'?{...box(10),kind:'textbox'}:phase==='read'?{...box(40),kind:'button'}:end,
        terminal:end,titles:phase==='read'?[[10,10],[20,10]]:[],...(phase==='read'?{reading,bounds:[0]}:{})};
      if(method==='mouse'&&args[0]==='finish')return {event:'observed',trusted:true,x:40,y:phase==='open'?20:phase==='read'?50:80,elapsed:null};
      return true;
    }
  });
  return {a,sent};
}

test('a calendar capability is bound to its query, host convention, role, step limit and live transport',async()=>{
  const {a,sent}=await fixture();
  const session=createBrowserGoal(goal,query,a,Infinity,undefined,3,undefined,'mdy');
  assert.equal(session.canOffer(),true);
  assert.equal(createBrowserGoal(goal,query,a,Infinity).canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,a,Infinity,undefined,2,undefined,'mdy').canOffer(),false);
  assert.equal(createBrowserGoal(goal,{...query,sole:true},a,Infinity,undefined,3,undefined,'mdy').canOffer(),false);
  assert.equal(createBrowserGoal(goal,query,{...a},Infinity,undefined,3,undefined,'mdy').canOffer(),false);
  for(const extra of [{},{reachCheck:true},{reachCheck:true,nativeInput:true,sole:true as const},
    {reachCheck:true,nativeInput:true,label:'Save'},{reachCheck:true,nativeInput:true,expectedStatus:'ok'}])
    await assert.rejects(prepareBrowserClick({...query,...extra},'file:///calendar.html',async()=>{sent.push('bad');return {}},1000,()=>false));
  assert.deepEqual(sent,[]);
  await a.release();
  assert.equal(session.canOffer(),false);
  assert.equal(calendarBinding(a,q,'Submit'),undefined);
  for(const bad of ['overlay','writable'])await assert.rejects(fixture(bad));
});

test('lost replies and handler changes consume one offer with at most a single release',async()=>{
  for(const bad of ['mousePressed','mouseReleased','changed']){
    const {a,sent}=await fixture(bad);
    assert.equal(await a.activate(()=>{}),'uncertain');
    assert.equal(await a.activate(()=>assert.fail('retry')),'refused');
    assert.equal((await a.followUp!()).confirmed,false);
    assert.deepEqual(sent,['mousePressed','mouseReleased']);
  }
});

test('a moving grid never authorizes a day even when all visible day labels agree',async()=>{
  const {a,sent}=await fixture('unstable');
  assert.equal(await a.activate(()=>{}),'observed');
  await assert.rejects(a.followUp!());
  assert.deepEqual(sent,['mousePressed','mouseReleased']);
});

test('only a verified pick can lead to a second authorization for submit',async()=>{
  for(const bad of ['wrong','']){
    const {a,sent}=await fixture(bad);
    const s=createBrowserGoal(goal,query,a,Infinity,undefined,3,undefined,'mdy');
    for(let i=0;i<(bad?2:3);i++){
      const ctx={spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},snapshot:{width:400,height:250,popups:[]},
        history:Array(i).fill({})} as unknown as PolicyContext;
      assert.equal(s.proves(s.criterion),false);
      const {action}=await s.decide(ctx);
      const gate=s.constitution({check(a){return {allowed:a.target!.label!=='Submit',requiresApproval:false,reason:'',riskTier:'sensitive'}}});
      assert.equal(gate.check(action,{goalText:s.sessionGoal} as Parameters<typeof gate.check>[1]).allowed,false);
      assert.equal(await s.activate(()=>{}),i===2?'observed':i===1&&bad?'incomplete':'advanced');
      if(i===0)assert.equal(s.verifiedSequenceCount(i),1);
    }
    assert.equal(s.proves(s.criterion),!bad);
    assert.equal(s.report().calendar?.verified_at_submit,!bad);
    assert.equal(sent.length,bad?4:6);
  }
});
