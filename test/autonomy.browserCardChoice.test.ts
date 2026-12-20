import test from 'node:test';
import assert from 'node:assert/strict';
import {cardChoice,type CardQuery} from '../src/autonomy/browserCardChoice.ts';
import {parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {solveFigure,validFigure,type FigureScene} from '../src/autonomy/browserFigure.ts';
import {cardWorld} from '../src/autonomy/browserCardWorld.ts';

const max:CardQuery={op:'cards',direction:'max',submit:'submit'};
const min:CardQuery={...max,direction:'min'};
const board=(count:number,open=-1,value=0):FigureScene=>({
  width:500,height:200,bg:0xffffff,scale:1,box:{x:0,y:25,w:490,h:75},
  items:Array.from({length:count},(_,i)=>({kind:'rectangle',x:10+i*50,y:30,w:40,h:60,size:2400,rgb:i===open?0xffffff:0xdd4444})),
  buttons:[{name:'Submit',x:150,y:120,w:120,h:35}],
  cards:open===-1?{open}:{open,value,ink:{x:20+open*50,y:40,w:16,h:32,rgb:0}},
});
test('requires an explicit named button, direction and a covered board',()=>{
  assert.deepEqual(parseBrowserGoal('Find and pick the card with the greatest number, then press submit.')?.figure,max);
  assert.deepEqual(parseBrowserGoal('Select the card with the smallest number, then click "Check".')?.figure,{...min,submit:'Check'});
  assert.deepEqual(parseBrowserGoal('找出数字最大的卡片，然后点击「提交」。')?.figure,{...max,submit:'提交'});
  assert.deepEqual(parseBrowserGoal('选出数字最小的卡片然后点击核对')?.figure,{...min,submit:'核对'});
  for(const s of ['Pick the card with the largest number','Click Submit','找出数字最大的卡片，然后点击「购买」。',
      'Find and pick the card with the greatest number, then press submit. Click again.'])
    assert.notEqual(parseBrowserGoal(s)?.figure?.op,'cards');
  for(const q of [{...max,direction:'any'},{...max,submit:'pay'},{...max,answers:[]}])
    assert.equal(validFigure(q as CardQuery),false);
  assert.equal(solveFigure(max,board(3)),null);
  for(const s of [board(1),board(9),board(2,0),{...board(2),buttons:[]}])assert.equal(cardChoice(max,s),null);
  assert.equal(cardChoice({...max,submit:'Check'},board(3)),null);
  assert.doesNotMatch(cardWorld,/data-index|dataset|innerHTML|localStorage|WOB_|reward|seedrandom|find-greatest/i);
});

test('exhaustive short walks with ties, negative values and every optimal revisit',()=>{
  // Exhaust all strings of length 2..6 over {-7,0,25}. Includes ties later broken.
  for(const q of [max,min])for(let n=2;n<=6;n++)for(let id=0;id<3**n;id++){
    const values=Array.from({length:n},(_,i)=>[-7,0,25][Math.floor(id/3**i)%3]);
    const best=q===max?Math.max(...values):Math.min(...values),winner=values.indexOf(best);
    const run=cardChoice(q,board(n))!;
    let action=run.next(board(n));
    for(const [i,value] of values.entries()){
      assert.deepEqual(action,{stage:'reveal',count:n,seen:i,index:i,step:i});
      assert.ok(Object.isFrozen(action));
      action=run.next(board(n,i,value),'image'+i);
    }
    if(winner!==values.lastIndexOf(best))assert.equal(action,null);
    else{
      if(winner!==n-1){
        assert.deepEqual(action,{stage:'revisit',count:n,seen:n,index:winner,step:n});
        action=run.next(board(n,winner,best),'image'+winner);
      }
      assert.deepEqual(action,{stage:'submit',count:n,seen:n,index:n,step:n+Number(winner!==n-1)});
    }
    assert.equal(run.next(board(n,winner,best),'image'+winner),null);
  }
});

test('never reuses evidence after a missing reveal, mismatched position, drift or repaint',()=>{
  for(const s of [board(3),board(3,1,1),board(3,0,1000),board(3,0,1.1),{...board(3,0,9),scale:2}]){
    const run=cardChoice(max,board(3))!;
    run.next(board(3));
    assert.equal(run.next(s,'a'),null);
    assert.equal(run.next(board(3,0,9),'a'),null);
  }
  for(const [i,v,key] of [[0,8,'a'],[1,9,'a'],[0,9,'b'],[0,9,undefined]] as const){
    const run=cardChoice(max,board(2))!;
    run.next(board(2));run.next(board(2,0,9),'a');
    assert.equal(run.next(board(2,1,5),'b')?.stage,'revisit');
    assert.equal(run.next(board(2,i,v),key),null);
    assert.equal(run.next(board(2,0,9),'a'),null);
  }
});
