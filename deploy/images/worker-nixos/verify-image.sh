#!/usr/bin/env bash
# NixOS worker 镜像运行期验证脚本（由 docker run 管道/挂载执行，不烘焙进镜像）。
# 先执行离线确定性门禁，再执行网络依赖的 Node.js 版本往返切换；任一步失败输出具体失败项并非零退出。
set -euo pipefail

PASS=0
FAIL=0
LEGACY_HOSTS="nexus.internal.fffdan.com git.internal.fffdan.com core.harbor.internal.fffdan.com"
NIX_LD_LIB_DIR="/run/current-system/sw/share/nix-ld/lib"
PROFILE="/nix/var/nix/profiles/zag-worker"

pass() { PASS=$((PASS + 1)); echo "ok - $*"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL - $*" >&2; }
section() { echo ""; echo "== $* =="; }
check() { local desc="$1"; shift; if "$@"; then pass "$desc"; else fail "$desc"; fi; }
require() { local desc="$1"; shift; if ! "$@" >/dev/null 2>&1; then fail "$desc"; return 1; fi; pass "$desc"; }

TMP_DIR="$(mktemp -d /tmp/zag-verify-image.XXXXXX)"
chmod 755 "$TMP_DIR"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

IMAGE_PATH="${PATH}"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) SHIM_PATH="/lib64/ld-linux-x86-64.so.2" ;;
  aarch64) SHIM_PATH="/lib/ld-linux-aarch64.so.1" ;;
  *) echo "unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

section "T-IMG-BASE: 基础工具链与用户基线"
id worker | grep -q 'uid=1000' && pass "worker 用户 uid=1000" || fail "worker 用户 uid=1000"
[ "$(su - worker -c 'sudo id -u' 2>/dev/null)" = "0" ] && pass "worker 可通过 setuid sudo 获得 root" || fail "worker sudo root"
node -v | grep -q '^v24\.' && pass "初始 node -v 为 v24" || fail "初始 node -v 为 v24（实际 $(node -v 2>/dev/null || echo none)）"
pnpm -v | grep -qx '12.16.1' && pass "pnpm 版本 12.16.1" || fail "pnpm 版本 12.16.1"
for bin in nix docker dockerd git gh gcc readelf jq; do
  if command -v "$bin" >/dev/null 2>&1; then pass "预装工具 $bin 可用"; else fail "预装工具 $bin 缺失"; fi
done
docker buildx version >/dev/null 2>&1 && pass "docker buildx 可用" || fail "docker buildx 可用"
if command -v agent-gear >/dev/null 2>&1; then fail "agent-gear 不应预装进镜像"; else pass "agent-gear 未预装进镜像"; fi

section "T-IMG-STATIC: 静态配置、本地 registry、GC Root、nix-ld 与三端 PATH"
grep -Fq 'https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store' /etc/nix/nix.conf && pass "nix.conf 默认包含 TUNA 缓存" || fail "nix.conf 默认包含 TUNA 缓存"
grep -Fq 'https://cache.nixos.org' /etc/nix/nix.conf && pass "nix.conf 包含 cache.nixos.org 兜底" || fail "nix.conf 包含 cache.nixos.org 兜底"
grep -Fq 'flake-registry = /etc/nix/registry.json' /etc/nix/nix.conf && pass "nix.conf 仅使用本地 flake registry" || fail "nix.conf 仅使用本地 flake registry"
grep -Fq 'fallback = true' /etc/nix/nix.conf && pass "nix.conf 启用 fallback" || fail "nix.conf 启用 fallback"
grep -Fq 'connect-timeout = 5' /etc/nix/nix.conf && pass "nix.conf 设置 connect-timeout" || fail "nix.conf 设置 connect-timeout"
grep -Fq 'experimental-features = nix-command flakes' /etc/nix/nix.conf && pass "nix.conf 启用 flakes" || fail "nix.conf 启用 flakes"

