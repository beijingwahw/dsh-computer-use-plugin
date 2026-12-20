# 跨平台应用验证

每台主机只为当前系统生成报告，其他平台的条目标为 `SKIP`。Windows 验证焦点门禁，Linux 验证私有 X11 会话中的键盘输入，macOS 验证 TextEdit 的应用对象操作。Linux 缺少原生前置条件时可以运行浏览器诊断。三平台验收拒绝以浏览器诊断、跳过或不同批次的样本替代原生证据。

## 本轮验收范围

目前没有 macOS 实机回执，Windows 与 Linux 双端验收的覆盖范围为 **PARTIAL**。跨平台报告须来自同一批次、构建清单和证据源码。探针或验收逻辑变更后，旧报告仅供对照。

[V15 Windows 启动报告](windows-startup-v15.md)与 [V14 感知测量](windows-perception-v14.md)保留各自的测量边界。默认执行 `npm run verify:evidence` 会重新核对 [V15 双端归档](../bench/evidence-v15/acceptance.json)。独立采集和后续发布请显式传入新路径。

归档的 `acceptance.json` 保存逐文件 SHA-256、运行编号、构建、源码、各应用样本和每类故障的决策用时。复核时会重读原始回执、检查语义和规范字节，再重算整个摘要。归档文件需保留原有换行与格式。双端诊断显示 `missing=["darwin"]`，只有三端验证路径才会生成完整通过结论。

- Linux 先验证无授权的客户端不能访问私有 X11 显示，再用目标与干扰窗口核对 PID、标题、活动窗口和实际焦点。派发后出现不确定错误就停止。关闭后复读两个文件，确认目标标记仍在、干扰文件为空，并确认两个窗口均已退出。输入时延截止于第一次正确回读，关闭耗时另计，整段会话必须容纳两者。
- macOS 每次采样都复核控制台用户、图形会话、TextEdit 路径和自动化权限。探针在创建文档时写入随机标记，要求只有一个新增窗口，且文档引用、未保存状态和标记均匹配，才关闭该文档。关闭后复查原有窗口集合和文档数。外层计时从启动 `osascript` 到进程退出，包含定位、派发、验证、清理和宿主开销，不含预检。读回和关闭是两个 Apple 事件，期间仍有并发编辑风险，宜使用独立图形会话。
- Windows 运行前检查现有记事本窗口和可恢复的会话状态。检查不通过时保留现场，不能把这个结果当作输入成功。

## 派发与恢复证据

物理输入在客户端共用一次截止时间，覆盖密钥加载、服务能力检查、序列化和等待响应。相同服务的并行预检共用请求，调用者可独立超时。仅在服务承诺逐次核对能力和进程代次时，才复用已确认的输入能力。服务端从收到请求开始按剩余预算计时。排队、获取锁和等待观察都会消耗预算。原生线程在新写入前重新检查剩余时间，已进入系统调用的写入仍需要等待其结果。双击、组合键等动作中途失效时，仅执行必要释放，不能把整次操作判定为未发送。两端各用单调时钟，传输在途时间可能形成误差。释放按键等清理操作仍须执行。发生代次冲突时清除旧能力、屏幕几何信息和旧帧，拒绝原动作并交给上层重新观察。不能根据响应超时推断输入未发生。

长程恢复探针在定位成功后才记录输入派发边界。外部编辑前后都必须确认同一恢复进程持有同一份 WAL 写锁，日志也不能变化。恢复控制器逐行核对应用记录，拒绝截断、重复字段和非规范编码。记录锁只约束遵循同一锁协议的写入者。该实验使用固定任务和独立浏览器，不能证明任意模型的自主规划能力或任意第三方应用的事务一致性。

## 本机要求

