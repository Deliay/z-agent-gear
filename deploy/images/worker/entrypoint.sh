#!/usr/bin/env bash
# 默认工作容器入口：以 worker 用户保活运行 agent-gear（回连 cloud-controller）。
#
# 保活口径（docs/engineering/plan/20261025-feat-cloud-host-keepalive.md）：
# - 退出码 42（服务端终止：unregistered / 非失败类 shutdown / INVALID_TOKEN）→ 停止保活、入口 0；
# - 其余退出（0 / 1 / 信号 / 被误杀）→ 退避 1/2/5/10/30s → 自更新 → 重启；
# - PID 1 保持 root；agent-gear / npm / node 一律经 run_as_worker() 以 worker 身份执行
#   （root 环境没有 nodejs），显式构造 HOME/USER/LOGNAME/NVM_DIR/PNPM_HOME/PATH；
# - stdout/stderr 实时透传；stderr 流式扫描仅记录 VERSION_MISMATCH 标记（0 字节）；
# - 作为 PID 1 向当前子进程转发 SIGTERM/SIGINT，销毁后不重启、不自更新。
#
# 主目录工具链口径：
# - 镜像**不再预装** nvm / Node.js / pnpm / agent-gear（挂载云存储会遮蔽 /home/worker），
#   全部由入口启动时以 worker 身份幂等安装：
#   ① bootstrap_home：内网 git 仓库安装 nvm → nvm 安装 Node.js → 设置 npm registry；
#   ② ensure_pnpm：用 npm 自举固定版本 pnpm；
#   ③ update_agent_gear：用 pnpm 安装 / 更新 agent-gear；
# - nvm / pnpm 的登录 shell 接线由入口幂等写入 /etc/profile.d，不依赖镜像层；
# - README/BUILD 中提到的构建期安装口径已随云存储上线废弃。
#
# 连接参数：
#   ZAG_SERVER_ENDPOINT / ZAG_CONTROLLER_KEY（cloud-controller /worker）
#   ZAG_HOST_ENDPOINT / ZAG_HOST_KEY（controller-api 标准连接，仅云容器模式）
# 可选开关：
#   ZAG_SKIP_AGENT_GEAR_UPDATE=1  跳过全部自更新（启动与每轮），但仍保活重启
#   ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS  周期自升级检查间隔（毫秒；默认 600000，0 禁用，非法值回退默认）
#   ZAG_KEEPALIVE_BACKOFF_MS      退避整体缩放（毫秒；仅测试用）
#   ZAG_STORAGE_HOME=1            当前容器挂载了云存储（/home/worker 为 PVC）：仅用于失败日志/回滚语义
#
# 周期自升级口径（docs/engineering/plan/20261117-feat-cloud-agent-gear-upgrade-optimization.md）：
# - main 在保活前启动 auto_update_loop 后台循环：默认每 10 分钟 `pnpm info agent-gear --json`
#   解析 registry 精确最新版，与本地 `agent-gear --version` 比对，不一致则
#   `pnpm add -g agent-gear@<精确版本>` 钉版安装；
# - **钉版安装绕开 pnpm `minimumReleaseAge`**：标签 `@latest` 解析会被年龄门回退到满足条件的
#   旧版本，而精确版本号安装不受该过滤（pnpm/pnpm#9989 行为，worker 固定 pnpm 12.16.1）；
#   因此新版本发布后一个检查周期内即可安装到位；
# - 安装经 $RUN_DIR/update.lock.d 的 mkdir 原子互斥，与启动/每轮自更新共享同一把锁；
# - 运行态经 $RUN_DIR/agent.pid 传递：运行中 → SIGTERM，由保活非 42 路径带出新版本；
#   退避/更新窗口（无 pid）→ 不打断退避，下次启动自然生效；
# - 装后校验保留为**防御兜底**（钉版后正常路径恒 `installed == latest`）：版本未变/未到 latest
#   时不重启，只 WARN 并按周期重试，避免「每个检查周期全体会话断连一次」；
# - 销毁优先：shutdown 先置 $RUN_DIR/shutdown 并终止循环，销毁后绝不升级/重启/重连；
# - 检查/安装失败仅 WARN 并按固定周期重试（不缩短间隔）；最新版恒取 registry latest，
#   发布侧回滚 latest 指针后下一周期自动回落（缺陷版本自愈合）。
#
# 云存储自举口径（docs/engineering/plan/20261102-feat-cloud-storage.md Phase 2 / 提案实现点 4）：
# 镜像不再预装任何主目录工具链，PVC 挂载 /home/worker 后由入口统一重建：
# - bootstrap_home 按「产物存在且可执行」幂等安装 nvm（内网 git 仓库）/ Node.js（归档恢复的完整主目录直接跳过）；
# - ensure_pnpm / update_agent_gear 补齐 pnpm / agent-gear；
# - ZAG_STORAGE_HOME=1 时任一步失败 → fail-fast（Job 失败 → 创建云容器失败 → 存储回滚）；
# - 未设置时失败仅告警，继续保活（自举完整时为 no-op）。
# 所有安装命令均经 run_as_worker 以 worker 用户执行，确保 /home/worker 下产物属主为 worker。
set -euo pipefail

