# Computer Use 验证记录

2026 年 12 月 20 日，批次 `local-20261220144013-v15`。Windows 和 Linux 使用同一份 dist。两端都通过了 `npm run verify:evidence`。macOS 仅有 [非本机跳过记录](../bench/evidence/cross-platform-real-apps/mac-preflight.json)，没有真实 TextEdit 会话或三平台合并结果。

## 桌面实测

| 实验 | 观测结果 | 计时区间 |
| --- | --- | --- |
| [Windows 记事本与 Edge](../bench/evidence/real-app-input-gate-e2e/probe.json) | 允许输入 2 次，焦点被夺取后拒绝 2 次。四组共 16,122.05 ms | 包含共享启动与清理。单组从建临时文档至独立回读为 1,777.59 至 2,611.28 ms |
| [Linux gedit](../bench/evidence/cross-platform-real-apps/linux/report.json) | 55.55 ms，含启动与清理的会话为 654.40 ms | 私有 Xvfb 中定位目标、输入、保存、文件回读 |
| [Linux 双编辑器](../bench/evidence/cross-platform-real-apps/linux/editor-current-repeats.jsonl) | 主报告加五轮重复，两个编辑器共 12 次均通过。没有重试激活 | gedit 为 56.07 至 111.99 ms，GNOME Text Editor 为 63.14 至 131.69 ms |
| [安全事件落盘与恢复](taint-persistence-restart-probe.md) | 两端都恢复了两条记录。持锁进程被终止后，继任进程隔离旧锁。篡改及截断后拒绝追加 | Windows 观察到文件 fsync，Linux 观察到文件与目录 fsync。未做整机断电实验 |
| [浏览器长程实验](long-horizon-recovery-chain-probe.md) | 两端各三轮，每轮七种故障。18 次正确结算，24 次正确暂停。1,068 个动作标识互异 | 每场景计划 24 项编辑。三轮七场景套件中位耗时为 Windows 17.60 秒、Linux 23.64 秒 |

Windows 的自动执行段四组样本 P50 为 935.42 ms，P95 为 1,209.98 ms，后者等于最大值。探针采用固定策略，包含故意触发的拒绝。样本不足以估计实际用户长尾，也没有同条件 Windows 提速结论。记事本重新命名了一个空缓冲区，检查确认原有标签和缓冲区保留，探针进程和窗口无残留。

## Linux 配对对照

[原始配对数据](../bench/evidence/cross-platform-real-apps/linux/editor-paired-comparison.json)单独记录实验前后两个实现的 SHA-256。使用同一 Debian 容器，每个编辑器实测十对，交替旧版先跑和新版先跑。每次都创建独立显示器、D-Bus 会话和配置目录。下表单位为毫秒。

| 编辑器 | 定位到保存回读中位数，旧 → 新 | 每对节省的中位数 | 含启动清理中位数，旧 → 新 | 每对节省的中位数 |
| --- | ---: | ---: | ---: | ---: |
| gedit | 73.135 → 50.670 | 22.250 | 641.765 → 548.760 | 93.520 |
| GNOME Text Editor | 73.925 → 51.755 | 21.880 | 633.605 → 544.965 | 87.765 |

20 对中两项指标均有改善。两组中位数分别计算，每对节省量先做差再取中位数。所有 40 次会话都核验了错误焦点拒绝、独立文件回读、诱饵窗口未变和清理。原生实验只涉及私有 X11，会话计时不含返回后的临时目录删除。不能外推至 Wayland、实体多屏或任意桌面。

早先 v14 的 Linux 主探针因 Openbox 无法打开显示器而失败，未合并到 v15。修复后先验证 Xvfb 和 Openbox 就绪，再启动两个独立编辑器。焦点检查将活动窗口查询放到命令尾部，并单独查询键盘焦点。对真实按键禁用固定字符延时。单核压力检查通过 24 次。以上多项变更一起比较，无法分配每项的独立贡献。

## 实验设计依据