| 平台 | 前置条件 | 已验证范围 |
| --- | --- | --- |
| Windows | 空闲的交互式桌面、Windows 11 打包版记事本、Edge、`python_service/.venv` | 两个应用各做一次允许和一次焦点夺取拒绝。已验证窗口、进程、文本及文件清理 |
| Linux | Xvfb、xauth、Openbox、D-Bus、xdotool、gedit 与 GNOME Text Editor | Debian 12 私有 X11 会话。两个独立进程分别作为目标与干扰窗口。核对 PID、标题、活动窗口和焦点，读取落盘文件并验证退出。见[配对数据](computer-use-goal-completion-audit.md) |
| macOS | 登录图形会话、TextEdit、osascript、允许控制 TextEdit 的自动化权限 | 仅有模拟回执校验。关闭前无法确认文档归属时停止，可能留下临时文档。该探针不覆盖全局键盘焦点拒绝 |

Linux 实验使用临时 HOME、XDG 配置、独立 D-Bus 与带授权的私有 Xvfb。宿主 `gui=false` 与 `privateDisplay=true` 可同时出现。没有实体屏幕、Wayland 或多屏映射的证明。Windows 的应用可能重新生成空白会话文件，详见[记事本与 Edge](../bench/evidence/real-app-input-gate-e2e/README.md)。

每份跨平台报告还包含只读 `networkBoundary` 事实。探针只检查网卡和默认路由，不向远端发送连接来“证明”隔离。只有观测到仅回环接口且不存在默认路由时才标记 `networkDisabled=true`。浏览器的 loopback 代理参数单独不能推出主机级网络隔离，缺少路由证据时环境会保持 `DEGRADED`。

## 运行与核验

使用 Node 24。在构建机运行 `npm ci`、`npm run build`，分发同一份 `dist` 到各台主机。各主机使用相同源码，安装依赖并执行 `npm run smoke:dist`。为本批次设置相同且未使用过的 `DSH_EVIDENCE_RUN`，采集、汇合和归档校验都保留此变量。

下面是 Bash 单机采集示例。Windows 用 Git Bash，执行时保持桌面空闲。Linux 和 macOS 的长程恢复任务需要 Chrome 或 Chromium。单独运行 TextEdit 预检和探针时，浏览器仅作诊断。每台主机保留命令打印的整个输出目录。`--job` 在本机校验完整单机样本和当前构建。

```bash
set -eu
: "${DSH_EVIDENCE_RUN:?Set a fresh shared batch identifier}"
export DSH_EVIDENCE_RUN
host="$(node -p process.platform)"
out="$(mktemp -d)"
echo "$out"
cross="$out/cross-platform-real-apps"
long="$out/long-horizon-recovery-chain"
restart="$out/taint-persistence-restart/report.json"
probe="$out/windows-input-gate/probe.json"
preflight="$out/mac-preflight.json"
textedit="$out/macos-textedit.json"
case "$host" in
  win32)
    node bench/probe-real-app-input-gate-e2e.mjs "$probe"
    node scripts/verify_real_app_input_gate_report.mjs "$probe" ;;
  darwin)
    node bench/probe-macos-preflight.mjs "$preflight"
    node scripts/verify_macos_preflight_report.mjs "$preflight"
    node bench/probe-macos-textedit.mjs "$textedit" "$preflight"
    node scripts/verify_macos_textedit_report.mjs "$textedit" "$preflight" ;;
  linux) ;;
  *) exit 2 ;;
esac
node bench/probe-cross-platform-real-apps.mjs "$cross/report.json" "$probe" "$preflight" "$textedit"
node scripts/verify_cross_platform_real_apps_report.mjs "$cross/report.json" --require-native
node bench/probe-taint-persistence-restart.mjs "$restart"
node scripts/verify_taint_persistence_restart_report.mjs "$restart"
node bench/probe-long-horizon-recovery-chain.mjs "$long/report.json"
node scripts/verify_long_horizon_recovery_chain_report.mjs "$long/report.json"
node bench/probe-real-app-repetitions.mjs "$long/long-horizon-repeats.jsonl" long-horizon "$host" 2 "$long/report.json"
node scripts/verify_real_app_repetitions.mjs "$long/long-horizon-repeats.jsonl" long-horizon "$host" 2 "$long/report.json"
if [ "$host" = linux ]; then
  matrix="$cross/linux/editor-matrix.json"
  node bench/probe-linux-native-editor-matrix.mjs "$matrix"
  node scripts/verify_linux_native_editor_matrix_report.mjs "$matrix"
  node bench/probe-real-app-repetitions.mjs "$cross/linux/editor-current-repeats.jsonl" linux-editor-matrix linux 5 "$matrix"
  node scripts/verify_real_app_repetitions.mjs "$cross/linux/editor-current-repeats.jsonl" linux-editor-matrix linux 5 "$matrix"
elif [ "$host" = darwin ]; then
  node bench/probe-real-app-repetitions.mjs "$cross/native-app-repeats.jsonl" native-app darwin 2 "$cross/report.json" "$preflight"
  node scripts/verify_real_app_repetitions.mjs "$cross/native-app-repeats.jsonl" native-app darwin 2 "$cross/report.json"
fi
npm run verify:evidence -- --job "$out"
```

