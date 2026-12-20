import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePointer,resolvePointer} from '../src/autonomy/textPointer.ts';
import {glyphColumns,opticalSpan,type Word} from '../src/autonomy/opticalSpan.ts';
import {parseSpanGoal,resolveSpan,type TextBlock} from '../src/autonomy/textSpan.ts';
import {prepareBrowserClick} from '../src/autonomy/browserTarget.ts';

const box=(x:number,y:number,n:number)=>({x0:x,x1:x+n,y0:y,y1:y+10});
const word=(text:string,x:number,y=30)=>({
  text,bbox:box(x,y,text.length*10),
  symbols:[...text].map((text,i)=>({text,bbox:box(x+10*i,y,10)}))
});
const lines=(...groups:Word[][])=>[{paragraphs:[{lines:groups.map(words=>({bbox:words[0].bbox,words}))}]}];
const loc=(s:string,...rows:Word[][])=>resolvePointer(parsePointer(s)!,lines(...rows),400,200);
const at=(x:number,y=35)=>({point:{x:x/400,y:y/200}});
const lake=word('lake',40);

test('word, glyph, mark and insertion site are distinct',()=>{
  assert.deepEqual(loc('Center of "lake"',[lake]),at(60));
  assert.deepEqual(loc('Position before "lake"',[lake]),at(40));
  assert.deepEqual(loc('After "lake"',[lake]),at(80));
  assert.deepEqual(loc('The "k" in "lake"',[lake]),at(65));
  assert.deepEqual(loc('Between "a" and "k" in "lake"',[lake]),at(60));
  assert.deepEqual(loc('The colon after "lake"',[word('lake:',40)]),at(85));
  assert.deepEqual(loc('Between "lake" and "view"',[lake,word('view',88)]),at(84));
  assert.deepEqual(loc('Box around "lake"',[lake]),{box:{x0:39/400,y0:29/200,x1:81/400,y1:41/200}});
  assert.equal(loc('Between "lake" and "view"',[lake,word('view',220)]),null);
  assert.equal(loc('Between "lake" and "view"',[lake],[word('view',88,60)]),null);
  assert.equal(loc('Between "a" and "k" in "lake"',[{...lake,symbols:[]}]),null);
});

test('Chinese reads symbol boundaries and handles split and combined tokens',()=>{
  const pine=word('松林',40);
  assert.deepEqual(loc('定位「松林」中「松」和「林」之间的光标',[pine]),at(50));
  assert.deepEqual(loc('定位「松林」中的「松」',[pine]),at(45));
  assert.deepEqual(loc('「松林」之后的光标',[pine]),at(60));
  assert.deepEqual(loc('定位「松林」',[word('松',40),word('林',50)]),at(50));
  assert.deepEqual(loc('「松林」的边界框',[pine]),{box:{x0:39/400,y0:29/200,x1:61/400,y1:41/200}});
});

test('a token ordinal cannot be confused with a glyph ordinal',()=>{
  const rows=[[word('level',20),word('level',100)]];
  assert.equal(loc('Where is "level"?',...rows),null);
  assert.equal(loc('The "e" in "level"',[word('level',20)]),null);
  assert.deepEqual(loc('The second "e" in the first "level"',...rows),at(55));
  assert.deepEqual(loc('The first "e" in the last "level"',...rows),at(115));
  assert.equal(loc('The first "e" in the third "level"',...rows),null);
  assert.equal(loc('Between "a" and "n" in "banana"',[word('banana',40)]),null);
});

test('OCR neighbors constrain duplicate words and order',()=>{
  const row=[word('north',0),word('lake',60),word('south',110),word('lake',170)];
  assert.equal(loc('Find "lake"',[...row]),null);
  assert.deepEqual(loc('The "lake" after "south"',row),at(190));
  assert.deepEqual(loc('The "lake" before "south"',row),at(80));
  assert.deepEqual(loc('Position of "lake" within the phrase "south lake"',row),at(190));
  assert.equal(loc('The "lake" after "pier"',row),null);
  assert.equal(loc('The red "lake"',row),null);
});

test('partial, conflicting and oversized pointer requests stop',()=>{
  for(const bad of ['Between "left"','the "x" and "y"','blue red "Lake"','then click "north"',
    'Locate "a"\n','"#"'.repeat(161),'the 0th "lake"','',null as never]){
    assert.equal(parsePointer(bad),null,bad??'null');
  }
  const q=parsePointer('Center of "lake"')!;
  assert.equal(resolvePointer(q,lines([lake]),30,200),null);
  assert.equal(resolvePointer(q,lines([lake]),500000,1000),null);
  assert.equal(resolvePointer(q,lines([lake]),400,200,new Uint8Array(5)),null);
  assert.equal(resolvePointer(q,lines([lake]),NaN,23),null);
  assert.equal(loc('The "a" in "lake"',[{...lake,symbols:[{text:'lake',bbox:lake.bbox}]}]),null);
});

