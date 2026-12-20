# 三平台真实图形运行器 V17

## 运行器设计

三平台验收统一使用 `.github/workflows/real-app-platforms.yml`。它先在 Ubuntu 构建唯一 `dist`，再把同一构建分发到 Windows、Linux 和 macOS runner。每个 runner 独立执行原生应用输入门、跨重启安全事件、篡改与回滚拒绝、长程恢复和重复样本。最后的 merge job 重新校验证据身份、平台绑定、重复样本和三平台归档。

Linux runner 安装 Xvfb、D-Bus、Openbox、xdotool、gedit 和 gnome-text-editor。每个编辑器使用私有 X11 显示和独立 XDG 配置目录，验证焦点、窗口 PID、文件读回、未授权显示拒绝和残留清理。

macOS runner 使用真实登录图形会话，通过 `osascript` 检查 TextEdit Automation 权限，再执行 TextEdit 输入门。没有登录图形会话或 Automation 权限时，工作流会失败并阻止 merge，不会降级成通过。

## 本机实测

Windows 主机上的 V16 证据仍保存在 [bench/evidence-v16](../bench/evidence-v16/)。本机 Docker Linux runner 的正式证据位于 [bench/linux-container-final-20261221015627](../bench/linux-container-final-20261221015627)。Linux 的 gedit 和 gnome-text-editor 输入门均通过，私有 Xvfb、焦点防错、文件读回和清理检查全部通过。Linux 跨重启安全持久化、篡改拒绝、回滚拒绝和长程恢复均通过，目录级 fsync 可用。

Linux 证据明确把 Windows 与 macOS 标为 `SKIP`。Docker/WSL 不能提供 macOS 图形会话，因此不生成伪三平台结论。

## 完成三平台验收

在有仓库写入权限的环境中，将当前工作树提交并推送后，打开 GitHub Actions 的 `real-app-platforms`，执行 `workflow_dispatch`。也可以使用以下命令。

```bash
gh workflow run real-app-platforms.yml --ref fusion
```

需要 `GH_TOKEN` 或已登录的 `gh`。macOS runner 需要允许 Terminal/Node 控制 TextEdit。工作流的 `merge-platform-evidence` 会在三平台证据齐全后运行 `publish_desktop_evidence --three` 和 `verify_current_evidence_set --three`。任一平台缺失、身份不一致、重复样本失败或 TextEdit 权限不足都会阻止最终归档。

## 当前边界

本机没有 macOS 图形运行器、远程 Mac 或 GitHub 凭据，所以本轮完成了 Linux 真实 runner 和三平台工作流接入检查，未宣称三平台最终 PASS。三平台最终状态必须以 macOS runner 产生的 TextEdit 真实回执为准。
