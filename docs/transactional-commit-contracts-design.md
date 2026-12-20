# Evidence-Bound Transactional Commit Contracts — 设计

## 1. 目标与非目标

为自主环增加默认关闭的**版本绑定事务提交契约**：宿主显式声明某个动作在执行前必须满足的状态条件、执行后必须由独立通道读回的状态，以及允许的动作身份、surface、派发次数与有效期。契约只能证明“在声明的观测条件下是否提交”，不能证明语义正确或任务成功。

第一版不做：

- 不让模型编写、修改或签署契约；
- 不自动执行代码、shell、文件补丁或程序化通道；
- 不绕过宪法、审批、公证、新鲜度、焦点/surface、Action Spine lifecycle、补偿或独立终局 oracle；
- 不把 executor 自证升级为 independent read-back；
- 不持久化授权、审批、物理租约或完成权；
- 不宣称真实长程收益或 SOTA。

## 2. 研究依据

- **CommitJIT**（[arXiv:2611.39728](https://arxiv.org/abs/2611.39728)）：before-commit 检查、write-ahead saga、graded read-back 与 verified replay；
- **RevGuard**（[arXiv:2611.40161](https://arxiv.org/abs/2611.40161)）：不可变、版本绑定的编辑契约与最小权限投影；
- **Reliable Agentic Data Systems**（[arXiv:2611.36738](https://arxiv.org/abs/2611.36738)）：记录结果有效条件、输入变化、血缘与时间，在信息所在层确定性执法；
- **Grounded Policy Learning**（[arXiv:2612.04357](https://arxiv.org/abs/2612.04357)）：动作必须对当前屏幕敏感，不能只由任务与历史推导；
- **Shell or Screen?**（[arXiv:2612.04217](https://arxiv.org/abs/2612.04217)）：混合路由必须消费计算机现场事实，静态规则不足以替代状态观察；
- **Visual Authority Drift**（[arXiv:2611.38080](https://arxiv.org/abs/2611.38080)）：任务成功与最小权限正确性必须联合验证。

## 3. 总体结构

```text
host contract registry ──resolve(action identity)──► immutable CommitContract
                                                          │
host independent state observer ──precondition read──► CommitContractLedger.prepare
                                                          │ allow
autonomy execute ──Action Spine boundary────────────► ledger.markDispatched
                                                          │
host independent state observer ──fresh read-back────► ledger.settle
                                                          │
secret-safe CommitReceipt ◄─────────────────────────────┘
```

契约注册表与状态观察器都是宿主可信注入端口。模型只能看到动作与秘密安全摘要，不能直接写契约或读回状态。

## 4. 核心类型

### 4.1 动作身份

```ts
interface CommitActionIdentity {
  kind: string;                 // closed AutonomyActionKind
  targetDigest: string | null;  // SHA-256(target label/bbox/window binding)
  payloadDigest: string | null; // SHA-256(canonical safe payload projection)
  surface: string | null;       // canonical surface or null
  sessionDigest: string;        // SHA-256(session/run binding)
}
```

原始 target、payload、typed text、窗口 ID、标题与审批令牌不进入契约。

### 4.2 状态通道与观测

```ts
type CommitChannel = 'gui' | 'uia' | 'dom' | 'file' | 'program' | 'system';

interface CommitStateObservation {
  channel: CommitChannel;
  surface: string | null;
  sessionDigest: string;
  revision: string;       // opaque host state revision, SHA-256
  stateDigest: string;    // SHA-256 of canonical secret-safe state projection
  observedAt: number;
  available: boolean;
  evidenceRefs: string[]; // Evidence Graph node IDs only
}
```

观察器负责把原始 GUI/UIA/DOM/文件/程序状态投影为上述事实；纯核不读取原始状态，也不推断语义。

### 4.3 条件

```ts
type CommitConditionKind = 'revision-equals' | 'digest-equals' | 'exists' | 'changed';

interface CommitCondition {
  id: string;
  channel: CommitChannel;
  kind: CommitConditionKind;
  expectedRevision?: string;
  expectedDigest?: string;
  required: boolean;
}
```

- `revision-equals`：观测 revision 精确等于期望值；
- `digest-equals`：观测 stateDigest 精确等于期望值；
- `exists`：观测 available 且 stateDigest 非空；
- `changed`：观测 available 且 revision 不等于契约的 precondition revision。

### 4.4 不可变契约

```ts
interface CommitContract {
  version: 1;
  id: string;
  action: CommitActionIdentity;
  issuedAt: number;
  expiresAt: number;
  maxUses: number;                    // default 1
  maxPhysicalDispatches: number;      // default 1
  expectedPreconditionRevision: string;
  maxPreconditionAgeMs: number;
  preconditions: CommitCondition[];
  postconditions: CommitCondition[];
  readbackChannels: CommitChannel[];
  maxReadbackAgeMs: number;
  evidenceRefs: string[];
  digest: string;
}
```

约束：

- `id` 封闭正则、全仓唯一；
- `action.kind/targetDigest/payloadDigest/surface` 精确匹配；
- `expiresAt > issuedAt`；
- `1 <= maxUses <= 8`、`1 <= maxPhysicalDispatches <= 8`；
- 最多 32 个 precondition、32 个 postcondition、8 个 readback channel、16 个 evidence ref；
- `readbackChannels` 必须覆盖所有 required postcondition channel；
- 契约注册后不可变；任何修改都会改变 digest 并被拒绝。

### 4.5 回执

```ts
type CommitReceiptStatus =
  | 'verified' | 'failed' | 'unverified' | 'aborted' | 'expired' | 'replayed';

type CommitReasonCode =
  | 'invalid-contract' | 'duplicate-contract' | 'contract-not-found' | 'contract-expired'
  | 'contract-replay' | 'action-mismatch' | 'surface-mismatch' | 'session-mismatch'
  | 'scope-denied' | 'invalid-observation' | 'precondition-missing' | 'precondition-stale'
  | 'precondition-failed' | 'state-revision-mismatch' | 'channel-disagreement'
  | 'commit-not-active' | 'commit-already-settled' | 'invalid-transition'
  | 'dispatch-unknown' | 'dispatch-limit-exceeded' | 'readback-unavailable'
  | 'readback-stale' | 'readback-channel-missing' | 'postcondition-failed'
  | 'postcondition-revision-unchanged' | 'capacity-exceeded' | 'verified' | 'aborted';

interface CommitReceipt {
  contractId: string;
  contractDigest: string;
  actionDigest: string;
  status: CommitReceiptStatus;
  reasonCode: CommitReasonCode;
  physicalDispatches: number | null;
  boundaryCrossed: boolean;
  preconditionRevision: string | null;
  readbackRevisions: Array<{ channel: CommitChannel; revision: string }>;
  evidenceRefs: string[];
  startedAt: number;
  settledAt: number;
  digest: string;
}
```

回执只包含 ID、digest、封闭枚举、计数与时间，不包含原始状态值。

## 5. 状态机

```text
registered ──prepare allow──► authorized ──boundary──► dispatched ──settle──► verified
     │                           │                       │                     │
     ├──expired──► expired       ├──abort──► aborted     ├──unknown──► unverified
     └──invalid──► failed        └──deny──► failed       └──fail──► failed
```

规则：

1. `prepare` 在任何物理派发前运行；失败时 `physicalDispatches=0`；
2. `authorized` 立即占用一次 `maxUses`，防止并发重放；
3. `markDispatched` 只能从 `authorized` 进入 `dispatched`，重复 boundary 幂等；真实派发数在 `settle` 校验上限；
4. `abort` 只能从 `authorized` 进入 `aborted`；未过 boundary 的契约不能 `verified`；
5. `settle` 必须包含所有 required readback channel 的新鲜观测；
6. 任一 required postcondition 失败、必需通道缺失或通道 revision 不一致时 `failed`；
7. 读回缺失、超时、抛错或过期时 `unverified`，不得声明 progress；
8. 契约可以否决 progress，**永远不能**把 executor 的 `no_effect/error` 升级为 progress；
9. `maxUses` 用尽后重复 prepare 返回 `replayed`，不再次派发；
10. `changed` 条件比较 readback revision 与本次 commit 在 prepare 时记录的 precondition revision；
11. session/surface 不匹配属于绑定失败，不能靠相同 contract ID 跨任务复用；
12. 第一版无持久化；run 结束只保留有界秘密安全快照。

## 6. 确定性纯核 API

```ts
type CommitContractInput = Omit<CommitContract, 'digest'>;

interface CommitObservationSet {
  sessionDigest: string;
  surface: string | null;
  observations: CommitStateObservation[];
}

interface PrepareCommitInput {
  contractId: string;
  action: CommitActionIdentity;
  observations: CommitObservationSet;
  now: number;
}

interface CommitPreparation {
  commitId: string | null;
  allowed: boolean;
  reasonCode?: CommitReasonCode;
  receipt?: CommitReceipt;
}

interface MarkCommitDispatchedInput {
  commitId: string;
  at: number;
}

interface CommitBoundaryResult {
  ok: boolean;
  reasonCode?: CommitReasonCode;
}

interface SettleCommitInput {
  commitId: string;
  observations: CommitObservationSet;
  executorOutcome: 'progress' | 'no_effect' | 'regress' | 'error';
  physicalDispatches: number | null;
  now: number;
}

interface AbortCommitInput {
  commitId: string;
  reason?: 'preflight-no-dispatch' | 'executor-not-called' | 'boundary-missing' | 'cancelled';
  now: number;
}

interface CommitContractLedgerPort {
  register(contract: CommitContractInput): { ok: boolean; reason?: CommitReasonCode; digest?: string };
  prepare(input: PrepareCommitInput): CommitPreparation;
  markDispatched(input: MarkCommitDispatchedInput): CommitBoundaryResult;
  settle(input: SettleCommitInput): CommitReceipt | null;
  abort(input: AbortCommitInput): CommitReceipt | null;
  recordUncovered(): void;
  summary(): CommitContractSummary | null;
  snapshot(): CommitContractSnapshot | null;
  reset(): void;
}
```

- `register` 完整校验并由纯核计算 digest；宿主不能提交自签 digest，重复 ID 同 digest 幂等、异 digest 拒绝；
- `prepare` 校验 action/session/surface/scope/expiry/replay/precondition/freshness/revision，返回唯一 `commitId` 并立即占用一次 `maxUses`；
- `markDispatched` 只记录物理边界，不猜测派发数量；真实 `physicalDispatches` 在 `settle` 校验上限；
- `settle` 校验 readback 新鲜度、通道一致性、postcondition、revision 变化与真实派发数；边界已跨但真实派发为 0/null 时记 `unverified/dispatch-unknown`；
- `abort` 用于 executor 未调用或边界未跨；未过边界不得 verified；
- `settle` / `abort` 对畸形输入或未知 commit 返回 `null`，不部分水合；
- `recordUncovered` 统计未覆盖 action，`summary()` 返回防御性紧凑摘要；
- 所有输入畸形时保留上一快照，不部分水合；
- 容量默认 128 contracts、256 commits/receipts、32 diagnostics；FIFO 驱逐并累计 omitted，receipt 驱逐优先保留 commit 引用完整性；
- canonical SHA-256 digest 与防御性 `structuredClone` 快照；
- `verifyCommitContractSnapshot()` 对 summary、contract/commit/receipt 索引、状态计数、生命周期链与 digest 做 fail-closed 校验。

### 6.1 快照形状

```ts
interface CommitContractSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  contracts: Array<{
    id: string;
    digest: string;
    actionDigest: string;
    expiresAt: number;
    uses: number;
    maxUses: number;
    status: 'registered' | 'active' | 'exhausted' | 'expired';
  }>;
  commits: Array<{
    commitId: string;
    contractId: string;
    status: 'authorized' | 'dispatched' | 'verified' | 'failed' | 'unverified' | 'aborted' | 'expired' | 'replayed';
    startedAt: number;
    settledAt: number | null;
    physicalDispatches: number | null;
    boundaryCrossed: boolean;
    receiptDigest: string | null;
  }>;
  receipts: CommitReceipt[];
  summary: {
    contracts: number;
    commits: number;
    authorized: number;
    dispatched: number;
    verified: number;
    failed: number;
    unverified: number;
    aborted: number;
    expired: number;
    replayed: number;
    uncovered: number;
    lastReasonCode: CommitReasonCode | null;
  };
  diagnostics: Array<{ code: CommitReasonCode; commitId?: string; contractId?: string }>;
  stats: {
    contracts: number;
    commits: number;
    receipts: number;
    diagnostics: number;
    omittedDiagnostics: number;
    evictedContracts: number;
    evictedCommits: number;
    registers: number;
    prepares: number;
    boundaries: number;
    settlements: number;
    aborts: number;
  };
  digest: string;
}
```

## 7. 秘密安全与证据绑定

- 契约与回执只保存 action/target/payload/state 的 SHA-256、长度、封闭枚举与 Evidence Graph node ID；
- 原始 typed text、文件内容、DOM 文本、窗口标题/ID、审批令牌、截图与异常消息一律不进入快照；
- precondition/postcondition 可绑定现有 Evidence Graph node ID；运行时只接受同 session/surface 的引用；
- `autonomyCommitContractEvidence` 默认关闭；开启后复用现有 `action` 与 `outcome` 节点，不新增 EvidenceKind：
  - intent：`action` 节点，subject 前缀 `commit-contract:<digest>:intent`；
  - boundary：`action` 节点，记录 `physicalDispatches/boundaryCrossed`；
  - read-back：`outcome` 节点，记录 status/reason/revision digest；
  - 因果边使用 `follows`/`causes`/`supports`，不把 read-back 变成任务成功证据；
  - 证据引用只链接与当前 session/surface 精确匹配的 Evidence Graph 节点；
  - 投影按完整内容指纹幂等，状态更新时 supersede 旧节点，session/surface 变化时隔离游标；
- 投影失败不改变自主环结局；契约失败不得被投影层吞掉。

## 8. 生产接入

### 8.1 配置与依赖

```ts
autonomyCommitContracts: boolean = false
autonomyCommitContractEvidence: boolean = false
```

宿主可信注入：

```ts
interface RuntimeDeps {
  commitContractRegistry?: CommitContractRegistryPort;
  commitStateObserver?: CommitStateObserverPort;
  commitContracts?: CommitContractLedgerPort; // explicit injection wins
  commitContractEvidence?: CommitContractEvidenceProjectorPort; // explicit injection wins
}

interface CommitContractRegistryPort {
  resolve(input: {
    action: CommitActionIdentity;
    snapshotDhash: string | null;
    now: number;
  }): CommitContractInput | null;
}

interface CommitStateObserverPort {
  observe(input: {
    contractDigest: string;
    commitId: string;
    phase: 'precondition' | 'readback';
    action: CommitActionIdentity;
    snapshotDhash: string | null;
    physicalDispatches?: number | null;
    now: number;
  }): CommitObservationSet | Promise<CommitObservationSet>;
}
```

- 配置开启但缺 registry 或 observer 时，`runPilotLoop` 在感知与物理动作前返回配置错误；
- `buildAutonomyStack` 仅在配置开启且两端口在场时铸造 ledger；
- `autonomyCommitContractEvidence` 仅在提交契约账本与 Evidence Graph 均在场时铸造投影器；
- 显式 `commitContracts` / `commitContractEvidence` 注入优先；
- 默认关闭时零新增读取、零输出形状变化、零策略行为变化。

### 8.2 `createExecute` 边界

1. 在现有新鲜度、surface、焦点与 `preDispatch` 检查之后、`dispatchWithLifecycle` 实际派发之前解析契约；未覆盖的 action 保持 legacy 路径并计入 `uncovered`；
2. registry 抛错或返回畸形契约时 fail-closed，不调用 executor；
3. 调用独立 observer 的 precondition 读取并 `prepare`；拒绝时返回 `no_effect/error` 与 `commitEvidence`，不调用 executor；
4. `dispatchWithLifecycle` 接收可选 `onBoundary` 回调，在 Action Spine `markDispatched` 成功后同步调用 ledger `markDispatched`；
5. executor 返回后、`finalizePendingRuntimeLifecycles` 前调用独立 observer 的 read-back 并 `settle`；
6. `settle` 结果可以否决 progress，但不能升级 outcome；读回不可用/失败时至少降为 `error`，真实派发数保留；
7. `ExecOutcome.commitEvidence?` 与 `StepRecord.commitEvidence?` 携带秘密安全 receipt；
8. `physicalDispatches` 保持真实值；precondition 拒绝为 0，边界后未知保持 null，`settle` 再校验 `maxPhysicalDispatches`；
9. Action Lifecycle、Evidence Graph 与 Task State 记录使用调整后的 outcome，避免 executor 提前自证 progress；
10. executor 未调用或边界未跨时调用 `abort`，不得遗留 active commit。

### 8.3 自主环与工具锚点

- `PolicyContext.commitContracts?: CommitContractSummary` 只暴露覆盖数、active/verified/failed/unverified 计数与最近 reason；
- 内置 `PolicyEngine` 忽略该摘要，自定义 policy 可消费；
- `PilotResult.commitContracts?` 仅在开启且成功 fold 时出现；
- `PilotResult.commitContractEvidence?` 与 `commit_contract_evidence` 锚点仅在投影开启且成功时出现；
- `autonomous_run` / `autonomy_resume` 的正常、trust-vetoed 与失败锚点输出 `commit_contracts`；
- sidecar 观察器抛错收敛为 `unverified/error`，不炸环；注册表抛错在派发前 fail-closed；
- 第一版只覆盖自主环物理动作，单工具直接调用后续再复用同一纯核。

## 9. 测试与验收

### 9.1 纯核测试

- 契约完整性、重复 ID、未知 key、非法 action/surface/scope、expiry/use/dispatch 上限；
- 不可变 digest、外部修改不影响 ledger、防御性快照与防篡改；
- precondition 的 revision/digest/exists/changed、缺失、过期、跨 session/surface 拒绝；
- readback 多通道一致性、新鲜度、postcondition 失败与 unavailable；
- replay、并发占用、边界幂等、未派发不得 verified、progress 只能否决不能升级；
- 容量驱逐、diagnostic 上限、omitted 计数与确定性；
- 原始 goal/target/payload/state/text/window/token 不出现在输出；
- 无模型、无网络、无物理派发。

### 9.2 集成测试

- 默认关无 `PolicyContext`、`PilotResult`、`ExecOutcome` 或锚点新字段；
- 开启但缺宿主端口在感知/动作前 fail-closed；
- 显式注入优先，自定义 policy 收到秘密安全摘要；
- precondition 拒绝时零 executor 调用；
- readback 失败时 executor 即使报 progress 也被否决，且真实派发数保留；
- readback verified 不把 executor error/no_effect 升级为 progress；
- 重复契约第二次调用被 replay 拒绝；
- 注册表/观察器故障不改变闭环收敛语义；
- `autonomous_run` / `autonomy_resume` 锚点包含可验证快照；
- Action Spine 与输入保持 acquisition/release 使用同一真实物理边界；
- Evidence Graph 投影只写观察节点，精确绑定 session/surface，不改变完成裁决；
- 投影器抛错或畸形快照不改变自主环结局。

### 9.3 发布面

- TypeScript typecheck、build、smoke:dist、focused tests、full test/verify；
- dist 覆盖测试直接导入模块，不拉入全栈 barrel；
- 新文件登记 traversal census，新导出接线或登记 test-only 豁免；
- 真实文件/应用配对 A/B 已覆盖：版本漂移、precondition 拒绝、独立读回、postcondition 失败与无回退五臂；
- 只有配对 A/B、成本与安全边界都通过后才考虑默认开启。

### 9.4 集成验证Snapshot（2026-12-05）

- `npm run typecheck`：通过；
- 提交契约纯核、集成、Evidence Graph 投影、发布 dist 与配置文档聚焦测试：**45/45 通过**；
- `npm run build`：通过，`dist` **440 个文件**，content digest `4caf6bdfd300`；
- `npm run smoke:dist`：**439 个 dist 模块 import 干净**（1 个 CLI 入口按既有规则跳过），manifest SHA-256 全部一致；
- `npm test`：**7364 tests / 7355 pass / 0 fail / 9 skipped**；首次全量跑批出现 1 个 `replayInputHold` 负载敏感失败，隔离复跑 **18/18** 通过，重跑全量转绿；
- `npm run verify`：通过，coverage gate **7364 tests / 7354 pass / 9 skipped**，全局行覆盖 **89.38%**，`bench 89.62%`、`dist 68.35%`、`scripts 74.29%`、`src 96.35%`；遍历 **1319/1319**，接线豁免 **774/774**，bench integrity **25/25**，mutation ratchet **100%**；
- `python scripts/bug_class_lint.py --strict`：全库零命中。

### 9.5 真实 Windows 五场景配对 A/B（2026-12-07）

`bench/probe-autonomy-commit-contract-ab.mjs` 在原生 Win32 `SAVE REPORT` 夹具上运行生产 `buildAllTools → autonomous_run`，两臂共享宿主精确点击策略、Action Spine lifecycle、`benign,sensitive` 授权与独立 Win32/文件终局观察；W1 执行探针两臂关闭以隔离提交边界，不调用 VLM 或网络。

三轮正式运行产生每臂 15 个观测：legacy **15/15** 达到预期，平均 1 步、1 次物理派发；contracted **15/15** 达到机制预期，平均 1.8 步、0.6 次物理派发。contracted 的版本漂移与 precondition 拒绝共 **6/6** 零派发，独立读回 **3/3 verified**，postcondition 失败 **3/3** 保留真实派发并 `failed`，无回退 **3/3** 为 `readback-unavailable/unverified` 且文件已保存、无补偿/reset。独立结果文件精确为 `{"name":"BETA","amount":"100","saved":true}`，SHA-256 `0ab8f2b58f59dfd3429ada34538987f672f1006fc37ecbeb4815ae2252985336`。

真实运行网络请求与 token 均为 0；零网络回放 `requestCount=0`、`replayMatches=true`，evidence digest `01ab362d0074e6968bd185ac10edff1a2909d4782a7c332b274e5136f02ff96e`。每轮 fixture/backend/fetch/temp 清理全部通过。证据见 `bench/evidence/autonomy-commit-contract-ab/README.md`。

## 10. 边界

第一版只证明“宿主声明的提交条件可以被版本绑定、确定性检查、独立读回与审计”。它不证明契约本身语义正确，不证明 OSWorld 2.0、OS-Omni、跨平台长程任务或“世界上最好 computer use”。任何模型生成的契约、自动代码执行、推测执行与持久化授权都不在本次范围内。
