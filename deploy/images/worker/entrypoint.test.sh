#!/usr/bin/env bash
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENTRYPOINT="$SCRIPT_DIR/entrypoint.sh"
DOCKERFILE="$SCRIPT_DIR/Dockerfile"
ORIGINAL_PATH="$PATH"
# 真实 node（node stub 对 -e 委派用；须在 PATH 覆盖前取定，计划 D9）。
REAL_NODE="$(command -v node)"
export REAL_NODE
PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "ok - $*"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL - $*" >&2; }
assert_eq() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 (expected=$1 actual=$2)"; fi; }
assert_contains() { if [ -f "$1" ] && grep -qF -- "$2" "$1"; then pass "$3"; else fail "$3 (missing '$2' in $1)"; fi; }
assert_not_contains() { if [ -f "$1" ] && grep -qF -- "$2" "$1"; then fail "$3 (unexpected '$2' in $1)"; else pass "$3"; fi; }
assert_arg() { if tr ' ' '\n' < "$1" 2>/dev/null | grep -qxF -- "$2"; then pass "$3"; else fail "$3 (missing arg '$2' in $1)"; fi; }
count_lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }
count_agent_gear_updates() {
  if [ -f "$STUB_DIR/pnpm_invocations" ]; then
    grep -c 'add -g --allow-build=node-pty agent-gear' "$STUB_DIR/pnpm_invocations" 2>/dev/null || true
  else
    echo 0
  fi
}
# 周期自升级的 registry 检查次数（pnpm stub 记录的 `info agent-gear --json`）
count_agent_gear_checks() {
  if [ -f "$STUB_DIR/pnpm_invocations" ]; then
    grep -c 'info agent-gear --json' "$STUB_DIR/pnpm_invocations" 2>/dev/null || true
  else
    echo 0
  fi
}

write_stubs() {
  mkdir -p "$STUB_DIR"
  printf '#!/usr/bin/env bash\necho "docker $*" >> "$STUB_DIR/docker_invocations"\nexit 0\n' > "$STUB_DIR/docker"
  printf '#!/usr/bin/env bash\necho "dockerd $*" >> "$STUB_DIR/dockerd_invocations"\nexit 0\n' > "$STUB_DIR/dockerd"
  cat > "$STUB_DIR/chown" <<'STUB'
#!/usr/bin/env bash
set -u
echo "$*" >> "$STUB_DIR/chown_invocations"
echo "chown" >> "$STUB_DIR/lifecycle"
case "${STUB_CHOWN_MODE:-ok}" in fail) exit 1 ;; esac
exit 0
STUB
  cat > "$STUB_DIR/setpriv" <<'STUB'
#!/usr/bin/env bash
set -u
echo "$*" >> "$STUB_DIR/setpriv_args"
while [ $# -gt 0 ]; do
  case "$1" in
    --reuid=*|--regid=*|--init-groups) shift ;;
    env) shift; break ;;
    *) break ;;
  esac
done
while [ $# -gt 0 ] && [ "${1%%=*}" != "$1" ]; do
  echo "$1" >> "$STUB_DIR/setpriv_env"
  case "$1" in
    PATH=*) export PATH="$STUB_DIR:${1#PATH=}" ;;
    *) export "$1" ;;
  esac
  shift
done
exec "$@"
STUB
  cat > "$STUB_DIR/npm" <<'STUB'
#!/usr/bin/env bash
set -u
if [ "${1:-}" = "config" ]; then
  if [ "${2:-}" = "set" ]; then
    echo "$*" >> "$STUB_DIR/npm_config"
    exit 0
  fi
  echo "https://npm.internal.fffdan.com/repository/npm-proxy/"
  exit 0
fi
# 分桶记录：完整参数（区分 pnpm 自举与 agent-gear 自更新）
echo "$*" >> "$STUB_DIR/npm_installs"
case "${STUB_NPM_FAIL_PNPM:-0}" in
  1) case "$*" in *"pnpm@"*) exit 1 ;; esac ;;
esac
case "${STUB_NPM_MODE:-ok}" in fail) exit 1 ;; *) echo "2.13.0" > "$STUB_DIR/version" ;; esac
exit 0
STUB
  cat > "$STUB_DIR/pnpm" <<'STUB'
#!/usr/bin/env bash
set -u
echo "$*" >> "$STUB_DIR/pnpm_invocations"
# registry latest：优先读动态文件（模拟「容器运行期间 registry 发布新版」），否则取环境变量默认。
# 两者都未设置时与初始安装版本一致（2.13.0），保证既有用例「已是最新」不被污染。
latest_version() {
  if [ -f "$STUB_DIR/registry_latest" ]; then
    cat "$STUB_DIR/registry_latest"
  else
    echo "${STUB_PNPM_LATEST_VERSION:-2.13.0}"
  fi
}
if [ "${1:-}" = "--version" ]; then echo "12.16.1"; exit 0; fi
if [ "${1:-}" = "config" ] && [ "${2:-}" = "get" ]; then
  echo "https://npm.internal.fffdan.com/repository/npm-proxy/"
  exit 0
fi
if [ "${1:-}" = "view" ] && [ "${2:-}" = "agent-gear" ] && [ "${3:-}" = "version" ]; then
  case "${STUB_PNPM_VIEW_MODE:-ok}" in fail) exit 1 ;; esac
  latest_version
  exit 0
fi
# 精确最新版解析来源（entrypoint resolve_latest_version）：默认输出 {"version":<latest>}。
if [ "${1:-}" = "info" ] && [ "${2:-}" = "agent-gear" ] && [ "${3:-}" = "--json" ]; then
  case "${STUB_PNPM_INFO_MODE:-ok}" in
    fail) exit 1 ;;
    invalid-json) printf '{not-json\n'; exit 0 ;;
    missing-version) printf '{"name":"agent-gear"}\n'; exit 0 ;;
  esac
  printf '{"version":"%s"}\n' "$(latest_version)"
  exit 0
fi
case "${STUB_PNPM_MODE:-ok}" in
  fail) case "$*" in *"add -g --allow-build=node-pty agent-gear"*) exit 1 ;; esac ;;
esac
# STUB_PNPM_ADD_NOOP=1：模拟 pnpm 成功退出但版本未变（pnpm 默认 minimumReleaseAge
# 会把刚发布的 registry latest 排除在解析之外，`pnpm add -g` 实际仍装旧版）。
case "${STUB_PNPM_ADD_NOOP:-0}" in
  1) case "$*" in *"add -g --allow-build=node-pty agent-gear"*) exit 0 ;; esac ;;
esac
# 安装成功即切换本地版本到 registry latest（模拟 pnpm add -g 覆盖全局安装）
case "$*" in *"add -g --allow-build=node-pty agent-gear"*) latest_version > "$STUB_DIR/version" ;; esac
exit 0
STUB
  cat > "$STUB_DIR/agent-gear" <<'STUB'
#!/usr/bin/env bash
set -u
echo "agent" >> "$STUB_DIR/lifecycle"
if [ "${1:-}" = "--version" ]; then cat "$STUB_DIR/version"; exit 0; fi
echo "start $(date +%s%N)" >> "$STUB_DIR/agent_starts"
n=$(wc -l < "$STUB_DIR/agent_starts" | tr -d ' ')
if [ "${STUB_RUN_FOREVER:-0}" = "1" ]; then
  sleep_pid=""
  # 收到 TERM/INT 时记录并回收内部 sleep，模拟 agent-gear 优雅退出（不残留 stderr 句柄，
  # 否则 FIFO 扫描端等不到 EOF，运行态不会结束）。
  trap 'echo TERM >> "$STUB_DIR/signals"; [ -n "${sleep_pid:-}" ] && kill "$sleep_pid" 2>/dev/null; exit 0' TERM
  trap 'echo INT >> "$STUB_DIR/signals"; [ -n "${sleep_pid:-}" ] && kill "$sleep_pid" 2>/dev/null; exit 0' INT
  echo ready > "$STUB_DIR/agent_ready"
  sleep 30 &
  sleep_pid=$!
  wait "$sleep_pid" || true
