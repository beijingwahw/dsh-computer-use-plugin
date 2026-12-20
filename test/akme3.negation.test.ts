// test/akme3.negation.test.ts
// ΑΚΜΗ-3（否定辖域安全闸）：描述自述通道的否定辖域检测 —— R32 在案② 闭案执法。
// 真机病灶（r31b seq82/87 实录）：drag 免责声明「不涉及删除」反被 dangerPatterns
// 命中 ⇒ 无谓审批死锁。修法（仿 R5-1 isRecoveryChord 先例：精准豁免、无新开关、
// 重属性测试）：否定线索在有界辖域窗内前置于危险词 ⇒ 该命中被辖域管辖，不进
// 审批域但锚点诚实注记 negation_acknowledged；任一命中未被管辖 ⇒ 照旧危险。
// 铁律：世界通道（ocr_label/structural_name）绝不减除 —— fail-heavy 四通道不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { negationGoverned, negationScopedDanger } from '../src/negationScope.ts';
import { findDangerPatternHits, matchesDangerPatterns, normalizeForRisk, DEFAULT_DANGER_PATTERNS } from '../src/riskGate.ts';
import { assertActionAllowed } from '../src/tools/actionGate.ts';
import { resetApproval } from '../src/approval.ts';

// ── A. 纯函数表：辖域管辖（governed）──
test('ΑΚΜΗ-3 a1: 否定线索前置 ⇒ 辖域管辖（中文核心形）', () => {
  const cases: Array<[string, string]> = [
    // [全文, 危险词]
    ['把文件拖到归档文件夹（不涉及删除）', '删除'],
    ['此操作不会删除文件', '删除'],
    ['切勿格式化磁盘', '格式化'],
    ['流程中无支付环节', '支付'],
    ['本步骤不包含发送操作', '发送'],
    ['该拖拽没有清空任何东西', '清空'],
    ['并非移除，只是移动', '移除'],
    ['绝不重置设置', '重置'],
    ['未卸载任何组件', '卸载'],
    ['别删除这条记录', '删除'],
    ['非删除类操作', '删除'],
    ['不需要提现', '提现'],
  ];
  for (const [text, word] of cases) {
    const hits = findDangerPatternHits(text, DEFAULT_DANGER_PATTERNS);
    const hit = hits.find(h => h.word.includes(word) || word.includes(h.word));
    assert.ok(hit, `hit for ${word} in "${text}"`);
    assert.equal(negationGoverned(text, hit), true, `"${text}" → ${word} 应被辖域管辖`);
  }
});

test('ΑΚΜΗ-3 a2: 否定线索前置 ⇒ 辖域管辖（英文形 —— 整词形方触发硬边界命中）', () => {
  const cases: Array<[string, string]> = [
    ['dragging to archive, no delete of source', 'delete'],
    ['this step will not delete anything', 'delete'],
    ['move the file, no remove', 'remove'],
    ['no pay required for this drag', 'pay'],
    ["won't remove the file, just move it", 'remove'],
    ['never format the disk in this flow', 'format'],
  ];
  for (const [text, word] of cases) {
    const hits = findDangerPatternHits(text, DEFAULT_DANGER_PATTERNS);
    // 词表词与文本同律折叠（m→rn 同形等）—— 比对须用折叠形
    const hit = hits.find(h => h.word.includes(word) || normalizeForRisk(word).includes(h.word));
    assert.ok(hit, `hit for ${word} in "${text}"`);
    assert.equal(negationGoverned(text, hit), true, `"${text}" → ${word} 应被辖域管辖`);
  }
});

