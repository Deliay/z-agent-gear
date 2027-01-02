#!/usr/bin/env bash
# NixOS 工作容器入口（nixos-container）：以 worker 用户保活运行 agent-gear（回连 cloud-controller）。
#
# 与 Ubuntu 镜像入口共享同一保活、观测日志、cgroup v2 委托与周期自升级契约，差异点：
# - NixOS 镜像已在系统层（/nix/store + /usr/local，位于 /home/worker 之外）预装 Node.js 24、
#   pnpm 12.16.1 与 Docker（含 dockerd/buildx），即使挂载云存储 PVC 遮蔽 /home/worker 依然立即可用；
# - bootstrap_home() 优先检测系统 PATH 中 node 是否已可执行：命中则跳过 nvm 下载与安装（极速冷启动），
#   仅当系统无 node 时回退到 nvm 自举；
# - ensure_pnpm() 首检即命中预装 pnpm，幂等写入 /etc/profile.d/pnpm.sh；
# - agent-gear 仍由运行期 update_agent_gear() / auto_update_loop() 钉版安装与自升级，不进镜像层。
set -euo pipefail

WORKER_UID=1000
WORKER_GID=1000
WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"
CGROUP_ROOT="${ZAG_CGROUP_ROOT:-/sys/fs/cgroup}"
CGROUP_PROC_FILE="${ZAG_CGROUP_PROC_FILE:-/proc/self/cgroup}"
WORKER_NVM_DIR="${ZAG_WORKER_NVM_DIR:-$WORKER_HOME/.nvm}"
NVM_INSTALL_URL="${NVM_INSTALL_URL:-https://gitee.com/mirrors/nvm/raw/master/install.sh}"
NVM_SOURCE="${NVM_SOURCE:-https://gitee.com/mirrors/nvm.git}"
NVM_INSTALL_VERSION="${NVM_INSTALL_VERSION:-master}"
NODE_VERSION="${NODE_VERSION:-24}"
NVM_NODEJS_ORG_MIRROR="${NVM_NODEJS_ORG_MIRROR:-https://npmmirror.com/mirrors/node}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com/}"
export NPM_REGISTRY
PNPM_VERSION="${PNPM_VERSION:-12.16.1}"
PNPM_CMD="${ZAG_PNPM_CMD:-pnpm}"
PNPM_HOME="$WORKER_HOME/.local/share/pnpm"
PNPM_BIN_DIR="$PNPM_HOME/bin"
NVM_PROFILE_FILE="${ZAG_NVM_PROFILE_FILE:-/etc/profile.d/nvm.sh}"
PNPM_PROFILE_FILE="${ZAG_PNPM_PROFILE_FILE:-/etc/profile.d/pnpm.sh}"
NIX_LD_PROFILE_FILE="${ZAG_NIX_LD_PROFILE_FILE:-/etc/profile.d/nix-ld.sh}"

# 加载镜像内 nix-ld 环境变量（存在时），确保 worker 子进程及外部预编译二进制继承 NIX_LD*
if [ -r "$NIX_LD_PROFILE_FILE" ]; then
  # shellcheck disable=SC1090
  . "$NIX_LD_PROFILE_FILE" || true
fi

# NixOS PATH（与 Dockerfile ENV PATH、/etc/profile 同序）：
# nvm → pnpm 全局 bin → 托管 profile → 用户 profile → 用户 bin → setuid wrappers → /usr/local/bin → Nix profile → 系统目录
WORKER_PATH="$WORKER_NVM_DIR/current/bin:$PNPM_BIN_DIR:$PNPM_HOME:/nix/var/nix/profiles/zag-worker/bin:$WORKER_HOME/.nix-profile/bin:$WORKER_HOME/.local/state/nix/profile/bin:$WORKER_HOME/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin"

CHILD_PID=""
SCAN_PID=""
AUTO_UPDATE_PID=""
RUN_DIR=""
MISMATCH_MARKER=""
shutting_down=0