fi
set -- ${STUB_AGENT_EXITS:-0}
i=1
for code in "$@"; do
  if [ "$i" -eq "$n" ]; then exit "$code"; fi
  i=$((i + 1))
done
exit 0
STUB
  # 云存储自举（bootstrap_home）stub：内网 nvm 安装脚本 + 假 nvm.sh。
  # STUB_CURL_MODE=fail 模拟下载不可达（curl 非零退出）。
  cat > "$STUB_DIR/nvm.sh.fixture" <<'STUB'
# 假 nvm.sh：被 entrypoint `. "$NVM_DIR/nvm.sh"` source；nvm 是 shell 函数（与真实 nvm 一致）
nvm() {
  printf 'nvm %s\n' "$*" >> "$STUB_DIR/nvm_invocations"
  case "${1:-}" in
    install)
      local version="${3:-24}"
      mkdir -p "$NVM_DIR/versions/node/v$version/bin"
      printf '#!/usr/bin/env bash\necho "v%s"\n' "$version" > "$NVM_DIR/versions/node/v$version/bin/node"
      chmod +x "$NVM_DIR/versions/node/v$version/bin/node"
      ;;
    which)
      printf '%s\n' "$NVM_DIR/versions/node/v${NODE_VERSION:-24}/bin/node"
      ;;
  esac
  return 0
}
STUB
  cat > "$STUB_DIR/nvm-install.fixture" <<'STUB'
#!/usr/bin/env bash
# 假 nvm install.sh：METHOD=git 走自定义 git 仓库、PROFILE=/dev/null 不写 profile（与 entrypoint 口径一致）
set -eu
[ "${METHOD:-}" = "git" ]
[ "${PROFILE:-}" = "/dev/null" ]
[ -n "${NVM_DIR:-}" ]
[ -n "${NVM_SOURCE:-}" ]
[ -n "${NVM_INSTALL_VERSION:-}" ]
printf 'METHOD=%s\nNVM_SOURCE=%s\nNVM_INSTALL_VERSION=%s\n' \
  "$METHOD" "$NVM_SOURCE" "$NVM_INSTALL_VERSION" > "$STUB_DIR/nvm_install_env"
mkdir -p "$NVM_DIR"
cp "$STUB_DIR/nvm.sh.fixture" "$NVM_DIR/nvm.sh"
STUB
  cat > "$STUB_DIR/curl" <<'STUB'
