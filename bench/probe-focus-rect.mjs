// bench/probe-focus-rect.mjs — R31 真机通道直证（一次性诊断脚本，非套件件）
// 经 dist 构建直调 backend.getFocusRect()（不经 test/register.mjs —— 它按测试
// 隔离律强制 DSH_FORCE_LEGACY_SYSTEM=1，会禁用微服务通道）。服务在跑则返回
// 焦点元素归一化矩形；通道缺席/未授权则如实报错。纯读零 GUI 副作用。
// 用法：DSH_PYTHON=<venv python> node bench/probe-focus-rect.mjs
const backend = await import('../dist/physicalBackend.js');
try {
  const r = await backend.getFocusRect();
  console.log('focus_rect E2E:', JSON.stringify(r));
} catch (e) {
  console.log('focus_rect E2E THREW:', e?.message ?? e);
}
process.exit(0);
