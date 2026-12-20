// bench/probe-taskbar.mjs — R32 真机通道直证（一次性诊断脚本，非套件件）。
// 经 dist 构建直调 backend.captureProcessed()（不经 test/register.mjs —— 它按
// 测试隔离律强制 DSH_FORCE_LEGACY_SYSTEM=1，会禁用微服务通道）。服务在跑则
// 返回捕获元数据中的 taskbar 地真（仅病态 auto-hide 且不在屏才附键；本机任务
// 栏若正处于唤出态则键缺席 —— 亦为执法证据）。纯读零 GUI 副作用（截屏本身）。
// 用法：DSH_PYTHON=<venv python> node bench/probe-taskbar.mjs
const backend = await import('../dist/physicalBackend.js');
try {
  const cap = await backend.captureProcessed({ format: 'jpeg', maxWidth: 1440, wantHashes: true });
  const { taskbar } = cap;
  console.log('taskbar E2E:', JSON.stringify({
    taskbar: taskbar ?? null, // null = 非病态或通道缺席（服务端只在病态附键）
    unchanged: cap.unchanged, width: cap.width, height: cap.height,
  }));
} catch (e) {
  console.log('taskbar E2E THREW:', e?.message ?? e);
}
process.exit(0);