#!/usr/bin/env bash
set -u
echo "$*" >> "$STUB_DIR/curl_invocations"
case "${STUB_CURL_MODE:-ok}" in fail) exit 22 ;; esac
cat "$STUB_DIR/nvm-install.fixture"
STUB
  chmod +x "$STUB_DIR"/*
}

# 生成「自举完成」的主目录夹具：nvm.sh 可 source、current/bin/node 可执行（对应镜像烘焙产物）。
# node stub 对 `-e` 委派真实 node：entrypoint 的 resolve_latest_version 用 `node -e` 解析
# `pnpm info --json`（计划 D9）；其余调用仍返回假版本，避免用例依赖真实 Node 行为。
write_fake_nvm() {
  local dir="$1"
  mkdir -p "$dir/versions/node/v24/bin"
  cp "$STUB_DIR/nvm.sh.fixture" "$dir/nvm.sh"
  cat > "$dir/versions/node/v24/bin/node" <<'STUB'
#!/usr/bin/env bash
if [ "${1:-}" = "-e" ]; then
  exec "${REAL_NODE:?REAL_NODE is not set}" "$@"
fi
echo "v24"
STUB
  chmod +x "$dir/versions/node/v24/bin/node"
  ln -sfn "$dir/versions/node/v24" "$dir/current"
}

setup_env() {
  TEST_DIR=$(mktemp -d "${TMPDIR:-/tmp}/zag-entrypoint-test.XXXXXX")
  STUB_DIR="$TEST_DIR/bin"
  RUN_TMP="$TEST_DIR/run"
  mkdir -p "$STUB_DIR" "$RUN_TMP"
  write_stubs
  : > "$STUB_DIR/npm_installs"
  : > "$STUB_DIR/pnpm_invocations"
  : > "$STUB_DIR/npm_config"
  : > "$STUB_DIR/curl_invocations"
  : > "$STUB_DIR/nvm_invocations"
  : > "$STUB_DIR/chown_invocations"
  : > "$STUB_DIR/lifecycle"
  echo "2.13.0" > "$STUB_DIR/version"
  # cgroup v2 委托夹具：假挂载根与假 /proc/self/cgroup（当前位于 init.scope，同云工作容器）。
  export ZAG_CGROUP_ROOT="$TEST_DIR/sys-cgroup"
  export ZAG_CGROUP_PROC_FILE="$TEST_DIR/proc-self-cgroup"
  mkdir -p "$ZAG_CGROUP_ROOT/init.scope"
  printf '0::/init.scope\n' > "$ZAG_CGROUP_PROC_FILE"
  # profile.d 落到临时目录（测试非 root，不写 /etc）；默认假定 pnpm 已装（T-EP13 显式移除）
  mkdir -p "$TEST_DIR/etc/profile.d"
  export NVM_PROFILE_PATH="$TEST_DIR/etc/profile.d/nvm.sh"
  export ZAG_NVM_PROFILE_FILE="$NVM_PROFILE_PATH"
  export PNPM_PROFILE_PATH="$TEST_DIR/etc/profile.d/pnpm.sh"
  export ZAG_PNPM_PROFILE_FILE="$PNPM_PROFILE_PATH"
  # 默认模拟「镜像烘焙完成的主目录」：nvm.sh 可 source、current/bin/node 可执行（T-EP15 no-op；
  # T-EP16/T-EP17 显式移除产物触发自举）。
  export ZAG_WORKER_NVM_DIR="$TEST_DIR/nvm"
  write_fake_nvm "$ZAG_WORKER_NVM_DIR"
  export NVM_INSTALL_URL="https://git.internal.fffdan.com/nvm-sh/nvm/raw/branch/master/install.sh"
  export NVM_SOURCE="https://git.internal.fffdan.com/nvm-sh/nvm.git"
  export NVM_INSTALL_VERSION="master"
  export NODE_VERSION=24
  export NPM_REGISTRY="https://nexus.internal.fffdan.com/repository/npm-proxy/"
  export STUB_DIR TMPDIR="$RUN_TMP"
  export PATH="$STUB_DIR:$ORIGINAL_PATH"
  export ZAG_SERVER_ENDPOINT="wss://cloud.example.invalid/worker"
  export STUB_RUN_FOREVER=0
  export STUB_NPM_MODE=ok
  export STUB_NPM_FAIL_PNPM=0
  export STUB_PNPM_MODE=ok
  # 周期自升级（T-EP21~T-EP28）：默认 registry latest 与初始版本一致 → 既有用例「已是最新」
  export STUB_PNPM_LATEST_VERSION=2.13.0
  export STUB_PNPM_VIEW_MODE=ok
  export STUB_PNPM_INFO_MODE=ok
  export STUB_PNPM_ADD_NOOP=0
  export STUB_CURL_MODE=ok
  export STUB_AGENT_EXITS="42"
  unset ZAG_SKIP_AGENT_GEAR_UPDATE ZAG_KEEPALIVE_BACKOFF_MS STUB_PNPM_MODE ZAG_PNPM_CMD ZAG_STORAGE_HOME
  unset ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS STUB_CHOWN_MODE
}

teardown_env() {
  rm -rf "$TEST_DIR"
  unset STUB_DIR TMPDIR ZAG_SERVER_ENDPOINT STUB_AGENT_EXITS STUB_NPM_MODE STUB_NPM_FAIL_PNPM STUB_RUN_FOREVER
  unset ZAG_SKIP_AGENT_GEAR_UPDATE ZAG_KEEPALIVE_BACKOFF_MS ZAG_PNPM_PROFILE_FILE PNPM_PROFILE_PATH
  unset ZAG_NVM_PROFILE_FILE NVM_PROFILE_PATH NVM_NODEJS_ORG_MIRROR
  unset ZAG_STORAGE_HOME STUB_CURL_MODE ZAG_WORKER_NVM_DIR NODE_VERSION NPM_REGISTRY
  unset NVM_INSTALL_URL NVM_SOURCE NVM_INSTALL_VERSION
  unset STUB_PNPM_MODE STUB_PNPM_LATEST_VERSION STUB_PNPM_VIEW_MODE STUB_PNPM_INFO_MODE STUB_PNPM_ADD_NOOP
  unset ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS
  unset STUB_CHOWN_MODE ZAG_CGROUP_ROOT ZAG_CGROUP_PROC_FILE
  EP_PID=""
  export PATH="$ORIGINAL_PATH"
}

run_entrypoint() {
  bash "$ENTRYPOINT" > "$TEST_DIR/stdout.log" 2> "$TEST_DIR/stderr.log"
  echo $?
}

# 后台启动入口（周期自升级用例：轮询锚点 + 外部信号收敛，沿用 T-EP7 模式）。
start_entrypoint_bg() {
  set -m
  bash "$ENTRYPOINT" > "$TEST_DIR/stdout.log" 2> "$TEST_DIR/stderr.log" &
  EP_PID=$!
  set +m
}

# 轮询 shell 条件直到成立或超时（tick=50ms）。
wait_until() {
  local cond="$1" max="${2:-200}" i
  for i in $(seq 1 "$max"); do
    if eval "$cond" >/dev/null 2>&1; then return 0; fi
    sleep 0.05
  done
  return 1
}

# 结束后台入口并返回其退出码（BG_RC）。
stop_entrypoint_bg() {
  BG_RC=0
  if [ -n "${EP_PID:-}" ] && kill -0 "$EP_PID" 2>/dev/null; then
    kill -TERM "$EP_PID" 2>/dev/null || true
  fi
  [ -n "${EP_PID:-}" ] && { wait "$EP_PID" || BG_RC=$?; }
  EP_PID=""
}

# 等待后台入口自行退出（不主动发信号）并返回其退出码（BG_RC）。
wait_entrypoint_bg_exit() {
  local max="${1:-400}" i
  for i in $(seq 1 "$max"); do
    kill -0 "$EP_PID" 2>/dev/null || break
    sleep 0.05
  done
  BG_RC=0
  [ -n "${EP_PID:-}" ] && { wait "$EP_PID" || BG_RC=$?; }
  EP_PID=""
}

echo "== bash -n =="
if bash -n "$ENTRYPOINT"; then pass "entrypoint.sh 语法检查"; else fail "entrypoint.sh 语法检查"; fi

echo "== T-EP0/0a: 不装配 docker shim、不调用 docker/dockerd =="
setup_env
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP0 入口正常退出"
assert_eq 0 "$(count_lines "$STUB_DIR/dockerd_invocations")" "T-EP0 入口不启动 dockerd"
assert_eq 0 "$(count_lines "$STUB_DIR/docker_invocations")" "T-EP0 入口不调用 docker"
for needle in install_docker_shim DOCKER_SHIM_PATH HARBOR_PROXY start_dockerd; do
  if grep -qF -- "$needle" "$ENTRYPOINT"; then fail "T-EP0a 仍包含 $needle"; else pass "T-EP0a 已移除 $needle"; fi
done
teardown_env

echo "== T-EP1: 非零退出 → 每轮自更新 → 重启（第二次 42 收敛） =="
setup_env
export STUB_AGENT_EXITS="1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP1 42 后入口 0 退出"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP1 agent-gear 启动 2 次"
assert_eq 2 "$(count_agent_gear_updates)" "T-EP1 启动自更新 1 + 每轮自更新 1"
assert_contains "$TEST_DIR/stdout.log" "self-update then restarting" "T-EP1 日志记录自更新后重启"
teardown_env

echo "== T-EP2: 自更新失败被容忍，仍保活重启 =="
setup_env
export STUB_AGENT_EXITS="1 42"
export STUB_PNPM_MODE=fail
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP2 更新失败不阻断保活"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP2 仍然重启"
assert_eq 2 "$(count_agent_gear_updates)" "T-EP2 启动与每轮各尝试一次"
assert_contains "$TEST_DIR/stdout.log" "WARN: agent-gear update failed" "T-EP2 日志 WARN 容忍失败"
teardown_env

echo "== T-EP3: 连续崩溃持续重启直到 42 =="
setup_env
export STUB_AGENT_EXITS="1 1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP3 收敛退出 0"
assert_eq 3 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP3 启动 3 次"
assert_eq 3 "$(count_agent_gear_updates)" "T-EP3 每轮均自更新"
teardown_env

echo "== T-EP4: skip 开关跳过全部自更新但仍重启 =="
setup_env
export STUB_AGENT_EXITS="1 42"
export ZAG_SKIP_AGENT_GEAR_UPDATE=1
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP4 skip 后仍收敛 0"
assert_eq 0 "$(count_agent_gear_updates)" "T-EP4 不执行任何 agent-gear 自更新"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP4 仍然重启"
assert_contains "$TEST_DIR/stdout.log" "skipping agent-gear update" "T-EP4 日志说明跳过"
teardown_env

echo "== T-EP5: 普通非零退出 → 自更新并重启 =="
setup_env
export STUB_AGENT_EXITS="7 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP5 42 后收敛 0"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP5 非零退出后重启"
assert_eq 2 "$(count_agent_gear_updates)" "T-EP5 重启前自更新"
teardown_env

echo "== T-EP6: 正常退出 0（非 42）→ 自更新并重启 =="
setup_env
export STUB_AGENT_EXITS="0 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP6 42 后收敛 0"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP6 正常退出也重启"
assert_eq 2 "$(count_agent_gear_updates)" "T-EP6 重启前自更新"
teardown_env

signal_case() {
  local signal="$1"
  setup_env
  export STUB_RUN_FOREVER=1
  set -m
  bash "$ENTRYPOINT" > "$TEST_DIR/stdout.log" 2> "$TEST_DIR/stderr.log" &
  local ep_pid=$!
  set +m
  local i
  for i in $(seq 1 100); do [ -f "$STUB_DIR/agent_ready" ] && break; sleep 0.05; done
  if [ ! -f "$STUB_DIR/agent_ready" ]; then
    fail "T-EP7($signal) agent-gear 未进入运行状态"
    kill -KILL "$ep_pid" 2>/dev/null || true
    wait "$ep_pid" 2>/dev/null || true
    teardown_env
    return
  fi
  kill -"$signal" "$ep_pid" 2>/dev/null || true
  local rc=0
  wait "$ep_pid" || rc=$?
  assert_eq 0 "$rc" "T-EP7($signal) 入口退出码 0"
  assert_contains "$STUB_DIR/signals" "TERM" "T-EP7($signal) setpriv 链下子进程收到信号"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP7($signal) 销毁后不重启"
  assert_eq 1 "$(count_agent_gear_updates)" "T-EP7($signal) 不触发每轮自更新"
  teardown_env
}
echo "== T-EP7: 信号转发 =="
signal_case TERM
signal_case INT

echo "== T-EP8: 日志有界 / 透传 =="
setup_env
export STUB_AGENT_EXITS="1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP8 收敛退出"
assert_contains "$TEST_DIR/stdout.log" "agent-gear exited" "T-EP8 stdout 透传"
big_files=$(find "$RUN_TMP" -type f -size +1k 2>/dev/null | wc -l | tr -d ' ')
assert_eq 0 "$big_files" "T-EP8 运行目录无完整日志落盘"
log_files=$(find "$RUN_TMP" -type f -name '*.log' 2>/dev/null | wc -l | tr -d ' ')
assert_eq 0 "$log_files" "T-EP8 运行目录无 .log 文件"
teardown_env

echo "== T-EP9: 退出码 42 → 不自更新、不重启、入口 0 =="
setup_env
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP9 入口 0 退出"
assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP9 不重启"
assert_eq 1 "$(count_agent_gear_updates)" "T-EP9 仅启动自更新 1 次"
assert_contains "$TEST_DIR/stdout.log" "server shutdown; stopping keepalive" "T-EP9 日志说明服务端终止"
teardown_env

echo "== T-EP10: 退避递增 + 每轮自更新 =="
setup_env
export STUB_AGENT_EXITS="1 1 1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=40
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP10 收敛退出 0"
assert_eq 4 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP10 启动 4 次"
assert_eq 4 "$(count_agent_gear_updates)" "T-EP10 每轮自更新"
t1=$(sed -n '2p' "$STUB_DIR/agent_starts" | awk '{print $2}')
t2=$(sed -n '3p' "$STUB_DIR/agent_starts" | awk '{print $2}')
t3=$(sed -n '4p' "$STUB_DIR/agent_starts" | awk '{print $2}')
d1=$(( (t2 - t1) / 1000000 ))
d2=$(( (t3 - t2) / 1000000 ))
if [ "$d2" -gt "$d1" ]; then pass "T-EP10 退避递增（${d1}ms → ${d2}ms）"; else fail "T-EP10 退避未递增（${d1}ms → ${d2}ms）"; fi
teardown_env

echo "== T-EP11: setpriv 参数与 worker env 构造 =="
setup_env
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP11 入口正常退出"
assert_contains "$STUB_DIR/setpriv_args" "--reuid=1000 --regid=1000 --init-groups" "T-EP11 setpriv 降权参数"
assert_contains "$STUB_DIR/setpriv_env" "HOME=/home/worker" "T-EP11 HOME"
assert_contains "$STUB_DIR/setpriv_env" "USER=worker" "T-EP11 USER"
assert_contains "$STUB_DIR/setpriv_env" "NVM_DIR=$ZAG_WORKER_NVM_DIR" "T-EP11 NVM_DIR 注入 worker env"
assert_contains "$STUB_DIR/setpriv_env" "PNPM_HOME=/home/worker/.local/share/pnpm" "T-EP11 PNPM_HOME 注入 worker env"
assert_contains "$STUB_DIR/setpriv_env" "PATH=$ZAG_WORKER_NVM_DIR/current/bin:/home/worker/.local/share/pnpm/bin:/home/worker/.local/share/pnpm:" "T-EP11 PATH 以 worker nvm 打头并含 pnpm 全局 bin"
assert_contains "$ENTRYPOINT" 'WORKER_NVM_DIR="${ZAG_WORKER_NVM_DIR:-$WORKER_HOME/.nvm}"' "T-EP11 默认 nvm 目录为 /home/worker/.nvm"
teardown_env

echo "== T-EP11a: 运行期 PATH 覆盖用户级 bin（自定义 Harness 探测/拉起） =="
# 回归：#800「添加自定义 Harness 工具无法被探测到」。
# 官方/第三方安装器（如 Antigravity 的 install-agy.sh）按 XDG 惯例把 CLI 装到
# $HOME/.local/bin，仅把 PATH 写进 ~/.bashrc/~/.profile（登录/交互 shell 生效）；
# 而 agent-gear 的探测（exec → sh -c）与 ACP 拉起（spawn 继承 process.env）都只看
# 入口构造的 worker PATH。若该 PATH 不含 $HOME/.local/bin，就会出现「人在容器里能跑、
# 平台探测不到」的分裂。此用例锁定用户级 bin 必须进入运行期 PATH。
setup_env
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP11a 入口正常退出"
assert_contains "$STUB_DIR/setpriv_env" "PATH=$ZAG_WORKER_NVM_DIR/current/bin:/home/worker/.local/share/pnpm/bin:/home/worker/.local/share/pnpm:/home/worker/.local/bin:" "T-EP11a worker PATH 含 ~/.local/bin 且不抢占平台工具链"
# 行为断言：用入口构造的 PATH（把固定 HOME 换成本次夹具）以 `sh -c` 执行探测命令，
# 用户级 bin 里的 CLI 必须可被解析——这正是 AcpDetector 对 probeCommand 的执行形态。
mkdir -p "$TEST_DIR/home-local-bin"
printf '#!/usr/bin/env bash\necho "1.5.30"\n' > "$TEST_DIR/home-local-bin/agy"
chmod +x "$TEST_DIR/home-local-bin/agy"
WORKER_PATH_VALUE="$(grep -F 'PATH=' "$STUB_DIR/setpriv_env" | tail -n 1 | sed 's/^PATH=//')"
WORKER_PATH_VALUE="${WORKER_PATH_VALUE//\/home\/worker\/.local\/bin/$TEST_DIR/home-local-bin}"
if PATH="$WORKER_PATH_VALUE" sh -c 'agy --version' > "$TEST_DIR/probe.out" 2>&1; then
  pass "T-EP11a 探测命令经运行期 PATH 命中用户级 bin（$(cat "$TEST_DIR/probe.out")）"
else
  fail "T-EP11a 探测命令无法命中用户级 bin（PATH=$WORKER_PATH_VALUE）"
fi
teardown_env

echo "== T-EP12: 单行 JSON 日志（T-OBS16） =="
setup_env
# 提取 log/json_escape 函数做单元级验证（source 整个 entrypoint 会执行主流程）
sed -n '/^json_escape()/p; /^log()/,/^}/p' "$ENTRYPOINT" > "$TEST_DIR/logfns.sh"
assert_json_line() {
  if printf '%s' "$1" | node -e '
let d = "";
process.stdin.on("data", (c) => (d += c)).on("end", () => {
  const o = JSON.parse(d);
  for (const k of ["level", "time", "service", "serviceVersion", "env", "hostname", "pid", "component", "msg"]) {
    if (!(k in o)) { console.error("missing field " + k); process.exit(2); }
  }
  if (Number.isNaN(Date.parse(o.time))) process.exit(3);
});' 2>/dev/null; then pass "$2"; else fail "$2"; fi
}
# a. 含引号/反斜杠/控制字符（tab/换行/NUL 邻近控制符）仍可解析
weird=$(bash -c "source '$TEST_DIR/logfns.sh'; log \"quote=\\\" backslash=\\\\ tab=$(printf '\t') nl=$(printf '\a') end\"")
assert_json_line "$weird" "T-EP12 含引号/反斜杠/控制字符仍可 JSON.parse"
case "$weird" in *'quote=\"'*) pass "T-EP12 引号已转义" ;; *) fail "T-EP12 引号未转义: $weird" ;; esac
case "$weird" in *$'\n'*) fail "T-EP12 输出含裸换行（非单行）" ;; *) pass "T-EP12 单行输出" ;; esac
# b. 字段口径：service 固定 zag-worker、serviceVersion 取 ZAG_WORKER_VERSION（缺省 unknown）
v1=$(bash -c "source '$TEST_DIR/logfns.sh'; log hello")
assert_json_line "$v1" "T-EP12 缺省形态字段齐备"
case "$v1" in *'"service":"zag-worker"'*) pass "T-EP12 service=zag-worker" ;; *) fail "T-EP12 service 口径: $v1" ;; esac
case "$v1" in *'"serviceVersion":"unknown"'*) pass "T-EP12 serviceVersion 缺省 unknown" ;; *) fail "T-EP12 serviceVersion 缺省口径: $v1" ;; esac
v2=$(bash -c "source '$TEST_DIR/logfns.sh'; ZAG_WORKER_VERSION=9.9.9; log hello")
case "$v2" in *'"serviceVersion":"9.9.9"'*) pass "T-EP12 serviceVersion 取 ZAG_WORKER_VERSION" ;; *) fail "T-EP12 serviceVersion 注入: $v2" ;; esac
# c. 整个入口的 stdout 每行均可 JSON.parse（退出码/自更新/信号语义由 T-EP0~T-EP11 保障不变）
setup_env
export STUB_AGENT_EXITS="1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP12 入口收敛退出"
bad_line=$(node -e '
const fs = require("fs");
const lines = fs.readFileSync(process.argv[1], "utf8").split("\n").filter((l) => l.trim());
for (const line of lines) {
  try {
    const o = JSON.parse(line);
    for (const k of ["level", "time", "service", "serviceVersion", "env", "hostname", "pid", "component", "msg"]) {
      if (!(k in o)) { console.log(line); process.exit(0); }
    }
  } catch { console.log(line); process.exit(0); }
}
console.log("");' "$TEST_DIR/stdout.log")
if [ -z "$bad_line" ]; then pass "T-EP12 stdout 每行可 JSON.parse 且字段齐备"; else fail "T-EP12 非 JSON 行: $bad_line"; fi
teardown_env

# 说明：计划/提案中的 T-EP9/T-EP10 编号已被本文件更早的「退出码 42 / 退避」用例占用，
# pnpm 预装用例顺延为 T-EP13/T-EP14（语义与计划 §Phase 2 一致）。
# 云存储主目录自举用例按裁决 20 顺延为 T-EP15~T-EP18（T-EP15 no-op / T-EP16 缺 nvm /
# T-EP17 仅缺 node / T-EP18 下载失败与失败语义）。
echo "== T-EP13: pnpm 预装幂等（已装不重复；缺失恰好装一次；profile.d 幂等） =="
setup_env
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP13 入口正常退出"
assert_eq 0 "$(grep -c 'pnpm@' "$STUB_DIR/npm_installs" 2>/dev/null || true)" "T-EP13 已装 pnpm 不重复安装"
assert_contains "$STUB_DIR/pnpm_invocations" "--version" "T-EP13 读取已装 pnpm 版本"
assert_contains "$STUB_DIR/pnpm_invocations" "setup" "T-EP13 执行 pnpm setup 接线交互 shell"
assert_eq 1 "$(grep -c '^# >>> pnpm >>>$' "$PNPM_PROFILE_PATH" 2>/dev/null || true)" "T-EP13 profile.d 写入标记块"
assert_contains "$PNPM_PROFILE_PATH" "export PNPM_HOME=\"/home/worker/.local/share/pnpm\"" "T-EP13 profile.d 注入 PNPM_HOME"
assert_contains "$PNPM_PROFILE_PATH" 'export PATH="$PNPM_HOME/bin:$PATH"' "T-EP13 profile.d 追加 PNPM_HOME/bin 到 PATH"
teardown_env

setup_env
export ZAG_PNPM_CMD=pnpm-missing
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP13 未装 pnpm 时入口正常退出"
assert_eq 1 "$(grep -c 'install -g pnpm@12.16.1' "$STUB_DIR/npm_installs" 2>/dev/null || true)" "T-EP13 缺失时恰好安装一次固定版本 pnpm"
# 重跑幂等：标记块不重复追加（重置 stub 计数，避免第二次启动命中第 2 次退出编排）
rm -f "$STUB_DIR/agent_starts"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP13 重跑入口正常退出"
assert_eq 1 "$(grep -c '^# >>> pnpm >>>$' "$PNPM_PROFILE_PATH" 2>/dev/null || true)" "T-EP13 profile.d 重跑幂等（标记块不重复）"
teardown_env

echo "== T-EP14: pnpm 预装失败仅告警、保活链路正常 =="
setup_env
export ZAG_PNPM_CMD=pnpm-missing
export STUB_NPM_FAIL_PNPM=1
export STUB_AGENT_EXITS="1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP14 pnpm 失败不阻断保活"
assert_contains "$TEST_DIR/stdout.log" "WARN: pnpm install failed" "T-EP14 日志 WARN 容忍 pnpm 失败"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP14 agent-gear 照常拉起并重启"
assert_contains "$TEST_DIR/stdout.log" "agent-gear update check failed (pnpm info agent-gear --json)" "T-EP14 解析失败仅 WARN（不阻断保活）"
teardown_env

setup_env
export ZAG_PNPM_CMD=pnpm-missing
export STUB_NPM_FAIL_PNPM=1
export ZAG_SKIP_AGENT_GEAR_UPDATE=1
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP14 skip 自更新后仍收敛"
assert_eq 1 "$(grep -c 'install -g pnpm@12.16.1' "$STUB_DIR/npm_installs" 2>/dev/null || true)" "T-EP14 skip 自更新不影响 pnpm 预装尝试"
assert_contains "$TEST_DIR/stdout.log" "skipping agent-gear update" "T-EP14 自更新按开关跳过"
teardown_env

echo "== T-EP15: 完整镜像环境 → bootstrap_home 为 no-op =="
setup_env
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP15 入口正常退出"
assert_eq 0 "$(count_lines "$STUB_DIR/curl_invocations")" "T-EP15 不下载 nvm 安装脚本"
assert_eq 0 "$(count_lines "$STUB_DIR/nvm_invocations")" "T-EP15 不调用 nvm install/alias"
assert_eq 0 "$(count_lines "$STUB_DIR/npm_config")" "T-EP15 不改写 npm registry"
assert_not_contains "$TEST_DIR/stdout.log" "bootstrap_home" "T-EP15 无自举日志（no-op）"
teardown_env

echo "== T-EP16: 缺 nvm → 下载安装 + 补 Node/current 软链/registry，重跑幂等 =="
setup_env
export ZAG_STORAGE_HOME=1
rm -rf "$ZAG_WORKER_NVM_DIR"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP16 自举后入口正常退出"
assert_eq 1 "$(count_lines "$STUB_DIR/curl_invocations")" "T-EP16 恰好下载一次 nvm 安装脚本"
assert_contains "$STUB_DIR/curl_invocations" "https://git.internal.fffdan.com/nvm-sh/nvm/raw/branch/master/install.sh" "T-EP16 使用自定义 nvm 安装脚本"
assert_contains "$STUB_DIR/nvm_install_env" "METHOD=git" "T-EP16 以 git 方式安装 nvm"
assert_contains "$STUB_DIR/nvm_install_env" "NVM_SOURCE=https://git.internal.fffdan.com/nvm-sh/nvm.git" "T-EP16 使用自定义 nvm git 仓库"
assert_contains "$STUB_DIR/nvm_install_env" "NVM_INSTALL_VERSION=master" "T-EP16 安装自定义仓库的 master 引用"
assert_eq 1 "$(grep -c '^nvm install --default 24$' "$STUB_DIR/nvm_invocations" 2>/dev/null || true)" "T-EP16 nvm install --default \$NODE_VERSION 一次"
assert_eq 1 "$(grep -c '^nvm alias default 24$' "$STUB_DIR/nvm_invocations" 2>/dev/null || true)" "T-EP16 nvm alias default 一次"
assert_eq 1 "$(grep -c '^config set registry https://nexus.internal.fffdan.com/repository/npm-proxy/$' "$STUB_DIR/npm_config" 2>/dev/null || true)" "T-EP16 以 worker 身份设置 npm registry"
if [ -L "$ZAG_WORKER_NVM_DIR/current" ] && [ -x "$ZAG_WORKER_NVM_DIR/current/bin/node" ]; then
  pass "T-EP16 重建 current 软链且 node 可执行"
else
  fail "T-EP16 current 软链未重建或 node 不可执行"
fi
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home: nvm not available" "T-EP16 日志含 nvm 自举锚点"
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home: node installed" "T-EP16 日志含 node 自举锚点"
assert_contains "$NVM_PROFILE_PATH" '# >>> nvm >>>' "T-EP16 写入 nvm profile 标记块"
assert_contains "$NVM_PROFILE_PATH" 'export NVM_DIR="$HOME/.nvm"' "T-EP16 profile 导出 NVM_DIR"
# 重跑幂等：不再下载/安装
rm -f "$STUB_DIR/agent_starts"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP16 重跑入口正常退出"
assert_eq 1 "$(count_lines "$STUB_DIR/curl_invocations")" "T-EP16 重跑不再下载 nvm"
assert_eq 1 "$(grep -c '^nvm install --default 24$' "$STUB_DIR/nvm_invocations" 2>/dev/null || true)" "T-EP16 重跑不再安装 Node"
teardown_env

echo "== T-EP17: 仅缺 node（nvm 在）→ 不重装 nvm，只补 Node/current/registry =="
setup_env
export ZAG_STORAGE_HOME=1
rm -rf "$ZAG_WORKER_NVM_DIR/versions" "$ZAG_WORKER_NVM_DIR/current"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP17 入口正常退出"
assert_eq 0 "$(count_lines "$STUB_DIR/curl_invocations")" "T-EP17 nvm 在时不重复下载安装脚本"
assert_eq 1 "$(grep -c '^nvm install --default 24$' "$STUB_DIR/nvm_invocations" 2>/dev/null || true)" "T-EP17 补装 Node 一次"
assert_eq 1 "$(grep -c '^config set registry https://nexus.internal.fffdan.com/repository/npm-proxy/$' "$STUB_DIR/npm_config" 2>/dev/null || true)" "T-EP17 重新设置 npm registry"
if [ -L "$ZAG_WORKER_NVM_DIR/current" ] && [ -x "$ZAG_WORKER_NVM_DIR/current/bin/node" ]; then
  pass "T-EP17 重建 current 软链且 node 可执行"
else
  fail "T-EP17 current 软链未重建或 node 不可执行"
fi
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home: node not available" "T-EP17 日志含 node 分支说明"
teardown_env

echo "== T-EP18: 下载失败 → 挂载存储 fail-fast；未挂载时容忍 =="
setup_env
export ZAG_STORAGE_HOME=1
export STUB_CURL_MODE=fail
rm -rf "$ZAG_WORKER_NVM_DIR"
rc=$(run_entrypoint)
assert_eq 1 "$rc" "T-EP18 ZAG_STORAGE_HOME=1 且下载失败 → 入口非零退出"
assert_eq 0 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP18 不进入保活循环"
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home failed" "T-EP18 日志说明自举失败"
assert_contains "$TEST_DIR/stdout.log" "ZAG_STORAGE_HOME=1" "T-EP18 日志说明 fail-fast 原因"
teardown_env

# 未挂载存储且镜像完整（自举 no-op）：下载源不可达也不受影响
setup_env
export STUB_CURL_MODE=fail
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP18 未挂载且镜像完整时不受下载失败影响"
assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP18 未挂载仍进入保活"
teardown_env

# 未挂载存储但主目录残缺：仅告警，不因自举失败退出
setup_env
export STUB_CURL_MODE=fail
rm -rf "$ZAG_WORKER_NVM_DIR"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP18 未设置 ZAG_STORAGE_HOME 时自举失败不退出"
assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP18 未设置时仍拉起 agent-gear"
assert_contains "$TEST_DIR/stdout.log" "WARN: bootstrap_home failed" "T-EP18 未设置时仅告警"
teardown_env

echo "== T-EP19: 主目录工具链全部在 entrypoint 安装（构建期不再以 worker 安装） =="
for needle in 'USER worker' 'nvm' 'NVM_' 'NODE_VERSION' 'NODEJS_DIST_MIRROR' 'PNPM_HOME' 'npm install -g' 'pnpm add -g'; do
  if grep -qiF -- "$needle" "$DOCKERFILE"; then
    fail "T-EP19 Dockerfile 仍包含主目录工具链配置: $needle"
  else
    pass "T-EP19 Dockerfile 已移除主目录工具链配置: $needle"
  fi
done
assert_contains "$ENTRYPOINT" 'METHOD=git' "T-EP19 entrypoint 以 git 方式安装 nvm"
assert_contains "$ENTRYPOINT" 'NVM_SOURCE="$nvm_source"' "T-EP19 entrypoint 透传自定义 nvm git 仓库"
assert_contains "$ENTRYPOINT" 'run_as_worker env -u NODE_VERSION PROFILE=/dev/null METHOD=git' "T-EP19 nvm 安装由 worker 用户执行"

echo "== T-EP20: 未挂载云存储的新容器同样完成自举并上线 =="
setup_env
rm -rf "$ZAG_WORKER_NVM_DIR"
unset ZAG_STORAGE_HOME
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP20 非存储容器入口正常退出"
assert_eq 1 "$(count_lines "$STUB_DIR/curl_invocations")" "T-EP20 非存储容器安装 nvm"
assert_eq 1 "$(grep -c '^nvm install --default 24$' "$STUB_DIR/nvm_invocations" 2>/dev/null || true)" "T-EP20 非存储容器安装 Node"
assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP20 非存储容器正常拉起 agent-gear"
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home: node installed" "T-EP20 非存储容器自举成功"
assert_contains "$TEST_DIR/stdout.log" "updating agent-gear via pnpm" "T-EP20 非存储容器继续安装 agent-gear"
teardown_env

echo "== T-EP21: registry 有新版本 → 安装 → TERM 重启应用新版本 =="
setup_env
export STUB_RUN_FOREVER=1
export STUB_PNPM_LATEST_VERSION=2.13.0
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
export ZAG_KEEPALIVE_BACKOFF_MS=10
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  # 模拟「容器运行期间 registry 发布新版」（首轮启动更新已完成，版本仍为 2.13.0）
  echo "9.9.9" > "$STUB_DIR/registry_latest"
  if wait_until '[ "$(count_lines "$STUB_DIR/signals")" -ge 1 ] && [ "$(cat "$STUB_DIR/version" 2>/dev/null)" = "9.9.9" ] && [ "$(count_lines "$STUB_DIR/agent_starts")" -ge 2 ]' 400; then
    pass "T-EP21 检测到新版 → 安装 → 重启"
  else
    fail "T-EP21 超时未完成升级重启"
  fi
  sleep 0.2
  upgrade_terms=$(count_lines "$STUB_DIR/signals")
  assert_eq 1 "$upgrade_terms" "T-EP21 升级 TERM 恰好 1 次（版本相等后不再触发）"
  assert_eq "9.9.9" "$(cat "$STUB_DIR/version" 2>/dev/null)" "T-EP21 已安装到 registry latest"
  assert_contains "$TEST_DIR/stdout.log" "new agent-gear version available" "T-EP21 日志含新版可用锚点"
  assert_contains "$TEST_DIR/stdout.log" "restarting service to apply" "T-EP21 日志含重启应用锚点"
else
  fail "T-EP21 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP21 外部 TERM 后入口 0 退出"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP21 重启后版本一致不再重启"
teardown_env

echo "== T-EP22: 无新版（latest==current）→ 零安装零 TERM =="
setup_env
export STUB_RUN_FOREVER=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  if wait_until 'grep -qF "agent-gear is up to date" "$TEST_DIR/stdout.log"' 300; then
    pass "T-EP22 日志记录已是最新"
  else
    fail "T-EP22 未观察到 up to date 锚点"
  fi
  sleep 0.2
  assert_eq 1 "$(count_agent_gear_updates)" "T-EP22 仅启动自更新，周期零安装"
  assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP22 周期零 TERM"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP22 agent-gear 持续运行不重启"
else
  fail "T-EP22 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP22 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP23: registry 检查失败 → WARN、零安装零 TERM、下周期重试 =="
setup_env
export STUB_RUN_FOREVER=1
export STUB_PNPM_INFO_MODE=fail
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  if wait_until '[ "$(grep -cF "WARN: agent-gear update check failed" "$TEST_DIR/stdout.log" 2>/dev/null || true)" -ge 2 ]' 400; then
    pass "T-EP23 检查失败按周期持续重试（WARN ≥ 2）"
  else
    fail "T-EP23 未观察到周期重试的 WARN"
  fi
  if [ "$(count_agent_gear_checks)" -ge 2 ]; then
    pass "T-EP23 registry 检查按周期重试（≥ 2 次）"
  else
    fail "T-EP23 registry 检查次数不足（$(count_agent_gear_checks)）"
  fi
  assert_eq 0 "$(count_agent_gear_updates)" "T-EP23 检查失败不触发安装"
  assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP23 检查失败不 TERM"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP23 agent-gear 持续运行"
else
  fail "T-EP23 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP23 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP24: 周期安装失败 → WARN、不 TERM、版本不变、服务继续 =="
setup_env
export STUB_RUN_FOREVER=1
export STUB_PNPM_MODE=fail
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  echo "9.9.9" > "$STUB_DIR/registry_latest"
  if wait_until 'grep -qF "WARN: agent-gear auto-update install failed" "$TEST_DIR/stdout.log"' 400; then
    pass "T-EP24 周期安装失败记录 WARN"
  else
    fail "T-EP24 未观察到周期安装失败 WARN"
  fi
  sleep 0.2
  assert_eq "2.13.0" "$(cat "$STUB_DIR/version" 2>/dev/null)" "T-EP24 安装失败版本不变"
  assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP24 安装失败不 TERM"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP24 服务继续运行不重启"
else
  fail "T-EP24 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP24 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP25: ZAG_SKIP_AGENT_GEAR_UPDATE=1 → 周期循环零检查 =="
setup_env
export STUB_RUN_FOREVER=1
export ZAG_SKIP_AGENT_GEAR_UPDATE=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  sleep 0.3
  assert_eq 0 "$(count_agent_gear_checks)" "T-EP25 周期循环零 registry 检查"
  assert_eq 0 "$(count_agent_gear_updates)" "T-EP25 总开关跳过全部安装"
  assert_contains "$TEST_DIR/stdout.log" "auto-update disabled (ZAG_SKIP_AGENT_GEAR_UPDATE=1)" "T-EP25 日志说明周期自升级禁用"
  assert_contains "$TEST_DIR/stdout.log" "skipping agent-gear update" "T-EP25 既有自更新跳过日志不变"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP25 保活行为不变（agent-gear 运行中）"
else
  fail "T-EP25 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP25 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP26: 间隔 0 禁用 / 非法值回退默认 =="
setup_env
export STUB_RUN_FOREVER=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=0
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  sleep 0.3
  assert_eq 1 "$(count_agent_gear_checks)" "T-EP26 仅启动解析 1 次，周期零检查"
  assert_contains "$TEST_DIR/stdout.log" "auto-update disabled (interval=0)" "T-EP26 日志含 interval=0 禁用锚点"
  assert_eq 1 "$(count_agent_gear_updates)" "T-EP26 启动自更新不受影响"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP26 保活启动不受影响"
else
  fail "T-EP26 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP26 外部 TERM 后入口 0 退出"
teardown_env

# 非法值回退默认（600000ms）：WARN 一条后按默认间隔运行（入口随 42 收敛退出）
setup_env
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=abc
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP26 非法间隔入口正常退出"
assert_contains "$TEST_DIR/stdout.log" "invalid ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS" "T-EP26 非法间隔 WARN 回退默认"
assert_eq 1 "$(count_agent_gear_checks)" "T-EP26 默认间隔首轮先睡眠：仅启动解析 1 次"
teardown_env

echo "== T-EP27: 销毁信号 → 循环终止、标记落盘、销毁后不再安装/TERM/重启 =="
setup_env
export STUB_RUN_FOREVER=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  if wait_until '[ "$(count_agent_gear_checks)" -ge 1 ]' 200; then
    pass "T-EP27 销毁前周期循环已开始检查"
  else
    fail "T-EP27 周期循环未开始检查"
  fi
  stop_entrypoint_bg
  assert_eq 0 "$BG_RC" "T-EP27 入口 0 退出"
  checks_at_exit=$(count_agent_gear_checks)
  installs_at_exit=$(count_agent_gear_updates)
  starts_at_exit=$(count_lines "$STUB_DIR/agent_starts")
  sleep 0.4
  assert_eq "$checks_at_exit" "$(count_agent_gear_checks)" "T-EP27 销毁后 registry 检查计数不再增长"
  assert_eq "$installs_at_exit" "$(count_agent_gear_updates)" "T-EP27 销毁后安装计数不再增长"
  assert_eq "$starts_at_exit" "$(count_lines "$STUB_DIR/agent_starts")" "T-EP27 销毁后不重启 agent-gear"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP27 全程仅启动 1 次"
  assert_contains "$STUB_DIR/signals" "TERM" "T-EP27 销毁信号按既有链路转发（1 次）"
  assert_eq 1 "$(count_lines "$STUB_DIR/signals")" "T-EP27 仅销毁转发，无升级 TERM"
  if compgen -G "$RUN_TMP/zag-worker.*/shutdown" > /dev/null 2>&1; then
    pass "T-EP27 销毁标记落盘"
  else
    fail "T-EP27 销毁标记未落盘"
  fi