- [OSWorld-Human](https://arxiv.org/abs/2506.16042) 分解任务耗时。这里分开保存定位、派发、核验和整段会话时间。
- [OSWorld-Pro](https://arxiv.org/abs/2609.24890) 关注中间过程。每次恢复核对动作顺序、实际写入、独立读回和剩余待处理项。
- [Latent Failure, Distant Repair](https://arxiv.org/abs/2610.27645) 讨论早期错误延迟显现。实验改变第三条记录并保留正确数量和尾版本，验证恢复能发现早期漂移。
- [OSWorld 2.0](https://arxiv.org/abs/2606.29537) 面向长程真实工作流。这里使用本地受控应用和真实浏览器进程，故障由探针注入，未运行这些论文的公开基准。

## 核验方式与边界

`npm run verify:evidence` 使用宿主感知入口。Windows/Linux 继续验证已保存的 12 个文件，Darwin runner 则验证原生 TextEdit 报告、PASS 预检、两次 native-app 重复、跨进程安全恢复和长程报告。两种路径都检查同一批次、构建、探针源码、主报告和重复样本。指定 `DSH_EVIDENCE_RUN` 时还核对当前 dist 清单。`npm run smoke:dist` 检查实际产物字节。独立配对实验由 `test/linuxNativeEditorMatrix.test.ts` 复算。报告摘要可发现内容变化，无法单独证明来源可信。

Windows 和 Linux 的网络状态均为 `DEGRADED`，没有证实主机只允许回环。Linux 容器使用 bridge 网络。跨重启指进程重启，未测试整机掉电或密钥、日志和认证头同时回滚。三平台工作流细节见[实测说明](cross-platform-real-app-probe.md)。

## v15.1 测试套件与真机回归（2026-12-20）

- 全量回归：`npm test` 通过 736/736 文件对账，9259 项中 9258 通过、1 项平台条件跳过、0 失败。
- 全量基准：`npm run bench` 对账 19/19 文件，65 项中 48 通过、17 项 Windows/交互环境条件跳过、0 失败。Linux 私有 Xvfb 另行执行 `realMachine.bench.ts` 与 `jointCalibration.bench.ts` 的真机子集，2/2 通过。真实 tkinter、ImageMagick 截屏、离线 Tesseract OCR、xdotool 点击和状态文件裁决均在链路内。Day1 陷阱学习后，Day2 跨进程恢复实际派发 1 次、陷阱点击 0 次并成功，遗忘症对照仍失败。
- 探针层把 Windows、复杂 Windows 和 Linux 重复的 OCR worker 生命周期合并到 `test/lib/benchOcr.ts`。worker 使用仓库本地 `eng.traineddata`，禁止网络下载和缓存副本，串行化识别与异步终止。
- `epochNu` 的 60ms 沉降断言改成受控 Node fake clock，逐边界验证第 59ms 尚未取样、第 60ms 恰好完成，避免真实调度抖动造成假红。
- 覆盖率门禁现在要求唯一完整的 `[inventory]` 回执，并核对文件数与测试总数。`npm run judge:coverage` 通过，9259 项中 9258 项通过、1 项跳过，全局行覆盖 80.07%，共同文件覆盖棘轮通过。
- 遍历注册表已登记共享 OCR 文件。`npx tsc --noEmit`、`npm run lint:traversal`、`npm run smoke:dist`、`npm run verify:evidence`、`npm run bench:integrity` 和 `git diff --check` 均通过。

本批次仍没有已授权的 macOS 运行器，因此没有宣称真实 TextEdit 会话或三平台合并通过。Windows 真实应用证据来自已有受控 Notepad/Edge 探针，Linux 新增真实应用验证运行在私有 Xvfb 容器中。

新增 `scripts/verify_current_host_evidence_set.mjs` 解决了本地验收器过去把 macOS 永久视为 `SKIP` 的结构性缺口。它只在跨平台报告声明 `host.platform=darwin` 时切换到 Darwin 原生证据布局，缺少 TextEdit 或重复样本会直接失败，不会回退到浏览器诊断或伪造通过。

## v15.2 主机边界与测试闭环（2026-12-20）

- Darwin 路由现在把报告宿主绑定到实际 `process.platform`，伪造 `host.platform=darwin` 的报告在 Windows/Linux 上直接拒绝。
- 新增逐项缺失矩阵，`mac-preflight.json`、`native-app-repeats.jsonl`、跨重启报告和长程恢复报告任一缺失都会失败。
- workflow 静态测试锁定 macOS 预检、TextEdit 原生门禁、两次 native-app 重复、跨重启和长程门禁，防止 CI 回退到诊断浏览器路径。
- 本轮完整回归为 9259 项中 9258 通过、1 项条件跳过、0 失败。覆盖率门禁全局行覆盖 80.07%，基准套件为 65 项中 48 通过、17 项环境条件跳过、0 失败。
- 现有 Windows/Linux 归档仍使用原有 V1 `evidenceCodeSha256`。没有 macOS 实机时不重签旧证据，也不把新的主机包装器伪装成旧探针源码。下一次真实三平台批次应采用独立的主机验证器版本字段后再迁移。