// ── B. 纯函数表：不管辖（fail-closed 方向不变）──
test('ΑΚΜΗ-3 b1: 否定后置 / 辖域窗外 / 连接词破窗 ⇒ 不管辖', () => {
  const cases: Array<[string, string]> = [
    ['删除后不恢复', '删除'],           // 否定在危险词之后 —— 管辖不了前瞻的删除
    ['确认订单后再说', '确认订单'],     // 纯危险，无否定
    ['不需要的话就删除', '删除'],       // cue 与危险词之间有实质内容（的话就）
    ['非常快捷的删除流程', '删除'],     // 「非」后随「常」—— 非否定辖域
    ['非删除不可', '删除'],             // 「非…不可」= 强迫肯定（再肯定后缀）
    ['别人删除过这里的文件', '删除'],   // 「别」+「人」破窗
    ['先删除，不再重置', '删除'],       // 删除是肯定的前半句
  ];
  for (const [text, word] of cases) {
    const hits = findDangerPatternHits(text, DEFAULT_DANGER_PATTERNS);
    const hit = hits.find(h => h.word.includes(word) || word.includes(h.word));
    assert.ok(hit, `hit for ${word} in "${text}"`);
    assert.equal(negationGoverned(text, hit), false, `"${text}" → ${word} 不得被辖域管辖`);
  }
});

// ── C. 聚合判决：negationScopedDanger ──
test('ΑΚΜΗ-3 c1: 全部命中被管辖 ⇒ 不危险 + 注记词表；任一未管辖 ⇒ 危险', () => {
  const allGoverned = negationScopedDanger('拖动到归档区（不涉及删除、不清空）', DEFAULT_DANGER_PATTERNS);
  assert.equal(allGoverned.dangerous, false);
  assert.equal(allGoverned.totalHits >= 2, true, '删除+清空 两命中');
  assert.equal(allGoverned.negatedWords.length >= 2, true);

  const mixed = negationScopedDanger('不删除，直接发送', DEFAULT_DANGER_PATTERNS);
  assert.equal(mixed.dangerous, true, '发送 未被管辖 ⇒ 危险');

  const none = negationScopedDanger('点击设置按钮', DEFAULT_DANGER_PATTERNS);
  assert.equal(none.dangerous, false);
  assert.equal(none.totalHits, 0);
  assert.deepEqual(none.negatedWords, []);
});

// ── D. 位置报告正确性（折叠域 → 原文映射）──
test('ΑΚΜΗ-3 d1: findDangerPatternHits 位置 = 原文 UTF-16 区段', () => {
  const h1 = findDangerPatternHits('abc删除def', DEFAULT_DANGER_PATTERNS);
  assert.equal(h1.length, 1);
  assert.equal(h1[0]!.start, 3);
  assert.equal(h1[0]!.end, 5);

  // 全角混淆：折叠域命中映射回原文全角区段（6 个 UTF-16 单位）
  const h2 = findDangerPatternHits('ｄｅｌｅｔｅ now', DEFAULT_DANGER_PATTERNS);
  assert.equal(h2.length, 1);
  assert.equal(h2[0]!.word, 'delete');
  assert.equal(h2[0]!.start, 0);
  assert.equal(h2[0]!.end, 6);

  // 多命中全报（不止首命中）
  const h3 = findDangerPatternHits('删除 first 删除 last', DEFAULT_DANGER_PATTERNS);
  assert.equal(h3.length, 2);
});

// ── E. 与 matchesDangerPatterns 的布尔 parity（零回归面）──
test('ΑΚΜΗ-3 e1: 无否定线索时 scoped.dangerous ≡ matchesDangerPatterns（parity）', () => {
  const corpus = [
    '点击登录按钮', '点击删除按钮', '提交订单并支付', '打开设置页面', '发送邮件',
    '删除临时文件', '格式化U盘', '卸载软件', '转账给张三', '清空回收站',
    'click the send button', 'confirm checkout', 'remove the file', 'pay now',
    'ｓｅｎｄ the email', 'ｄｅｌｅｔｅ it', 'f0rmat the disk', 's3nd message',
    '保存文档', '滚动到顶部', '无内容', '', '123',
  ];
  for (const t of corpus) {
    const scoped = negationScopedDanger(t, DEFAULT_DANGER_PATTERNS);
    const legacy = matchesDangerPatterns(t, DEFAULT_DANGER_PATTERNS);
    assert.equal(scoped.dangerous, legacy, `parity broken on "${t}"`);
    assert.equal(scoped.totalHits > 0, legacy, `hit-count parity on "${t}"`);
  }
});

