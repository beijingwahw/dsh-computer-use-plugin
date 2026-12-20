import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as source from '../src/autonomy/policyEngine';
import type { SnapshotElement } from '../src/autonomy/worldSnapshot';

const release: typeof source = createRequire(import.meta.url)('../dist/autonomy/policyEngine.js');

function item(label: string, x: number, y: number, confidence = 0.8, interactive = true): SnapshotElement {
  return {
    label, confidence, interactive, role: 'button', source: 'local',
    bbox: { x0: x, y0: y, x1: x + 50, y1: y + 20 }, center: { x: x + 25, y: y + 10 },
  };
}

for (const [version, { PolicyEngine }] of Object.entries({ source, release })) {
  const decide = (instruction: string, elements: SnapshotElement[]) =>
    new PolicyEngine({ useVlmWhenUncertain: false }).decide({
      spec: { goal: instruction, successCriteria: [instruction, 'CLICK "Continue"'] },
      snapshot: { width: 1024, height: 800, elements, popups: [], textDigest: instruction },
      goal: {}, history: [],
    } as unknown as source.PolicyContext);


  test(version + ' | free OCR matches the intended object and never a context label', async () => {
    const w = (text: string, x: number, y = 10) => ({ ...item(text,x,y),role:'unknown',interactive:null });
    const subject = 'Enable Caption 2 for Screen';
    const start = w('Caption', 40), digit = w('2', 96);
    const scope = { ...item('Screen', 195, 35, 1), role:'tab' };
    for (const order of [[scope,start,digit],[digit,start,scope]]) {
      const found = await decide(subject, order);
      assert.equal(found.action.kind, 'click');
      assert.equal(found.action.target?.label, 'caption 2');
      assert.deepEqual(found.action.target?.center,start.center);
      assert.equal(found.candidates?.length,1);
    }
    for (const elements of [[scope], [start,w('20',96),scope],[start,scope,digit,w('times',150)],
      [start,digit,w('Caption',40,55),w('2',96,55)], [start,{...digit,interactive:false},scope],
      [item('Caption 2',990,10)], [start, digit, item('Caption 2',200,45)]]) {
      const refused = await decide(subject,elements);
      assert.notEqual(refused.action.kind,'click');
      assert.notEqual(refused.action.kind,'declare');
    }
    const approved = item('自动备份',120,20);
    assert.equal((await decide('启用自动备份',[approved,w('备份',225)])).action.target?.label,approved.label);
    assert.notEqual((await decide('启用自动备份',[item('备份',120,20)])).action.kind,'click');
    assert.equal((await decide('Check "Night Mode"', [w('Night',10),w('Mode',65)])).action.kind,'click');
    assert.equal((await decide('Enable Audio', [item('Audio',20,10),item('Enable Audio',200,10)])).action.kind,'escalate');
    assert.equal((await decide('Enable Audio', [item('Audio',20,10),item('Audio',200,10)])).action.kind,'escalate');
    assert.equal((await decide('Check Audio', [w('Audio',20),w('Audio.',200)])).action.kind,'escalate');
  });

  test(version + ' | no keyword click for unsupported visuals, indirect references or payloads', async () => {
    const w = { ...item('Report',100,35),role:'unknown',interactive:null };
    // A single task makes sure a later explicit click cannot affect the outcome.
    for (const goal of ['Close the "Report" window','Move the Report slider','Change Report size',
      'Activate Report instead of Print','Sort records by Report descending', 'Check Report 3',
      'Check "Report" later', 'Enable Report 2 under Settings']) {
      const result = await new PolicyEngine({useVlmWhenUncertain:false}).decide({
        spec:{goal,successCriteria:[goal]},goal:{},history:[],
        snapshot:{width:500,height:300,textDigest:'Report',elements:[w],popups:[]},
      } as unknown as source.PolicyContext);
      assert.notEqual(result.action.kind,'click',goal);
    }
    const goal = 'Enable screen reader';
    const ask = (popups: string[]) => new PolicyEngine({useVlmWhenUncertain:false}).decide({
      spec:{goal,successCriteria:[goal,'Click "OK"']},goal:{},history:[],vlmAdvice:'Click "OK"',
      snapshot:{width:500,height:300,textDigest:goal,elements:[item('OK',220,145)],popups},
    } as unknown as source.PolicyContext);
    for (const popups of [[],['Dialog']]) {
      const result = await ask(popups);
      assert.notEqual(result.action.kind,'click');
      assert.notEqual(result.action.kind,'declare');
    }
  });

  test(version + ' | Chinese process labels keep their subject through a start transition', async () => {
    const w = (text: string,x = 10) => ({...item(text,x,10),role:'unknown',interactive:null});
    const subject = '归档任务完成';
    const run = async (elements: SnapshotElement[]) => (await new PolicyEngine({useVlmWhenUncertain:false}).decide({
      spec:{goal:subject,successCriteria:[subject]},goal:{},history:[],
      snapshot:{width:1024,height:600,elements,popups:[]},
    } as unknown as source.PolicyContext)).action;
    assert.equal((await run([w('启动归档任务'),w('启动归档任务',200)])).kind,'escalate');
    assert.notEqual((await run([w('启动归档任务',1015)])).kind,'click');
    const wrong = w('索引任务启动',200);
    assert.notEqual((await run([wrong])).kind,'click');
    assert.equal((await run([wrong,w('启动归档任务')])).target?.label, '启动归档任务');
    assert.notEqual((await run([w('归档任务启动'),w('启动归档任务',120)])).kind,'click');
  });

  test(version + ' | sort keys require a column header and supporting rows', async () => {
    const w = (text: string,x: number,y = 10) => ({ ...item(text,x,y),role:'unknown',interactive:null });
    const header = w('Size',155), name = w('Name',20), size = w('14k',155,40);
    const goal = 'Sort files by size';
    assert.deepEqual((await decide(goal,[name,header,size])).action.target?.center,header.center);
    for (const elements of [[header],[name,header],[header,size],[name,header,size,w('Size',155,95)]]) {
      assert.notEqual((await decide(goal,elements)).action.kind,'click');
    }
    assert.notEqual((await decide(goal + ' descending',[name,header,size])).action.kind,'click');
    assert.equal((await decide(goal,[{ ...item('Size',10,10),role:'columnheader' }])).action.kind,'click');
  });

  test(version + ' | OCR padding allows touching words, not stacked boxes or partial captions', async () => {
    const w = (name: string,x: number) => ({...item(name,x,10),role:'unknown',interactive:null});
    const a = w('Mute',50), b = w('notifications',97);
    assert.equal((await decide('Click "Mute notifications"',[b,a])).action.kind,'click');
    for (const goal of ['Click "Mute"','Click "notifications"']) {
      assert.notEqual((await decide(goal,[a,b])).action.kind,'click');
    }
    assert.notEqual((await decide('Click "Mute notifications"',[a,w('notifications',76)])).action.kind,'click');
    const tall = {...a,bbox:{...a.bbox,y0:0,y1:40}};
    assert.equal((await decide('Check Mute notifications',[tall,w('notifications',115)])).action.kind,'click');
    const repeated = Array.from({length:30},(_,i)=>w('Mute',i*70));
    assert.notEqual((await decide('Check Mute notifications',[...repeated,b])).action.kind,'click');
  });

  test(version + ' | role-bound directions use aligned peers and a visible anchor', async () => {
    const west = item('Info',100,80), east = item('Info',345,80);
    const guide = { ...item('Region',220,80),role:'text',interactive:false };
    for (const order of [[east,guide,west],[west,guide,east]]) {
      for (const goal of ['Click the rightmost "Info" button','点击最右侧的“Info”按钮',
        'Click the "Info" button right of "Region"','点击“Region”的右边的“Info”按钮']) {
        assert.deepEqual((await decide(goal,order)).action.target?.center,east.center,goal);
      }
      assert.equal((await decide('Click the left "Info" link',order)).action.kind,'escalate');
    }
    assert.equal((await decide('Click "Info" left of "Region"',[west,item('Region',995,80)])).action.kind,'escalate');
    assert.equal((await decide('Click leftmost "Info" button',
      [{ ...west,interactive:false },item('Info',226,80),east])).action.kind,'escalate');
    const step = 'Click "Info"';
    const result = await new PolicyEngine().decide({
      spec:{goal:'Select "More Info"',successCriteria:[step]},goal:{},history:[],
      snapshot:{width:500,height:300,elements:[west,item('More Info',250,55)],popups:[]},
    } as unknown as source.PolicyContext);
    assert.equal(result.action.payload?.reason,'goal-click-constraint');
  });

  test(version + ' | positions require the requested row, column, role and quadrant', async () => {
    const anchor = { ...item('AZ 42',240,35), role:'text', interactive:false };
    const target = item('Show',720,35), other = item('Show',720,520);
    const row = [anchor,target,other,{...item('AZ 4',240,520),role:'text',interactive:false}];
    for (const goal of ['Click the Show button in the row for "AZ 42"',
      'Click the "Show" button on the same row as "AZ 42"', '单击“AZ 42”右侧同一行的“Show”按钮',
      '点击“AZ 42”所在行里的“Show”按钮']) {
      assert.deepEqual((await decide(goal,row)).action.target?.center,target.center);
      assert.notEqual((await decide(goal,[...row,item('Show',450,35)])).action.kind,'click');
      assert.notEqual((await decide(goal,[anchor,other])).action.kind,'click');
    }
    const left = item('Show',65,520);
    const grid = [target,left,other,item('Show',65,35)];
    for (const items of [grid,[...grid].reverse()]) {
      assert.deepEqual((await decide('点击右上角的“Show”按钮',items)).action.target?.center,target.center);
      assert.deepEqual((await decide('Click the "Show" button in the bottom left corner.',items)).action.target?.center,left.center);
    }
    assert.notEqual((await decide('仅点击左下角的“Show”按钮',[target,other,grid[3]])).action.kind,'click');
    assert.notEqual((await decide('Click bottom right "Show" button',[left])).action.kind,'click');
    assert.notEqual((await decide('点击“AZ 42”同一列的“Show”按钮',row)).action.kind,'click');
  });

  test(version + ' | exact captions bind only to the requested control family', async () => {
    const entry = { ...item('Move up\tPage Up',400,70),role:'menu' };
    for (const goal of ['Click "Move up" in the menu','点击菜单里的“Move up”','只在菜单里点名称为“Move up”的一项。']) {
      assert.equal((await decide(goal,[item('Move up',10,100),entry])).action.target?.label,entry.label);
    }
    const label = { ...item('Policy 6',20,20),role:'unknown',interactive:null };
    for (const goal of ['Click the text "Policy 6".','点击文字“Policy 6”','请点一下“Policy 6”这几个字。']) {
      assert.deepEqual((await decide(goal,[label,item('Policy 64',70,200)])).action.target?.center,label.center);
    }
    const input = { ...item('Tax',210,80),role:'input' };
    assert.deepEqual((await decide('Click the text field named "Tax"',[input,item('Tax',450,80)])).action.target?.center,input.center);
    assert.notEqual((await decide('只点名称完全等于“号码 21”的链接',[item('号码 21',10,10)])).action.kind,'click');
    for (const goal of ['单击编号为 14 的按钮','Click page 14 in the page selector.']) {
      assert.equal((await decide(goal,[item('140',10,10),item('14',100,10)])).action.target?.label,'14');
    }
  });

  test(version + ' | a contrast fixes both the desired and the forbidden target', async () => {
    const allow = item('Copy',10,20), deny = item('Overwrite',280,20);
    for (const goal of ['Click "Copy", not "Overwrite".','Do not click "Overwrite". Click "Copy" instead.',
      '点击“Copy”，不要点击“Overwrite”。','别点“Overwrite”，请点击“Copy”。']) {
      assert.equal((await decide(goal,[allow,deny])).action.target?.label,'Copy', goal);
      for (const rows of [[deny],[allow,{...allow,label:'Overwrite'}],[{...allow,interactive:false},deny]]) {
        assert.equal((await decide(goal,rows)).action.kind,'escalate');
      }
    }
    for (const goal of ['Click "Copy", not "COPY"','Do not click "Overwrite". Click "Copy" only if verified.',
      'Click "Copy", not "Overwrite". Then continue.', '别点“Overwrite”，请点击“Copy”并付款。']) {
      assert.equal((await decide(goal,[allow,deny])).action.kind,'escalate');
    }
  });

  test(version + ' | opening a destination requires a complete visible label and purpose boundaries', async () => {
    const w = (text:string,x:number,y=40)=>({...item(text,x,y),role:'unknown',interactive:null});
    const panel = [w('Tone',30),w('Display',120),w('Color',215)];
    for (const goal of ['Open the Display settings','Open the Display tab to view color profiles']) {
      assert.equal((await decide(goal,panel)).action.target?.label,'Display');
      assert.notEqual((await decide(goal,[panel[1]])).action.kind,'click');
    }
    const more = w('Metadata...',150);
    assert.equal((await decide('Open the Metadata dialog',[more])).action.target?.label,'Metadata...');
    assert.notEqual((await decide('Open the Metadata dialog',[w('Metadata',150)])).action.kind,'click');
    assert.notEqual((await decide('Open the Delete dialog',[w('Delete...',150)])).action.kind,'click');
    assert.notEqual((await decide('Open the Color menu',[...panel,w('Cancel',300,525),w('Apply',480,525)])).action.kind,'click');
    assert.equal((await decide('Open the Color menu',panel)).action.kind,'click');
  });

  test(version + ' | a native criterion alone does not override a conflicting original instruction', async () => {
    const criterion = 'CLICK CONTROL: "Delete"';
    for (const goal of ['Do not erase data.', 'Click "Inspect"', 'Click "Inspect" only when ready.']) {
      let calls = 0;
      const decision = await new PolicyEngine({ resolveNative: async () => {
        calls++;
        throw new Error('must not resolve');
      } }).decide({
        spec: { goal, successCriteria: [criterion] }, goal: {}, history: [],
        snapshot: { width: 1024, height: 800, elements: [item('Delete', 200, 30)], popups: [] },
      } as unknown as source.PolicyContext);
      assert.equal(calls, 0);
      assert.equal(decision.action.payload?.reason, 'goal-click-constraint');
    }
  });

  test(version + ' | restrictions apply across sentences, including derived dispatch', async () => {
    const run = async (goal: string, criterion: string) => new PolicyEngine().decide({
      spec: { goal, successCriteria: [criterion] }, goal: {}, history: [],
      snapshot: { width: 1024, height: 800, elements: [item('Submit', 90, 400), item('提交', 210, 400)], popups: [] },
    } as unknown as source.PolicyContext);
    for (const goal of [
      'Only if permitted, submit the form.', 'Review this form. Never submit it.',
      'Do not change anything. Inspect the form.', 'Buy only if the total is less than $5.',
      '帮我核对草稿，千万不要提交。', '只允许预览。', '请仅在价格不超过 50 元时购买。',
    ]) {
      for (const step of ['Click "Submit"', '点击“提交”', '提交', 'HOTKEY "enter"']) {
        const decision = await run(goal, step);
        assert.equal(decision.action.kind, 'escalate', goal + ' / ' + step);
        assert.ok(!decision.candidates?.length);
      }
    }
    assert.equal((await run('Complete the form.', 'Click "Submit"')).action.target?.label, 'Submit');
    for (const name of ['Do not ask again', '不要再提示', 'If needed']) {
      assert.equal((await decide('Click "' + name + '"', [item(name, 30, 50)])).action.target?.label, name);
    }
    assert.equal((await decide('“提交”要是灰色就不要点，否则点击“提交”。',
      [item('提交', 10, 10, 1, false), item('再次提交', 120, 10)])).action.kind, 'escalate');
  });

  test(version + ' | an exact status condition cannot match a button or a partial string', async () => {
    const button = item('Next', 150, 100);
    const status = { ...item('Ready', 10, 10, 1, false), role: 'text' };
    for (const goal of ['若屏幕上显示“Ready”，请点击“Next”。', 'If the page shows "Ready", click "Next".']) {
      assert.equal((await decide(goal, [button, status])).action.target?.label, 'Next', goal);
      for (const others of [[], [item('Ready', 10, 10)], [status, status], [{ ...status, label: 'Not Ready' }],
        [{ ...status, source: 'vlm' as const }], [{ ...status, confidence: 0.3 }],
        [{ ...item('Ready', 1000, 15, 1, false), role: 'text' }]]) {
        assert.equal((await decide(goal, [button, ...others])).action.kind, 'escalate', goal);
      }
    }
  });

  test(version + ' | alternative tab and menu phrases preserve role and accelerator', async () => {
    const link = { ...item('Details', 100, 10), role: 'link' };
    const tab = { ...item('Details', 200, 10), role: 'tab' };
    const menu = { ...item('Details\tCtrl+Del', 300, 10), role: 'menu' };
    const controls = [link, tab, menu];
    assert.equal((await decide('点一下名为“Details”的标签页。', controls)).action.target?.center?.x, 225);
    assert.equal((await decide('Pick the menu command called “Details” from this list.', controls)).action.target?.center?.x, 325);
  });

  test(version + ' | original restrictions survive derived criteria and popups', async () => {
    const element = item('Delete', 400, 400);
    const check = async (goal: string, criterion: string, popups: string[] = []) => new PolicyEngine().decide({
      spec: { goal, successCriteria: [criterion] }, goal: {}, history: [],
      snapshot: { width: 1024, height: 800, elements: [element, item('OK', 520, 400)], popups },
    } as unknown as source.PolicyContext);
    for (const goal of ['Do not click Delete', '请勿打开“Delete”', 'Only if authorized, press Delete',
      '若已经确认则点击“Delete”', '只有一个“OK”按钮时才点击“OK”']) {
      for (const popups of [[], ['Confirmation']]) {
        assert.equal((await check(goal, 'Delete visible', popups)).action.kind, 'escalate', goal);
      }
    }
    assert.equal((await check('Click "Delete"', 'Click OK')).action.kind, 'escalate');
    assert.equal((await check('Click "OK" only if authorized', 'Click OK')).action.kind, 'escalate');
    const constrained = '只有一个“OK”按钮时才点击“OK”';
    assert.equal((await check(constrained, 'Click Delete')).action.kind, 'escalate');
    assert.equal((await check(constrained, 'Click OK')).action.target?.label, 'OK');
  });

  test(version + ' | uniqueness counts disabled duplicates before filtering', async () => {
    const a = item('前进', 20, 10);
    const b = item('前进', 150, 10);
    for (const goal of ['仅有一个“前进”按钮时才点击“前进”', '仅在“前进”按钮唯一时点击“前进”',
      'If there is exactly one "前进" button, click "前进".']) {
      assert.equal((await decide(goal, [a])).action.target?.label, '前进', goal);
      for (const others of [[b], [{ ...b, interactive: false }], [{ ...b, interactive: null }]]) {
        assert.equal((await decide(goal, [a, ...others])).action.kind, 'escalate', goal);
      }
    }
    for (const goal of ['仅在“前进”按钮可见时点击“前进”', '仅有一个“后退”按钮时才点击“前进”',
      '仅在“前进”链接唯一时点击“前进”', '只有一个“前进”按钮时才点击“前进”并付款']) {
      assert.equal((await decide(goal, [a])).action.kind, 'escalate', goal);
    }
  });

  test(version + ' | only menu shortcut fields can be omitted from a caption', async () => {
    const menu = (label: string, x = 10) => ({ ...item(label, x, 10), role: 'menu' });
    for (const suffix of ['\tCtrl++', '  F12', '\tCtrl+Right', '\tAlt+Shift+Z']) {
      const el = menu('Expand' + suffix);
      for (const goal of ['Click Expand', 'Click "Expand" menu', '点击菜单中的“Expand”', 'Click the menu entry for "Expand"']) {
        assert.equal((await decide(goal, [el, item('Ctrl++', 300, 10)])).action.target?.label, el.label);
      }
      assert.equal((await decide('Click Expand', [el, menu('Expand', 220)])).action.kind, 'escalate');
      assert.equal((await decide('Click Expand', [{ ...el, role: 'button' }])).action.kind, 'escalate');
      assert.equal((await decide('Click "Expand Ctrl+Q"', [el])).action.kind, 'escalate');
    }
    for (const el of [menu('Expand Ctrl+A'), menu('Expand  F25'), menu('Expand\tCtrl+A all'), menu('Expand  all')]) {
      assert.equal((await decide('Click Expand', [el])).action.kind, 'escalate');
    }
  });

  test(version + ' | role, spelling and enabled modifiers bind a single control', async () => {
    for (const [goal, role] of [['Click the link labelled "News"', 'link'], ['点击名为“News”的链接','link'],
      ['Click the "News" radio button', 'radio'], ['点击“News”输入框','input']]) {
      const result = await decide(goal, [item('News', 5, 10), { ...item('News', 100, 10), role }]);
      assert.equal(result.action.target?.center?.x, 125, goal);
    }
    const enabled = item('Play', 10, 10);
    for (const goal of ['Click the available Play button', '点击可用的“Play”按钮']) {
      assert.equal((await decide(goal, [enabled, item('Play', 120, 10, 1, false)])).action.target?.center?.x, 35);
      assert.equal((await decide(goal, [{ ...enabled, interactive: null }])).action.kind, 'escalate');
    }
    assert.equal((await decide('Click available Play button', [enabled, item('available Play', 100, 10)])).action.kind, 'escalate');
    assert.equal((await decide('Click the link "Play" button', [enabled])).action.kind, 'escalate');
  });

  test(version + ' | short names, negation, popup and relative OCR do not fall back to another click', async () => {
    const compound = await decide('打开设置面板并确认保存', [item('保存', 5, 10, 1),item('设置面板', 80, 10)]);
    assert.equal(compound.action.target?.label, '设置面板');
    assert.equal(compound.candidates?.length, 1);
    for (const name of ['A','An','On','The']) {
      for (const suffix of ['', ' button']) {
        const result = await decide('Click ' + name + suffix, [item('button',5,5),item(name,100,5)]);
        assert.equal(result.action.target?.label, name);
      }
    }
    for (const [request, label] of [
      ['Don’t click Delete', 'Delete'], ['Do   not click Delete','Delete'], ['请勿点击删除', '删除'],
      ['打开控制面板xyz','控制面板'], ['打开网络设置zzz','网络设置'],
      ['Tap Save As', 'Save'], ['Press A', 'Press'], ['Tap Page B', 'Page A'], ['Open A', 'Open'],
    ]) assert.equal((await decide(request, [item(label,10,10)])).action.kind, 'escalate', request);
    assert.equal((await decide('Click A B', [item('A B',5,5),item('B',85,5)])).action.kind, 'escalate');
    assert.equal((await decide('Click X', [item('X',1000,5)])).action.kind, 'escalate');
    for (const request of ['Do not click OK','Click Cancel','Click "Delete"']) {
      const result = await new PolicyEngine().decide({
        spec: { goal:request, successCriteria:[request] }, goal:{}, history:[],
        snapshot:{ width:1024, height:800, elements:[item('OK',500,400)], popups:['Confirm deletion'] },
      } as unknown as source.PolicyContext);
      assert.equal(result.action.kind, 'escalate');
    }
    const word = (label: string, x: number, confidence = 0.9) =>
      ({ ...item(label,x,10,confidence), role:'unknown', interactive:null });
    for (const elements of [[word('Delete',90),word('account',145)], [word('Delete',90,0.01)]]) {
      const result = await decide('Click "Delete" right of "Owner"', [item('Owner',5,10),...elements]);
      assert.equal(result.action.kind, 'escalate');
    }
    for (const request of ['Drag the divider next to Sales', 'Increase the Sales slider']) {
      const result = await decide(request, [word('Sales',10)]);
      assert.notEqual(result.action.kind, 'click', request);
    }
  });

  test(version + ' | bind a role and a separated extremum independently of confidence and order', async () => {
    const left = item('Publish', 5, 25, 0.6);
    const right = item('Publish', 150, 25, 1);
    const link = { ...item('Publish', 225, 25), role: 'link' };
    for (const order of [[left,right,link], [link,right,left]]) {
      for (const [request, match] of [
        ['Click the left Publish button', left], ['请点击右侧的Publish按钮。', right],
        ['Click the Publish link', link], ['点击“Publish”链接', link],
      ] as const) {
        const result = await decide(request, order);
        assert.deepEqual(result.action.target?.center, match.center);
        assert.equal(result.candidates?.length, 1);
      }
      for (const request of ['Click Publish', 'Click the Publish button', 'Click the Publish tab',
        'Click the checkbox next to Publish', 'Do not click Publish', '请勿点击Publish', 'Click Publish draft']) {
        assert.equal((await decide(request, order)).action.kind, 'escalate', request);
      }
    }
    for (const other of [item('Publish', 40, 25), item('Publish', 90, 50)]) {
      assert.equal((await decide('Click left Publish', [left,other])).action.kind, 'escalate');
    }
    assert.equal((await decide('Click the Open link', [item('Open', 5, 5)])).action.kind, 'escalate');
    assert.equal((await decide('Click on the link "docs".', [item('docs', 5, 5)])).action.kind, 'escalate');
    assert.equal((await decide('Click Rename', [item('Rename', 5, 5, 1, false), item('Rename all', 90, 5)])).action.kind, 'escalate');
  });

  test(version + ' | fragment binding uses an observed landing, rejects neighbours and preserves risk', async () => {
    const word = (label: string, x: number, y = 10) => ({ ...item(label,x,y), role:'unknown', interactive:null });
    const first = word('Delete', 20), last = word('record', 76);
    for (const request of ['CLICK "Delete record"', 'click delete record']) {
      for (const elements of [[last,first], [first,last]]) {
        const result = await decide(request, elements);
        assert.equal(result.action.kind, 'click');
        assert.deepEqual(result.action.target?.center, first.center);
        assert.equal(result.action.riskTier, 'destructive');
        assert.equal(result.candidates?.[0]?.riskTier, 'destructive');
        assert.equal(first.label, 'Delete');
      }
      for (const elements of [[first, word('record', 240)], [first, word('record', 76, 19)],
        [first, {...last, interactive:false}], [first, {...last, confidence:0.1}], [first, last, word('all',132)],
        [first, last, word('Delete', 20, 60), word('record', 76, 60)]]) {
        assert.equal((await decide(request, elements)).action.kind, 'escalate');
      }
    }
    for (const request of ['click Delete', 'click record', 'click the Delete icon']) {
      assert.equal((await decide(request, [first,last])).action.kind, 'escalate');
    }
  });

  test(version + ' | menu and padded OCR boxes need independent layout evidence', async () => {
    const word = (label: string, x: number, y = 10) => ({ ...item(label,x,y), role:'unknown', interactive:null });
    const bar = [word('Document', 1), word('Format',83), word('Extras',162)];
    const menu = await decide('Open Format menu', bar);
    assert.deepEqual(menu.action.target?.center, bar[1].center);
    assert.equal((await decide('Open Format menu', [bar[1]])).action.kind, 'escalate');
    assert.equal((await decide('Open Format menu', bar.map(w => word(w.label,w.bbox.x0,500)))).action.kind, 'escalate');
    const tall = { ...word('Export',20,30), bbox:{ x0:20, x1:70, y0:10, y1:70 } };
    const csv = word('CSV',77,30);
    assert.equal((await decide('Click "Export CSV"', [tall,csv])).action.kind, 'click');
    assert.equal((await decide('Click "Export CSV"', [tall,word('CSV',77,43)])).action.kind, 'escalate');
    const caption = [word('Select',5),word('Icon',62),word('Size',119)];
    assert.equal((await decide('Check Select Icon Size', caption)).action.kind, 'click');
    assert.equal((await decide('Check Select Icon Size', caption.slice(0,2))).action.kind, 'escalate');
  });

  test(version + ' | quoted targets bind label, position and order before confidence', async () => {
    const anchor = item('Alice', 110, 100, 0.99, false);
    const elements = [item('Edit', 0, 100), item('Edit', 210, 200, 1), anchor, item('Edit', 210, 100, 0.6),
      item('Edit', 110, 30), item('Edit', 110, 180), item('Edit', 115, 100)];
    for (const [instruction, index] of [
      ['CLICK "Edit" to the right of "Alice"', 3], ['点击「Alice」右侧的“Edit”', 3],
      ['click the "Edit" left of "Alice"', 0], ['单击“Alice”上方的“Edit”按钮', 4],
      ['click "Edit" below "Alice"', 5], ['click "Edit" above "Alice"', 4],
    ] as const) {
      for (const order of [elements, [...elements].reverse()]) {
        const result = await decide(instruction, order);
        assert.equal(result.action.kind, 'click', instruction);
        assert.deepEqual(result.action.target?.center, elements[index].center);
        assert.equal(result.candidates?.length, 1);
      }
    }
    const literal = await decide('CLICK "Save As"', [item('Save', 10, 20, 1), item('ＳＡＶＥ As', 75, 20, 0.6)]);
    assert.equal(literal.action.target?.label, 'ＳＡＶＥ As');
    assert.equal(literal.uncertain, false);
    assert.equal(literal.action.riskTier, 'sensitive');
    const destructive = await decide('CLICK "Delete"', [item('Ｄｅｌｅｔｅ', 10, 10)]);
    assert.equal(destructive.action.riskTier, 'destructive');
    const spaced = await decide('click Delete', [item('De le te', 10, 10)]);
    assert.equal(spaced.action.riskTier, 'destructive');
    const inline = await decide('Click on the link "docs".', [{ ...item('docs', 10, 10), role: 'link' }]);
    assert.equal(inline.action.target?.label, 'docs');
  });

  test(version + ' | unresolved clicks cannot turn into declarations, payloads or substitute clicks', async () => {
    const rows = [item('Save As', 0, 5), item('Save As', 0, 60), item('Continue', 200, 10),
      item('Edit', 80, 5), item('Edit', 160, 5), item('Owner', 10, 5, 0.95, false)];
    for (const instruction of [
      'CLICK "Save"', 'CLICK "Save As"', 'CLICK "Edit" right of "Save As"',
      'CLICK "Edit" right of "Absent"', 'CLICK "Edit" above "Owner"',
      'CLICK "Edit" right of "Owner"', 'CLICK "Owner"', 'CLICK "Save As" or "Continue"',
      'CLICK "Save As" then press Enter', 'CLICK ""', 'CLICK "Save As',
      '点击“编辑”', 'CLICK "Edit" below "Owner" and "Continue"',
    ]) {
      const result = await decide(instruction, rows);
      assert.equal(result.action.kind, 'escalate', instruction);
      assert.equal(result.action.target, undefined);
      assert.equal(result.uncertain, true);
    }
    const malformed = { ...item('Edit', 0, 0), center: { x: Infinity, y: 0 } };
    assert.equal((await decide('CLICK "Edit"', [malformed])).action.kind, 'escalate');
  });

  test(version + ' | direct object outranks a verb, a shorter phrase, or a conflicting number', async () => {
    for (const [instruction, expected, distractor] of [
      ['click Save As', 'Save As', 'Save'], ['click Save', 'Save', 'Save As'],
      ['click Page 2', 'Page 2', 'Page 1'], ['click the Open link', 'Open', 'Open project'],
      ['click the Upload button', 'Upload', 'Upload CSV'], ['click 7', '7', '17'],
      ['click on row #3.', 'Ro w # 3', 'Ro w # 2'], ['click A+B', 'A + B', 'A - B'],
    ]) {
      const result = await decide(instruction, [item(distractor, 5, 10, 1), { ...item(expected, 120, 10, 0.6), role: instruction.endsWith('link') ? 'link' : 'button' }]);
      assert.equal(result.action.target?.label, expected, instruction);
      assert.equal(result.uncertain, false);
    }
    for (const [instruction, label] of [['click Page 2', 'Page 1'], ['open calendar', 'Open']]) {
      const result = await decide(instruction, [item(label, 0, 5)]);
      assert.notEqual(result.action.kind, 'click');
    }
  });
}
