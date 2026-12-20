import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSpanGoal,validSpan,resolveSpan,type TextBlock} from '../src/autonomy/textSpan.ts';
import {parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick} from '../src/autonomy/browserTarget.ts';
import {inkEdges} from '../src/autonomy/textInk.ts';
import {opticalSpan} from '../src/autonomy/opticalSpan.ts';
import {styleConstraint} from '../src/autonomy/styledText.ts';

const parse=(g:string,optical=false)=>parseSpanGoal(g,optical)!.highlight;
const range=(block:number,a:number,b:number)=>({start:{block,offset:a},end:{block,offset:b}});
const query=parse('Highlight the red text.');
const run=(start:number,end:number,...styles:string[])=>({start,end,styles});
const paragraph=(text:string,...runs:ReturnType<typeof run>[]):TextBlock=>({kind:'paragraph',text,runs});

test('style constraints are explicit in both languages and cannot imply a button',()=>{
  assert.deepEqual(parse('选中红色文字。'),query);
  assert.deepEqual(parse('选中第2段中的粗体且红色「备注」。'),{...query,anchor:'bold red',scope:2,value:'备注'});
  assert.equal(parse('选中第2组斜体文字。').index,2);
  assert.equal(parseBrowserGoal('选中第2段中的红色「备注」，点击「提交」。')?.label,'提交');
  assert.equal(parseBrowserGoal('Highlight the bold red text.')?.label,'Text selection');
  assert.equal(parseBrowserGoal('Highlight the bold red text and click Submit.')?.label,'Submit');
  assert.equal(parse('Select the 2nd group of colored words.').index,2);
  assert.equal(parse('Select the underlined text: "Red" in paragraph 4.').scope,4);
  assert.equal(parse('Select "Blue" (the text with cyan highlight)',true).anchor,'cyan-bg');
  assert.equal(parse('Drag across the crossed-out words',true).anchor,'strike');
  for(const bad of ['__proto__','constructor','toString','red green','red red','blue colored',
    'italic bold underline red','yellow-bg cyan-bg','red  bold','purple','']){
    assert.equal(styleConstraint(bad),null);
    assert.equal(validSpan({...query,anchor:bad},'Submit'),false);
  }
  for(const goal of ['Highlight the red text and click Send.','Select the bold words then copy.',
    'Select the 11st group of blue words.','Select the green text: unquoted.',
    'Select the italic text and click Submit and click Done.','选中蓝色「备注」，点击「支付」。']){
    assert.equal(parseSpanGoal(goal),null,goal);
  }
});

test('style evidence must cover every character in the requested range',()=>{
  const blocks=[paragraph('Say it out loud',run(0,3,'red'),run(4,6,'red','bold'),run(11,15,'bold'))];
  assert.deepEqual(resolveSpan(query,blocks),range(0,0,6));
  assert.deepEqual(resolveSpan(parse('Select the red bold text.'),blocks),range(0,4,6));
  assert.equal(resolveSpan(parse('Select the bold text.'),blocks),null);
  assert.equal(resolveSpan(parse('Select the red "out".'),blocks),null);
  assert.equal(resolveSpan(parse('Select the red "say".'),blocks),null);
  assert.deepEqual(resolveSpan(parse('Select the red "say".'),blocks,true),range(0,0,3));
  assert.equal(resolveSpan(query,[paragraph('Say')]),null);
  assert.equal(resolveSpan(query,[paragraph('Say',run(0,2,'red'),run(1,3,'blue'))]),null);
  assert.equal(resolveSpan(query,[paragraph('Say',run(0,4,'red'))]),null);
  assert.equal(resolveSpan(query,[paragraph('Say',run(0,0,'red'))]),null);
  assert.equal(resolveSpan(query,[{kind:'heading',text:'Say',runs:[run(0,3,'red')]}]),null);
});

test('ambiguous style requests abstain, including a repeated quote in one run',()=>{
  const a=paragraph('红叶 红叶',run(0,5,'red')),b=paragraph('红叶',run(0,2,'red'));
  const term=parse('选中红色「红叶」。');
  for(const optical of [false,true]){
    assert.equal(resolveSpan(term,[a],optical),null);
    assert.equal(resolveSpan(query,[a,b],optical),null);
    assert.deepEqual(resolveSpan({...term,scope:2},[a,b],optical),range(1,0,2));
    assert.deepEqual(resolveSpan({...query,index:2},[a,b],optical),range(1,0,2));
    assert.equal(resolveSpan({...query,index:3},[a,b],optical),null);
  }
});

