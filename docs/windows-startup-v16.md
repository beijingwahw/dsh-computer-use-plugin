# Windows 冷启动、初始化和视觉派发 V16

V16 重构了三条共享热路径。物理服务健康握手中的屏幕、surface 和硬件缓存面并行读取。显示器枚举在同一控制器上合并在途请求，并只保留 100ms 的事实租约。视觉场景键复用同一帧已经计算出的摘要，避免重复哈希。服务管理器把 nonce 认证后得到的健康快照交给适配器，适配器重复执行派发策略校验后复用它，省去第二次相同的健康往返。

## 理论依据

- [GUIFlow](https://arxiv.org/abs/2610.34959) 指出 GUI agent 会对高度重叠的观察重复计算表示。V16 只复用同一帧的纯摘要，不复用新的屏幕事实，也不跳过派发前新鲜度检查。
- [PastForward](https://arxiv.org/abs/2609.32166) 研究计算经验复用。V16 将复用范围限制在已认证的健康快照和 100ms 显示器事实租约，服务重启或租约过期后重新取证。
- [Temporal UI State Inconsistency](https://arxiv.org/abs/2604.18860) 说明观察与动作之间存在 TOCTOU 风险。显示器布局缓存采用极短租约，适配器对启动快照再次验证 dispatch fencing 和 epoch，不把缓存当成动作授权。
- Microsoft UI Automation 的 [FindAllBuildCache](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-findallbuildcache) 文档指出逐属性跨进程读取成本较高。该批量读取路径继续保留，V16 将优化集中在更早的共享初始化阶段。

## 安全边界

健康快照只有通过服务管理器 nonce HMAC 质询的响应才可进入适配器初始缓存。适配器仍校验健康结构、dispatch fencing、服务 epoch 和运行时画像。显示器清单只复制返回对象，缓存不提供输入权限。截图和动作路径继续使用新鲜帧、窗口身份、取消信号和 epoch fencing。

## 验收口径

V16 必须在代码、测试和构建全部通过后运行 Windows/Linux 真实应用探针。报告同时记录服务启动、应用初始化、视觉派发、四组输入回读、跨重启安全事件和长程恢复。没有可授权的 macOS 图形桌面时，三平台结果保持 `PARTIAL`，不会把缺失平台写成通过。

## 2026 年 12 月 21 日实测

V16 主归档位于 [bench/evidence-v16](../bench/evidence-v16/)，运行编号为 `desktop-20261221014620`。Windows 主批次四个场景全部通过，fixture-to-readback p50 为 801.69ms，p95 为 1302.81ms，autonomous dispatch p50 为 520.25ms，p95 为 922.26ms，应用联合启动为 2635.51ms，整批为 9420.94ms。两次独立长程重复也全部完成，其中已提交故障恢复保持 `SUCCESS`，缺失和陈旧故障按安全策略保持 `DEGRADED/HOLD`。

独立启动/撤销探针记录启动 710.04ms、空白正文确认 894.05ms、恢复 593.96ms，待处理项和残留进程均为零。跨重启安全探针和 24 项长程恢复链均为 PASS。当前主机是 Windows，因此 Linux 原生编辑器和 macOS TextEdit 只产生 `SKIP` 诊断，归档保持 `PARTIAL`。当前机器保留非环回路由，网络边界标记为降级。目录级 fsync 不可用，断电耐久性边界仍为文件 fsync。

