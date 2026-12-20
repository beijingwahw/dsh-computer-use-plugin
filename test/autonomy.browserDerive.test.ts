import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { derive, parseCalculation, validCalculation, type Calculation } from '../src/autonomy/browserDerive.ts';
import { derivedSource } from '../src/autonomy/browserDeriveWorld.ts';
import { parseBrowserGoal, createBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { bindTransfer, validTransfer, type BrowserTransfer } from '../src/autonomy/browserTransfer.ts';
import { projectTransfer } from '../src/autonomy/stateDelta.ts';
import { validBrowserText } from '../src/autonomy/browserText.ts';
import type { PreparedBrowserClick } from '../src/autonomy/browserTarget.ts';

const solve:Calculation={from:'expression',op:'solve'};
const math:Calculation={from:'expression',op:'calculate'};
const total:Calculation={from:'column',column:'Hours',op:'sum'};
const calc=(s:string)=>derive(math,[s]);
const solution=(s:string)=>derive(solve,[s]);
const q:BrowserTransfer={source:'derived',program:total,target:'Total'};
const named='Calculate the sum of column "Hours" and enter it into "Total" and press "Apply".';

test('computations are closed over immutable operations and their arguments',()=>{
  new Script(derivedSource);
  assert.deepEqual(parseBrowserGoal(named),{role:'button',label:'Apply',transfer:q});
  assert.deepEqual(parseBrowserGoal('计算「Hours」列的总和，填入「Total」，然后点击「保存」。')?.transfer,q);
  assert.deepEqual(parseBrowserGoal('Solve for x and type your answer into the textbox. Press Submit when done.')?.transfer,
    {source:'derived',program:solve,target:''});
  assert.deepEqual(parseBrowserGoal('解出x，将结果填入「答案」，点击「核对」。')?.transfer,
    {source:'derived',program:solve,target:'答案'});
  assert.deepEqual(parseBrowserGoal('将段落中的第12个单词填入文本框，点击「下一步」。')?.transfer,
    {source:'derived',program:{from:'paragraph',op:'word',index:12},target:''});
  assert.deepEqual(parseCalculation('Find the last word in the text area, enter it into the text field')?.program,
    {from:'textarea',op:'word',index:'last'});
  for(const s of ['1st','2nd','3rd','4th','12th','13th','21st','102nd','113th','256th']){
    assert.deepEqual(parseCalculation('Take the '+s+' word from the paragraph, enter it into "Word"')?.program,
      {from:'paragraph',op:'word',index:parseInt(s)});
  }
  for(const value of [named.replace('Hours','Password'),named.replace('Total','Token'),named.replace('sum','run'),
      named.replace('Apply','Delete'),named+' again',named.replace(' and press "Apply".',''),
      'Find the 11st word in the paragraph, type that into the textbox and press "Submit".',
      'Find the 257th word in the paragraph, type that into the textbox and press "Submit".',
      'Fill "x" with "1". Press Submit when done.'])assert.equal(parseBrowserGoal(value),null,value);
  for(const bad of [null,[],{...math,code:'return 1'},{...total,op:'constructor'},{from:'table',op:'calculate'},
    {from:'textarea',op:'word',index:0},{...total,column:'Name\n'}])assert.ok(!validCalculation(bad as Calculation));
  assert.equal(validTransfer({...q,target:'secret'}),false);
});

test('exact finite decimal output, precedence, constraints and unique affine solutions',()=>{
  for(const [s,v] of [['8 x 9 =','72'],['1.2 - 0.9','0.3'],['2 + 3 × 4 =','14'],['6 ÷ -2','-3'],
    ['(1 / 3) * 6','2'],['2 * (3 + 4) =','14'],['-(-4 + 3)','1'],['0.000001 + 0','0.000001']])
    assert.equal(calc(s),v,s);
  for(const [s,v] of [['2x + 5 = 13','4'],['2 * (x - 3) = x + 2','8'],['3 - x = 100','-97'],
    ['x / 8 = 4','32'],['-x = 0','0'],['2x - 3 = 0','1.5'],['-0.1x = 0.3','-3']])
    assert.equal(solution(s),v,s);
  for(const s of ['1 / 3','0001 + 2','8 ÷ 0','9','1e6 + 2','2 5 + 3','4 + 2 = 7','2 + 3; go',
    '1 +','1 + (2','1 + 2)','0.000001 / 2','1'.repeat(193),('1+'.repeat(33))+'1',
    '('.repeat(9)+'2+1'+')'.repeat(9),'999999999999999 + 1','2 ** 3','x + 1 = 0',
    '999999999999999'+'*999999999999999'.repeat(7)])assert.equal(calc(s),null,s);
  for(const s of ['1/x=3','x*x=2','x=x','2*x-2*x=5','2+2=4','3x=1','3x+2','x+2=','x = 1 = 3','xx = 1'])
    assert.equal(solution(s),null,s);
  for(let a=-12;a<=12;a++)for(let b=-9;b<=9;b++)for(let x=-9;x<=9;x++){
    const s=a+'x + '+b+' = '+(a*x+b);
    assert.equal(solution(s),a===0?null:String(x),s);
  }
});

test('word and numeric column programs reject ambiguity and non-exact output',()=>{
  const word:Calculation={from:'paragraph',op:'word',index:'last'};
  assert.equal(derive(word,['A. Blue, green.']),'green');
  assert.equal(derive({...word,index:2},['Été déjà été']),'déjà');
  assert.equal(derive({...word,index:1},["'O'Brien' is here"]),"O'Brien");
  for(const text of ['','one 123','A password here','x '.repeat(257),'a'.repeat(4097),'A \u200bSafe','First bad/word','bad/word Last','one ... two','a'.repeat(65)+' Last'])
    assert.equal(derive(word,[text]),null);
  assert.equal(derive({...word,index:3},['A B']),null);
  for(const [op,v] of [['sum','0.3'],['mean','0.1'],['minimum','-1.5'],['maximum','1.6'],['count','3']] as const)
    assert.equal(derive({...total,op},['1.6','0.2','-1.5']),v);
  assert.equal(derive({...total,op:'mean'},['1','2','4']),null);
  assert.equal(derive(total,['999999999999999.999999','-999999999999999.999998']),'0.000001');
  for(const input of [[],new Array(4),['1','3x'],['$3'],Array(25).fill('1')])assert.equal(derive(total,input),null);
});

test('host independently recomputes the approved result and checks every operand against trusted state',()=>{
  const cells=['2.0','3.5'];
  const row={name:'Total',ax:'Total',key:'Hours',value:'5.5'};
  const binding=bindTransfer(q,[row],cells);
  cells.reverse();
  assert.deepEqual(binding.operands,['2.0','3.5']);
  assert.ok(Object.isFrozen(binding.operands));
  for(const input of [null,[],['3','3.5'],['2.0','3.50','0.00001']])assert.throws(()=>bindTransfer(q,[row],input));
  for(const diff of [{key:'Other'},{name:'Other'},{value:'5.50'},{value:5.5}])
    assert.throws(()=>bindTransfer(q,[{...row,...diff}],cells));
  assert.throws(()=>bindTransfer({source:'matching'},[row],cells));
  const plan={copies:[{key:'Hours',field:'Total',from:'/data',to:'/answer'}],
    timing:'submit',commit:[{pointer:'/done',before:false,after:true}]};
  const observed={key:'Hours',field:'Total',value:'5.5',write:true,calculation:{program:total,operands:cells}};
  const doc=(data:unknown)=>JSON.stringify({data,answer:'',done:false});
  assert.equal(projectTransfer(doc(cells),plan,[observed]).length,2);
  for(const changed of [['2.0','3.5'],['2.5','3.0'],'5.5',[],['3.5',2]])
    assert.throws(()=>projectTransfer(doc(changed),plan,[observed]));
  assert.throws(()=>projectTransfer(doc(cells),plan,[{...observed,value:'6'}]));
  const eq={...observed,key:'expression',value:'4',calculation:{program:solve,operands:['2x = 8']}};
  const eqPlan={...plan,copies:[{...plan.copies[0],key:eq.key}]};
  assert.equal(projectTransfer(doc('2x = 8'),eqPlan,[eq]).length,2);
  assert.throws(()=>projectTransfer(doc('4x = 16'),eqPlan,[eq]));
});

test('single button capabilities and list selection have explicit scope',()=>{
  assert.deepEqual(parseBrowserGoal('Click button ONE.'),{role:'button',label:'ONE'});
  const sole=parseBrowserGoal('Click the button.')!;
  assert.equal(sole.sole,true);
  const fake={proof:{kind:'button',point:{x:18,y:18,width:100,height:100}}} as PreparedBrowserClick;
  assert.equal(createBrowserGoal('Click the button.',sole,fake,Infinity).canOffer(),false);
  for(const s of ['Click button A twice','Click button Delete','Click button again','Click the button then continue',
      'Select Red or Blue from the list and press Submit.','Select Blue from the list, then choose Red from the list and press Submit.'])
    assert.equal(parseBrowserGoal(s),null,s);
  for(const goal of ['Select Blue from the list and click Submit.','从下拉列表中选择「Blue」，点击「提交」。']){
    const field=parseBrowserGoal(goal)?.text?.fields[0];
    assert.deepEqual(field,{kind:'select',label:'',option:'Blue',expected:'Blue',standalone:true});
    assert.ok(!validBrowserText({fields:[{...field!,expected:'Red'}]}));
  }
});