test('read-only visual lines and relative words are kept out of native input',async()=>{
  const blocks=[{...paragraph('north east North Sea then south west'),lines:[0,10]}];
  const goals=[
    ['Mark the second "north" on line 2',null],
    ['Select the term "north" on the second line.',range(0,11,16)],
    ['Select the location North Sea on line 2',range(0,11,20)],
    ['Starting with "east", trace the next 2 words',range(0,6,20)],
    ['Highlight "south" plus the following 1 word',range(0,26,36)],
    ['Highlight "south" and the next 2 words',null],
  ] as const;
  let reads=0;
  for(const [goal,expected] of goals){
    const q=parse(goal,true);
    assert.deepEqual(resolveSpan(q,blocks,true),expected,goal);
    assert.equal(resolveSpan(q,blocks),null);
    assert.equal(parseSpanGoal(goal),null);
    await assert.rejects(prepareBrowserClick({role:'button',highlight:q,label:'Submit',nativeInput:true,reachCheck:true},
      'https://example.test/',async()=>{reads++;return {}},1000,()=>false));
  }
  assert.equal(reads,0);
});

const w=160,h=100;
function pixels(){
  const rgb=new Uint8Array(w*h*3).fill(255);
  function paint(x0:number,y0:number,x1:number,y1:number,color:number[]){
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)rgb.set(color,3*(y*w+x));
  }
  return {rgb,paint};
}
const word=(x0:number,y0:number,text='lake')=>({text,bbox:{x0,x1:x0+32,y0,y1:y0+12}});
const line=(y:number,words=[word(10,y),word(62,y),word(114,y)])=>({bbox:{x0:10,x1:146,y0:y,y1:y+12},words});
const blocks=[{paragraphs:[{lines:[line(20),line(60)]}]}];

test('identical frozen OCR including coordinates responds only to the swapped pixels',()=>{
  const snapshot=structuredClone(blocks);
  const {rgb,paint}=pixels();
  const resolve=()=>opticalSpan(query,blocks,w,h,rgb);
  assert.equal(opticalSpan(query,blocks,w,h),null);
  assert.equal(opticalSpan(query,blocks,w,h,rgb.slice(1)),null);
  assert.equal(resolve(),null);
  const mark=(y:number,c=[222,12,35])=>{
    for(let x=62;x<94;x+=5)paint(x,y,x+2,y+12,c);
  };
  mark(20);
  assert.deepEqual(resolve()?.start,{x:62/w,y:26/h});
  mark(60);
  assert.equal(resolve(),null);
  mark(20,[0,0,0]);
  assert.deepEqual(resolve()?.end,{x:94/w,y:66/h});
  assert.deepEqual(blocks,snapshot);
  assert.equal(opticalSpan({...query,anchor:'green'},blocks,w,h,rgb),null);
});

test('inverted highlights require neighbouring words and interior ink, never invent a literal',()=>{
  const {rgb,paint}=pixels();
  const missing=[{paragraphs:[{lines:[line(20,[word(10,20),word(114,20)])]}]}];
  const q=parse('选中黄色高亮文字。');
  const find=()=>opticalSpan(q,missing,w,h,rgb);
  paint(54,16,102,36,[250,220,0]);
  assert.equal(find(),null);
  for(let x=58;x<99;x+=6)paint(x,20,x+3,32,[0,0,0]);
  assert.deepEqual(find()?.start,{x:54/w,y:26/h});
  assert.deepEqual(find()?.end,{x:102/w,y:26/h});
  assert.equal(opticalSpan({...q,value:'lake'},missing,w,h,rgb),null);
  assert.equal(opticalSpan(q,[],w,h,rgb),null);
  assert.equal(opticalSpan({...q,anchor:'cyan-bg'},missing,w,h,rgb),null);
  assert.equal(opticalSpan(q,[{paragraphs:[{lines:[line(20,[word(10,20)])]}]}],w,h,rgb),null);
});

