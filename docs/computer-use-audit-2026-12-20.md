# 桌面执行与异常恢复审计 · 2026-12-20

Windows 和 Linux 各完成三轮七场景实验。即使页面、条数和最后版本都正确，仍可能存在早期记录漂移。第二个应用在首次复核之后改动第 3 条记录时，七次实验均保留改动并暂停。应用和控制器共同中断后，另七次实验在验证阶段再次终止恢复进程，最终只补验证结算。详见[长程恢复实测](long-horizon-recovery-chain-probe.md)。

## 研究依据和可检验问题

| 研究 | 本项目的验证问题 | 本轮做法 |
| --- | --- | --- |
| [Bu 等，ICML 2026](https://proceedings.mlr.press/v306/bu26b.html) 将错误恢复作为可执行的独立测试目标 | 系统能否区分成功完成与应当暂停 | 逐项核验应用结果、控制器请求数和日志，包含第二次崩溃和并发改动 |
| [OS-RecoveryEval](https://arxiv.org/abs/2610.27645) 研究长程任务中早期错误与后期症状分离 | 最后一条正确时，能否识别更早的修改 | 第 4 步更改第 3 条记录，直到第 24 步中断才核验完整序列 |
| [Retry Safety](https://arxiv.org/abs/2612.22975) 研究结果未知时的记录查询与幂等键 | 应答丢失时，页面重投和控制器重放如何区分 | 应用端对文档与版本去重，控制器恢复前后核对请求数、业务文件和 WAL |
| [One Step, Four Clocks](https://arxiv.org/abs/2611.31522) 区分环境变化、观察、决策和回执时刻 | 判稳后再次抓屏会不会把另一时刻当成证据 | 在同一原始帧上执行局部判稳和全屏取证，发送前复核焦点 |
| [OSWorld-Human](https://arxiv.org/abs/2506.16042) 与 [OSWorld 2.0](https://arxiv.org/abs/2606.29537) 分别考察用时和真实长程工作流 | 底层提速能否转化为用户可见收益 | 分开报告环节对照、完整应用时长和任务正确性。未运行公开基准 |

这些论文提供实验假设。下表只使用本地测量，未借用论文分数。对照固定相同检查条件，按 AB、BA 交替执行。分位数采用升序第 ceil(n × q) 个样本。小样本的 P95 容易受负载影响。

## 延迟对照

单位为毫秒。每行给出每个实现的样本数。

| 路径 | n | 原 P50 | 新 P50 | 原 P95 | 新 P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Windows 真屏局部判稳](../bench/evidence/cross-platform-real-apps/windows-settle.json) | 20 | 153.67 | 111.56 | 157.34 | 114.53 |
| [Linux Gedit 输入至文件回读](../bench/evidence/cross-platform-real-apps/linux/editor-samples.jsonl) | 10 | 160.14 | 100.03 | 163.24 | 102.99 |
| [Linux 双窗口与私有显示会话全程](../bench/evidence/cross-platform-real-apps/linux/editor-baseline.jsonl) | 10 | 966.58 | 718.89 | 1032.61 | 822.07 |
| [Windows 恢复查询，25 个动作](../bench/evidence/cross-platform-real-apps/windows-recovery-query.json) | 30 | 1.717 | 1.137 | 2.161 | 1.481 |
| Windows 恢复查询，256 个动作 | 30 | 13.277 | 8.386 | 15.422 | 9.551 |
| [Linux 恢复查询，25 个动作](../bench/evidence/cross-platform-real-apps/linux/recovery-query.json) | 30 | 1.335 | 0.893 | 1.866 | 1.283 |
| Linux 恢复查询，256 个动作 | 30 | 13.382 | 8.047 | 16.688 | 9.824 |
| [Windows 恢复门禁，25 个动作](../bench/evidence/cross-platform-real-apps/windows-recovery-gate.json) | 30 | 2.682 | 1.386 | 3.550 | 1.850 |
| Windows 恢复门禁，256 个动作 | 30 | 16.865 | 8.731 | 20.715 | 11.503 |
| [Linux 恢复门禁，25 个动作](../bench/evidence/cross-platform-real-apps/linux/recovery-gate.json) | 30 | 1.820 | 0.948 | 2.604 | 1.862 |
| Linux 恢复门禁，256 个动作 | 30 | 16.175 | 7.934 | 23.022 | 10.023 |
| [Windows 进程归属检查](../bench/evidence/real-app-input-gate-e2e/process-observer.json) | 30 | 212.01 | 88.12 | 247.59 | 110.81 |

- **Windows 判稳**。GDI 抓取全屏后才裁剪，因此保留末次原图可以安全省去一次全屏采集。20 对实验均判稳，捕获从每次 3 张降至 2 张。只保留次数和用时。测试另构造局部稳定、全屏内容变化的两帧，验证全屏 dHash 与 pHash 都取自第二帧。区域稳定不保证全屏稳定。
- **Linux 应用**。Debian 12.15 容器、Node 24.24.0、Gedit 44.2、私有 Xvfb、Openbox。对照仅改变 `xdotool windowactivate` 是否使用 `--sync`。两组都等待 PID、标题、活动窗口和焦点一致，发送前再次检查。两组各 10 次，均拒绝错焦点输入并验证干扰文件未变，两个进程均正常退出。这里的焦点保护由探针实现。
- **恢复查询**。同一文件、同一未结算动作、每组 4 对预热。原读取器会先完整检查再解析一次。现在只读查询复用写入端的严格扫描逻辑，按事件类型提取数据，不执行写入端的尾部修复。每个动作查询或按键查询各自扫描一次。查询异常时仍会向门禁传递完整性故障。两平台运行环境和构建摘要见报告。

- **恢复门禁**。生产 `autonomy_resume` 此前会先按运行编号查询，再全局检查遗留记录。新版一次读取全部未结算历史，从同一快照判断当前运行与遗留记录。最多 50 条，超出即暂停。两次恢复决策之间不复用结果。与前一轮已优化单次扫描的构建对比，两个构建使用同一 WAL，每次实测都验证返回的中断身份和文件字节。256 个动作时 P50 分别减少 48.2% 和 50.9%。两轮基线不同，不能将百分比相加。
- **动作身份**。逐条合法的记录也可能彼此矛盾。现在跨阶段检查风险、演练标志、运行编号、动作、令牌与窗口身份，检查派发与结算顺序。允许准备阶段补充计划和目标屏，越过执行边界后禁止替换。摘要仍可随轨迹增长。危险等级前后冲突时保留危险标记，按完整性异常处理。
- **进程归属**。独立对照使用相同的只读 WMI 查询。每次启动新进程与复用进程交替，4 对预热，30 对计时，核对每对结果与正常退出。只计请求到响应，未包含关闭时间。两组均实时查询，无缓存的进程名单。使用临时目录，无输入或窗口操作。

## 整体用时与失败边界

[Windows 四组输入实验](../bench/evidence/real-app-input-gate-e2e/probe.json)在真实记事本和独立 Edge 上执行。工具调用 P50 为 884.22 ms，P95 为 1148.85 ms。每组从准备到回读为 2189.78 至 2740.86 ms，计入自身清理后为 2810.31 至 3250.34 ms。共享启动 2300.04 ms、四组合计 11806.99 ms、最终清理 2770.89 ms，全程 16877.92 ms。其中 14 次进程查询共 1600.39 ms，已计入上述总耗时。生产工具封装使用固定策略、10 ms 判稳设置及固定派发前指纹。完整桌面测试在不同负载下运行，不能据此推断默认配置的总体收益。

同一构建的[初次测试](../bench/evidence/real-app-input-gate-e2e/before-process-observer.json)全程 46059.63 ms，单独启动 WMI 查询进程的[中间版本](../bench/evidence/real-app-input-gate-e2e/per-query-observer.json)为 30132.61 ms。中间版本同时在运行覆盖率测试。最终版本还改为用启动时保留的进程句柄关闭隔离 Edge，并行回读两个应用。前两份数据保留作开发记录，缺少最新的阶段或观察进程退出字段，无法通过新版验收。末次 [Linux Gedit](../bench/evidence/cross-platform-real-apps/linux/report.json) 输入至回读为 106.60 ms，完整私有会话为 707.76 ms。

开发期第一次检查只统计临时标题，漏掉四个空白窗口。逐个核对后已关闭。第二次把空白 TabState 文件更名当成内容变化。最终检查要求已知空白记录摘要相同，并单独记录更名。探针拒绝已打开的记事本、已保存用户标签及未知缓冲。最终实测没有残留探针进程或窗口。不同系统语言、版本和用户会话可能不满足实验前置条件。

[长程任务](long-horizon-recovery-chain-probe.md)每轮包含 7 个场景和 24 条独立校准请求。每轮完整耗时的中位数为 Windows 14917.83 ms、Linux 7118.34 ms。浏览器冷重启场景会重建浏览器进程和隔离配置目录，其余场景保持浏览器和父进程运行。业务文件比对与补结算由受控应用和实验适配器完成，模型只在给定候选中选择顺序。

[跨重启安全事件](taint-persistence-restart-probe.md)在两个平台验证了进程间恢复、旧锁隔离、篡改和合法前缀回滚后的写入拒绝。截断实验假设认证头仍在。未验证整机断电、文件系统故障或认证头与日志同步回滚。

## 运行时与验证范围

| 机制 | 审计结果 |
| --- | --- |
| 阶段、证据图与决策记录 | [配置](../src/config.ts)中的工作流、决策状态、观察账本与恢复门禁仍是按需启用。实验内有证据不代表每次生产调用都启用这些能力 |
| 物理服务重启 | [双进程测试](../python_service/tests/test_auth.py)使用同一密钥，两次创建真实服务应用。在第二个进程中缺失或旧 epoch 均得到 409 和 not_sent，当前 epoch 配合有效权限进入模拟处理器一次。使用进程内 HTTP 测试客户端，未发真实按键 |
| 应用输入 | Windows 和 Linux 的独立报告已保留。[三系统工作流](../.github/workflows/real-app-platforms.yml)尚未在远端实际执行。macOS 回执解析和清理失败路径有单元测试，尚无 TextEdit 实机报告 |
| 代码范围 | 遍历登记共 2004 个代码文件，构建清单 611 个 JS 模块。登记覆盖只说明已纳入核查范围。复查热键修饰键、知识库单例和服务启动错误监听后确认已有修复，已按 [P2 回归用例](../test/dg98.p2Sweep.test.ts) 更新三处过期登记 |

## 验证结果

- `npm run verify` 共 9209 项，9200 通过，9 跳过，0 失败。全局行覆盖 80.05%，src 行覆盖 96.67%。复用 Windows 查询进程后，另跑 65 项定向测试全部通过。上一轮 Python 单元测试共 1429 项，1427 通过，2 跳过。构建、类型检查和构建产物校验通过，610 个模块通过导入检查，另一个是 CLI 入口。
- `actionlint`、YAML 解析、合并脚本 Bash 语法检查通过。Linux 三个探针使用同一运行编号额外复跑通过。Windows 与 Linux 共七份主报告通过各自的验证器。三平台合并 CLI 仅在测试临时目录中用模拟 Mac 回执验证。
- 源码依赖检查没有发现运行时循环。接线册中 817 个例外均已登记，其中 5 个仍标为未接线。历史测试台账有 12 条计数低于实跑数量。巡检并不能证明每项功能都已在生产链路中启用。

## 复测方法

```bash
npm run build
npm run typecheck
npm run smoke:dist
npm run verify
python -m unittest discover -s python_service/tests
node bench/probe-recovery-query-cost.mjs /path/to/trusted/previous/dist
node bench/probe-recovery-query-cost.mjs /path/to/before-gate-change/dist --gate
node bench/windowsProcessObserver.mjs
python bench/probe-settle-same-frame.py /path/to/trusted/previous/screen.py
```

基线比较需要升级前可信构建和 Python 文件，报告包含版本摘要。Python 判稳实验限 Windows 真屏，需在物理服务虚拟环境中执行。Linux 的两个对照文件分别来自启用和去除重复等待的探针。运行与三平台证据合并步骤见[跨平台应用验证](cross-platform-real-app-probe.md)。

下一项应验证的假设是，当应用也重启、独立存储出现并发编辑、且模型自己规划步骤时，逐项核对仍能减少错误结算。应增加跨应用工作流、并发写入和二次崩溃，并同时计入错误结算、重复写入、错误暂停和完成用时。



