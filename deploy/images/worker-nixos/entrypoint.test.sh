#!/usr/bin/env bash
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENTRYPOINT="$SCRIPT_DIR/entrypoint.sh"
DOCKERFILE="$SCRIPT_DIR/Dockerfile"
FLAKE="$SCRIPT_DIR/flake.nix"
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

setup_env() {
  TEST_DIR="$(mktemp -d)"
  STUB_DIR="$TEST_DIR/stubs"
  mkdir -p "$STUB_DIR"
  export STUB_DIR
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
if [ "${1:-}" = "config" ] && [ "${2:-}" = "get" ]; then echo "https://nexus.internal.fffdan.com/repository/npm-proxy/"; exit 0; fi
if [ "${1:-}" = "info" ] && [ "${2:-}" = "agent-gear" ] && [ "${3:-}" = "--json" ]; then
  printf '{"version":"2.35.0"}\n'
  exit 0
fi
exit 0
STUB

  cat > "$STUB_DIR/npm" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/npm_invocations"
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

echo "== T-NIX-1: NixOS Dockerfile / flake.nix 静态核对 =="
assert_contains "$DOCKERFILE" "FROM nixos/nix:" "T-NIX-1 Dockerfile 使用 nixos/nix 基础镜像"
assert_contains "$DOCKERFILE" "https://nexus.internal.fffdan.com/repository/nixos/" "T-NIX-1 默认内网 NixOS 镜像源"
assert_contains "$DOCKERFILE" "https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store" "T-NIX-1 默认清华 NixOS 镜像源"
assert_contains "$DOCKERFILE" "pnpm@\${PNPM_VERSION}" "T-NIX-1 镜像层预装固定版本 pnpm"
assert_contains "$DOCKERFILE" "/usr/bin/docker" "T-NIX-1 创建 /usr/bin/docker 兼容软链"
assert_contains "$DOCKERFILE" "/usr/bin/dockerd" "T-NIX-1 创建 /usr/bin/dockerd 兼容软链"
assert_contains "$DOCKERFILE" "/run/wrappers/bin/sudo" "T-NIX-1 装配 setuid sudo"
if grep -v '^[[:space:]]*#' "$DOCKERFILE" | grep -qF -- "agent-gear"; then
  fail "T-NIX-1 镜像层不预装 agent-gear (found agent-gear in non-comment Dockerfile line)"
else
  pass "T-NIX-1 镜像层不预装 agent-gear"
fi
assert_contains "$FLAKE" "pkgs.docker" "T-NIX-1 flake.nix 包含 docker"
assert_contains "$FLAKE" "pkgs.docker-buildx" "T-NIX-1 flake.nix 包含 docker-buildx"
assert_contains "$FLAKE" "pkgs.nodejs_24" "T-NIX-1 flake.nix 包含 nodejs_24"
assert_contains "$FLAKE" "pkgs.nix-ld" "T-NIX-1 flake.nix 包含 nix-ld"

echo "== T-NIX-2: 系统已预装 node 与 pnpm 时跳过 nvm 与 npm install -g =="
setup_env
PATH="$STUB_DIR:$ORIGINAL_PATH" bash "$ENTRYPOINT" > "$TEST_DIR/stdout.log" 2> "$TEST_DIR/stderr.log"
rc=$?
assert_eq 0 "$rc" "T-NIX-2 退出码 42 收敛为 0"
assert_contains "$TEST_DIR/stdout.log" "bootstrap_home: node already available" "T-NIX-2 命中系统 node 跳过 nvm"
assert_contains "$TEST_DIR/stdout.log" "pnpm already installed: 12.16.1" "T-NIX-2 命中预装 pnpm"
if [ -f "$STUB_DIR/curl_invocations" ]; then
  fail "T-NIX-2 不应触发 curl 下载 nvm"
else
  pass "T-NIX-2 未触发 curl 下载 nvm"
fi
if [ -f "$STUB_DIR/npm_invocations" ]; then
  fail "T-NIX-2 不应触发 npm install -g pnpm"
else
  pass "T-NIX-2 未触发 npm install -g pnpm"
fi
assert_contains "$STUB_DIR/setpriv_env" "/nix/var/nix/profiles/default/bin" "T-NIX-2 WORKER_PATH 包含 Nix profile"
assert_contains "$STUB_DIR/setpriv_env" "/run/wrappers/bin" "T-NIX-2 WORKER_PATH 包含 setuid wrappers"
assert_contains "$STUB_DIR/setpriv_env" "NIX_LD=/nix/store/fake-ld" "T-NIX-2 透传 NIX_LD 环境变量"
assert_contains "$STUB_DIR/pnpm_invocations" "add -g --allow-build=node-pty agent-gear@2.35.0" "T-NIX-2 运行期安装 agent-gear"

echo "== T-NIX-3: stdout 每行严格可 JSON.parse =="
if "$REAL_NODE" -e '
  const fs = require("fs");
  const lines = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
  if (lines.length === 0) process.exit(1);
  for (const line of lines) {
    const obj = JSON.parse(line);
    if (obj.service !== "zag-worker") process.exit(1);
  }
' "$TEST_DIR/stdout.log"; then
  pass "T-NIX-3 stdout 每行均为合法 JSON 且 service=zag-worker"
else
  fail "T-NIX-3 stdout JSON 校验失败"
fi
teardown_env

echo ""
echo "Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