macOS 编排器读取独立的 `macos-textedit.json`，不再次写入文档。保留 `mac-preflight.json` 原始字节，不要重新格式化。两次重复采样分别在新进程中重新执行 TextEdit 探针，三份回执都必须绑定同一预检，标记与回执摘要各不相同。

验证器核对主报告、行数、每行的应用和恢复结果，以及跨行标记和动作编号是否重复。采样器只写入新的 JSONL 文件，失败时保留临时诊断目录并停止后续采样。不得重复提交按键或自动重跑失败样本。

对照实验使用可信的上一版独立探针作为输入。运行 `node bench/compare-linux-editor-gates.mjs /path/to/previous/nativeEditorGates.mjs /path/to/new-pairs.json 10`。每个编辑器分别执行十对，输出包含两版探针 SHA-256、每次调用的原始回执及配对统计。

## 合并验收

[手动工作流](../.github/workflows/real-app-platforms.yml)在 Ubuntu 上构建一次，再分发给三个运行器。每台主机保留原生应用、[安全事件](taint-persistence-restart-probe.md)、[长程恢复](long-horizon-recovery-chain-probe.md)及两次长程重复报告。Windows 另附四组输入结果，Linux 另附双编辑器矩阵与五次重复，macOS 另附预检、独立 TextEdit 回执与两次重复。合并作业重新校验各组原始数据和构建指纹，按 win32、linux、darwin 顺序输出。任一主机验收失败即阻止合并。

将三台主机的输出目录完整复制到汇合主机，分别将 `win`、`linux`、`mac` 设为对应目录，`archive` 设为尚不存在的目标目录。按以下顺序校验原始样本、发布和复核归档。

```bash
set -eu
: "${DSH_EVIDENCE_RUN:?Set the shared batch identifier}"
export DSH_EVIDENCE_RUN
npm run verify:evidence -- --triple "$win" "$linux" "$mac"
node scripts/publish_desktop_evidence.mjs --three "$win" "$linux" "$mac" "$archive"
node scripts/verify_current_evidence_set.mjs --three "$archive"
```

### 缺少 Mac 时的双端诊断

在 Windows 或 Linux 上执行。非 Mac 主机的预检写出 `SKIP/non-darwin-host` 并返回退出码 1。双端发布器还会检查原因、运行编号、构建和源码。双端归档仅供诊断，无法通过 `--three` 验收。

```bash
set -eu
: "${DSH_EVIDENCE_RUN:?Set the shared batch identifier}"
export DSH_EVIDENCE_RUN
[ "$(node -p process.platform)" != darwin ] || exit 2
npm run verify:evidence -- --pair "$win" "$linux"
skip="$(mktemp -d)/mac-preflight.json"
rc=0
node bench/probe-macos-preflight.mjs "$skip" || rc=$?
[ "$rc" -eq 1 ]
node scripts/publish_desktop_evidence.mjs "$win" "$linux" "$skip" "$archive"
node scripts/verify_current_evidence_set.mjs "$archive"
```

发布器先验收内存快照，再从临时目录读回复核，最后重命名发布，拒绝覆盖已有目录。摘要用于核对文件一致性，无法独立证明运行器身份。`DSH_TEST_EVIDENCE_ROOT` 仅指定测试读取的根目录。
