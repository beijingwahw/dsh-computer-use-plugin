#!/bin/bash
# 同步插件构建产物到 DSH 安装副本并重启 web 服务
#
# Y6 战果注记（为什么有两份 INST）：
#   DSH 实际加载的插件在 data/profiles/web/node_modules（运行时真正 require 的副本）；
#   store/v11/projects/... 是物化源 —— DSH 重启时从 store 向 profile 建硬链接刷新。
#   旧脚本只同步 store，靠重启刷新间接生效；一旦某次重启没触发刷新（或
#   rm -rf+cp 断开了硬链接），profile 就停留在旧代码，表现为"改了没生效"。
#   现在两处都显式同步：store 保住物化源，profile 保住加载点，确定性生效。
#
# ΑΩ-R30: 机器相关路径全部环境变量驱动（前缀统一 DSH_BENCH_），修复"路径写死 d 盘"：
#   SRC     = DSH_BENCH_SRC      —— 缺省从脚本位置推导本仓根（bench/ 的上一级，与实际
#                                   checkout 位置无关）；DSH 实际部署另有仓库副本时，
#                                   export DSH_BENCH_SRC=/d/dsh3/dsh-computer-use-plugin 覆盖。
#   INSTS   = DSH_BENCH_INST_STORE / DSH_BENCH_INST_PROFILE —— 两处安装副本，缺省由跨平台
#                                   发现派生（dsh-install.mjs：捆绑 store + profile 加载点）；
#                                   换机/换盘/换安装位零改动，env 仍可覆写，留空串跳过该副本。
#   DSH 根  = DSH_BENCH_DSH_ROOT —— 重启命令 cd 的目标（dsh.cmd 所在目录），缺省由发现派生。
#   日志    = DSH_BENCH_WEB_LOG  —— 缺省写到本仓 bench/dsh-web.log（*.log 已 gitignore）。
#   端点    = DSH_BENCH_ENDPOINT —— 缺省 http://127.0.0.1:3080；杀端口与探活均由此派生，
#                                   与 battery/dsh-drive 共用同一环境变量。
SRC="${DSH_BENCH_SRC:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

# 适配所有安装位置：缺省 INST/DSH_ROOT 改由跨平台发现派生（dsh-install.mjs --sh）。
# env 覆写仍最高优先；未发现 ⇒ 空串 ⇒ 该副本跳过 / DSH_ROOT 空则重启段诚实报错
# （不再静默用写死的 /d/ 旧机路径）。发现器缺席/出错 ⇒ 空,env 覆写照常工作。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DISCOVERY_SH="$(node "$SCRIPT_DIR/dsh-install.mjs" --sh 2>/dev/null || true)"
eval "$DISCOVERY_SH"  # 置 DSH_DISCOVERED_ROOT/STORE/PROFILE/DATA…（shEscape 单引号,eval 安全）
# 发现路径归一为 bash 可用形态：Windows 盘符路径（C:\…）经 cygpath -u 转 POSIX（/c/…）；
# mac/linux 发现已是 POSIX 原样。env 覆写值假定已是 bash 形态,不转换。
posix_path() {
  local p="$1"
  [ -z "$p" ] && return 0
  case "$p" in
    [A-Za-z]:*) if command -v cygpath >/dev/null 2>&1; then cygpath -u "$p"; else printf '%s' "$p"; fi ;;
    *) printf '%s' "$p" ;;
  esac
}
INST_STORE="${DSH_BENCH_INST_STORE:-$(posix_path "${DSH_DISCOVERED_STORE:-}")}"
INST_PROFILE="${DSH_BENCH_INST_PROFILE:-$(posix_path "${DSH_DISCOVERED_PROFILE:-}")}"
DSH_ROOT="${DSH_BENCH_DSH_ROOT:-$(posix_path "${DSH_DISCOVERED_ROOT:-}")}"
# 发现器 ROOT 是安装根（per-user 安装下 dsh.cmd 在 resources\runtime\cli\bin，
# 不在根上）—— ROOT 无 dsh.cmd 而 CLI 在场 ⇒ 改用 CLI 所在目录（r24 实录：
# cd 安装根后 `dsh.cmd web` 报「不是内部或外部命令」，服务起不来）。
if [ -n "$DSH_ROOT" ] && [ ! -f "$DSH_ROOT/dsh.cmd" ] && [ -n "$DSH_DISCOVERED_CLI" ]; then
  CLI_DIR="$(dirname "$(posix_path "$DSH_DISCOVERED_CLI")")"
  if [ -f "$CLI_DIR/dsh.cmd" ]; then
    echo "[restart] DSH_ROOT 无 dsh.cmd，改用发现 CLI 目录: $CLI_DIR"
    DSH_ROOT="$CLI_DIR"
  fi