WORKER_UID=1000
WORKER_GID=1000
WORKER_HOME=/home/worker
# cgroup v2 挂载根与进程 cgroup 查询文件；仅测试用环境变量覆盖（默认 /sys/fs/cgroup 与 /proc/self/cgroup）。
CGROUP_ROOT="${ZAG_CGROUP_ROOT:-/sys/fs/cgroup}"
CGROUP_PROC_FILE="${ZAG_CGROUP_PROC_FILE:-/proc/self/cgroup}"
# nvm 落点；仅测试用 ZAG_WORKER_NVM_DIR 指向临时目录（避免触碰真实 /home/worker）。
WORKER_NVM_DIR="${ZAG_WORKER_NVM_DIR:-$WORKER_HOME/.nvm}"
# nvm / Node.js 安装来源：默认值全部收敛在入口（镜像不再固化相关 ARG/ENV）；
# 均可用运行时同名环境变量覆盖。内网 git 镜像仅同步 master 分支（无 tag），故默认 ref=master。
NVM_INSTALL_URL="${NVM_INSTALL_URL:-https://git.internal.fffdan.com/nvm-sh/nvm/raw/branch/master/install.sh}"
NVM_SOURCE="${NVM_SOURCE:-https://git.internal.fffdan.com/nvm-sh/nvm.git}"
NVM_INSTALL_VERSION="${NVM_INSTALL_VERSION:-master}"
NODE_VERSION="${NODE_VERSION:-24}"
# nvm 读取的 Node.js 发行包源（内网 Nexus node-proxy），经 run_as_worker 透传给 worker 子进程。
NVM_NODEJS_ORG_MIRROR="${NVM_NODEJS_ORG_MIRROR:-https://nexus.internal.fffdan.com/repository/node-proxy}"
# npm / pnpm registry：镜像仍以 ENV 下发，这里兜底并导出给后续工作负载。
NPM_REGISTRY="${NPM_REGISTRY:-https://nexus.internal.fffdan.com/repository/npm-proxy/}"
export NPM_REGISTRY
# pnpm 固定版本与全局 bin 目录（决策 1/2）：与迁移 017/018 脚本内自举回退块同版本。
PNPM_VERSION="${PNPM_VERSION:-12.16.1}"
# pnpm 可执行文件（测试可指向不存在的命令，用于验证存量容器自举分支）。
PNPM_CMD="${ZAG_PNPM_CMD:-pnpm}"
PNPM_HOME="$WORKER_HOME/.local/share/pnpm"
# pnpm 12 的全局 bin 目录为 $PNPM_HOME/bin（pnpm 9 为 $PNPM_HOME，两者都保留以兼容存量）。
PNPM_BIN_DIR="$PNPM_HOME/bin"
# /etc/profile.d 写入目标（登录 shell 全局生效）；仅测试可用环境变量改写到临时目录。
NVM_PROFILE_FILE="${ZAG_NVM_PROFILE_FILE:-/etc/profile.d/nvm.sh}"
PNPM_PROFILE_FILE="${ZAG_PNPM_PROFILE_FILE:-/etc/profile.d/pnpm.sh}"
# 既有顺序不变：nvm bin → pnpm 全局 bin → 用户级 bin → 系统目录。
# 用户级 bin 必须进入运行期 PATH：#800 中自定义 Harness 的安装器按 XDG 惯例把 CLI 装到
# $HOME/.local/bin，并把 PATH 写进 ~/.bashrc/~/.profile（仅登录/交互 shell 生效）；而 agent-gear
# 的 Harness 探测（exec → sh -c）与 ACP 拉起（spawn 继承 process.env）都只看这里的 PATH。
# 位置在 nvm/pnpm 之后、系统目录之前：不抢占平台工具链，与登录 shell 的优先序一致。
WORKER_PATH="$WORKER_NVM_DIR/current/bin:$PNPM_BIN_DIR:$PNPM_HOME:$WORKER_HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