test('no invoice text returned and ambiguous field values abstain',()=>{
  const m=word('a@b.org',100);
  const result=loc('Box the email address.',[m]);
  assert.ok(result&&'box' in result);
  assert.ok(!JSON.stringify(result).includes(m.text));
  assert.equal(loc('Box the email address.',[m,word('b@b.org',200)]),null);
  assert.equal(loc('Box the BIC code.',[word('CONTENTS',100)]),null);
  assert.ok('box' in loc('Box the BIC code.',[word('BIC:',20),word('BANKFR00',100)])!);
  assert.equal(loc('Box the subtotal.',[word('Total',40),word('$34.00',250)]),null);
  assert.ok('box' in loc('Box the subtotal.',[word('Subtotal',40),word('$34.00',250)])!);
});

test('ink islands require matching OCR symbols and work on either polarity',()=>{
  for(const paper of [0,255]){
    const rgb=new Uint8Array(400*200*3).fill(paper);
    for(const x of [41,51,62,71])for(let y=30;y<40;y++)
      rgb.fill(255-paper,3*(400*y+x),3*(400*y+x+6));
    assert.equal(glyphColumns(lake,rgb,400,200)?.[2].x0,62);
    assert.equal(glyphColumns({...lake,symbols:[]},rgb,400,200),null);
    assert.deepEqual(resolvePointer(parsePointer('The "k" in "lake"')!,lines([lake]),400,200,rgb),at(65));
    rgb.fill(paper);
    assert.equal(glyphColumns(lake,rgb,400,200),null);
  }
});

const query=(s:string)=>parseSpanGoal(s,true)!.highlight;
const page:TextBlock[]=[{kind:'title',text:'A lake'},{kind:'paragraph',text:'North lake fills. First rain falls.'}];
const range=(block:number,start:number,end:number)=>({start:{block,offset:start},end:{block,offset:end}});
test('new screenshot templates remain unavailable to browser input',async()=>{
  const title='Select "ak" within "lake" in the title';
  const phrase='From "lake" to "rain", highlight the text';
  assert.deepEqual(resolveSpan(query(title),page,true),range(0,3,5));
  assert.deepEqual(resolveSpan(query(phrase),page,true),range(1,6,28));
  assert.equal(resolveSpan(query(phrase),[...page,...page],true),null);
  assert.equal(resolveSpan(query('Mark the text from lake to rain'),[{kind:'paragraph',text:'lake rain rain'}],true),null);
  let calls=0;
  for(const goal of [title,phrase]){
    const highlight=query(goal);
    assert.equal(parseSpanGoal(goal),null);
    assert.equal(resolveSpan(highlight,page),null);
    await assert.rejects(prepareBrowserClick({role:'button',label:'Submit',highlight,nativeInput:true,reachCheck:true},
      'https://example.test/',async()=>{calls++;return {}},1000,()=>false));
  }
  assert.equal(calls,0);
});

test('read-only ranges distinguish attached punctuation and numbered lists',()=>{
  assert.deepEqual(resolveSpan(query('Starting with lake, select the next 1 word.'),page,true),range(1,6,17));
  const list:TextBlock[]=[{kind:'paragraph',text:'1. A lake. More here.'}];
  assert.deepEqual(resolveSpan(query('Select the opening sentence of paragraph 1'),list,true),range(0,3,10));
  assert.deepEqual(resolveSpan(query('Mark the sentence starting with A and ending with lake'),list,true),range(0,3,10));
  assert.equal(resolveSpan(query('Mark the word lake'),[...page,...page],true),null);
  assert.equal(resolveSpan(query('Mark the word lake'),[{kind:'paragraph',text:'lakes'}],true),null);
  assert.equal(resolveSpan(query('Mark "ak" within "lake"'),[...page,...page],true),null);
});

test('one inflated OCR line box does not split an otherwise regular paragraph',()=>{
  const doc=lines(...[50,65,80,95,110].map(y=>[0,1,2,3,4].map(i=>word('lake',i*60+20,y))));
  doc[0].paragraphs[0].lines[2].bbox={x0:20,x1:300,y0:73,y1:98};
  const result=opticalSpan(query('Select paragraph 1'),doc,400,200);
  assert.deepEqual(result?.end,{x:300/400,y:115/200});
});