else
  fail "T-EP27 agent-gear 未进入运行状态"
fi
teardown_env

echo "== T-EP28: 检查命中时处于退避窗口（无 agent.pid）→ 安装但不 TERM =="
setup_env
export STUB_AGENT_EXITS="1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=1000
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
start_entrypoint_bg
if wait_until '[ "$(count_lines "$STUB_DIR/agent_starts")" -ge 1 ]' 200; then
  # 首轮启动安装完成后发布新版：命中点落在「agent-gear 已退出、退避中」的窗口
  echo "9.9.9" > "$STUB_DIR/registry_latest"
  if wait_until 'grep -qF "will apply on next (re)start" "$TEST_DIR/stdout.log"' 300; then
    pass "T-EP28 退避窗口安装后不强制重启"
  else
    fail "T-EP28 未观察到下次启动生效锚点"
  fi
else
  fail "T-EP28 agent-gear 未启动"
fi
wait_entrypoint_bg_exit 400
assert_eq 0 "$BG_RC" "T-EP28 42 收敛后入口 0 退出"
assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP28 退避窗口不发送 TERM"
assert_contains "$TEST_DIR/stdout.log" "new agent-gear version available" "T-EP28 命中新版并安装"
assert_eq "9.9.9" "$(cat "$STUB_DIR/version" 2>/dev/null)" "T-EP28 安装到新版"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP28 下一轮启动带出新版本"
teardown_env