CHILD_PID=""
SCAN_PID=""
AUTO_UPDATE_PID=""
# 运行目录：main 最先创建，承载 mismatch / agent.pid / update.lock.d / shutdown 等运行时标记。
RUN_DIR=""
MISMATCH_MARKER=""
shutting_down=0

# 单行 JSON 日志（契约 contracts/observability.md / 裁决 D6）：纯 printf + sed 转义，
# 不引 jq/python。字段与 pino 对齐；service 固定 zag-worker，serviceVersion 取
# ZAG_WORKER_VERSION（缺省 unknown）。控制字符直接剔除保证单行可解析。
json_escape() { printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

log() {
  local esc time ver env_name host_name
  esc=$(json_escape "$*")
  # 契约 T-OBS16「每行可 JSON.parse」：字段值与 msg 一样必须过 json_escape（env/主机名含引号或
  # 反斜杠时裸插会产生非法 JSON）。pid 为数字，安全。
  ver=$(json_escape "${ZAG_WORKER_VERSION:-unknown}")
  env_name=$(json_escape "${NODE_ENV:-development}")
  host_name=$(json_escape "$(hostname 2>/dev/null || echo unknown)")
  time=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  printf '{"level":"info","time":"%s","service":"zag-worker","serviceVersion":"%s","env":"%s","hostname":"%s","pid":%s,"component":"worker-entrypoint","msg":"%s"}\n' \
    "$time" "$ver" "$env_name" "$host_name" "$$" "$esc"
}

# 以 worker 身份执行：setpriv 降权 + 显式构造环境（root 环境无 nodejs）。
run_as_worker() {
  setpriv --reuid="$WORKER_UID" --regid="$WORKER_GID" --init-groups \
    env HOME="$WORKER_HOME" USER=worker LOGNAME=worker \
        NVM_DIR="$WORKER_NVM_DIR" NVM_SYMLINK_CURRENT=true \
        NVM_NODEJS_ORG_MIRROR="$NVM_NODEJS_ORG_MIRROR" \
        PNPM_HOME="$PNPM_HOME" PATH="$WORKER_PATH" "$@"
}

# 后台子进程专用：exec 替换当前 shell，保证 PID 1 的转发信号直达子进程本体。
run_as_worker_exec() {
  exec setpriv --reuid="$WORKER_UID" --regid="$WORKER_GID" --init-groups \
    env HOME="$WORKER_HOME" USER=worker LOGNAME=worker \
        NVM_DIR="$WORKER_NVM_DIR" NVM_SYMLINK_CURRENT=true \
        NVM_NODEJS_ORG_MIRROR="$NVM_NODEJS_ORG_MIRROR" \
        PNPM_HOME="$PNPM_HOME" PATH="$WORKER_PATH" "$@"
}

# 将 cgroup v2 权限委托给 worker（root 阶段执行，位于启动 agent-gear 之前）：
# agent-gear 以 worker 身份运行，创建 `/sys/fs/cgroup/zag-scope-*` 子树并把子进程迁入时，
# cgroup v2 要求同时具备根目录（公共祖先）与当前/目标 cgroup 的 cgroup.procs 写权限；
# cgroupfs 权限不持久，每次容器启动都需重新委托。失败仅忽略，由 agent-gear 能力探测降级。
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

# 重写 /etc/profile.d/nvm.sh 的幂等标记块（登录 shell 生效）：先清旧块再追加。
# 写失败（非 root/只读文件系统）仅告警——登录 shell 接线不阻断保活。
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

# 重写 /etc/profile.d/pnpm.sh 的幂等标记块（登录 shell 生效）：先清旧块再追加。
# 写失败（非 root/只读文件系统）仅告警——交互/登录 shell 接线是双保险之一。
write_pnpm_profile() {
  {
    if [ -f "$PNPM_PROFILE_FILE" ]; then
      sed -i '/^# >>> pnpm >>>$/,/^# <<< pnpm <<<$/d' "$PNPM_PROFILE_FILE" 2>/dev/null || true
    fi
    printf '# >>> pnpm >>>\nexport PNPM_HOME="%s"\ncase ":$PATH:" in *":$PNPM_HOME/bin:"*) ;; *) export PATH="$PNPM_HOME/bin:$PATH" ;; esac\ncase ":$PATH:" in *":$PNPM_HOME:"*) ;; *) export PATH="$PNPM_HOME:$PATH" ;; esac\n# <<< pnpm <<<\n' \
      "$PNPM_HOME" >> "$PNPM_PROFILE_FILE"
  } 2>/dev/null || log "WARN: cannot write pnpm profile ($PNPM_PROFILE_FILE)"
}

# 自举失败处理：挂载云存储（ZAG_STORAGE_HOME=1）时 fail-fast 非零退出（不进入保活循环）；
# 未挂载时仅告警，沿用镜像既有环境继续保活（镜像内容完整时各锚点命中，不会走到这里）。
bootstrap_fail() {
  if [ "${ZAG_STORAGE_HOME:-0}" = "1" ]; then
    log "bootstrap_home failed ($1); ZAG_STORAGE_HOME=1 so exiting non-zero"
    exit 1
  fi
  log "WARN: bootstrap_home failed ($1); continuing with the image environment"
  return 0
}

# 主目录工具链自举（幂等，位于 ensure_pnpm 之前）：
# 1) nvm.sh 不存在/不可 source → 用内网安装脚本（NVM_INSTALL_URL）以自定义 git 仓库（NVM_SOURCE）重装；
# 2) current/bin/node 不可执行 → nvm install --default + nvm alias default + 重建 current 软链 + npm registry；
# 3) pnpm / agent-gear 交给既有 ensure_pnpm / update_agent_gear 幂等补齐。
# 判定只基于「产物存在且可执行」，已完成的主目录（镜像自带或归档恢复）直接跳过。
# 下载/安装输出统一转 stderr，保持入口 stdout 只有单行 JSON 日志（契约 observability）。
bootstrap_home() {
  local node_version="${NODE_VERSION:-24}"
  local nvm_install_url="${NVM_INSTALL_URL:-}"
  local nvm_source="${NVM_SOURCE:-}"
  local nvm_install_version="${NVM_INSTALL_VERSION:-master}"

  if ! run_as_worker bash -c '. "$NVM_DIR/nvm.sh" >/dev/null 2>&1'; then
    if [ -z "$nvm_install_url" ] || [ -z "$nvm_source" ]; then
      bootstrap_fail "nvm.sh is unavailable and NVM_INSTALL_URL/NVM_SOURCE is not set"
      return 0
    fi
    log "bootstrap_home: nvm not available, installing (NVM_INSTALL_URL=$nvm_install_url, NVM_SOURCE=$nvm_source, ref=$nvm_install_version)"
    # 以 worker 身份执行；METHOD=git 使用自定义 git 仓库，PROFILE=/dev/null 不写 profile
    # （登录 shell 接线由 write_nvm_profile 统一幂等写入）。卸载 NODE_VERSION 避免安装脚本
    # 顺带安装 Node.js，Node 安装由下方独立步骤显式执行。
    # curl 与安装脚本同处一条管道：set -o pipefail 保证下载失败即整条管道非零。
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
    if [ -n "${NPM_REGISTRY:-}" ] && ! run_as_worker npm config set registry "$NPM_REGISTRY" 1>&2; then
      bootstrap_fail "npm registry configuration failed (NPM_REGISTRY=$NPM_REGISTRY)"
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

# 预装固定版本 pnpm（幂等）：优先 `command -v pnpm` 命中即跳过；安装固定版本 pin。
# 失败仅告警不阻断（工作负载脚本内的自举回退块兜底存量容器）；不受自更新 skip 开关影响。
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

# 从 registry 元数据解析精确最新版本：`pnpm info agent-gear --json` → worker 环境 Node 单行解析
# `.version`（不引 jq，与入口零依赖风格一致）→ normalize_version 归一。
# 任一步失败（pnpm 非零/JSON 非法/version 缺失或非字符串/输出不可归一）返回非零；
# 调用方仅 WARN 并等待下一周期重试。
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

# 启动 / 每轮自更新：先解析 registry 精确最新版，再 `pnpm add -g agent-gear@<version>` 钉版安装
# （写入 PNPM_HOME 全局 bin）。resolve 失败仅 WARN 并继续保活（沿用既有容忍口径）；
# skip 开关跳过全部自更新。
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
  # 与周期自升级共享同一把安装锁：另一路径正在安装最新版时跳过本次安装（等价既有失败容忍）。
  if ! acquire_update_lock; then
    log "agent-gear update skipped: another install in progress"
    return 0
  fi
  local registry
  registry=$(run_as_worker "$PNPM_CMD" config get registry 2>/dev/null || echo unknown)
  log "updating agent-gear via pnpm (registry=$registry, version=$latest)"
  local rc=0
  # pnpm ≥10 默认拦截依赖构建脚本；node-pty 为 optionalDependency，需显式放行 node-gyp 构建。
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

# 安装互斥（mkdir 原子锁）：两条安装路径（启动/每轮、周期自升级）同一时刻至多一个在装。
# 锁内 pid 供死锁回收：后台子壳中 $$ 恒等于父壳，必须用 $BASHPID 才能定位真实持有者。
# 持有者已不存在（pid 文件缺失/进程已退出）→ 视为残留锁，强制清理后重试一次。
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

# 版本串归一：空白折叠为单空格并去首尾空白；空串或仍含空白 → 视为检查失败（返回非零）。
normalize_version() {
  local value
  value=$(printf '%s' "$1" | tr -s '[:space:]' ' ')
  value=$(printf '%s' "$value" | sed -e 's/^ //' -e 's/ $//')
  case "$value" in
    ''|*' '*) return 1 ;;
  esac
  printf '%s' "$value"
}

# 周期自升级循环（后台子壳）：每轮先睡间隔，再检查 registry latest 与本地版本。
# 子壳读不到父壳变量：销毁经 $RUN_DIR/shutdown 探测，运行态经 $RUN_DIR/agent.pid 读取。
# 失败仅 WARN，节奏恒受间隔约束（不重试风暴）；skip/interval=0 时启动即退。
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
    # 同 update_agent_gear：显式放行 node-pty 构建脚本（pnpm ≥10 默认拦截依赖构建）。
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
    # 只有「真正装到 registry latest 且与当前运行版本不同」才重启：
    # pnpm 默认 minimumReleaseAge（供应链隔离，pnpm 12 默认 24h）会把刚发布的 latest 排除在
    # 解析之外，`pnpm add -g` 仍以 0 退出但不改变版本；若此时无条件 TERM，会话会按检查周期
    # （默认 10 分钟）反复断连。版本未变/未到 latest 时只 WARN，下一周期重试。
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

# stderr 流式扫描：逐行回写 fd 2，仅 VERSION_MISMATCH 落 0 字节标记（不落盘完整日志）。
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

# 运行 agent-gear：stdout 直通；stderr 经 FIFO 扫描；返回其退出码。
run_agent_gear() {
  local fifo="$RUN_DIR/stderr.fifo"
  rm -f "$fifo"
  mkfifo "$fifo"
  scan_stderr < "$fifo" &
  local scan_pid=$!
  SCAN_PID=$scan_pid
  run_as_worker_exec agent-gear 2> "$fifo" &
  CHILD_PID=$!
  # 运行态标记：周期自升级据此区分「运行中（TERM 立即重启）」与「退避/更新窗口（下次启动生效）」。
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

# 退避毫秒：1/2/5/10/30s 封顶；ZAG_KEEPALIVE_BACKOFF_MS 整体缩放（仅测试）。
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

# 保活循环：42 停止；其余退避 → 每轮自更新 → 重启；稳定运行 >=60s 重置退避。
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

# PID 1 信号：置位 shutting_down，转发 SIGTERM（必要时 SIGINT）并等待；绝不重启/自更新。
shutdown() {
  local signal="${1:-SIGTERM}"
  shutting_down=1
  log "shutdown requested ($signal), forwarding to child"
  # 销毁优先：先落销毁标记并终止周期自升级循环，之后绝不再安装/TERM agent-gear。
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
  # 运行目录前移：启动更新、周期自升级、shutdown 全程共用同一 $RUN_DIR（互斥锁/agent.pid/销毁标记）。
  RUN_DIR=$(mktemp -d "${TMPDIR:-/tmp}/zag-worker.XXXXXX")
  MISMATCH_MARKER="$RUN_DIR/mismatch"

  trap 'shutdown SIGTERM' SIGTERM
  trap 'shutdown SIGINT' SIGINT

  # root 阶段先把 cgroup v2 根/当前 cgroup 权限委托给 worker（每次启动执行；失败不阻断）。
  prepare_resource_scope_cgroup

  # 先写登录 shell 接线，再重建被云存储卷遮蔽的主目录工具链（幂等），随后确保 pnpm 就绪
  # （任何工作负载脚本下发前），最后进入自更新/保活链路。
  write_nvm_profile

  bootstrap_home

  ensure_pnpm

  update_agent_gear

  if [ -z "${ZAG_SERVER_ENDPOINT:-}" ]; then
    log "ZAG_SERVER_ENDPOINT is not set; cannot connect to cloud-controller"
    exit 1
  fi

  # 周期自升级后台循环：首轮先睡间隔（启动更新已完成一次安装/更新）。
  auto_update_loop &
  AUTO_UPDATE_PID=$!

  log "connecting to cloud-controller: ${ZAG_SERVER_ENDPOINT%%\?*}"
  local rc=0
  if supervise_agent_gear; then
    rc=0
  else
    rc=$?
  fi
  # 保活收敛（含退出码 42）后不留下空转的后台循环；销毁路径已在 shutdown 中先终止过。
  if [ -n "$AUTO_UPDATE_PID" ] && kill -0 "$AUTO_UPDATE_PID" 2>/dev/null; then
    kill -TERM "$AUTO_UPDATE_PID" 2>/dev/null || true
    wait "$AUTO_UPDATE_PID" 2>/dev/null || true
  fi
  exit "$rc"
}

# 仅直接执行时运行 main；便于测试按需 source 单个纯函数。
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi


