# Memory Provenance Attestation Log — Append-Only Checkpoints, Consistency, Revocation and Rotation

## 1. 审计结论

`MemoryProvenanceAttestation` 已能证明“某个持钥者确认过这份精确快照”，但单信封不能回答三个跨重启问题：

1. 攻击者是否把新信封回滚成一份仍然签名有效的旧信封；
2. 某个记录或密钥被撤销后，旧快照是否仍被恢复为权威；
3. 密钥轮换后，旧钥是否还能继续签入新状态。

因此新增显式 opt-in 的 **Memory Provenance Attestation Log**。它是宿主管理的追加型检查点日志，不自动启用、不自动签名、不自动加载，也不替代现有 authority、审批、Action Spine、补偿或独立终局。

## 2. 最小契约

每条日志项封闭为三类：

- `attestation`：绑定一份已验证的 `MemoryProvenanceAttestationEnvelope`；
- `revocation`：撤销已见记录 ID 或已知密钥指纹；
- `key-rotation`：由当前活动钥授权下一个公钥指纹。

每项包含 `logId/seq/prevHash/kind/payload/payloadDigest/entryHash/merkleRoot/signedAt/publicKey/keyFingerprint/signature`。`entryHash` 覆盖序号、前驱、类型与 payload digest；Merkle 根覆盖从创世到当前的 entry hash；签名域固定绑定 `entryHash`、Merkle 根、序号、日志身份与签名时间。Ed25519 公钥由签名本身验证，日志状态机再要求其指纹等于当前活动钥，从而把签名者身份绑定到可信钥链。Merkle 构造复用 RFC-6962 叶/内部节点域分离。

日志序号从 1 开始，创世前驱为域分离常量。任何缺号、倒序、前驱断裂、payload 摘要漂移、Merkle 根漂移、签名失败、非活动钥签名或撤销后继续使用均 fail-closed。

组合根导出只读 `memoryProvenanceAttestationLogApi`，聚合日志类、entry 铸造、Merkle 根/证明、Ed25519 日志验证器、严格文件存储与整链验证面。API 不自动执行签名或加载，也不接受模型工具参数作为密钥来源。

## 3. 信任锚与回滚边界

验证入口必须由宿主提供 `initialKeyFingerprint`。没有可信初始钥时，日志只能证明内部自洽，不能证明来源真实。

检测回滚还需要外部新鲜度锚之一：

- `expectedHead`：宿主独立保存并信任的最新 entry hash；
- `minSequence`：宿主独立维护的最小已见序号。

若两者都缺席，一份完整有效的旧前缀无法与“当前完整日志”区分。本模块诚实返回 `rollback-unverifiable`，不把内部验签冒充新鲜度证明。

### 3.1 RFC-6962 一致性证明契约

现有每个 entry 已签名绑定截至该序号的 Merkle 根，但验证者若只拿到两个 checkpoint，仍无法证明新根是旧根的**追加扩展**，而不是另一棵碰巧签名有效的树。新增显式 `consistencyProof(fromSize, toSize)`：

- 输入为同一 `logId` 的已 entry hash 序列，约束 `1 ≤ fromSize ≤ toSize ≤ entries.length`；
- 输出封闭对象 `{ version, logId, fromSize, toSize, fromRoot, toRoot, path, digest }`；
- `fromRoot` / `toRoot` 精确取两个 checkpoint 的已签名 Merkle 根；
- `path` 按 RFC-6962 `SUBPROOF` 生成，叶/内部节点域分离与现有树一致；
- 验证侧重算 proof digest，并用 `VERIFY` 从旧根与新路径重算新根；缺号、越界、路径超限、根漂移、分叉或非前缀均 fail-closed；
- 类方法只从已验证的内存日志生成证明；独立验证函数只证明密码学一致性，不替代 checkpoint 签名验证或外部新鲜度锚。

一致性证明补足“两个已签名根之间是否只追加”的证明，但不证明来源语义、签名者可信度、实时新鲜度、完整日志可用性或跨设备身份。

## 4. 撤销与轮换

- 撤销记录后，后续 attestation 快照不得包含该记录；恢复最新快照时命中撤销记录则拒绝。
- 撤销密钥后，该钥不得再签入后续项；历史项仍可按当时密钥状态验证。
- 轮换项必须由当前活动钥签名，并精确绑定旧指纹与新公钥/指纹；轮换后只有新活动钥可继续追加。
- 当前活动钥不能在单项内直接撤销，避免产生无法继续的终态；宿主应先轮换，再按需撤销旧钥。
- 密钥轮换不等于撤销。二者都是显式日志事件，历史可审计。

## 5. 持久化

文件存储采用 JSONL 追加写：单行 canonical 序列化、文件 fsync、目录 fsync 能力诚实回报，并用原子写锁避免并发追加。加载严格解析整档；空行、截断行、超限行数/字节、非法 JSON 或闭合 schema 违约均整档拒绝。只保存公开信封、公钥、签名与 digest，不保存私钥。

## 6. 验证与证据边界

已覆盖：有效追加链、Merkle 包含证明、payload/entry/signature/root 篡改、错钥、回滚锚、记录撤销、密钥撤销、密钥轮换、截断存储与 dist 发布面。八场景离线探针 **8/8 PASS**（5 verified / 3 rejected），零网络回放 `requestCount=0`、`replayMatches=true`，evidence digest `78444a8245e1737f246bdaad16b9df59ddbc5afdaabb31db05a699c5dca48b22`，log digest `ad4b1832b26f212298cf8b3cdf8c0c35a80846556ce0c88991cfaf39817da3b3`。证据见 [记忆溯源追加日志](../bench/evidence/memory-provenance-attestation-log/README.md)。

一致性证明另以七场景离线探针 **7/7 PASS**（2 verified / 5 rejected）验证：有效 `3→8` 证明与等大小证明通过，路径、旧根、新根篡改、同前缀分叉与非法大小均拒绝。零网络回放 `requestCount=0`、`replayMatches=true`，evidence digest `49d8d7ebf8cf72aa72f242d888e3e6b0642fdd5e469f2e95efe019495bccbe64`，proof digest `627c45ba5e49c01d319fadbc8aa1c8d0d9824dda58f128bbaf953bc30a9db221`。源码测试还覆盖 1..33 全前缀对与 3 个独立 RFC-6962 向量。证据见 [一致性证明](../bench/evidence/memory-provenance-attestation-log-consistency/README.md)。

发布审判：一致性证明源码/dist/基准聚焦 **18/18**；`npm run typecheck` 通过；build **459 files**、content digest `0d8496aefb4b`；全量 Node **7707 tests / 7698 pass / 0 fail / 9 skipped**；完整 verify 通过（全局行覆盖 **89.46%**、src **96.38%**，traversal **1457/1457**、接线 **799/799**、integrity **25/25**、mutation **100%**）；dist **458** 个模块导入清洁（1 skipped）、manifest **459 files** SHA-256 一致；创世审计虚报/实跑异常 0；`git diff --check` 通过（仅既有 CRLF→LF 警告）。

证据只证明确定性密码学与状态机机制，不证明来源 oracle、记录语义、签名者可信度、实时新鲜度、真实屏幕、模型规划、跨平台、成本净收益、SOTA 或顶层目标完成。

## 7. 非目标

- 不实现远程撤销协议、KMS/HSM、跨设备身份或自动密钥分发；
- 不把日志验证直接接入物理动作路径；
- 不声称无外部新鲜度锚时可检测整档回滚。