REGISTRY_PATH="$(jq -r '.flakes[]? | select(.from.type == "indirect" and .from.id == "nixpkgs") | .to.path' /etc/nix/registry.json 2>/dev/null | head -1)"
if [ -n "$REGISTRY_PATH" ] && [ -d "$REGISTRY_PATH" ]; then
  case "$REGISTRY_PATH" in
    /nix/store/*) pass "registry.json 将 nixpkgs 指向存在的本地 store 路径 ($REGISTRY_PATH)" ;;
    *) fail "registry.json nixpkgs 路径不在 /nix/store: $REGISTRY_PATH" ;;
  esac
else
  fail "registry.json 缺少有效的本地 nixpkgs 映射"
fi
jq -e '.version == 2' /etc/nix/registry.json >/dev/null 2>&1 && pass "registry.json version=2" || fail "registry.json version=2"

if [ -L /nix/var/nix/gcroots/zag/nixpkgs ] && [ -e /nix/var/nix/gcroots/zag/nixpkgs ]; then
  ROOT_NIXPKGS="$(readlink -f /nix/var/nix/gcroots/zag/nixpkgs)"
  [ -n "$REGISTRY_PATH" ] && [ "$ROOT_NIXPKGS" = "$(readlink -f "$REGISTRY_PATH")" ] && pass "GC Root nixpkgs 与 registry 本地来源一致" || fail "GC Root nixpkgs 与 registry 本地来源一致"
else
  fail "GC Root /nix/var/nix/gcroots/zag/nixpkgs 缺失"
fi
if [ -L /nix/var/nix/gcroots/zag/nix-ld-libs ] && [ -e /nix/var/nix/gcroots/zag/nix-ld-libs ]; then
  pass "GC Root nix-ld-libs 存在且目标有效"
else
  fail "GC Root /nix/var/nix/gcroots/zag/nix-ld-libs 缺失"
fi

[ -e "$NIX_LD_LIB_DIR/ld.so" ] && pass "nix-ld 合并目录包含 ld.so" || fail "nix-ld 合并目录包含 ld.so"
for pattern in 'libssl.so*' 'libcrypto.so*' 'libcurl.so*' 'libz.so*' 'libstdc++.so*'; do
  found=0
  for lib in "$NIX_LD_LIB_DIR"/$pattern; do
    if [ -e "$lib" ] && [ -r "$lib" ]; then found=1; break; fi
  done
  if [ "$found" -eq 1 ]; then pass "nix-ld 合并目录包含可读库 $pattern"; else fail "nix-ld 合并目录缺少可读库 $pattern"; fi
done
[ -e "$SHIM_PATH" ] && pass "nix-ld 架构 shim 存在 ($SHIM_PATH)" || fail "nix-ld 架构 shim 存在 ($SHIM_PATH)"
[ -r /etc/profile.d/nix-ld.sh ] && pass "/etc/profile.d/nix-ld.sh 存在" || fail "/etc/profile.d/nix-ld.sh 存在"
[ -f /etc/npmrc ] && grep -Fq 'registry=https://registry.npmmirror.com/' /etc/npmrc && pass "/etc/npmrc 默认公开源" || fail "/etc/npmrc 默认公开源"
if command -v agent-gear >/dev/null 2>&1; then fail "镜像层不预装 agent-gear"; else pass "镜像层不预装 agent-gear"; fi

LEGACY_HITS=0
for f in /etc/npmrc /etc/nix/nix.conf /etc/nix/registry.json /usr/local/bin/entrypoint.sh; do
  for host in $LEGACY_HOSTS; do
    if grep -Fq "$host" "$f" 2>/dev/null; then fail "$f 不应包含已下架内网域名 $host"; LEGACY_HITS=$((LEGACY_HITS + 1)); fi
  done
done
[ "$LEGACY_HITS" -eq 0 ] && pass "运行期配置与入口脚本无已下架内网域名"

ENTRYPOINT_SCRIPT="/usr/local/bin/entrypoint.sh"
grep -Fq 'bootstrap_npm_registry' "$ENTRYPOINT_SCRIPT" && pass "entrypoint.sh 包含独立 bootstrap_npm_registry" || fail "entrypoint.sh 包含独立 bootstrap_npm_registry"
grep -Fq 'ZAG_WORKER_HOME' "$ENTRYPOINT_SCRIPT" && pass "entrypoint.sh 支持 ZAG_WORKER_HOME 注入" || fail "entrypoint.sh 支持 ZAG_WORKER_HOME 注入"
grep -Fq 'npm_config_registry=' "$ENTRYPOINT_SCRIPT" && grep -Fq 'pnpm_config_registry=' "$ENTRYPOINT_SCRIPT" && pass "entrypoint.sh 透传 npm/pnpm registry 环境变量" || fail "entrypoint.sh 透传 npm/pnpm registry 环境变量"

PROFILE_PATH="$(grep -o 'export PATH="[^"]*"' /etc/profile | head -1 | sed 's/^export PATH="//; s/"$//')"
ENTRYPOINT_PATH="$(bash -c '. /usr/local/bin/entrypoint.sh; printf "%s" "$WORKER_PATH"')"
[ "$IMAGE_PATH" = "$PROFILE_PATH" ] && pass "/etc/profile PATH 与镜像 ENV PATH 一致" || fail "/etc/profile PATH 与镜像 ENV PATH 一致"
[ "$IMAGE_PATH" = "$ENTRYPOINT_PATH" ] && pass "entrypoint WORKER_PATH 与镜像 ENV PATH 一致" || fail "entrypoint WORKER_PATH 与镜像 ENV PATH 一致"
[ "$PROFILE_PATH" = "$ENTRYPOINT_PATH" ] && pass "/etc/profile PATH 与 entrypoint WORKER_PATH 一致" || fail "/etc/profile PATH 与 entrypoint WORKER_PATH 一致"

section "T-IMG-EMPTYHOME: 空 /home/worker 启动初始化与源覆盖"
rm -f /home/worker/.npmrc
[ ! -e /home/worker/.npmrc ] && pass "模拟空主目录（移除 .npmrc）" || fail "模拟空主目录（移除 .npmrc）"
bash -c 'set -euo pipefail; . /usr/local/bin/entrypoint.sh; bootstrap_npm_registry' >/dev/null
[ -f /home/worker/.npmrc ] && grep -Fxq 'registry=https://registry.npmmirror.com/' /home/worker/.npmrc && pass "空主目录入口写入默认公开源 ~/.npmrc" || fail "空主目录入口写入默认公开源 ~/.npmrc"
WORKER_ENV="$(bash -c '. /usr/local/bin/entrypoint.sh; run_as_worker env')"
printf '%s\n' "$WORKER_ENV" | grep -Fxq 'NPM_REGISTRY=https://registry.npmmirror.com/' && pass "worker 子进程环境导出默认 NPM_REGISTRY" || fail "worker 子进程环境导出默认 NPM_REGISTRY"
printf '%s\n' "$WORKER_ENV" | grep -Fxq 'npm_config_registry=https://registry.npmmirror.com/' && pass "worker 子进程环境导出默认 npm_config_registry" || fail "worker 子进程环境导出默认 npm_config_registry"
printf '%s\n' "$WORKER_ENV" | grep -Fxq 'pnpm_config_registry=https://registry.npmmirror.com/' && pass "worker 子进程环境导出默认 pnpm_config_registry" || fail "worker 子进程环境导出默认 pnpm_config_registry"

printf 'fund=false\nregistry=https://stale.invalid.example/npm/\n' > /home/worker/.npmrc
chown 1000:1000 /home/worker/.npmrc
bash -c 'set -euo pipefail; . /usr/local/bin/entrypoint.sh; bootstrap_npm_registry' >/dev/null
grep -Fxq 'registry=https://registry.npmmirror.com/' /home/worker/.npmrc && grep -Fxq 'fund=false' /home/worker/.npmrc && ! grep -Fq 'stale.invalid.example' /home/worker/.npmrc && pass "旧 .npmrc 被幂等重写且保留无关配置" || fail "旧 .npmrc 被幂等重写且保留无关配置"

CUSTOM_REGISTRY="https://custom.registry.example/npm/"
NPM_REGISTRY="$CUSTOM_REGISTRY" bash -c 'set -euo pipefail; . /usr/local/bin/entrypoint.sh; bootstrap_npm_registry' >/dev/null
grep -Fxq "registry=$CUSTOM_REGISTRY" /home/worker/.npmrc && pass "NPM_REGISTRY 覆盖写入 ~/.npmrc" || fail "NPM_REGISTRY 覆盖写入 ~/.npmrc"
CUSTOM_ENV="$(NPM_REGISTRY="$CUSTOM_REGISTRY" bash -c '. /usr/local/bin/entrypoint.sh; run_as_worker env')"
printf '%s\n' "$CUSTOM_ENV" | grep -Fxq "npm_config_registry=$CUSTOM_REGISTRY" && printf '%s\n' "$CUSTOM_ENV" | grep -Fxq "pnpm_config_registry=$CUSTOM_REGISTRY" && pass "自定义 NPM_REGISTRY 透传到 worker 子进程" || fail "自定义 NPM_REGISTRY 透传到 worker 子进程"
bash -c 'set -euo pipefail; . /usr/local/bin/entrypoint.sh; bootstrap_npm_registry' >/dev/null
grep -Fxq 'registry=https://registry.npmmirror.com/' /home/worker/.npmrc && pass "恢复默认公开源 ~/.npmrc" || fail "恢复默认公开源 ~/.npmrc"

section "T-IMG-NIX: 受控 sudo -H 离线求值命中本地 registry"
NIX_EVAL_OUT="$(su - worker -c 'sudo -H nix eval --offline --raw nixpkgs#lib.version' 2>"$TMP_DIR/nix-eval.err")" || {
  cat "$TMP_DIR/nix-eval.err" >&2
  fail "worker 经 sudo -H nix eval --offline 求值失败"
}
if [ -n "${NIX_EVAL_OUT:-}" ]; then
  pass "受控 nix eval --offline 返回版本 $NIX_EVAL_OUT"
  case "$NIX_EVAL_OUT" in
    25.05*) pass "离线求值命中本地 nixos-25.05 来源" ;;
    *) fail "离线求值版本非 25.05: $NIX_EVAL_OUT" ;;
  esac
else
  fail "受控 nix eval --offline 输出为空"
fi
if su - worker -c 'sudo -H nix eval --offline --raw nixpkgs#lib.version' >/dev/null 2>"$TMP_DIR/nix-eval2.err"; then
  pass "受控 nix eval 可重复执行"
else
  cat "$TMP_DIR/nix-eval2.err" >&2
  fail "受控 nix eval 重复执行失败"
fi
if find /home/worker -mindepth 1 -uid 0 -print -quit 2>/dev/null | grep -q .; then
  fail "/home/worker 下不应出现 root 属主文件（sudo -H 未泄漏 HOME）"
else
  pass "/home/worker 下无 root 属主文件"
fi

section "T-IMG-GC: nix-collect-garbage -d 后来源与 nix-ld 合并库仍受保护"
GC_NIXPKGS_BEFORE="$(readlink -f /nix/var/nix/gcroots/zag/nixpkgs 2>/dev/null || true)"
GC_LIBS_BEFORE="$(readlink -f /nix/var/nix/gcroots/zag/nix-ld-libs 2>/dev/null || true)"
if nix-collect-garbage -d >"$TMP_DIR/gc.log" 2>&1; then
  pass "nix-collect-garbage -d 执行成功"
else
  cat "$TMP_DIR/gc.log" >&2
  fail "nix-collect-garbage -d 执行失败"
fi
[ -n "$GC_NIXPKGS_BEFORE" ] && [ -d "$GC_NIXPKGS_BEFORE" ] && pass "GC 后 nixpkgs 本地来源仍存在" || fail "GC 后 nixpkgs 本地来源丢失"
[ -n "$GC_LIBS_BEFORE" ] && [ -d "$GC_LIBS_BEFORE" ] && pass "GC 后 nix-ld-libs store 路径仍存在" || fail "GC 后 nix-ld-libs store 路径丢失"
[ -r "$NIX_LD_LIB_DIR/ld.so" ] && pass "GC 后 nix-ld 合并目录 ld.so 仍可读" || fail "GC 后 nix-ld 合并目录 ld.so 丢失"
for pattern in 'libssl.so*' 'libcrypto.so*' 'libcurl.so*' 'libz.so*' 'libstdc++.so*'; do
  found=0
  for lib in "$NIX_LD_LIB_DIR"/$pattern; do
    if [ -e "$lib" ] && [ -r "$lib" ]; then found=1; break; fi
  done
  if [ "$found" -eq 1 ]; then pass "GC 后关键库 $pattern 仍可读"; else fail "GC 后关键库 $pattern 丢失"; fi
done
if su - worker -c 'sudo -H nix eval --offline --raw nixpkgs#lib.version' >/dev/null 2>&1; then
  pass "GC 后受控离线求值仍成功"
else
  fail "GC 后受控离线求值失败"
fi

section "T-IMG-SWITCH: Node.js 24 → 20 → 22 → 24 受控往返切换"
cat > "$TMP_DIR/verify-node-switch.sh" <<'SWITCH_SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
PROFILE="/nix/var/nix/profiles/zag-worker"
SYSTEM_NODE="/nix/var/nix/profiles/default/bin/node"
IMAGE_PATH="${1:?image PATH required}"
fail() { echo "FAIL - $*" >&2; exit 1; }
retry() {
  local desc="$1"; shift
  local attempt=1
  while true; do
    if timeout 1200 "$@"; then return 0; fi
    if [ "$attempt" -ge 2 ]; then echo "FAIL - $desc" >&2; return 1; fi
    attempt=$((attempt + 1))
    echo "retry: $desc"
    sleep 5
  done
}
list_entries() {
  sudo -H nix profile list --profile "$PROFILE" --json 2>/dev/null || echo '{"elements":{}}'
}
node_entries() {
  printf '%s' "$1" | jq -r '
    (.elements // {}) | to_entries[]
    | select(
        (.key | test("^nodejs(_[0-9]+)?$"))
        or ((.value.attrPath // "") | test("(^|[.])nodejs(_[0-9]+)?$"))
        or ((.value.originalUrl // "") | test("(^|[/#])nodejs(_[0-9]+)?$"))
      )
    | .key
  '
}
remove_node_entries() {
  local json entries entry
  json="$(list_entries)"
  entries="$(node_entries "$json")"
  if [ -n "$entries" ]; then
    while IFS= read -r entry; do
      [ -z "$entry" ] && continue
      retry "remove node entry $entry" sudo -H nix profile remove --profile "$PROFILE" "$entry"
    done <<< "$entries"
  fi
}
switch_node() {
  local version="$1"
  echo "== switch Node.js to $version =="
  remove_node_entries
  local system_major=""
  if [ -x "$SYSTEM_NODE" ]; then
    system_major="$("$SYSTEM_NODE" -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || true)"
  fi
  if [ "$system_major" != "$version" ]; then
    retry "install nixpkgs#nodejs_$version" sudo -H nix profile install --profile "$PROFILE" "nixpkgs#nodejs_$version"
  fi
  hash -r
  command -v node >/dev/null 2>&1 || fail "node 不可解析（目标 $version）"
  local actual
  actual="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
  [ "$actual" = "$version" ] || fail "node 主版本期望 $version 实际 $actual"
  echo "node -v => $(node -v) ($(command -v node))"
}
main() {
  local initial_major
  initial_major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
  [ "$initial_major" = "24" ] || fail "初始 node 主版本应为 24，实际 $initial_major"

  # 在托管 profile 中放入无关包（jq），验证 Node 切换清理不会误删其他条目
  if ! list_entries | jq -e '(.elements // {}) | to_entries[] | select((.value.attrPath // "") | test("(^|[.])jq$"))' >/dev/null 2>&1; then
    retry "install unrelated jq into managed profile" sudo -H nix profile install --profile "$PROFILE" nixpkgs#jq
  fi
  local jq_key
  jq_key="$(list_entries | jq -r '(.elements // {}) | to_entries[] | select((.value.attrPath // "") | test("(^|[.])jq$")) | .key' | head -1)"
  [ -n "$jq_key" ] || fail "无法在托管 profile 中定位无关包条目"

  switch_node 20
  [ "$(command -v node)" = "$PROFILE/bin/node" ] || fail "Node 20 应命中托管 profile: $(command -v node)"
  [ "$(env -i PATH="$IMAGE_PATH" HOME=/home/worker bash -c 'command -v node')" = "$PROFILE/bin/node" ] || fail "Node 20 非登录终端应命中托管 profile"
  [ "$(env -i PATH="$IMAGE_PATH" HOME=/home/worker bash -c 'command -v pnpm')" = "/usr/local/bin/pnpm" ] || fail "非登录终端 /usr/local/bin 应优先于默认 profile"

  switch_node 22
  [ "$(command -v node)" = "$PROFILE/bin/node" ] || fail "Node 22 应命中托管 profile: $(command -v node)"
  [ "$(env -i PATH="$IMAGE_PATH" HOME=/home/worker bash -c 'command -v node')" = "$PROFILE/bin/node" ] || fail "Node 22 非登录终端应命中托管 profile"
  list_entries | jq -e --arg k "$jq_key" '(.elements // {}) | has($k)' >/dev/null || fail "切换 Node 22 后无关包 $jq_key 被误删"

  switch_node 24
  [ "$(command -v node)" = "/nix/var/nix/profiles/default/bin/node" ] || fail "Node 24 应回落系统默认版本: $(command -v node)"
  local final_json
  final_json="$(list_entries)"
  [ -z "$(node_entries "$final_json")" ] || fail "回落系统 Node 24 后托管 profile 仍残留 nodejs 条目"
  echo "$final_json" | jq -e --arg k "$jq_key" '(.elements // {}) | has($k)' >/dev/null || fail "回落系统 Node 24 后无关包 $jq_key 被误删"
  echo "Node.js 24 → 20 → 22 → 24 switch verification passed"
}
main "$@"
SWITCH_SCRIPT
chmod +x "$TMP_DIR/verify-node-switch.sh"
if timeout 3600 su - worker -c "bash '$TMP_DIR/verify-node-switch.sh' '$IMAGE_PATH'"; then
  pass "T-IMG-SWITCH Node.js 24→20→22→24 往返切换与无关 profile 包保留通过"
else
  fail "T-IMG-SWITCH Node.js 往返切换失败"
fi

section "T-IMG-I18N: 非登录终端清空 NIX_LD* 运行外部预编译 ELF 与 PATH 优先级"
cat > "$TMP_DIR/nixld-test.c" <<'C_SRC'
#include <stdio.h>
extern const char *zlibVersion(void);
int main(void) {
  printf("zlib=%s\n", zlibVersion());
  return 0;
}
C_SRC
TEST_ELF="$TMP_DIR/zag-nixld-test"
if NIX_DONT_SET_RPATH=1 gcc "$TMP_DIR/nixld-test.c" -o "$TEST_ELF" \
    -Wl,--dynamic-linker="$SHIM_PATH" -L "$NIX_LD_LIB_DIR" -lz; then
  pass "使用预装 gcc 离线编译外部测试 ELF"
else
  fail "使用预装 gcc 离线编译外部测试 ELF"
fi
if readelf -l "$TEST_ELF" 2>/dev/null | grep -Fq "Requesting program interpreter: $SHIM_PATH"; then
  pass "readelf 确认 ELF 解释器为 $SHIM_PATH"
else
  readelf -l "$TEST_ELF" >&2 || true
  fail "readelf 确认 ELF 解释器为 $SHIM_PATH"
fi
if ELF_OUT="$(env -i PATH="$IMAGE_PATH" HOME=/home/worker "$TEST_ELF" 2>"$TMP_DIR/elf.err")"; then
  pass "非登录终端清空 NIX_LD* 成功运行外部 ELF ($ELF_OUT)"
else
  cat "$TMP_DIR/elf.err" >&2
  fail "非登录终端清空 NIX_LD* 运行外部 ELF 失败"
fi
if env -i PATH="$IMAGE_PATH" HOME=/home/worker bash -c '[ -z "${NIX_LD:-}" ] && [ -z "${NIX_LD_LIBRARY_PATH:-}" ]'; then
  pass "非登录终端环境已清空 NIX_LD*"
else
  fail "非登录终端环境未清空 NIX_LD*"
fi

IFS=':' read -r -a PATH_PARTS <<< "$IMAGE_PATH"
idx_managed=-1; idx_local=-1; idx_default=-1; idx=0
for part in "${PATH_PARTS[@]}"; do
  [ "$part" = "/nix/var/nix/profiles/zag-worker/bin" ] && idx_managed=$idx
  [ "$part" = "/usr/local/bin" ] && idx_local=$idx
  [ "$part" = "/nix/var/nix/profiles/default/bin" ] && idx_default=$idx
  idx=$((idx + 1))
done
if [ "$idx_managed" -ge 0 ] && [ "$idx_local" -ge 0 ] && [ "$idx_default" -ge 0 ] \
   && [ "$idx_managed" -lt "$idx_default" ] && [ "$idx_local" -lt "$idx_default" ]; then
  pass "PATH 中托管 profile 与 /usr/local/bin 均先于默认 profile"
else
  fail "PATH 中托管 profile 与 /usr/local/bin 均先于默认 profile"
fi
[ "$(env -i PATH="$IMAGE_PATH" HOME=/home/worker bash -c 'command -v pnpm')" = "/usr/local/bin/pnpm" ] \
  && pass "非登录终端 pnpm 命中 /usr/local/bin/pnpm" \
  || fail "非登录终端 pnpm 未命中 /usr/local/bin/pnpm"
[ "$(env -i PATH="$IMAGE_PATH" HOME=/home/worker bash -c 'command -v node')" = "/nix/var/nix/profiles/default/bin/node" ] \
  && pass "非登录终端 node 回落系统默认版本" \
  || fail "非登录终端 node 未回落系统默认版本"
if find /home/worker -mindepth 1 -uid 0 -print -quit 2>/dev/null | grep -q .; then
  fail "验证结束后 /home/worker 下出现 root 属主文件"
else
  pass "验证结束后 /home/worker 下无 root 属主文件"
fi

echo ""
echo "Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
