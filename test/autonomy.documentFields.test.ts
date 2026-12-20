import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePointer,resolvePointer} from '../src/autonomy/textPointer.ts';
import {documentMode,documentInk,reconcileFields} from '../src/autonomy/documentFields.ts';
import type {Word} from '../src/autonomy/opticalSpan.ts';

const w=(text:string,x0:number,y0:number,width=35)=>({text,bbox:{x0,y0,x1:x0+width,y1:y0+10}});
function find(s:string,...words:Word[]){
  const query=parsePointer(s);
  assert.ok(query);
  const lines=words.map(t=>({words:[t],bbox:t.bbox}));
  const a=resolvePointer(query,[{paragraphs:[{lines}]}],500,300);
  return a&&'box'in a?a.box:null;
}
const total=[w('Total',10,60),w('25,000',204,60)];
const receipt=[w('CASH',10,80),w('50,000',204,80),w('CHANGE',10,100),w('25,000',204,100),
  w('Subtotal',10,20),w('22,000',204,20),w('TAX',10,40),w('10%',56,40),w('3,000',204,40),...total];

test('five labels compete for identical numbers without using OCR order',()=>{
  for(const [i,s]of ['subtotal','tax amount','total','cash tendered','change due'].entries()){
    const box=find('Box the '+s,...[...receipt].reverse());
    assert.ok(box&&box.x0>.36&&box.x0<.41&&box.y0<(i+1)*20/300&&box.y1>((i+1)*20+10)/300);
  }
  assert.deepEqual(find('框出税额',...receipt),find('Box the VAT amount',...receipt));
  assert.equal(find('Box the total',...receipt.slice(0,-2)),null);
  assert.equal(find('Box the change due',...total),null);
  assert.equal(find('框出小计',...total),null);
});
test('split labels, a currency token and decimal fragments form one adjacent value',()=>{
  const sub=[w('Sub',5,25),w('Total',44,25),w('Rp',123,25,20),w('51.',146,25,20),w('000',168,26)];
  const box=find('Box the sub-total',...sub);
  assert.ok(box&&box.x0<123/500&&box.x1>203/500);
  assert.equal(find('Box the total',...sub),null);
  assert.equal(find('Box the tax amount',w('Tax',30,25),w('6%',100,25)),null);
  assert.equal(find('Box the total',w('Total',10,70),w('Items',60,70),w('7',120,70)),null);
});
test('no unrelated bottom-right amount or ambiguous total is returned',()=>{
  const other=[w('Total',10,90),w('123.00',204,90)];
  assert.equal(find('Box the total',...total,...other),null);
  assert.equal(find('Box the total',...total,w('125.20',344,60)),null);
  assert.equal(find('Box the total',...[20,40,60].map(y=>w('$19.95',404,y))),null);
  for(const s of ['Box the total and subtotal','Box the tax rate','Box the total then submit',
    'Box the sender and recipient city','框出税号并提交','Box the line item for "red"'])assert.equal(parsePointer(s),null);
});
test('a summary needs a compact and ordered set of three different labels',()=>{
  const box=find('Box the totals block',...receipt);
  assert.ok(box&&box.x0<10/500&&box.x1>239/500&&box.y0<20/300&&box.y1>70/300);
  assert.equal(find('Box the totals block',...receipt.filter(t=>t.text!=='TAX')),null);
  assert.equal(find('Box the totals block',...receipt.slice(0,-2),w('Total',10,210),w('25,000',204,210)),null);
});
test('addresses use header and row geometry across columns',()=>{
  const columns=[w('From',30,12),w('Bill',269,12),w('To',310,12),w('Rivers',30,30),w('Stone',270,30),
    w('Market',30,48),w('Park',270,48),w('13245',30,66),w('Oslo',70,66),w('07890',270,66),w('Berlin',310,66)];
  assert.ok(find("Box the recipient's city",...columns)!.x0>.6);
  assert.ok(find("Box the sender's postal code",...columns)!.x1<.15);
  const target=find('Box the bill-to address block',...columns)!;
  assert.ok(target.x0>.5&&target.y0>22/300&&target.y1>76/300);
  assert.equal(find("Box the sender's city",...columns.slice(3)),null);
});
test('date labels take precedence over ordering and invalid requests fail closed',()=>{
  const rows=[w('Due',2,15),w('2026-10-19',155,15,75),w('Issued',2,42),w('2026-10-08',155,42,75)];
  assert.ok(find('Box the due date',...rows)!.y0<.06);
  assert.ok(find('Box the issue date',...rows)!.y0>.12);
  assert.equal(find('Box the due date',...rows.slice(2)),null);
  assert.equal(find('Box the invoice number',w('INV-1234',20,10),w('INV-5678',20,30)),null);
});
test('document preprocessing respects the frame limit and supports light text',()=>{
  const make=(paper:number)=>{
    const rgb=new Uint8Array(200*100*3).fill(paper);
    for(let y=10;y<80;y++)for(let x=4;x<200;x+=14)rgb.fill(255-paper,3*(200*y+x),3*(200*y+x+1));
    return rgb;
  };
  for(const bg of [0,255]){
    const pixels=make(bg),before=pixels.slice();
    assert.deepEqual(documentMode(pixels,200,100),{scale:4,mode:'11',ink:true});
    const ink=documentInk(pixels,200,100)!;
    assert.equal(ink[200*10+4],0);
    assert.equal(ink[200*10+8],255);
    assert.deepEqual(pixels,before);
  }
  assert.equal(documentInk(make(255),200,50),null);
  assert.equal(documentMode(make(0),9000,9000),null);
  assert.equal(documentMode(make(0),0,1),null);
});
test('separate OCR passes cannot average across competing rows or columns',()=>{
  const a={box:{x0:.3,y0:.2,x1:.6,y1:.25}};
  const b={box:{x0:.31,y0:.21,x1:.62,y1:.26}};
  assert.equal(reconcileFields(null,null),null);
  assert.equal(reconcileFields(null,b),b);
  assert.equal(reconcileFields(a,{box:{...a.box,y0:.24,y1:.29}}),null);
  assert.equal(reconcileFields(a,{box:{...a.box,x0:.59,x1:.79}}),null);
  assert.equal(reconcileFields(a,{box:{...a.box,y0:.1}}),a);
  assert.equal(reconcileFields(a,b)!.box.y1,.255);
});
test('line extents bridge same-baseline fragments while keeping the next column separate',()=>{
  const items=[w('Lake',20,50),w('river',68,50),w('margin',310,50)];
  const box=find('Box the whole line starting with "Lake"',...items)!;
  assert.ok(box.x1>103/500&&box.x1<120/500);
  const word=find('Box the word "Lake", one corner per line',...items)!;
  assert.ok(word.x1<68/500);
});