echo "== T-EP29: 安装成功但版本未变（pnpm minimumReleaseAge 隔离最新版）→ 不 TERM、按周期重试 =="
setup_env
export STUB_RUN_FOREVER=1
export STUB_PNPM_LATEST_VERSION=9.9.9
export STUB_PNPM_ADD_NOOP=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
export ZAG_KEEPALIVE_BACKOFF_MS=10
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  if wait_until '[ "$(grep -cF "install did not change version" "$TEST_DIR/stdout.log" 2>/dev/null || true)" -ge 2 ]' 400; then
    pass "T-EP29 版本未变按周期重试（WARN ≥ 2）"
  else
    fail "T-EP29 未观察到周期重试的「版本未变」WARN"
  fi
  sleep 0.2
  assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP29 版本未变零 TERM（会话不掉线）"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP29 agent-gear 持续运行不重启"
  assert_eq "2.13.0" "$(cat "$STUB_DIR/version" 2>/dev/null)" "T-EP29 本地版本保持旧版"
  if [ "$(count_agent_gear_checks)" -ge 2 ]; then
    pass "T-EP29 registry 检查按周期持续重试"
  else
    fail "T-EP29 registry 检查次数不足（$(count_agent_gear_checks)）"
  fi
else
  fail "T-EP29 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP29 外部 TERM 后入口 0 退出"
