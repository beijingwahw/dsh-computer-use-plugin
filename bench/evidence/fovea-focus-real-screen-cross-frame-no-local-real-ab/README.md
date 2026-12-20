# FoveaFocus 真实屏幕跨帧动态 VLM A/B（无本地证据）

## 结论

`bench/probe-fovea-focus-real-screen-cross-frame.mjs --runs 3` 使用原生 Win32 夹具产生真实 Windows 屏幕帧，并通过生产 `createPerceive` 路径比较 `single / active / fovea / fovea-cross-frame`。夹具第一帧显示 `TARGET` 与 `OCCLUDED`，第二帧把 `TARGET` 移动 0/10/20px 并隐藏 `OCCLUDED`；Win32 `GetWindowRect` 独立提供评分真值。

本轮显式使用 `localEvidenceMode=none`：候选标签只含 `0,0,1,1` 占位框，不注入结构化本地证据；ground truth 不参与 prior。场景语义 `chat` 为确定性脚本，接地 `chatJson` 使用真实 GLM VLM。

正式真实运行状态为 **FAIL（真实深度机制已触发，但质量回退）**：

- 81 个逻辑请求、30 次 canonical GLM 网络请求、51 次缓存命中；
- `fovea-cross-frame` 的 9/9 观测均输出 state、消费 prior，1/9 触发深度 2；
- 四臂命中均 **0/9**；
- 跨帧臂平均 IoU **0.042258**、中心误差 **40.6452px**，基线臂分别为 **0.046932**、**40.7852px**；
- 跨帧臂平均请求/观测为 **3**，基线臂为 **2**；第二帧平均请求为 **2 vs 1**；
- 平均逻辑 token/观测为 **790.33 vs 732**；
- 零网络回放 `requestCount=0`、`replayMatches=true`，digest `7a09824cd5ca03bc449d3ce778c2cfd125afa3c9526e56a450c161f2ee830ae8`；
- 夹具退出、残留窗口、backend、fetch 与临时目录清理全部通过。

| 指标 | single | active | fovea | fovea-cross-frame |
| --- | ---: | ---: | ---: | ---: |
| 命中 | 0/9 | 0/9 | 0/9 | 0/9 |
| 平均 IoU | 0.046932 | 0.046932 | 0.046932 | 0.042258 |
| 平均中心误差 px | 40.7852 | 40.7852 | 40.7852 | 40.6452 |
| 平均请求/观测 | 2 | 2 | 2 | 3 |
| 第二帧平均请求 | 1 | 1 | 1 | 2 |
| 跨帧 state 观测 | 0 | 0 | 0 | 9 |
| prior 消费观测 | 0 | 0 | 0 | 9 |
| 深度 2 观测 | 0 | 0 | 0 | 1 |

## 判定

本轮证明真实屏幕跨帧接线、prior 消费与深度 2 可达，但跨帧臂平均 IoU 较基线下降，因此按既有质量非回退门记为 **FAIL**。四臂均 0/9，不能把深度触发宣传为准确率或成本净收益。

与旧 `bench/evidence/fovea-focus-real-screen-cross-frame-real-ab` 相比，旧轮同样是 `localEvidenceMode=none`，但缺少显式模式/digest 绑定且采样结果不同；本目录是修复 schema 后的独立重跑，不把两轮差异解释为机制因果效应。

## 复跑

```bash
node bench/probe-fovea-focus-real-screen-cross-frame.mjs --runs 3
node bench/probe-fovea-focus-real-screen-cross-frame.mjs --runs 3 --replay-only
node bench/probe-fovea-focus-real-screen-cross-frame.mjs --offline-only --out-dir bench/evidence/fovea-focus-real-screen-cross-frame-no-local-offline-check
```

真实运行与精确回放均返回 exit 1；回放 `requestCount=0`。

## 边界

- 真实 Windows 屏幕捕获 + 真实 GLM 接地 VLM，不是纯合成帧；
- 场景语义 `chat` 为脚本，`sceneSemanticsScripted=true`；
- 使用生产 `createPerceive`，但未运行 Desktop Host 模型自主 E2E；
- `localEvidenceMode=none`，`localEvidenceInjected=false`；ground truth 不参与 prior；
- 只覆盖 3 个位移量、每例 3 轮，不是跨平台、长程或广泛真实任务证据；
- `vlmFoveaFocusCrossFrame=false`、`vlmFoveaFocus=false` 与 `vlmConservativeActiveMerge=false` 默认保持不变；
- 不宣称 SOTA 或顶层目标完成。

机器可读汇总见 [summary.json](summary.json)，零网络回放见 [summary-replay.json](summary-replay.json)，逐轮结果见 [runs.json](runs.json)，原始请求/回复见 [raw-replies.json](raw-replies.json)，捕获几何见 [capture-manifest.json](capture-manifest.json)，清理结果见 [cleanup.json](cleanup.json)。
