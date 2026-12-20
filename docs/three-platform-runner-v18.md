# 三平台真实运行器 V18

## 本轮归档

Windows 与隔离 Linux runner 使用同一个 `runId`、构建指纹和证据源码指纹。双平台归档位于 [bench/evidence-v18-archive](../bench/evidence-v18-archive)，并已通过 `verify_current_evidence_set.mjs`。

Windows 真实链路包含 Notepad/Edge 输入门、跨重启安全持久化、篡改与回滚拒绝、长程恢复和重复样本。Windows 输入门的 fixture-to-readback p50 为 1042.8ms，p95 为 3149.17ms。长程恢复 crash-to-decision 为 220.1ms。

Linux 真实链路运行于私有 Xvfb 与禁网 Docker runner，包含 gedit、gnome-text-editor、5 次编辑器重复、跨重启安全持久化、篡改与回滚拒绝、长程恢复和 2 次长程重复。最新长程恢复 crash-to-decision 为 272.29ms。目录级 fsync 在 Linux runner 可用。

## macOS 状态

macOS 仍保留为远端 runner 待验收。当前工作站没有 macOS 图形会话，因此归档中的 macOS preflight 是严格 `SKIP`，没有伪造 TextEdit 实测通过。远端 runner 需要执行 `.github/workflows/real-app-platforms.yml`，真实 TextEdit 回执通过后才能发布三平台归档。

## 复现与门禁

```bash
node scripts/verify_current_host_evidence_set.mjs --pair bench/evidence-v18-windows-job bench/evidence-v18-linux-job
node scripts/verify_current_evidence_set.mjs bench/evidence-v18-archive
```

旧归档若源码指纹不同会被拒绝。重新执行 runner 后必须重新生成所有收据，不能复制旧报告改写身份字段。