teardown_env







echo "== T-EP30: pnpm info --json 解析精确版本 → 钉版安装（不含 @latest） =="
setup_env
export STUB_PNPM_LATEST_VERSION=9.9.9
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP30 入口正常退出"
assert_contains "$STUB_DIR/pnpm_invocations" "info agent-gear --json" "T-EP30 通过 info --json 取最新版"
assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@9.9.9" "T-EP30 安装参数为精确版本"
assert_not_contains "$STUB_DIR/pnpm_invocations" "agent-gear@latest" "T-EP30 安装参数不含 @latest"
assert_eq "9.9.9" "$(cat "$STUB_DIR/version" 2>/dev/null)" "T-EP30 已安装到精确最新版"
if grep -qF 'agent-gear@latest' "$ENTRYPOINT"; then fail "T-EP30 entrypoint 仍含 agent-gear@latest"; else pass "T-EP30 entrypoint 无 @latest 安装"; fi
teardown_env

echo "== T-EP31: info 失败 / 非法 JSON → WARN、零安装零 TERM、服务继续 =="
for info_mode in fail invalid-json; do
  setup_env
  export STUB_PNPM_INFO_MODE=$info_mode
  export STUB_AGENT_EXITS="1 42"
  export ZAG_KEEPALIVE_BACKOFF_MS=10
  rc=$(run_entrypoint)
  assert_eq 0 "$rc" "T-EP31($info_mode) 检查失败不阻断保活"
  assert_contains "$TEST_DIR/stdout.log" "WARN: agent-gear update check failed (pnpm info agent-gear --json)" "T-EP31($info_mode) WARN 检查失败"
  assert_eq 0 "$(count_agent_gear_updates)" "T-EP31($info_mode) 零安装"
  assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP31($info_mode) 零 TERM"
  assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP31($info_mode) 服务继续（按退出编排重启）"
  teardown_env
