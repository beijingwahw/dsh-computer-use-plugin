# 因果脊柱设计

自主执行工具已经默认接入运行级分支推演。[最新实验](causal-choice-stress.md)覆盖多步候选、
动作重选、失败恢复与高负载前台交接。[早期主链路实测](autonomy-causal-live.md)记录首次失败和单步反馈。

## 目标

项目已经有动作生命周期、提交契约、视觉证据、决策状态、补偿、持久化和技能记忆等
多个账本。它们各自保证局部事实，却需要一个共同的因果索引来回答一条端到端问题。

> 这次动作观察了什么，为什么被选择，是否跨过物理边界，效果是否被新证据确认，失败
> 后是否恢复或升级，以及最终状态能否被重新验证？

`CausalSpine` 采用一个可注入的最小状态机，把这条路径表达为

```text
Observe → Decide → Act → Verify → Learn / Recover → Terminal
```

事实由生命周期、验证器、审批和提交契约产生。因果脊柱负责摘要索引和一致性检查。
这里的因果关系指动作的先后依赖。摘要链本身无法证明某个动作导致了某个环境变化。

## 研究依据与可检验假设

| 研究 | 本项目采用的设计 | 可反驳的条件 |
| --- | --- | --- |
| [ENVS](https://arxiv.org/abs/2606.22948) 在真实虚拟机里展开动作分支，并由环境验证候选结果 | 隔离内存推演和实测回执，宿主独立执行所选动作 | 只靠封存的候选即可结算恢复动作 |
| [OSWorld-Pro](https://arxiv.org/abs/2609.24890) 把过程中的子目标纳入评价 | 逐事件比较阶段和状态，另外报告证据是否一致 | 两条终态相同、中间路径不同的轨迹被判为一致 |
| [OS-RecoveryEval](https://arxiv.org/abs/2610.27645) 研究早期错误离开上下文后如何影响后续修复 | 要求保留从分叉点起的完整后缀，缺失时返回无法判断 | 比较器把已被截断的分支判成命中 |

本地分支是对预期事件的描述，执行时没有复制桌面或训练策略。所列论文是设计依据，
实验范围限于本仓库的接口与测试环境。

## 不变量

1. 事件只含固定枚举、有限长度字符串、时间戳和摘要。证据通过 `canonicalDigest`
   计算，原始输入不会进入快照。
2. 每个事件包含前序摘要和自身摘要。快照包含锚点、头摘要、序号和快照摘要，恢复前
   必须通过 `verifyCausalSpineSnapshot`。
3. 阶段转换是闭集。非法转换只追加有限的 invariant 记录，不推进可信状态。
4. 事件和 invariant 都有上限。截断事件时把被移除事件的摘要提升为新锚点，因此剩余
   轨迹仍可验证内部链接。保留窗口之前的事件及其阶段转换无法从单个摘要重建。
5. 记录器故障不改变动作授权。自主执行工具自动注入单动作脊柱，并在运行级记录中对照分支。
   单独调用生命周期和 runtime 时仍可显式注入 `causalSpine` 获取 `causal` 或 `causalEvidence` 字段。
6. 事件、limits 和快照都是闭合 schema。即使攻击者重新计算事件摘要或快照摘要，
   添加未知字段也不能通过恢复校验。
7. 完整轨迹校验运行标识对应的起始锚点，截断轨迹校验保留长度和窗口内的每次转换。
   摘要只检查一致性。可以任意构造合法轨迹的调用者仍需要独立的环境验证和权限检查。
8. `finished` 表示结算流程结束。已经发生的 `failed` 或 `aborted` 保留原判。
   核验为否记为 `rejected`，核验不可用或试运行记为 `unknown`。授权兑换故障和待补偿
   分别记为 `failed` 和 `escalated`，优先于普通效果判定。

## 接线面

- `runActionLifecycle` 与 `runActionLifecycleDeferred` 在接受生命周期事件后投影
  摘要事件，并在完成或显式结算时返回快照。
- `RuntimeDeps.causalSpine` 使 autonomy runtime 可以为高层观察动作提供完整的
  Observe、Decide、Act、Verify、Recover、Terminal 轨迹。
- `ExecOutcome.causalEvidence` 是可选的 secret-safe 回执。缺少注入时字段缺席，
  兼容既有深比较和下游协议。
- `ReplayGateConfig.causalSpine` 让宏重放的每一步共享同一条摘要链。安全闸拦截、
  物理派发、效果核验和终态都会留下有界事件。
- `HostExecutorVerifyOptions.causalSpine` 让沙箱对象执行器返回经过校验的步骤快照，
  `HostReplayOutcome.causalEvidence` 汇总最后一个可信快照。
- Evidence Graph 只接收版本、阶段、状态、序号和摘要，不复制原始动作或截图。
  Recovery settlement 会拒绝形状错误或非 terminal 的快照。
- `CausalSpineStore` 提供显式的跨重启保存与恢复。写入使用临时文件、fsync 和原子
  rename，外层 envelope 绑定保存时间与快照摘要。读取会先校验 envelope、快照链和摘要，
  只有 `CausalSpine.restore` 成功后才返回可用实例。宿主可以提供
  `expectedRunId`，使保存和读取都拒绝跨 run 的快照串用。
- `CausalSpineForkLedger` 从一个已验证前缀创建有界候选分支。分支只在内存中记录摘要，
  不修改 live spine。分支必须先封存，采纳时还要确认父快照没有变化，并且候选已经到达
  经过校验的 terminal 状态。陈旧父本、未封存分支和未知分支都会 fail closed。

## 迁移策略

先在宿主的一个 run 域注入 `new CausalSpine({ runId })`，将快照发送到现有审计或
检查点通道。需要跨重启时显式创建 `new CausalSpineStore(path)` 并调用 `save(spine)`，
恢复调用 `load()` 后只接收已验证的 `spine`。因果脊柱不会替代已有审计、批准、提交、
核验或补偿账本，这些账本继续负责各自领域的权威事实。存储器也不会恢复审批、租约、
权限或执行能力。

存储封装升级到 v2，把版本、保存时间和快照一起纳入摘要。旧的试验性 v1 封装会得到
`unsupported-version`。保留旧文件，另建新运行的存储路径。若启用 `expectedRunId`，
保存前还会检查路径上已有的记录。宿主需确保单写者，文件替换无法代替并发写入锁。

## 分支与观测对照

每个账本最多保留 16 个分支，每个分支最多保留 256 个事件。分支从父快照出发，必须新增
事件并到达终态。任一次非法事件会使该分支失效。`adopt` 检查父快照是否仍然一致，返回
冻结的 `proposal` 摘要。早期实验接口的 `spine` 字段已移除。提案不含可恢复的事件链。

```ts
const live = new CausalSpine({ runId: 'example' });
live.observe('accepted');
const ledger = new CausalSpineForkLedger();
const { forkId } = ledger.fork(live);
if (!forkId) throw new Error('fork failed');
ledger.record(forkId, { stage: 'decide', status: 'accepted' });
ledger.record(forkId, { stage: 'terminal', status: 'completed' });
if (!ledger.seal(forkId).ok) throw new Error('seal failed');
const { proposal } = ledger.adopt(forkId, live);
if (!proposal) throw new Error('stale proposal');

// 独立观测示例。生产代码应从生命周期接收观测结果。
live.decide('accepted');
live.terminal('failed');
const result = ledger.compare(forkId, live.snapshot());
// { outcome: 'diverged', firstDifference: 3 }
```

比较时，第一条新增事件的父摘要必须等于分叉点的头摘要。阶段或状态不同、长度不等时，
`firstDifference` 是从 1 开始的全局事件序号。过程相同才会输出 `evidenceMatches`，
它比较证据摘要和原因码，忽略时间戳。证据一致也可能意味着两边都没有提供证据。
未结束、异源、截断或无效的观测返回 `inconclusive`。比较结果不授予执行、恢复或学习权限。

### 保留窗口的判定条件

设分叉点序号为 `p`，候选和实测的末序号分别为 `c` 和 `a`，对应窗口容量为
`Wc` 和 `Wa`。对于同一运行中两条已结束、序号连续的有效轨迹，两个非空后缀完整可见
的充要条件为

```text
0 < c - p ≤ Wc     且     0 < a - p ≤ Wa
```

证明可以只看一条轨迹。末序号为 `n` 时，先进先出窗口保留从 `max(1, n - W + 1)`
到 `n` 的事件。比较需要的第一条事件是 `p + 1`，它落在窗口内恰好要求
`0 < n - p ≤ W`。两侧都满足后，还要验证各自首条新增事件的父摘要与分叉点头摘要一致。
这一步允许分叉点事件本身已被淘汰。若更早的新增事件也被淘汰，现有数据只支持保留判断，
无法保证找到首次分歧。

因此，在共同容量 `W` 和某组已知后续中，若长度不超过 `W` 的路径有 `k` 条，
从同一前缀组成的有序配对中，恰有 `k²` 对可完整比较。这给出了下面窗口实验的独立预测。

## 本地对照实验

在即时和延迟结算两条路径上分别运行七种夹具。每种夹具由测试回调给定派发边界和核验结果。
以旧的 `finished → completed` 映射作为对照，比较相同调用得到的流程阶段与新投影。

| 夹具 | 旧映射 | 新投影 |
| --- | --- | --- |
| 效果核验通过 | completed | completed |
| 效果核验为否 | completed | rejected |
| 核验不可用且结果缺失 | completed | unknown |
| 核验不可用却返回真值 | completed | unknown |
| 试运行得到真值 | completed | unknown |
| 跨过派发边界前抛错 | completed | aborted |
| 跨过派发边界后抛错 | completed | failed |

14 条路径都以 `finished` 结束。按夹具预期，只有 2 条具备成功证据。旧映射将其余 12 条也记为成功，
新投影对这 12 条均保留了非成功状态。该结果只描述这组确定性反例，不能外推到自主任务成功率。
另有 56 组阶段组合测试，逐一检查写入器和恢复验证器对同一转换的裁决是否一致。

第二组实验将六条路径和两种终态组合成 12 种后续，交叉配对后分别设置 2、3、4 个事件的
保留窗口。下表给出全部 432 对的预期分类，测试逐项断言分类及首次分歧位置。

| 窗口容量 | 过程一致 | 可定位分歧 | 记录不足 |
| --- | ---: | ---: | ---: |
| 2 | 2 | 2 | 140 |
| 3 | 4 | 12 | 128 |
| 4 | 12 | 132 | 0 |
| 合计 | 18 | 146 | 268 |

容量为 2 时只能完整保留两种后续，144 对里仅 4 对足以比较。记录不足的 268 对全部返回
`inconclusive`。这组实验覆盖人工限定的路径集合，无法推断实际工作负载的窗口需求。

```powershell
node --test --import ./test/register.mjs test/kernel.causalSpine.test.ts test/kernel.causalSpineFork.test.ts test/workflowRecoveryDispatch.test.ts
```

## 早期原型的真实应用回归

批次 `causal-20261222-1202` 使用同一份 614 模块构建。在 Windows 主机和禁网 Linux 容器
中分别执行原生输入、崩溃恢复、持久化和重复实验。[验收清单](../bench/evidence-causal-archive/acceptance.json)
绑定 14 份回执。macOS 预检返回 `SKIP`，三平台状态为 `PARTIAL`。
这些探针检查改动后的真实应用链路。分支比较的直接证据来自上面的确定性测试。

| 环境 | 原生输入 | 7 种恢复情形各运行 3 次 | 恢复期间额外保存尝试 |
| --- | --- | --- | ---: |
| Windows | 重跑时记事本和 Edge 各通过允许与拒绝两组检查 | 9 次完成结算，12 次保持待处理 | 0 |
| Linux | gedit 与 GNOME Text Editor 各通过 1 次基准和 5 次重复 | 9 次完成结算，12 次保持待处理 | 0 |

Windows [首次尝试](../bench/evidence-causal-attempts/causal-20261222-1202/windows-input-first.json)
在记事本拒绝输入场景提前升级，没有走到焦点拦截步骤。两处应用内容保持预期，清理结果正常。
由于该次探针失败，后续两组 Edge 检查未执行。[后续调查](autonomy-causal-live.md)把失败定位到第二次前台交接。相同构建和相同探针在全量测试结束后
[单独重跑](../bench/evidence-causal-archive/real-app-input-gate-e2e/probe.json)通过四组检查。
保留失败样本用于排查，不能由一次重跑推断稳定通过率。

### 跨系统快照往返

另用构建后的 `dist/index.js` 做了一次跨进程兼容性检查。事件由测试程序构造，不计入
真实应用回执。Windows 使用 Node 24.21.0，禁网 Linux 容器使用 Node 24.24.0。

1. Windows 以 `maxEvents = 3` 依次写入 observe、decide、act、verify，落盘时保留序号 2 到 4。
2. Linux 先使用不同的 `expectedRunId`，得到 `run-id-mismatch`。正确绑定后读到与 Windows
   一致的第 4 条事件摘要，追加模拟的 `terminal / failed`，另存为第二个文件。
3. Windows 读回序号 3 到 5，确认第 5 条的父摘要等于原第 4 条的摘要。对原前缀上
   `terminal / completed` 的候选，比较器输出 `firstDifference = 5`，在新状态上采纳得到
   `stale-base`。全程未恢复任何执行授权。

### 复核与复现

```powershell
npm run smoke:dist
npm run verify:evidence
node scripts/verify_current_evidence_set.mjs --three
```

前两项核对本地构建与[当前双平台归档](../bench/evidence-horizon-archive/acceptance.json)。第三项需要真实的 macOS 报告，在当前归档上应报告缺少
`darwin`。验证器同时核对运行标识、清单字节摘要、探针源码摘要和 Windows 原生输入报告的
内容摘要。校验成功只证明这些记录相互一致。重新采样需按[真实应用工作流](../.github/workflows/real-app-platforms.yml)
执行各平台探针，将实际输出发布到新目录，保留历史文件原始字节。