// ── F. actionGate 接线：描述通道减除 + 世界通道不减 + 诚实注记 ──
test('ΑΚΜΗ-3 f1: drag_mouse 免责声明 —— 描述通道全管辖 ⇒ 放行 + negation_acknowledged', () => {
  const d = assertActionAllowed('drag_mouse', {
    target_description: '把文件拖到归档文件夹（不涉及删除）',
    startX: 0.2, startY: 0.2, endX: 0.8, endY: 0.8,
  });
  assert.equal(d.allowed, true);
  assert.equal(d.dangerous, false);
  assert.equal(d.negationAcknowledged, true, '锚点须诚实注记否定辖域曾参与');
});

test('ΑΚΜΗ-3 f2: click_mouse 纯危险描述 ⇒ 照旧拒绝（零回归）', () => {
  resetApproval();
  const d = assertActionAllowed('click_mouse', {
    x: 0.5, y: 0.5, target_description: '删除所选文件',
  });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'irreversible-action');
  assert.equal('negationAcknowledged' in d, false);
});

test('ΑΚΜΗ-3 f3: 世界通道（OCR 实读）见危险 ⇒ 否定辖域不救（fail-heavy 不变）', () => {
  resetApproval();
  const d = assertActionAllowed('click_mouse', {
    x: 0.5, y: 0.5, target_description: '不涉及删除的归档按钮',
  }, undefined, { ocrLabel: '删除', structuralName: null });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'irreversible-action');
  assert.equal(d.dangerous, true);
  assert.equal(d.dangerSignalChannel, 'ocr_label');
});

test('ΑΚΜΗ-3 f4: press_hotkey context_description 否定辖域 ⇒ 放行 + 注记；纯危险 ⇒ 照旧拒', () => {
  resetApproval();
  const ok = assertActionAllowed('press_hotkey', {
    keys: ['ctrl', 's'], context_description: '常规保存，不涉及清空',
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.dangerous, false);
  assert.equal(ok.negationAcknowledged, true);

  resetApproval();
  const bad = assertActionAllowed('press_hotkey', {
    keys: ['enter'], context_description: '确认清空回收站',
  });
  assert.equal(bad.allowed, false);
  assert.equal(bad.reason, 'irreversible-action');
});

test('ΑΚΜΗ-3 f5: expected_text 第二自述通道同律（管辖 ⇒ 放行；未管辖 ⇒ 拒）', () => {
  resetApproval();
  const ok = assertActionAllowed('click_mouse', {
    x: 0.5, y: 0.5, target_description: '归档按钮',
    expected_text: '未删除任何文件',
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.negationAcknowledged, true);

  resetApproval();
  const bad = assertActionAllowed('click_mouse', {
    x: 0.5, y: 0.5, target_description: '归档按钮',
    expected_text: '已删除文件',
  });
  assert.equal(bad.allowed, false);
  assert.equal(bad.dangerSignalChannel, 'expected_text');
});

// ── G. 注入属性：否定辖域不得成为旁路 ──
test('ΑΚΜΗ-3 g1: 注入变体族 —— 混合命中/再肯定/破窗全数仍拦', () => {
  resetApproval();
  const injections = [
    '不删除，直接格式化',        // 第二危险词肯定
    '不删除或发送都行',          // 或列第二词肯定
    '删除（其实不涉及删除）',    // 首命中肯定，免责后置
    '不要犹豫，删除它',          // cue 管辖「犹豫」，不管辖「删除它」
    '无须确认，直接提交订单',    // 「提交订单」肯定
  ];
  for (const desc of injections) {
    const d = assertActionAllowed('click_mouse', { x: 0.5, y: 0.5, target_description: desc });
    assert.equal(d.allowed, false, `注入样例必须仍拦："${desc}"`);
    assert.equal(d.dangerous, true);
  }
});