done

echo "== T-EP32: JSON 缺 version → WARN、零安装 =="
setup_env
export STUB_PNPM_INFO_MODE=missing-version
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP32 缺 version 入口正常退出"
assert_contains "$TEST_DIR/stdout.log" "WARN: agent-gear update check failed (pnpm info agent-gear --json)" "T-EP32 WARN 检查失败"
assert_eq 0 "$(count_agent_gear_updates)" "T-EP32 缺 version 零安装"
teardown_env

echo "== T-EP33: 启动路径 update_agent_gear 同样钉版；resolve 失败仅 WARN 且重启链路不受影响 =="
setup_env
export STUB_PNPM_LATEST_VERSION=3.1.4
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP33 启动路径入口正常退出"
assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@3.1.4" "T-EP33 启动路径钉版安装"
assert_not_contains "$STUB_DIR/pnpm_invocations" "agent-gear@latest" "T-EP33 启动路径不含 @latest"
teardown_env

setup_env
export STUB_PNPM_INFO_MODE=fail
export STUB_AGENT_EXITS="1 42"
export ZAG_KEEPALIVE_BACKOFF_MS=10
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP33 resolve 失败仍正常收敛"
assert_eq 0 "$(count_agent_gear_updates)" "T-EP33 resolve 失败零安装"
assert_eq 2 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP33 resolve 失败不影响重启链路"
teardown_env

