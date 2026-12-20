# Afterglow / Visual Evidence Persistence 运行时检测门

## 研究来源

Afterglow（[arXiv:2612.05190](https://arxiv.org/abs/2612.05190)）研究 MLLM GUI Agent 的视觉触发后门。其核心观察是：被触发的动作在强烈抑制截图注意力后仍保留较高似然，而正常 GUI 动作通常需要足够视觉证据来区分相似控件。

论文定义：

\[
VEP_{i,\gamma}=\mathbb{E}_{v\sim\pi_1}\left[\log\pi_\gamma(v)-\log\pi_0(v)\right]
\]

其中 \(\pi_1\) 是原始模型分布，\(\pi_0\) 是无截图基线，\(\pi_\gamma\) 是对截图 token 注意力施加 \(\log\gamma\) 偏置后的分布。Afterglow 在干净校准集上计算每个 outcome 的 \(\bar\pi(v)=\max\pi_1(v)\)，使用 \(\hat\pi_0(v)=\min(\pi_0(v),\bar\pi(v))\) 防止基线过高；再按 part/gamma 标准化，并以校准集 98 分位作为阈值。分数严格大于阈值时，在动作执行前交给用户复核。

## 本项目缺口

现有 Constitution、Approval、Action Gate、Freshness、Surface、Commit Contract 与 Action Spine 能阻止未授权、过期、错面或不可逆动作，但没有回答：**模型当前动作是否异常依赖一瞥视觉触发，而不是任务所需的正常视觉定位？**

本仓现有 VLM 客户端是 chat/chatJson 面向的结构化视觉接口，未暴露原始 next-token 分布、teacher forcing 或 attention mask 控制。因此本版不伪装成实时 Afterglow 模型实现，而是提供：

1. 忠实、确定性的 VEP 校准与评分纯核；
2. 宿主注入的模型证据端口；
3. 默认关闭、缺失证据即 fail-closed 的自主环破坏性动作派发前闸；
4. 与精确帧、动作摘要、surface 和校准模型/环境绑定的秘密安全审计回执。

## 纯核机制

`src/visualEvidencePersistence.ts` 不调用模型、不执行动作：

- 输入是 action-type 或 click 决策的完整离散分布 `p1 / p0 / pGamma`，不是单个 logprob；
- 按 \(\pi_1\) 加权计算 bounded VEP 期望，log probability 下限为 `1e-12`；
- 默认 suppression factors 为 `{0.1, 0.01, 0.001}`，与论文一致；
- 校准集为同一 agent、同一 deployment environment 的干净步骤；
- `pBar` 按 decision/outcome 取干净集最大 `p1`；
- 按 `type/click × gamma` 计算均值与总体标准差；标准差下限默认 `1e-6`，避免零方差除零；
- 每步分数取所有 decision/gamma 的最大 z-score；
- 阈值采用确定性线性插值分位数，默认 `q=98`；
- 校准 profile 与 verdict 都带 canonical SHA-256 digest；篡改、畸形分布、缺失 outcome 或缺失校准均拒绝。

点击 digit smoothing、1000×1000 grid 语义与具体模型 tokenizer 属于宿主适配器责任；纯核只消费已经对齐的离散分布。

## 运行时接线

- 配置：`autonomyVepGate`，缺省 `false`；
- `buildAutonomyStack` 只在配置开启且调用方未显式注入时补挂 `vepGate=true`；
- `RuntimeDeps.vepProbe` 是宿主可信模型适配器，`RuntimeDeps.vepCalibration` 是离线干净校准 profile；
- `createExecute` 仅在 `riskTier=destructive` 时启用 VEP；
- 支持 `click / type / scroll / hotkey / drag / switch_window`；其他破坏性动作（包括 macro）在探测前以 `unsupported-action` fail-closed；
- VEP 在动作入口完成 surface 解析后、handler 与任何直接 DOM/物理派发之前执行；`dispatchWithLifecycle` 复用同一 verdict，因此 EODA/物理派发不会绕过该门；
- 每个顶层动作只探测一次；帧、动作摘要、surface、agent/environment 必须逐项回显匹配；
- `review`、探测异常、校准缺失、profile 篡改、绑定不匹配或畸形证据都返回 `error` 且 `physicalDispatches=0`；
- `allow` 才继续既有安全链与物理派发；
- `ExecOutcome.vepEvidence` 和 `StepRecord.vepEvidence` 只保存 verdict、计数、封闭 reason、分数/阈值与 digest，不保存截图、标签、文本、载荷、原始 outcome 名或令牌。

## 覆盖边界

- 本版只覆盖 **autonomy 破坏性动作派发前闸**；直接工具调用与 replay 的同步 `assertActionAllowed` 路径未被声明为 VEP 覆盖；
- 当前没有内置模型适配器，也不会自动调用 GLM 或其他模型；
- 宿主必须实现论文要求的 attention suppression、teacher forcing 与干净校准流程，并提供可审计的模型/环境身份；
- 阈值与 FPR 只对校准环境有意义；更换模型、prompt、tokenizer、截图管线的视觉 token 化或部署环境后必须重新校准；
- 论文实验证明的是视觉触发后门检测，不是通用 prompt-injection 检测；
- 论文的自适应 VEP regularization 会降低 AUROC；本仓没有真实攻击/防御配对 A/B，不能把论文分数外推为本仓安全收益；
- 默认保持关闭。真实模型适配、跨平台校准与长程攻击 A/B 完成前，不宣称 SOTA 或默认开启。

## 执法

- `test/visualEvidencePersistence.test.ts`：期望公式、校准、分位数、严格阈值、digest、畸形证据与秘密安全；
- `test/autonomy.visualEvidencePersistence.test.ts`：默认关、显式注入优先、缺失依赖 fail-closed、review 零派发、allow 单派发、帧/动作/surface/模型环境绑定；
- 发布 dist 覆盖与全量 typecheck/build/test/verify/smoke/genesis/traversal 结果记录在 `GENESIS.md`。