json_escape() { printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

log() {
  local esc time ver env_name host_name
  esc=$(json_escape "$*")
  ver=$(json_escape "${ZAG_WORKER_VERSION:-unknown}")
  env_name=$(json_escape "${NODE_ENV:-development}")
  host_name=$(json_escape "$(hostname 2>/dev/null || echo unknown)")
  time=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  printf '{"level":"info","time":"%s","service":"zag-worker","serviceVersion":"%s","env":"%s","hostname":"%s","pid":%s,"component":"worker-entrypoint","msg":"%s"}\n' \
    "$time" "$ver" "$env_name" "$host_name" "$$" "$esc"
}

run_as_worker() {
  setpriv --reuid="$WORKER_UID" --regid="$WORKER_GID" --init-groups \
    env HOME="$WORKER_HOME" USER=worker LOGNAME=worker \
        NVM_DIR="$WORKER_NVM_DIR" NVM_SYMLINK_CURRENT=true \
        NVM_NODEJS_ORG_MIRROR="$NVM_NODEJS_ORG_MIRROR" \
        NPM_REGISTRY="$NPM_REGISTRY" \
        npm_config_registry="$NPM_REGISTRY" \
        pnpm_config_registry="$NPM_REGISTRY" \
        NIX_LD="${NIX_LD:-}" NIX_LD_LIBRARY_PATH="${NIX_LD_LIBRARY_PATH:-}" \
        PNPM_HOME="$PNPM_HOME" PATH="$WORKER_PATH" "$@"
}

run_as_worker_exec() {
  exec setpriv --reuid="$WORKER_UID" --regid="$WORKER_GID" --init-groups \
    env HOME="$WORKER_HOME" USER=worker LOGNAME=worker \
        NVM_DIR="$WORKER_NVM_DIR" NVM_SYMLINK_CURRENT=true \
        NVM_NODEJS_ORG_MIRROR="$NVM_NODEJS_ORG_MIRROR" \
        NPM_REGISTRY="$NPM_REGISTRY" \
        npm_config_registry="$NPM_REGISTRY" \
        pnpm_config_registry="$NPM_REGISTRY" \
        NIX_LD="${NIX_LD:-}" NIX_LD_LIBRARY_PATH="${NIX_LD_LIBRARY_PATH:-}" \
        PNPM_HOME="$PNPM_HOME" PATH="$WORKER_PATH" "$@"
}

prepare_resource_scope_cgroup() {
  local cgroup_rel="" current=""
  cgroup_rel="$(awk -F: '$2 == "" { print $3; exit }' "$CGROUP_PROC_FILE" 2>/dev/null || true)"
  case "$cgroup_rel" in
    /*) ;;
    *) cgroup_rel="/" ;;
  esac
  current="${CGROUP_ROOT}${cgroup_rel%/}"
  chown "$WORKER_UID:$WORKER_GID" \
    "$CGROUP_ROOT" \
    "$CGROUP_ROOT/cgroup.procs" \
    "$current" \
    "$current/cgroup.procs" \
    2>/dev/null || true
}

write_nvm_profile() {
  {
    if [ -f "$NVM_PROFILE_FILE" ]; then
      sed -i '/^# >>> nvm >>>$/,/^# <<< nvm <<<$/d' "$NVM_PROFILE_FILE" 2>/dev/null || true
    fi
    printf '%s\n' \
      '# >>> nvm >>>' \
      'export NVM_DIR="$HOME/.nvm"' \
      '[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"' \
      '[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"' \
      '# <<< nvm <<<' >> "$NVM_PROFILE_FILE"
  } 2>/dev/null || log "WARN: cannot write nvm profile ($NVM_PROFILE_FILE)"
}

write_pnpm_profile() {
  {
    if [ -f "$PNPM_PROFILE_FILE" ]; then
      sed -i '/^# >>> pnpm >>>$/,/^# <<< pnpm <<<$/d' "$PNPM_PROFILE_FILE" 2>/dev/null || true
    fi
    printf '# >>> pnpm >>>\nexport PNPM_HOME="%s"\ncase ":$PATH:" in *":$PNPM_HOME/bin:"*) ;; *) export PATH="$PNPM_HOME/bin:$PATH" ;; esac\ncase ":$PATH:" in *":$PNPM_HOME:"*) ;; *) export PATH="$PNPM_HOME:$PATH" ;; esac\n# <<< pnpm <<<\n' \
      "$PNPM_HOME" >> "$PNPM_PROFILE_FILE"
  } 2>/dev/null || log "WARN: cannot write pnpm profile ($PNPM_PROFILE_FILE)"
}

bootstrap_fail() {
  if [ "${ZAG_STORAGE_HOME:-0}" = "1" ]; then
    log "bootstrap_home failed ($1); ZAG_STORAGE_HOME=1 so exiting non-zero"
    exit 1
  fi
  log "WARN: bootstrap_home failed ($1); continuing with the image environment"
  return 0
}

# 用户级 npm/pnpm 源配置：不依赖 /etc/npmrc，也不因系统已预装 node 而跳过。
# 以 worker 身份原子收敛 $WORKER_HOME/.npmrc（保留其他无关配置、替换旧 registry 行）。
bootstrap_npm_registry() {
  if ! run_as_worker bash -c '
      set -eu
      umask 077
      mkdir -p "$HOME"
      tmp="$HOME/.npmrc.zag.$$"
      {
        if [ -f "$HOME/.npmrc" ]; then
          grep -v -E "^[[:space:]]*registry[[:space:]]*=" "$HOME/.npmrc" || true
        fi
        printf "registry=%s\n" "$NPM_REGISTRY"
      } > "$tmp"
      chmod 0600 "$tmp"
      mv -f "$tmp" "$HOME/.npmrc"
    ' 1>&2; then
    bootstrap_fail "npm registry configuration failed (NPM_REGISTRY=$NPM_REGISTRY)"
    return 0
  fi
  log "bootstrap_npm_registry: configured npm/pnpm registry ($NPM_REGISTRY)"
}

# NixOS 镜像系统层已预装 Node.js 24：只要 worker PATH 中存在可执行 node，即跳过 nvm 下载安装。
bootstrap_home() {
  local node_version="${NODE_VERSION:-24}"
  local nvm_install_url="${NVM_INSTALL_URL:-}"
  local nvm_source="${NVM_SOURCE:-}"
  local nvm_install_version="${NVM_INSTALL_VERSION:-master}"

  if [ -x "$WORKER_NVM_DIR/current/bin/node" ] || run_as_worker sh -c 'command -v node >/dev/null 2>&1'; then
    log "bootstrap_home: node already available ($(run_as_worker node --version 2>/dev/null || echo 'version unknown')); skipping nvm install"
    return 0
  fi

  if ! run_as_worker bash -c '. "$NVM_DIR/nvm.sh" >/dev/null 2>&1'; then
    if [ -z "$nvm_install_url" ] || [ -z "$nvm_source" ]; then
      bootstrap_fail "nvm.sh is unavailable and NVM_INSTALL_URL/NVM_SOURCE is not set"
      return 0
    fi
    log "bootstrap_home: nvm not available, installing (NVM_INSTALL_URL=$nvm_install_url, NVM_SOURCE=$nvm_source, ref=$nvm_install_version)"
    if ! { curl -fsSL "$nvm_install_url" | run_as_worker env -u NODE_VERSION PROFILE=/dev/null METHOD=git \
        NVM_SOURCE="$nvm_source" NVM_INSTALL_VERSION="$nvm_install_version" bash; } 1>&2; then
      bootstrap_fail "nvm install failed (NVM_INSTALL_URL=$nvm_install_url, NVM_SOURCE=$nvm_source, ref=$nvm_install_version)"
      return 0
    fi
    if ! run_as_worker bash -c '. "$NVM_DIR/nvm.sh" >/dev/null 2>&1'; then
      bootstrap_fail "nvm.sh is still unavailable after install"
      return 0
    fi
    log "bootstrap_home: nvm installed"
  fi

  if [ ! -x "$WORKER_NVM_DIR/current/bin/node" ]; then
    log "bootstrap_home: node not available, installing Node.js $node_version"
    if ! run_as_worker env NODE_VERSION="$node_version" bash -c '
        set -eu
        . "$NVM_DIR/nvm.sh"
        nvm install --default "$NODE_VERSION"
        nvm alias default "$NODE_VERSION"
        ln -sfn "$(dirname "$(dirname "$(nvm which default)")")" "$NVM_DIR/current"
      ' 1>&2; then
      bootstrap_fail "Node.js install failed (version=$node_version)"
      return 0
    fi
    if [ ! -x "$WORKER_NVM_DIR/current/bin/node" ]; then
      bootstrap_fail "current/bin/node is still unavailable after install"
      return 0
    fi
    log "bootstrap_home: node installed ($("$WORKER_NVM_DIR/current/bin/node" --version 2>/dev/null || echo 'version unknown'))"
  fi
  return 0
}

ensure_pnpm() {
  if run_as_worker sh -c "command -v '$PNPM_CMD' >/dev/null 2>&1"; then
    log "pnpm already installed: $(run_as_worker "$PNPM_CMD" --version 2>/dev/null || echo 'version unknown')"
  elif run_as_worker npm install -g "pnpm@${PNPM_VERSION}" --no-fund --no-audit; then
    log "pnpm installed: $(run_as_worker "$PNPM_CMD" --version 2>/dev/null || echo 'version unknown')"
  else
    log "WARN: pnpm install failed; workload scripts will fall back to npm bootstrap"
  fi
  write_pnpm_profile
  run_as_worker "$PNPM_CMD" setup >/dev/null 2>&1 || true
}

resolve_latest_version() {
  local raw="" parsed="" rc=0
  raw=$(run_as_worker "$PNPM_CMD" info agent-gear --json 2>/dev/null) || rc=$?
  if [ "$rc" -ne 0 ]; then
    return 1
  fi
  parsed=$(printf '%s' "$raw" | run_as_worker node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; });
    process.stdin.on("end", () => {
      try {
        const v = JSON.parse(s).version;
        if (typeof v !== "string" || v.trim() === "") process.exit(1);
        process.stdout.write(v);
      } catch {
        process.exit(1);
      }
    });
  ' 2>/dev/null) || return 1
  normalize_version "$parsed" || return 1
}

update_agent_gear() {
  if [ "${ZAG_SKIP_AGENT_GEAR_UPDATE:-0}" = "1" ]; then
    log "skipping agent-gear update (ZAG_SKIP_AGENT_GEAR_UPDATE=1)"
    return 0
  fi
  local latest=""
  if ! latest=$(resolve_latest_version); then
    log "WARN: agent-gear update check failed (pnpm info agent-gear --json); continuing with the pre-installed version ($(run_as_worker agent-gear --version 2>/dev/null || echo 'version unknown'))"
    return 0
  fi
  if ! acquire_update_lock; then
    log "agent-gear update skipped: another install in progress"
    return 0
  fi
  local registry
  registry=$(run_as_worker "$PNPM_CMD" config get registry 2>/dev/null || echo unknown)
  log "updating agent-gear via pnpm (registry=$registry, version=$latest)"
  local rc=0
  run_as_worker_exec "$PNPM_CMD" add -g --allow-build=node-pty "agent-gear@$latest" &
  CHILD_PID=$!
  wait "$CHILD_PID" || rc=$?
  CHILD_PID=""
  if [ "$rc" -eq 0 ]; then
    log "agent-gear updated: $(run_as_worker agent-gear --version 2>/dev/null || echo 'version unknown')"
  else
    log "WARN: agent-gear update failed; continuing with the pre-installed version ($(run_as_worker agent-gear --version 2>/dev/null || echo 'version unknown'))"
  fi
  release_update_lock
  return 0
}

acquire_update_lock() {
  local lock_dir="$RUN_DIR/update.lock.d" holder=""
  if mkdir "$lock_dir" 2>/dev/null; then
    printf '%s\n' "$BASHPID" > "$lock_dir/pid" 2>/dev/null || true
    return 0
  fi
  if [ -f "$lock_dir/pid" ]; then
    holder=$(cat "$lock_dir/pid" 2>/dev/null || true)
  fi
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    return 1
  fi
  rm -rf "$lock_dir" 2>/dev/null || true
  if mkdir "$lock_dir" 2>/dev/null; then
    printf '%s\n' "$BASHPID" > "$lock_dir/pid" 2>/dev/null || true
    return 0
  fi
  return 1
}

release_update_lock() {
  rm -rf "$RUN_DIR/update.lock.d" 2>/dev/null || true
}

normalize_version() {
  local value
  value=$(printf '%s' "$1" | tr -s '[:space:]' ' ')
  value=$(printf '%s' "$value" | sed -e 's/^ //' -e 's/ $//')
  case "$value" in
    ''|*' '*) return 1 ;;
  esac
  printf '%s' "$value"
}

auto_update_loop() {
  local interval_ms="${ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS:-600000}"
  local interval_label latest current rc="0" install_pid installed agent_pid
  case "$interval_ms" in
    ''|*[!0-9]*)
      log "WARN: invalid ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS ($interval_ms); falling back to 600000ms"
      interval_ms=600000
      ;;
  esac
  if [ "${ZAG_SKIP_AGENT_GEAR_UPDATE:-0}" = "1" ]; then
    log "agent-gear auto-update disabled (ZAG_SKIP_AGENT_GEAR_UPDATE=1)"
    return 0
  fi
  if [ "$interval_ms" -eq 0 ]; then
    log "agent-gear auto-update disabled (interval=0)"
    return 0
  fi
  interval_label="$((interval_ms / 1000))s"
  [ "$interval_ms" -lt 1000 ] && interval_label="${interval_ms}ms"
  log "agent-gear auto-update loop started (interval=$interval_label)"

  while true; do
    sleep_ms "$interval_ms"
    [ -f "$RUN_DIR/shutdown" ] && return 0

    rc=0
    if ! latest=$(resolve_latest_version); then
      log "WARN: agent-gear update check failed (pnpm info agent-gear --json)"
      continue
    fi
    rc=0
    current=$(run_as_worker agent-gear --version 2>/dev/null) || rc=$?
    if [ "$rc" -ne 0 ] || ! current=$(normalize_version "$current"); then
      log "WARN: agent-gear update check failed (agent-gear --version exit=$rc)"
      continue
    fi
    if [ "$latest" = "$current" ]; then
      log "agent-gear is up to date ($current)"
      continue
    fi

    log "new agent-gear version available: $current -> $latest; installing (pinned)"
    if ! acquire_update_lock; then
      log "agent-gear update skipped: another install in progress"
      continue
    fi
    rc=0
    run_as_worker_exec "$PNPM_CMD" add -g --allow-build=node-pty "agent-gear@$latest" &
    install_pid=$!
    wait "$install_pid" || rc=$?
    if [ "$rc" -ne 0 ]; then
      release_update_lock
      log "WARN: agent-gear auto-update install failed; will retry next round"
      continue
    fi
    release_update_lock
    rc=0
    installed=$(run_as_worker agent-gear --version 2>/dev/null) || rc=$?
    if [ "$rc" -ne 0 ] || ! installed=$(normalize_version "$installed"); then
      log "WARN: agent-gear auto-update installed version unreadable (agent-gear --version exit=$rc); restart skipped, will retry next round"
      continue
    fi
    if [ "$installed" = "$current" ]; then
      log "WARN: agent-gear install did not change version ($installed; registry latest=$latest); restart skipped, will retry next round"
      continue
    fi
    if [ "$installed" != "$latest" ]; then
      log "WARN: agent-gear installed $installed (registry latest=$latest); restart skipped, will retry next round"
      continue
    fi
    agent_pid=""
    if [ -f "$RUN_DIR/agent.pid" ]; then
      agent_pid=$(cat "$RUN_DIR/agent.pid" 2>/dev/null || true)
    fi
    if [ -n "$agent_pid" ] && kill -0 "$agent_pid" 2>/dev/null; then
      log "agent-gear updated: $installed; restarting service to apply"
      kill -TERM "$agent_pid" 2>/dev/null || true
    else
      log "agent-gear updated: $installed; will apply on next (re)start"
    fi
  done
}

scan_stderr() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    printf '%s\n' "$line" >&2
    case "$line" in
      *VERSION_MISMATCH*)
        : > "$MISMATCH_MARKER"
        log "agent-gear reported VERSION_MISMATCH"
        ;;
    esac
  done
}

run_agent_gear() {
  local fifo="$RUN_DIR/stderr.fifo"
  rm -f "$fifo"
  mkfifo "$fifo"
  scan_stderr < "$fifo" &
  local scan_pid=$!
  SCAN_PID=$scan_pid
  run_as_worker_exec agent-gear 2> "$fifo" &
  CHILD_PID=$!
  printf '%s\n' "$CHILD_PID" > "$RUN_DIR/agent.pid" 2>/dev/null || true
  local rc=0
  wait "$CHILD_PID" || rc=$?
  CHILD_PID=""
  rm -f "$RUN_DIR/agent.pid"
  wait "$scan_pid" || true
  SCAN_PID=""
  rm -f "$fifo"
  return "$rc"
}

backoff_delay_ms() {
  local attempt="$1"
  local steps=(1 2 5 10 30)
  local idx=$attempt
  [ "$idx" -ge 5 ] && idx=4
  local seconds=${steps[$idx]}
  if [ -n "${ZAG_KEEPALIVE_BACKOFF_MS:-}" ]; then
    echo $(( seconds * ZAG_KEEPALIVE_BACKOFF_MS ))
  else
    echo $(( seconds * 1000 ))
  fi
}

sleep_ms() {
  local ms="$1"
  sleep "$(printf '%d.%03d' $((ms / 1000)) $((ms % 1000)))"
}

supervise_agent_gear() {
  local attempt=0
  while true; do
    [ "$shutting_down" -eq 1 ] && return 0
    rm -f "$MISMATCH_MARKER"
    local rc=0 start_ts=$SECONDS
    run_agent_gear || rc=$?
    [ "$shutting_down" -eq 1 ] && return 0
    if [ "$rc" -eq 42 ]; then
      log "agent-gear exited (code=42): server shutdown; stopping keepalive"
      return 0
    fi
    [ $((SECONDS - start_ts)) -ge 60 ] && attempt=0
    local delay_ms delay_log
    delay_ms=$(backoff_delay_ms "$attempt")
    delay_log=$(printf '%d.%03ds' $((delay_ms / 1000)) $((delay_ms % 1000)))
    log "agent-gear exited (code=$rc); self-update then restarting in ${delay_log} (attempt #$((attempt + 1)))"
    sleep_ms "$delay_ms"
    [ "$shutting_down" -eq 1 ] && return 0
    update_agent_gear
    attempt=$((attempt + 1))
  done
}

shutdown() {
  local signal="${1:-SIGTERM}"
  shutting_down=1
  log "shutdown requested ($signal), forwarding to child"
  if [ -n "${RUN_DIR:-}" ]; then
    : > "$RUN_DIR/shutdown" 2>/dev/null || true
  fi
  if [ -n "${AUTO_UPDATE_PID:-}" ] && kill -0 "$AUTO_UPDATE_PID" 2>/dev/null; then
    kill -TERM "$AUTO_UPDATE_PID" 2>/dev/null || true
    wait "$AUTO_UPDATE_PID" 2>/dev/null || true
    AUTO_UPDATE_PID=""
  fi
  if [ -n "$CHILD_PID" ] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$CHILD_PID" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$CHILD_PID" 2>/dev/null; then
      kill -INT "$CHILD_PID" 2>/dev/null || true
    fi
    wait "$CHILD_PID" 2>/dev/null || true
  fi
  if [ -n "${SCAN_PID:-}" ] && kill -0 "$SCAN_PID" 2>/dev/null; then
    kill -TERM "$SCAN_PID" 2>/dev/null || true
    wait "$SCAN_PID" 2>/dev/null || true
  fi
  exit 0
}

main() {
  RUN_DIR=$(mktemp -d "${TMPDIR:-/tmp}/zag-worker.XXXXXX")
  MISMATCH_MARKER="$RUN_DIR/mismatch"

  trap 'shutdown SIGTERM' SIGTERM
  trap 'shutdown SIGINT' SIGINT

  prepare_resource_scope_cgroup
  write_nvm_profile
  bootstrap_npm_registry
  bootstrap_home
  ensure_pnpm
  update_agent_gear

  if [ -z "${ZAG_SERVER_ENDPOINT:-}" ]; then
    log "ZAG_SERVER_ENDPOINT is not set; cannot connect to cloud-controller"
    exit 1
  fi

  auto_update_loop &
  AUTO_UPDATE_PID=$!

  log "connecting to cloud-controller: ${ZAG_SERVER_ENDPOINT%%\?*}"
  local rc=0
  if supervise_agent_gear; then
    rc=0
  else
    rc=$?
  fi
  if [ -n "$AUTO_UPDATE_PID" ] && kill -0 "$AUTO_UPDATE_PID" 2>/dev/null; then
    kill -TERM "$AUTO_UPDATE_PID" 2>/dev/null || true
    wait "$AUTO_UPDATE_PID" 2>/dev/null || true
  fi
  exit "$rc"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
