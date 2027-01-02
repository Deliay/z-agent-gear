#!/usr/bin/env bash
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENTRYPOINT="$SCRIPT_DIR/entrypoint.sh"
DOCKERFILE="$SCRIPT_DIR/Dockerfile"
FLAKE="$SCRIPT_DIR/flake.nix"
FLAKE_LOCK="$SCRIPT_DIR/flake.lock"
VERIFY_IMAGE="$SCRIPT_DIR/verify-image.sh"
BUILD_MD="$SCRIPT_DIR/BUILD.md"
WORKFLOW="$SCRIPT_DIR/../../../.github/workflows/build-worker-nixos-image.yml"
ORIGINAL_PATH="$PATH"
REAL_NODE="$(command -v node)"
export REAL_NODE

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "ok - $*"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL - $*" >&2; }
assert_eq() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 (expected=$1 actual=$2)"; fi; }
assert_contains() { if [ -f "$1" ] && grep -qF -- "$2" "$1"; then pass "$3"; else fail "$3 (missing '$2' in $1)"; fi; }
assert_not_contains() { if [ -f "$1" ] && grep -qF -- "$2" "$1"; then fail "$3 (unexpected '$2' in $1)"; else pass "$3"; fi; }
assert_file_exists() { if [ -e "$1" ]; then pass "$2"; else fail "$2 (missing $1)"; fi; }