fi
WEB_LOG="${DSH_BENCH_WEB_LOG:-$SRC/bench/dsh-web.log}"
ENDPOINT="${DSH_BENCH_ENDPOINT:-http://127.0.0.1:3080}"
ENDPOINT="${ENDPOINT%/}"
PORT="${ENDPOINT##*:}"
# 空串 = 显式跳过该副本（如新机器上尚未部署 profile）
INSTS=()
[ -n "$INST_STORE" ] && INSTS+=("$INST_STORE")
[ -n "$INST_PROFILE" ] && INSTS+=("$INST_PROFILE")

# 0. 先杀 dsh_physical 服务进程（python_service 目录被运行中进程占用）
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { \$_.CommandLine -like '*dsh_physical*' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }" 2>/dev/null || true
sleep 1

for INST in "${INSTS[@]}"; do
  if [ ! -d "$INST" ]; then
    echo "[sync] SKIP (absent): $INST"
    continue
  fi
  # ΤΕΛ-6 灾护（2026-11-18 实录）：profile 的 node_modules 插件目录可能是指向
  # 本仓的 JUNCTION/symlink —— rm -rf "$INST/dist" 会经链接删掉 SRC 本体的
  # dist/python_service(.venv)。realpath 同源 ⇒ 活副本，无需同步，跳过破坏段。
  SAME_SRC=$(node -e "const fs=require('fs');try{process.stdout.write(fs.realpathSync(process.argv[1])===fs.realpathSync(process.argv[2])?'1':'0')}catch{process.stdout.write('0')}" "$INST" "$SRC" 2>/dev/null || echo 0)
  if [ "$SAME_SRC" = "1" ]; then
    echo "[sync] SKIP (junction/symlink to SRC — live copy): $INST"
    continue
  fi
  echo "[sync] $INST"
  rm -rf "$INST/dist" "$INST/python_service"
  cp -r "$SRC/dist" "$INST/dist"
  cp -r "$SRC/python_service" "$INST/python_service"
  find "$INST/python_service" -name "__pycache__" -type d -exec rm -rf {} + 2>/dev/null || true
  cp "$SRC/package.json" "$INST/package.json"
done

# 同步后校验：任一副本的关键指纹（新仲裁代码标记）缺失即报错 —— 防静默旧码
for INST in "${INSTS[@]}"; do
  [ -d "$INST" ] || continue
  if ! grep -q "ABSENCE" "$INST/dist/system.js" 2>/dev/null; then
    echo "[sync] VERIFY-FAIL: $INST/dist/system.js lacks expected marker" >&2
    exit 1
  fi
done
echo "[sync] verified (native-first arbitration marker present in all copies)"

echo "[sync] done. restarting DSH..."
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort $PORT -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id \$_ -Force }" 2>/dev/null || true
sleep 2

mkdir -p "$(dirname "$WEB_LOG")"
cd "$DSH_ROOT" || { echo "[restart] FAIL: DSH_ROOT 不存在: $DSH_ROOT" >&2; exit 1; }
cmd //c "dsh.cmd web" > "$WEB_LOG" 2>&1 &
echo "[restart] launched; waiting for $PORT..."
for i in $(seq 1 30); do
  sleep 2
  # 探活律：任何 HTTP 应答码（200/303/401）都证明监听者在场——token 鉴权时代的
  # web 服务对裸 GET / 恒答 401（带 token 303 重定向），旧「等 200」会把已 UP 的
  # 服务误判为未起（r24 实录：服务在听、探活 60s 超时假警报）。000=无连接才未起。
  CODE="$(curl -s -m 2 -o /dev/null -w "%{http_code}" "$ENDPOINT/")"
  if [ "$CODE" != "000" ] && [ -n "$CODE" ]; then
    echo "[restart] DSH is UP (HTTP $CODE)"
    exit 0
  fi
done
echo "[restart] WARNING: $PORT not up after 60s"
exit 1
