import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick,type PreparedBrowserClick} from '../src/autonomy/browserTarget.ts';
import {parseFigure,validFigure,solveFigure,type Figure,type FigureScene,type FigureItem} from '../src/autonomy/browserFigure.ts';
import {figurePoint,prepareFigure,figureBinding} from '../src/autonomy/browserFigureDriver.ts';
import {figureWorld} from '../src/autonomy/browserFigureWorld.ts';
import {outlineSides} from '../src/autonomy/browserOutline.ts';
import {readFigurePixels,validateScene} from '../src/autonomy/browserFigurePixels.ts';
import {getSharp} from '../src/_legacyDeps.ts';

const circle=(x:number,rgb=0xff0000):FigureItem=>({x,y:10,w:20,h:20,kind:'circle',size:20,rgb});
const panel=(items:FigureItem[],...buttons:string[]):FigureScene=>({items,width:240,height:170,bg:0xffffff,scale:2,
  box:{x:0,y:0,w:230,h:100},buttons:buttons.map((name,i)=>({x:30*i,y:120,w:25,h:26,name}))});
const set=[circle(10),{...circle(75,255),kind:'rectangle' as const},circle(130)];
const choice='Click the red circle to the right of the blue rectangle.';
const plan=parseFigure(choice)!;
const q=(s:string)=>parseBrowserGoal(s)!.figure!;
test('one bilingual visual clause binds predicates, quantifier and case-sensitive glyphs',()=>{
  new Script(figureWorld);
  assert.deepEqual(plan,parseBrowserGoal('点击唯一的蓝色矩形右侧的红色圆形。'));
  for(const [a,b] of [
    ['How many small blue letters are there?','图中有多少个小蓝色字母？'],
    ['Count the red circles and click the matching button.','数出图中红色圆形的数量，点击对应的数字按钮。'],
    ['Click on a green 5','点击一个绿色5。'],['Click on a yellow U','点击任意一个黄色U。'],
    ['Click the gray swatch.','点击灰色块。'],['Click on a large digit','点击一个大数字。'],
    ['Click the button that best describes the figure below.','点击与图中元素类型相符的按钮。'],
    ['Click the button for the number of sides of the polygon.','点击与多边形边数相符的按钮。'],
  ]){
    assert.ok(validFigure(q(a)),a);
    assert.deepEqual(q(a),q(b),b);
  }
  assert.notDeepEqual(q('How many Bs are there?'),q('How many bs are there?'));
  for(const goal of [choice+' again',choice+'\n','Click on the item','Click a delete','How many buttons are there?',
    'Click a #443434 item','How many blue items are there? click 2','Click on the red or blue circle',
    'Click the blue rectangle below a letter','Click on a constructor box','Click on a red circle and click submit']){
    assert.equal(parseFigure(goal),null,goal);
  }
  for(const f of [null,{},[],{op:'identify',next:1},{op:'swatch',rgb:1234},{op:'pick',any:1,where:{kind:'circle'}},
    {...plan.figure,relative:null},{...plan.figure,where:{kind:'circle',glyph:'F'}},
    {...plan.figure,relative:{side:'next',to:{kind:'circle'}}}])assert.ok(!validFigure(f as Figure));
});

test('relations swap target with the instruction and remain stable under DOM reorder',()=>{
  for(const items of [set,set.slice().reverse()]){
    for(const [dir,x] of [['left',10],['right',130]] as const){
      const answer=solveFigure(q(choice.replace('right',dir)),panel(items));
      assert.equal(items[answer!.index].x,x);
    }
    const vertical=items.map(m=>({...m,x:10,y:m.x/2}));
    for(const [dir,y] of [['above',5],['below',65]] as const){
      const answer=solveFigure(q(choice.replace('to the right of',dir)),panel(vertical));
      assert.equal(vertical[answer!.index].y,y);
    }
  }
  const count=q('How many red circles to the right of the blue rectangle are there?');
  assert.equal(solveFigure(count,panel(set,'2','0','1'))?.name,'1');
  for(const broken of [[set[0]],set.concat(set[1]),set.concat(circle(72))]){
    assert.equal(solveFigure(count,panel(broken,'0','1')),null);
    assert.equal(solveFigure(plan.figure,panel(broken)),null);
  }
});

test('exactly one and any have distinct semantics, relative size needs a comparison',()=>{
  assert.equal(solveFigure(q('Click the circle.'),panel(set)),null);
  assert.equal(solveFigure(q('Click on a circle.'),panel(set))?.index,0);
  assert.equal(solveFigure(q('Click a large circle.'),panel(set)),null);
  const mixed=[...set,{...circle(172),size:10,w:10,h:10}];
  assert.equal(solveFigure(q('Click a small circle.'),panel(mixed))?.index,3);
  assert.equal(solveFigure(q('How many digits are there?'),panel(set,'0','1'))?.name,'0');
  assert.equal(solveFigure(q('How many digits are there?'),panel(set,'1','2')),null);
  assert.equal(solveFigure(q('How many shapes are there?'),panel(set,'3','3')),null);
  assert.equal(solveFigure({op:'identify'},panel([set[0]],'Letter','Circle'))?.index,2);
  assert.equal(solveFigure({op:'identify'},panel([set[0]],'Circle','圆形')),null);
  const swatches=set.map(b=>({...b,kind:'swatch' as const}));
  assert.equal(solveFigure(q('Click on the red colored box.'),panel(swatches)),null);
  assert.equal(solveFigure(q('Click the blue swatch.'),panel(swatches))?.index,1);
  const canvas=panel([{...set[0],kind:'canvas'}],'4','5');
  assert.equal(solveFigure({op:'sides'},canvas,5)?.name,'5');
  assert.equal(solveFigure({op:'sides'},canvas,2),null);
});

test('outline fitting rejects cropped, curved, solid, interrupted or ambiguous evidence',()=>{
  const ink=[];
  for(let x=0;x<=80;x++)for(let y=0;y<=80;y++)if(!x||!y||x===80||y===80)ink.push({x,y});
  assert.equal(outlineSides(ink,80),4);
  assert.equal(outlineSides(ink.filter(p=>p.y||p.x>45||p.x<22),80),null);
  assert.equal(outlineSides(ink.concat({x:40,y:40}),80),null);
  assert.equal(outlineSides(ink,12),null);
  for(let r=24;r<=125;r++){
    const points=Array.from({length:500},(_,i)=>({x:Math.round(Math.sin(i*Math.PI/250)*r),y:Math.round(Math.cos(i*Math.PI/250)*r)}));
    assert.equal(outlineSides(points,r*2),null,String(r));
  }
});

const sample=async (size=1,fill='red')=>{
  const sharp=await getSharp();
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+240*size+'" height="'+170*size+'" viewBox="0 0 240 170">'+
    '<rect width="240" height="170" fill="white"/><circle cx="20" cy="20" r="10" fill="'+fill+'"/></svg>';
  return (await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64');
};

test('paint support accepts CSS and device captures, rejects wrong colors, viewport and unbounded geometry',async()=>{
  const scene=panel([set[0]]);
  for(const n of [1,2])assert.ok((await readFigurePixels(scene,await sample(n))).data);
  await assert.rejects(readFigurePixels(scene,await sample(3)),/scale/);
  await assert.rejects(readFigurePixels(scene,await sample(1,'blue')),/support/);
  for(const b of [{scale:NaN},{items:[]},{items:[{...set[0],x:-1}]},{width:20001},{items:Array(50).fill(set[0])}])
    assert.ok(!validateScene({...scene,...b}));
  assert.equal(figurePoint(panel([{...set[0],w:4}]),0).radius,1);
});

test('no synthetic proof, competing mode or ungranted query can substitute a visual capability',async()=>{
  const fake={proof:{kind:'diagram',point:{x:5,y:5,width:100,height:100}},inputMode:'native'} as PreparedBrowserClick;
  assert.equal(createBrowserGoal(choice,plan,fake,Infinity).canOffer(),false);
  let calls=0;
  for(const extra of [{},{reachCheck:true},{reachCheck:true,nativeInput:true,sole:true as const},
    {reachCheck:true,nativeInput:true,label:'yes'},{reachCheck:true,nativeInput:true,expectedStatus:'ok'}])
    await assert.rejects(prepareBrowserClick({...plan,...extra},'file:///draw.html',async()=>{calls++;return {};},2000,()=>false));
  assert.equal(calls,0);
});

test('changed pixels during approval veto the press and consume the bound action',async()=>{
  const scene=panel([set[0]]),shot=await sample(),change=await sample(1,'blue');
  const goal='Click a red circle.',query=parseFigure(goal)!;
  let live=true,frames=0,press=0;
  const bound=await prepareFigure(query.figure,{
    live:()=>live,async request(method){assert.equal(method,'Page.captureScreenshot');return {data:++frames>2?change:shot};},
    async stage(name){return name==='initial'?scene:true;},async checkPage(){},async bind(){return async()=>true;},
    async capture(){return Buffer.alloc(0);},async release(){live=false;},
  });
  assert.ok(createBrowserGoal(goal,query,bound,Infinity).canOffer());
  assert.ok(!createBrowserGoal(choice,query,bound,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,plan,bound,Infinity).canOffer());
  assert.equal(figureBinding(bound,query.figure)?.finding.matches,1);
  for(let i=0;i<2;i++)assert.equal(await bound.activate(()=>{press++;}),'refused');
  assert.equal(press,0);
  await bound.release();
  assert.equal(figureBinding(bound,query.figure),undefined);
});