setup_env() {
  TEST_DIR="$(mktemp -d)"
  STUB_DIR="$TEST_DIR/stubs"
  mkdir -p "$STUB_DIR"
  export STUB_DIR
  export ZAG_WORKER_HOME="$TEST_DIR/home"
  mkdir -p "$ZAG_WORKER_HOME"
  export ZAG_WORKER_NVM_DIR="$TEST_DIR/nvm"
  export ZAG_NVM_PROFILE_FILE="$TEST_DIR/profile.d/nvm.sh"
  export ZAG_PNPM_PROFILE_FILE="$TEST_DIR/profile.d/pnpm.sh"
  export ZAG_NIX_LD_PROFILE_FILE="$TEST_DIR/profile.d/nix-ld.sh"
  export ZAG_CGROUP_ROOT="$TEST_DIR/cgroup"
  export ZAG_CGROUP_PROC_FILE="$TEST_DIR/proc_cgroup"
  export ZAG_SERVER_ENDPOINT="wss://example.invalid/worker"
  export ZAG_CONTROLLER_KEY="dummy"
  export ZAG_KEEPALIVE_BACKOFF_MS=10
  export ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS=0
  unset NPM_REGISTRY
  mkdir -p "$TEST_DIR/profile.d" "$ZAG_CGROUP_ROOT"
  touch "$ZAG_CGROUP_ROOT/cgroup.procs"
  printf '0::/\n' > "$ZAG_CGROUP_PROC_FILE"
  printf 'export NIX_LD="/nix/store/fake-ld"\nexport NIX_LD_LIBRARY_PATH="/nix/store/fake-lib"\n' > "$ZAG_NIX_LD_PROFILE_FILE"

  cat > "$STUB_DIR/setpriv" <<'STUB'
#!/usr/bin/env bash
set -u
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

  cat > "$STUB_DIR/chown" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/chown_invocations"
exit 0
STUB

  cat > "$STUB_DIR/node" <<'STUB'
#!/usr/bin/env bash
if [ "${1:-}" = "--version" ]; then echo "v24.0.0"; exit 0; fi
exec "$REAL_NODE" "$@"
STUB

  cat > "$STUB_DIR/pnpm" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/pnpm_invocations"
if [ "${1:-}" = "--version" ]; then echo "12.16.1"; exit 0; fi
if [ "${1:-}" = "config" ] && [ "${2:-}" = "get" ]; then echo "${NPM_REGISTRY:-https://registry.npmmirror.com/}"; exit 0; fi
if [ "${1:-}" = "info" ] && [ "${2:-}" = "agent-gear" ] && [ "${3:-}" = "--json" ]; then
  printf '{"version":"2.35.0"}\n'
  exit 0
fi
exit 0
STUB

  cat > "$STUB_DIR/npm" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/npm_invocations"
if [ "${1:-}" = "config" ] && [ "${2:-}" = "get" ]; then echo "${NPM_REGISTRY:-https://registry.npmmirror.com/}"; exit 0; fi
exit 0
STUB

  cat > "$STUB_DIR/curl" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/curl_invocations"
exit 0
STUB

  cat > "$STUB_DIR/agent-gear" <<'STUB'
#!/usr/bin/env bash
if [ "${1:-}" = "--version" ]; then echo "2.35.0"; exit 0; fi
echo "start" >> "$STUB_DIR/agent_starts"
exit 42
STUB

  chmod +x "$STUB_DIR"/*
}

teardown_env() {
  rm -rf "$TEST_DIR"
}

run_entrypoint() {
  PATH="$STUB_DIR:$ORIGINAL_PATH" bash "$ENTRYPOINT" > "$TEST_DIR/stdout.log" 2> "$TEST_DIR/stderr.log"
  return $?
}

DOCKER_PATH_VALUE="/home/worker/.nvm/current/bin:/home/worker/.local/share/pnpm/bin:/home/worker/.local/share/pnpm:/nix/var/nix/profiles/zag-worker/bin:/home/worker/.nix-profile/bin:/home/worker/.local/state/nix/profile/bin:/home/worker/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin"

echo "== T-NIX-1: NixOS Dockerfile / flake.nix 静态默认源与构建契约 =="
assert_contains "$DOCKERFILE" "FROM nixos/nix:" "T-NIX-1 Dockerfile 使用 nixos/nix 基础镜像"
assert_contains "$DOCKERFILE" "ARG NPM_REGISTRY=https://registry.npmmirror.com/" "T-NIX-1 默认公开 npm registry"
assert_contains "$DOCKERFILE" "ARG NIXPKGS_URL=https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz" "T-NIX-1 默认公开 NIXPKGS_URL"
assert_contains "$DOCKERFILE" "https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org" "T-NIX-1 默认 TUNA + cache.nixos.org 缓存"
assert_contains "$DOCKERFILE" "pnpm@\${PNPM_VERSION}" "T-NIX-1 镜像层预装固定版本 pnpm"
assert_contains "$DOCKERFILE" "/usr/bin/docker" "T-NIX-1 创建 /usr/bin/docker 兼容软链"
assert_contains "$DOCKERFILE" "/usr/bin/dockerd" "T-NIX-1 创建 /usr/bin/dockerd 兼容软链"
assert_contains "$DOCKERFILE" "/run/wrappers/bin/sudo" "T-NIX-1 装配 setuid sudo"
assert_contains "$DOCKERFILE" "/etc/nix/registry.json" "T-NIX-1 生成本地 Nix registry"
assert_contains "$DOCKERFILE" "/nix/var/nix/gcroots/zag/nixpkgs" "T-NIX-1 创建 nixpkgs GC Root"
assert_contains "$DOCKERFILE" "/nix/var/nix/gcroots/zag/nix-ld-libs" "T-NIX-1 创建 nix-ld-libs GC Root"
assert_contains "$DOCKERFILE" "flake-registry = /etc/nix/registry.json" "T-NIX-1 禁用远端全局 flake registry"
assert_contains "$DOCKERFILE" "/run/current-system/sw/share/nix-ld/lib" "T-NIX-1 物化 nix-ld 合并库目录"
assert_contains "$DOCKERFILE" "--no-update-lock-file" "T-NIX-1 默认构建锁定 flake.lock"
assert_contains "$DOCKERFILE" "override-input nixpkgs" "T-NIX-1 NIXPKGS_URL 覆盖路径"
assert_contains "$DOCKERFILE" "COPY flake.lock" "T-NIX-1 构建复制 flake.lock"
if grep -v '^[[:space:]]*#' "$DOCKERFILE" | grep -qF -- "agent-gear"; then
  fail "T-NIX-1 镜像层不预装 agent-gear (found agent-gear in non-comment Dockerfile line)"
else
  pass "T-NIX-1 镜像层不预装 agent-gear"
fi
assert_contains "$FLAKE" "pkgs.docker" "T-NIX-1 flake.nix 包含 docker"
assert_contains "$FLAKE" "pkgs.docker-buildx" "T-NIX-1 flake.nix 包含 docker-buildx"
assert_contains "$FLAKE" "pkgs.nodejs_24" "T-NIX-1 flake.nix 包含 nodejs_24"
assert_contains "$FLAKE" "pkgs.nix-ld" "T-NIX-1 flake.nix 包含 nix-ld"
assert_contains "$FLAKE" "pkgs.binutils" "T-NIX-1 flake.nix 包含 binutils"
assert_contains "$FLAKE" "pkgs.buildEnv" "T-NIX-1 flake.nix 使用 buildEnv 合并 nix-ld 库"
assert_contains "$FLAKE" "map pkgs.lib.getLib" "T-NIX-1 nix-ld 库使用 getLib 提取库输出"
assert_contains "$FLAKE" "postBuild" "T-NIX-1 nix-ld-libs postBuild 物化 ld.so"
assert_contains "$FLAKE" "ld.so" "T-NIX-1 nix-ld-libs 创建 ld.so"
assert_contains "$FLAKE" "nixpkgsPath" "T-NIX-1 flake 暴露 nixpkgsPath"
assert_file_exists "$FLAKE_LOCK" "T-NIX-1 已提交 flake.lock"
assert_file_exists "$VERIFY_IMAGE" "T-NIX-1 提供 verify-image.sh"
if [ -x "$VERIFY_IMAGE" ]; then pass "T-NIX-1 verify-image.sh 可执行"; else fail "T-NIX-1 verify-image.sh 不可执行"; fi
assert_contains "$VERIFY_IMAGE" "nix-collect-garbage -d" "T-NIX-1 verify-image 检查 GC Root 保留"
assert_contains "$VERIFY_IMAGE" "NIX_DONT_SET_RPATH=1" "T-NIX-1 verify-image 离线编译外部 ELF"
assert_contains "$VERIFY_IMAGE" "sudo -H" "T-NIX-1 verify-image 使用受控 sudo -H"
assert_contains "$BUILD_MD" "https://registry.npmmirror.com/" "T-NIX-1 BUILD.md 说明公开默认源"
assert_contains "$BUILD_MD" "NIXPKGS_URL" "T-NIX-1 BUILD.md 说明 NIXPKGS_URL"
assert_contains "$BUILD_MD" "verify-image.sh" "T-NIX-1 BUILD.md 说明 verify-image.sh"
assert_not_contains "$DOCKERFILE" "nexus.internal.fffdan.com" "T-NIX-1 Dockerfile 无已下架内网域名"
assert_not_contains "$DOCKERFILE" "git.internal.fffdan.com" "T-NIX-1 Dockerfile 无已下架内网 git 域名"
assert_not_contains "$ENTRYPOINT" "nexus.internal.fffdan.com" "T-NIX-1 entrypoint 无已下架内网域名"
assert_not_contains "$ENTRYPOINT" "git.internal.fffdan.com" "T-NIX-1 entrypoint 无已下架内网 git 域名"
assert_not_contains "$FLAKE" "nexus.internal.fffdan.com" "T-NIX-1 flake 无已下架内网域名"
assert_not_contains "$BUILD_MD" "nexus.internal.fffdan.com" "T-NIX-1 BUILD.md 无已下架内网域名"
assert_not_contains "$WORKFLOW" "nexus.internal.fffdan.com" "T-NIX-1 workflow 无内网断言"
assert_contains "$ENTRYPOINT" 'WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"' "T-NIX-1 entrypoint 支持 ZAG_WORKER_HOME 注入"
assert_contains "$ENTRYPOINT" "bootstrap_npm_registry()" "T-NIX-1 entrypoint 提供独立 bootstrap_npm_registry"
assert_contains "$ENTRYPOINT" "npm_config_registry=" "T-NIX-1 entrypoint 透传 npm_config_registry"
assert_contains "$ENTRYPOINT" "pnpm_config_registry=" "T-NIX-1 entrypoint 透传 pnpm_config_registry"

echo "== T-NIX-2: 空主目录 + 系统预装 node 仍写 .npmrc 并透传源环境 =="
setup_env
if run_entrypoint; then rc=0; else rc=$?; fi
assert_eq 0 "$rc" "T-NIX-2 退出码 42 收敛为 0"
assert_file_exists "$ZAG_WORKER_HOME/.npmrc" "T-NIX-2 空主目录写入 .npmrc"
assert_contains "$ZAG_WORKER_HOME/.npmrc" "registry=https://registry.npmmirror.com/" "T-NIX-2 默认公开 registry 生效"
assert_eq "registry=https://registry.npmmirror.com/" "$(cat "$ZAG_WORKER_HOME/.npmrc")" "T-NIX-2 .npmrc 仅含当前 registry 行"
assert_eq "600" "$(stat -c '%a' "$ZAG_WORKER_HOME/.npmrc")" "T-NIX-2 .npmrc 权限为 0600"
assert_contains "$TEST_DIR/stdout.log" "bootstrap_npm_registry: configured npm/pnpm registry (https://registry.npmmirror.com/)" "T-NIX-2 记录 bootstrap_npm_registry 日志"
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home: node already available" "T-NIX-2 命中系统 node 跳过 nvm"
assert_contains "$TEST_DIR/stdout.log" "pnpm already installed: 12.16.1" "T-NIX-2 命中预装 pnpm"
assert_contains "$STUB_DIR/setpriv_env" "NPM_REGISTRY=https://registry.npmmirror.com/" "T-NIX-2 透传 NPM_REGISTRY"
assert_contains "$STUB_DIR/setpriv_env" "npm_config_registry=https://registry.npmmirror.com/" "T-NIX-2 透传 npm_config_registry"
assert_contains "$STUB_DIR/setpriv_env" "pnpm_config_registry=https://registry.npmmirror.com/" "T-NIX-2 透传 pnpm_config_registry"
assert_contains "$STUB_DIR/setpriv_env" "/nix/var/nix/profiles/zag-worker/bin" "T-NIX-2 WORKER_PATH 包含托管 profile"
assert_contains "$STUB_DIR/setpriv_env" "/run/wrappers/bin" "T-NIX-2 WORKER_PATH 包含 setuid wrappers"
assert_contains "$STUB_DIR/setpriv_env" "NIX_LD=/nix/store/fake-ld" "T-NIX-2 透传 NIX_LD 环境变量"
if [ -f "$STUB_DIR/curl_invocations" ]; then
  fail "T-NIX-2 不应触发 curl 下载 nvm"
else
  pass "T-NIX-2 未触发 curl 下载 nvm"
fi
if [ -f "$STUB_DIR/npm_invocations" ]; then
  fail "T-NIX-2 不应触发 npm install -g pnpm (invocations: $(tr '\n' ' ' < "$STUB_DIR/npm_invocations"))"
else
  pass "T-NIX-2 未触发 npm install -g pnpm"
fi
assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@2.35.0" "T-NIX-2 运行期安装 agent-gear"

echo "== T-NIX-3: 旧 .npmrc 重写 / 自定义源覆盖 / 失败语义 =="
setup_env
printf 'fund=false\nregistry=https://old.invalid.example/npm/\naudit=false\n' > "$ZAG_WORKER_HOME/.npmrc"
export NPM_REGISTRY="https://custom.registry.example/npm/"
if run_entrypoint; then rc=0; else rc=$?; fi
assert_eq 0 "$rc" "T-NIX-3 自定义 NPM_REGISTRY 覆盖运行成功"
assert_contains "$ZAG_WORKER_HOME/.npmrc" "registry=https://custom.registry.example/npm/" "T-NIX-3 .npmrc 重写为覆盖源"
assert_not_contains "$ZAG_WORKER_HOME/.npmrc" "old.invalid.example" "T-NIX-3 清除旧 registry 行"
assert_contains "$ZAG_WORKER_HOME/.npmrc" "fund=false" "T-NIX-3 保留无关配置 fund"
assert_contains "$ZAG_WORKER_HOME/.npmrc" "audit=false" "T-NIX-3 保留无关配置 audit"
assert_eq "1" "$(grep -c '^registry=' "$ZAG_WORKER_HOME/.npmrc")" "T-NIX-3 仅保留一行 registry"
assert_contains "$STUB_DIR/setpriv_env" "npm_config_registry=https://custom.registry.example/npm/" "T-NIX-3 子进程继承覆盖源"
assert_contains "$STUB_DIR/setpriv_env" "pnpm_config_registry=https://custom.registry.example/npm/" "T-NIX-3 子进程继承覆盖源 pnpm"
teardown_env

setup_env
printf 'not-a-directory\n' > "$TEST_DIR/home-blocker"
rm -rf "$ZAG_WORKER_HOME"
export ZAG_WORKER_HOME="$TEST_DIR/home-blocker"
export ZAG_STORAGE_HOME=1
if run_entrypoint; then rc=0; else rc=$?; fi
assert_eq 1 "$rc" "T-NIX-3 主目录不可写且 ZAG_STORAGE_HOME=1 时非零退出"
assert_contains "$TEST_DIR/stdout.log" "npm registry configuration failed" "T-NIX-3 失败走 bootstrap_fail 语义"
teardown_env

echo "== T-NIX-4: Dockerfile ENV PATH / /etc/profile / entrypoint WORKER_PATH 三端同序 =="
setup_env
if run_entrypoint; then rc=0; else rc=$?; fi
assert_eq 0 "$rc" "T-NIX-4 入口运行成功"
SETPRIV_PATH="$(grep '^PATH=' "$STUB_DIR/setpriv_env" | head -1 | cut -d= -f2-)"
EXPECTED_RUNTIME_PATH="$TEST_DIR/nvm/current/bin:$ZAG_WORKER_HOME/.local/share/pnpm/bin:$ZAG_WORKER_HOME/.local/share/pnpm:/nix/var/nix/profiles/zag-worker/bin:$ZAG_WORKER_HOME/.nix-profile/bin:$ZAG_WORKER_HOME/.local/state/nix/profile/bin:$ZAG_WORKER_HOME/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin"
assert_eq "$EXPECTED_RUNTIME_PATH" "$SETPRIV_PATH" "T-NIX-4 入口 WORKER_PATH 严格顺序（含托管 profile 与 /usr/local/bin 先于默认 profile）"

DOCKERFILE_PATH="$(grep -o 'PATH="[^"]*"' "$DOCKERFILE" | head -1 | sed 's/^PATH="//; s/"$//')"
assert_eq "$DOCKER_PATH_VALUE" "$DOCKERFILE_PATH" "T-NIX-4 Dockerfile ENV PATH 与统一顺序一致"

ENTRYPOINT_STATIC_PATH="$(grep -o 'WORKER_PATH="[^"]*"' "$ENTRYPOINT" | head -1)"
assert_contains "$ENTRYPOINT" "/nix/var/nix/profiles/zag-worker/bin" "T-NIX-4 entrypoint WORKER_PATH 含托管 profile"
assert_contains "$ENTRYPOINT" "/usr/local/bin:/nix/var/nix/profiles/default/bin" "T-NIX-4 entrypoint /usr/local/bin 先于默认 profile"
assert_contains "$DOCKERFILE" "'export PATH=\"$DOCKER_PATH_VALUE\"'" "T-NIX-4 Dockerfile /etc/profile 与 ENV PATH 同序"
teardown_env

echo "== T-NIX-5: stdout 每行严格可 JSON.parse / 既有行为保持 =="
setup_env
if run_entrypoint; then rc=0; else rc=$?; fi
assert_eq 0 "$rc" "T-NIX-5 退出码 42 收敛为 0"
if "$REAL_NODE" -e '
  const fs = require("fs");
  const lines = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
  if (lines.length === 0) process.exit(1);
  for (const line of lines) {
    const obj = JSON.parse(line);
    if (obj.service !== "zag-worker") process.exit(1);
    if (obj.component !== "worker-entrypoint") process.exit(1);
  }
' "$TEST_DIR/stdout.log"; then
  pass "T-NIX-5 stdout 每行均为合法 JSON 且 service=zag-worker"
else
  fail "T-NIX-5 stdout JSON 校验失败"
fi
assert_contains "$TEST_DIR/stdout.log" "agent-gear exited (code=42)" "T-NIX-5 退出码 42 日志契约保持"
assert_file_exists "$TEST_DIR/profile.d/nvm.sh" "T-NIX-5 nvm profile 写入隔离目录"
assert_file_exists "$TEST_DIR/profile.d/pnpm.sh" "T-NIX-5 pnpm profile 写入隔离目录"
teardown_env

echo ""
echo "Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
