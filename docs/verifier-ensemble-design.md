# Frontier Verifier Ensemble

## 定位

Verifier Ensemble 把「工具调用过」「屏幕变了」「判据文本出现」「宿主独立终局检查通过」拆成不同证明力等级，再用确定性规则聚合。它不让模型自述、OCR 单词命中或单一传感器单独授权完成；宿主可信的 Final-State Observer 仍是最终真值入口。

首版采用 **process reports + independent final-state arbitration**：自主环记录过程验证报告，终局观察到达后由 ensemble 检查冲突并输出最终观察。默认关闭，开启后缺少独立终局 observer 将 fail-closed。

## 研究依据

- OpenCUA 强调可验证任务评估与真实环境闭环；工具回执不能替代任务级真值。
- UI-TARS-2 的原生 loop 需要统一过程证据与终局验证，而非只保留最后一次截图。
- VeriOS 等工作强调 OS agent 的可信交互与可查询证据；验证器应保留 provenance，并允许冲突被看见。

参考：

- OpenCUA: <https://arxiv.org/abs/2508.09123>
- UI-TARS-2: <https://arxiv.org/abs/2509.02544>
- VeriOS: <https://arxiv.org/abs/2509.07553>

## 非目标

- 不训练新的 reward model，不调用 VLM 自评，不把模型生成文本当验证证据。
- 不替换现有 FinalStateObserver 的文件、目录、Office、进程、窗口、注册表或环境变量检查。
- 不改变默认 `PilotResult`、`ExecOutcome` 或工具返回形状。
- 首版不做分布式验证、远程 quorum 或持久化验证会话。

## 验证报告契约

```ts
type VerifierKind = 'pixel' | 'ocr' | 'uia' | 'dom' | 'file' | 'system' | 'model' | 'custom';
type VerifierScope = 'process' | 'criterion' | 'final-state';
type VerifierStatus = 'pass' | 'fail' | 'unavailable' | 'error';

interface VerifierReport {
  kind: VerifierKind;
  scope: VerifierScope;
  criterionIndex?: number;
  status: VerifierStatus;
  confidence: number | null;
  trusted: boolean;
  independent: boolean;
  sourceRef: string;
  at: number;
  surface?: string | null;
  summary?: string;
}
```

- `trusted=false` 或 `kind='model'` 的报告只入审计，不参与通过投票。
- `unavailable/error` 不是失败，但永远不算通过。
- `independent=true` 表示与当前判据的其他传感器没有同源派生；quorum 按 distinct `kind` 计数。
- 报告数量默认最多 256 条，FIFO 驱逐并计数；summary 有界且不存秘密。

## 过程聚合律

对每个 `scope + criterionIndex` 桶：

1. 任一 trusted `fail` ⇒ `fail`，优先于所有 pass。
2. 否则，至少 `minQuorum` 个 trusted、independent、distinct-kind 的 `pass` ⇒ `pass`。
3. 否则 ⇒ `unavailable`。
4. `error` 保留在报告中，但不冒充 fail；若最终观察自身 error，则终局 error。

默认 `minQuorum=2`，可通过注入配置覆盖为 1..4。单传感器任务不会因 quorum 不足被伪装成通过。

## 终局仲裁律

`finalize(observation)`：

1. 先复用 `validateFinalStateObservation` 检查 checkpoint 顺序、状态与部分分。
2. 观察非法 ⇒ `error`。
3. 观察非 pass ⇒ 原样返回 fail/unavailable/error。
4. 观察 pass 且存在 trusted process/criterion fail ⇒ 降级为 `fail`，证据写明冲突来源；不保留伪造的 all-pass checkpoints。
5. 观察 pass 且无 trusted fail ⇒ 保持 pass。独立终局 observer 是最终授权，过程 quorum 只用于诊断与冲突否决。
6. ensemble 自身异常 ⇒ `error`，绝不向外抛，也不放行完成。

## 接入策略

1. 新增纯核 `src/autonomy/verifierEnsemble.ts`：报告净化、有界存储、过程聚合、终局仲裁、防御性快照。
2. `RuntimeDeps.verifierEnsemble` 与 `AutonomyDeps.verifierEnsemble` 为注入位；显式注入优先。
3. `buildAutonomyStack` 仅在 `autonomyVerifierEnsemble=true` 时铸 `VerifierEnsembleMachine`。
4. ensemble 开启但未提供 `finalStateObserver`/`finalStateChecksPath` 时，注入诚实 error observer，阻止伪达成。
5. `autoPilot` 每步记录 process/criterion 报告：执行结局、physicalDispatches、criteriaEvidence 与验证降级信息。
6. 终局观察验证后调用 `ensemble.finalize(observation)`，再写 EvidenceGraph 与既有终局账。
7. 默认 `autonomyVerifierEnsemble=false`；开启后不改变安全门，只增加过程冲突否决与独立终局要求。

## 验收

- 核心测试：trusted/model 分流、distinct-kind quorum、fail 否决、unavailable 不算通过、终局 pass 冲突降级、非法观察 error、报告上限、防御性快照、reset、坏输入 fail-soft。
- 集成测试：默认关 parity、opt-in 铸栈、显式注入优先、缺独立 observer fail-closed、过程失败撤回终局 pass、模型报告不能授权、ensemble 故障阻断完成。
- 全量门禁：typecheck、build、source/dist smoke、traversal、wiring、cycle、genesis、完整 Node 套件与 `git diff --check`。