test('recover a truncated fill or stem without crossing visible whitespace',()=>{
  const {rgb,paint}=pixels();
  const red=[220,14,34],black=[0,0,0];
  paint(17,15,76,37,[0,235,239]);
  for(let x=21;x<74;x+=6)paint(x,20,x+2,32,black);
  const tail={x0:64,x1:74,y0:20,y1:32};
  const fragment={text:'?',bbox:tail};
  const sample=[{paragraphs:[{lines:[line(20,[fragment,word(89,20)])]}]}];
  const q=parse('Select the cyan highlight text.');
  const hit=opticalSpan(q,sample,w,h,rgb);
  assert.deepEqual(hit?.start,{x:17/w,y:26/h});
  assert.deepEqual(hit?.end,{x:76/w,y:26/h});
  assert.equal(opticalSpan({...q,value:'lake'},sample,w,h,rgb),null);
  paint(0,0,w,h,[255,255,255]);
  paint(61,20,83,32,red);
  paint(85,20,112,32,red);
  assert.deepEqual(inkEdges(tail,'bold red',rgb,w,h),{...tail,x0:61,x1:83});
  assert.deepEqual(inkEdges(tail,'red',rgb,w,h),tail);
  paint(83,20,85,32,red);
  assert.equal(inkEdges(tail,'bold',rgb,w,h).x1,74);
});

test('padded OCR boxes use the two matching edges of a smaller background',()=>{
  const {rgb,paint}=pixels();
  const padded={x0:40,x1:100,y0:30,y1:55};
  paint(54,30,85,55,[247,208,57]);
  for(let x=57;x<83;x+=6)paint(x,36,x+2,51,[12,12,12]);
  const input=[{paragraphs:[{lines:[line(30,[{text:'trail',bbox:padded}])]}]}];
  const q=parse('Select the yellow highlight text.');
  const found=opticalSpan(q,input,w,h,rgb);
  assert.equal(found?.start.x,54/w);
  assert.equal(found?.end.x,85/w);
  assert.equal(opticalSpan({...q,anchor:'blue'},input,w,h,rgb),null);
});

test('a stroke inside a clipped fragment cannot replace the full top and bottom borders',()=>{
  const {rgb,paint}=pixels();
  paint(20,20,120,50,[0,209,235]);
  for(let i=27;i<110;i+=8)paint(i,25,i+3,45,[0,0,0]);
  const b={x0:108,x1:118,y0:25,y1:45};
  assert.deepEqual(inkEdges(b,'cyan-bg',rgb,w,h),{...b,x0:20,x1:120});
  assert.deepEqual(inkEdges(b,'yellow-bg',rgb,w,h),b);
});

test('document-specific language is restricted to the screenshot reader',async()=>{
  const page:TextBlock[]=[
    paragraph('A harbor in spring.'),
    {kind:'title',text:'North Harbor'},
    paragraph('The harbor changed. A pier opened.'),
  ];
  const read=(g:string)=>resolveSpan(parse(g,true),page,true);
  assert.deepEqual(read('Select the main title "North Harbor".'),range(1,0,12));
  assert.deepEqual(read('Mark the word "harbor" in the title.'),range(1,6,12));
  assert.equal(read('Mark the word "spring" in the title.'),null);
  assert.equal(read('Mark the word "har" in the title.'),null);
  assert.equal(parseSpanGoal('In paragraph 2, mark the word "Harbor" in the title.',true),null);
  assert.deepEqual(read('Find the place "harbor" and mark it in paragraph 2.'),range(2,4,10));
  assert.deepEqual(read('Mark how paragraph 2 ends.'),range(2,20,34));
  assert.deepEqual(read('Select the closing 2 sentences in paragraph 2.'),range(2,0,34));
  assert.deepEqual(read('From first to last word, trace paragraph 1.'),range(0,0,19));
  assert.deepEqual(read('Select the phrase "in spring".'),range(0,9,18));
  assert.equal(parse('Select the bold and italicized text.',true).anchor,'bold italic');
  assert.equal(parse('Trace the 2nd underlined text.',true).index,2);
  assert.equal(parse('Trace the 2nd underlined text.',true).anchor,'underline');
  for(const goal of ['Mark the word "spring" in the title.','Select the bold and italicized text.',
    'Select the bold text: unquoted.','Find the place "harbor" and mark it.']){
    assert.equal(parseSpanGoal(goal),null);
  }
  let calls=0;
  const highlight=parse('Select the word "Harbor" in the title.',true);
  await assert.rejects(prepareBrowserClick({role:'button',label:'Submit',highlight,nativeInput:true,reachCheck:true},
    'https://example.test/',async()=>{calls++;return {}},1000,()=>false));
  assert.equal(calls,0);
});