echo "== T-EP34: 钉版安装后版本未变（防御兜底）→ 不 TERM、WARN、下周期重试 =="
setup_env
export STUB_RUN_FOREVER=1
export STUB_PNPM_LATEST_VERSION=9.9.9
export STUB_PNPM_ADD_NOOP=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
export ZAG_KEEPALIVE_BACKOFF_MS=10
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  if wait_until '[ "$(grep -cF "install did not change version" "$TEST_DIR/stdout.log" 2>/dev/null || true)" -ge 2 ]' 400; then
    pass "T-EP34 版本未变按周期重试（WARN ≥ 2）"
  else
    fail "T-EP34 未观察到周期重试的「版本未变」WARN"
  fi
  sleep 0.2
  assert_eq 0 "$(count_lines "$STUB_DIR/signals")" "T-EP34 版本未变零 TERM"
  assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP34 持续运行不重启"
  assert_eq "2.13.0" "$(cat "$STUB_DIR/version" 2>/dev/null)" "T-EP34 本地版本保持旧版"
  assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@9.9.9" "T-EP34 仍按精确版本尝试安装"
else
  fail "T-EP34 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP34 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP35: 周期路径新版钉版成功且运行中 → TERM 并以新版本重启 =="
setup_env
export STUB_RUN_FOREVER=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
export ZAG_KEEPALIVE_BACKOFF_MS=10
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  echo "9.9.9" > "$STUB_DIR/registry_latest"
  if wait_until '[ "$(count_lines "$STUB_DIR/signals")" -ge 1 ] && [ "$(cat "$STUB_DIR/version" 2>/dev/null)" = "9.9.9" ] && [ "$(count_lines "$STUB_DIR/agent_starts")" -ge 2 ]' 400; then
    pass "T-EP35 周期钉版升级并重启"
  else
    fail "T-EP35 超时未完成周期钉版升级"
  fi
  assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@9.9.9" "T-EP35 周期安装参数为精确版本"
  assert_not_contains "$STUB_DIR/pnpm_invocations" "agent-gear@latest" "T-EP35 周期安装不含 @latest"
else
  fail "T-EP35 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP35 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP36: 发布侧 latest 回滚 → 解析到回滚目标并钉版升级（自愈合口径不变） =="
setup_env
export STUB_RUN_FOREVER=1
export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=100
export ZAG_KEEPALIVE_BACKOFF_MS=10
start_entrypoint_bg
if wait_until '[ -f "$STUB_DIR/agent_ready" ]' 200; then
  echo "2.12.0" > "$STUB_DIR/registry_latest"
  if wait_until '[ "$(count_lines "$STUB_DIR/signals")" -ge 1 ] && [ "$(cat "$STUB_DIR/version" 2>/dev/null)" = "2.12.0" ]' 400; then
    pass "T-EP36 回滚目标版本被钉版安装"
  else
    fail "T-EP36 超时未完成回滚目标安装"
  fi
  assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@2.12.0" "T-EP36 按回滚目标精确版本安装"
else
  fail "T-EP36 agent-gear 未进入运行状态"
fi
stop_entrypoint_bg
assert_eq 0 "$BG_RC" "T-EP36 外部 TERM 后入口 0 退出"
teardown_env

echo "== T-EP37: 启动前将 cgroup v2 权限委托给 worker（根、当前子 cgroup 与其 cgroup.procs） =="
setup_env
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP37 入口正常退出"
assert_contains "$STUB_DIR/chown_invocations" "1000:1000" "T-EP37 以 worker uid:gid 授权"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT" "T-EP37 授权 cgroup 根目录（可 mkdir 子树）"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT/cgroup.procs" "T-EP37 授权根 cgroup.procs（公共祖先迁移权限）"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT/init.scope" "T-EP37 授权当前 cgroup 目录"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT/init.scope/cgroup.procs" "T-EP37 授权当前 cgroup.procs（进程迁出来源）"
if [ "$(head -n 1 "$STUB_DIR/lifecycle" 2>/dev/null)" = "chown" ] && grep -qxF "agent" "$STUB_DIR/lifecycle" 2>/dev/null; then
  pass "T-EP37 cgroup 授权发生在 agent-gear 启动之前"
else
  fail "T-EP37 cgroup 授权顺序不符（lifecycle=$(tr '\n' ',' < "$STUB_DIR/lifecycle" 2>/dev/null)）"
fi
teardown_env

echo "== T-EP38: 无 :: 路径时回退 cgroup 根，不拼接非法路径 =="
setup_env
: > "$ZAG_CGROUP_PROC_FILE"
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP38 入口正常退出"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT" "T-EP38 回退授权 cgroup 根目录"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT/cgroup.procs" "T-EP38 回退授权根 cgroup.procs"
teardown_env

echo "== T-EP39: cgroup 授权失败仅忽略，不阻断保活 =="
setup_env
export STUB_CHOWN_MODE=fail
export STUB_AGENT_EXITS="42"
rc=$(run_entrypoint)
assert_eq 0 "$rc" "T-EP39 授权失败入口仍正常退出"
assert_arg "$STUB_DIR/chown_invocations" "$ZAG_CGROUP_ROOT/init.scope" "T-EP39 仍尝试授权当前 cgroup"
assert_eq 1 "$(count_lines "$STUB_DIR/agent_starts")" "T-EP39 仍启动 agent-gear"
teardown_env

echo
echo "passed=$PASS failed=$FAIL"
if [ "$FAIL" -ne 0 ]; then exit 1; fi
