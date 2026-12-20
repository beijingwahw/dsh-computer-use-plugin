# Memory Provenance Attestation — Ed25519 + RFC-6962

## 1. 审计结论

现有 `MemoryProvenanceLedger` 已提供确定性来源/DAG authority、精确内容摘要与防御性快照，但快照恢复只验证**自洽性**：攻击者若能整档替换，仍可伪造一份内部一致的来源账。MemLineage 的 RFC-6962 Merkle 日志与 Ed25519 签名正是为补足这一跨重启保管链缺口。

本阶段新增显式 opt-in 的证明与持久化面，不改变现有默认行为：

- 快照记录按 RFC-6962 叶/内部节点域分离构造 Merkle 根；
- 每条记录可生成对数包含证明；
- 快照摘要、Merkle 根、记录数与签名时间组成固定签名域；
- 宿主注入 Ed25519 signer/verifier，私钥永不进入模块、快照、日志或证据；
- 原子 JSON 持久化只保存公开证明，不保存私钥；
- 畸形、截断、错配、无效签名或 Merkle 证明均 fail-closed。

## 2. 签名域

```text
canonical({
  version: 1,
  domain: "dsh-memory-provenance-attestation-v1",
  snapshotDigest,
  merkleRoot,
  recordCount,
  signedAt
})
```

签名信封包含公钥 SPKI(base64)、Ed25519 签名(base64)与公钥指纹。验证器必须同时校验公钥身份、签名、快照 digest、Merkle 根与记录数。

## 3. RFC-6962 Merkle

- 叶：`SHA256(0x00 || recordDigestBytes)`
- 内部节点：`SHA256(0x01 || left || right)`
- 空树根：`SHA256("")`
- 非幂叶数按最大二次幂分割递归，和论文的 Certificate Transparency 日志一致。
- 包含证明携带 `index/treeSize/leaf/path`，验证侧重算根并比对。

## 4. 持久化

文件信封：

```text
{ version, snapshot, attestation, digest }
```

写入走 `tmp + fsync + rename`，并尽力收紧文件权限。读取只返回原始信封；是否可信必须由宿主 verifier 决定。模块不自动生成、不自动加载密钥，也不在验证路径铸造新钥。

## 5. 集成方式

宿主显式调用：

```text
ledger.snapshot()
→ attestMemoryProvenanceEnvelope(snapshot, signer, signedAt)
→ store.save(envelope)
```

恢复时：

```text
store.load()
→ verifyMemoryProvenanceEnvelope(envelope, verifier)
→ ledger.restore(envelope.snapshot)
```

组合根导出只读 `memoryProvenanceAttestationApi`，聚合信封签名、Merkle 证明、Ed25519 signer/verifier、原子存储与验证恢复面，供宿主显式调用。该对象不自动执行签名或加载，也不接受模型工具参数作为密钥来源。

本阶段不自动挂到 `click_mouse`、`run_skill` 或 `replay_actions`；既有 authority 执法保持不变。后续可在组合根配置显式路径与宿主密钥端口后接入。

## 6. 验证与证据

七场景离线探针已通过：有效信封与原子存储往返通过，错钥、记录篡改、签名篡改、Merkle 证明篡改与截断存储均拒绝，7/7 达到预期。零网络回放 `requestCount=0`、`replayMatches=true`，digest `d5d1759e66deaec880b2af9d12de72e52d85f2a63f65b0a7c32e0f28ace1436f`。证据见 [记忆溯源密码学证明](../bench/evidence/memory-provenance-attestation/README.md)。

聚焦测试覆盖 RFC-6962 根/包含证明、Ed25519 信封、错钥与篡改拒绝、原子存储/截断拒绝、发布 dist 子进程与基准回放。

发布审判：密码学证明聚焦 **11/11**、接线普查 **11/11**；`npm run typecheck` 通过；build **458 files**、content digest `c2ff427d9e1c`；全量 Node **7686 tests / 7677 pass / 0 fail / 9 skipped**；完整 verify 通过（全局行覆盖 **89.44%**、src **96.4%**，traversal **1444/1444**、接线 **799/799**、integrity **25/25**、mutation **100%**）；dist **457** 个模块导入清洁（1 skipped）、manifest **458 files** SHA-256 一致；创世审计虚报/实跑异常 0；`git diff --check` 通过（仅既有 CRLF→LF 警告）。

## 7. 边界

- 签名只证明“该签名者确认了这份快照”，不证明来源 oracle 本身正确。
- Merkle 证明只证明记录在已签名根中，不证明记录语义真实。
- 本阶段不实现完整追加日志、撤销列表、密钥轮换或跨设备身份。
- 不宣称通用提示注入免疫、真实模型规划、跨平台或 SOTA。
