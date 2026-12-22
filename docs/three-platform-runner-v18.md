# 三平台真实运行器 V18

## 当前构建与历史归档

当前构建的双平台回执和采样范围见[自主执行实验记录](causal-choice-stress.md)及[验收清单](../bench/evidence-horizon-archive/acceptance.json)。
以下 V18 数据属于历史实验。保留的 [V18 旧归档](../bench/evidence-v18-archive) 绑定当时的构建及源码，
当前构建的门禁会拒绝旧归档。不同批次的耗时不能直接用来判断这次重构的性能变化。

旧目录当前保存的是 `genesis-repair-20261222` 批次。Windows 链路包含 Notepad/Edge 输入门、跨重启持久化、篡改与回滚拒绝、长程恢复和重复样本。[输入门原始回执](../bench/evidence-v18-archive/real-app-input-gate-e2e/probe.json)记录了 4 组从夹具创建到独立读回的耗时，p50 为 776.58 ms，p95 为 1282.97 ms。

Linux 历史链路使用私有 Xvfb，包含 gedit、gnome-text-editor、5 次编辑器重复、跨重启持久化、篡改与回滚拒绝、长程恢复和 2 次长程重复。[旧批次运行环境记录](../bench/evidence-v18-archive/linux/runner-manifest.json)中 `networkDisabled` 为 `false`。当前批次的隔离状态单独记录在[新批次运行环境记录](../bench/evidence-horizon-archive/linux/runner-manifest.json)中。

## macOS 状态

macOS 仍保留为远端 runner 待验收。当前工作站没有 macOS 图形会话，因此归档中的 macOS preflight 是严格 `SKIP`，没有伪造 TextEdit 实测通过。远端 runner 需要执行 `.github/workflows/real-app-platforms.yml`，真实 TextEdit 回执通过后才能发布三平台归档。

## 复现与门禁

```bash
npm run smoke:dist
npm run verify:evidence
node scripts/verify_current_evidence_set.mjs bench/evidence-horizon-archive
```

旧归档若源码指纹不同会被拒绝。重新执行 runner 后必须重新生成所有收据，不能复制旧报告改写身份字段。
