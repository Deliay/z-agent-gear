import { buildGhWrapperScript, GH_WRAPPER_MARKER } from './gh-wrapper-template.js';
import { DOCKER_REGISTRY_MIRRORS_PARAM } from './021-docker-registry-mirrors.js';
import { ASPIRE_CLI_PARAM } from './004-aspire-cli-source.js';
import { PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT } from './029-nixos-runtime-refresh.js';

export interface NixosPresetParamDefinition {
  key: string;
  label: string;
  type: 'select' | 'multi_select' | 'text' | 'boolean';
  options: string[];
  defaultValue: unknown;
}

/** NixOS 原生 gh 默认绝对路径（镜像 Nix 默认 profile）。 */
export const GITHUB_NIXOS_REAL_GH = '/nix/var/nix/profiles/default/bin/gh';
/** 平台托管 wrapper 路径。 */
export const GITHUB_NIXOS_WRAPPER_PATH = '/usr/local/bin/gh';
/** 既有非平台 wrapper 让位路径（同时作为 wrapper 原生 gh 回退路径）。 */
export const GITHUB_NIXOS_WRAPPER_FALLBACK = '/usr/local/bin/gh.zag-real';

const GH_WRAPPER_SCRIPT_NIXOS = buildGhWrapperScript({
  realGh: GITHUB_NIXOS_REAL_GH,
  fallbackRealGh: GITHUB_NIXOS_WRAPPER_FALLBACK,
});

/**
 * Github (NixOS) 参数定义：与 Ubuntu `github` 经 007→008→012 收敛后的最终口径一致。
 * 不采用 007 初版 `/root/workspaces/{repo}` 与 `Clone 目标路径`。
 */
export const GITHUB_NIXOS_PARAM_SCHEMA: readonly NixosPresetParamDefinition[] = [
  {
    key: 'repoFullName',
    label: '仓库',
    type: 'text',
    options: [],
    defaultValue: '',
  },
  {
    key: 'targetPath',
    label: 'Clone 前缀地址',
    type: 'text',
    options: [],
    defaultValue: '/home/worker/workspace',
  },
];

/** Playwright (NixOS) 参数定义；默认值唯一来源为 029 的公开镜像常量。 */
export const PLAYWRIGHT_NIXOS_PARAM_SCHEMA: readonly NixosPresetParamDefinition[] = [
  {
    key: 'playwright_download_host',
    label: 'Playwright 下载代理地址',
    type: 'text',
    options: [],
    defaultValue: PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
  },
];

export const DOCKER_NIXOS_PARAM_SCHEMA: readonly NixosPresetParamDefinition[] = [
  DOCKER_REGISTRY_MIRRORS_PARAM,
];

export const ASPIRE_NIXOS_PARAM_SCHEMA: readonly NixosPresetParamDefinition[] = [ASPIRE_CLI_PARAM];

/**
 * Github (NixOS) v2：复用共享 gh wrapper 行为（marker/SKIP/agent-gear/token 单行校验/降级），
 * 安装 `/usr/local/bin/gh`，幂等早退与结尾均执行 marker + PATH 命中 + SKIP 版本硬校验。
 */
export const GITHUB_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
WRAP_PATH=${GITHUB_NIXOS_WRAPPER_PATH}
WRAP_FALLBACK=${GITHUB_NIXOS_WRAPPER_FALLBACK}
WRAP_MARKER='${GH_WRAPPER_MARKER}'
NIX_GH=${GITHUB_NIXOS_REAL_GH}

verify_gh_wrapper() {
  head -n 2 "$WRAP_PATH" 2>/dev/null | grep -qF "$WRAP_MARKER" || {
    echo "gh wrapper 缺失或 marker 不匹配：$WRAP_PATH" >&2
    exit 1
  }
  command -v gh | grep -qxF "$WRAP_PATH" || {
    echo "gh 未解析到 $WRAP_PATH（当前：$(command -v gh 2>/dev/null || echo 未找到)）。请更新/重建 NixOS 工作容器镜像以修正 PATH 顺序（/usr/local/bin 必须先于 /nix/var/nix/profiles/default/bin）。" >&2
    exit 1
  }
  ZAG_GH_WRAPPER_SKIP_TOKEN=1 gh --version >/dev/null
}

# [zag:gh-nixos-anchor-begin]
if [ -e "$WRAP_PATH" ] && head -n 2 "$WRAP_PATH" 2>/dev/null | grep -qF "$WRAP_MARKER"; then
  verify_gh_wrapper
  exit 0
fi
# [zag:gh-nixos-anchor-end]

REAL_GH=""
if [ -x "$NIX_GH" ]; then
  REAL_GH="$NIX_GH"
fi
if [ -z "$REAL_GH" ]; then
  _OLD_IFS="$IFS"
  IFS=':'
  for _dir in $PATH; do
    [ -n "$_dir" ] || continue
    _candidate="$_dir/gh"
    [ "$_candidate" = "$WRAP_PATH" ] && continue
    if [ -x "$_candidate" ]; then
      REAL_GH="$_candidate"
      break
    fi
  done
  IFS="$_OLD_IFS"
fi
if [ -z "$REAL_GH" ] || [ ! -x "$REAL_GH" ]; then
  echo "NixOS 镜像缺少预装原生 gh（优先 $NIX_GH，或 PATH 中排除 $WRAP_PATH）" >&2
  exit 1
fi

if [ -e "$WRAP_PATH" ] && ! head -n 2 "$WRAP_PATH" 2>/dev/null | grep -qF "$WRAP_MARKER"; then
  \${SUDO} mv "$WRAP_PATH" "$WRAP_FALLBACK"
fi
\${SUDO} tee "$WRAP_PATH" >/dev/null <<'WRAP'
${GH_WRAPPER_SCRIPT_NIXOS}WRAP
\${SUDO} chmod 0755 "$WRAP_PATH"

verify_gh_wrapper
`;

/**
 * Playwright (NixOS) v3：在 029 V2 的受控 profile/公开镜像源回退基线上合并 #972 能力。
 * - 保留 `PROFILE=/nix/var/nix/profiles/zag-worker`、`sudo -H --profile`、公开 npm/pnpm 镜像回退、
 *   `hash -r`，无历史内网域名；
 * - 下载地址 env > 参数 > 空（空 exit 2；脚本不内置默认 URL，默认值由 paramSchema 单源管理）；
 * - 先持久化下载地址再安装；Chromium 解析路径后再写入 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`；
 * - 硬校验：Chromium `--version`、`playwright --version`、全局模块 headless 启动 Chromium。
 */
export const PLAYWRIGHT_NIXOS_SCRIPT_V3 = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
PROFILE="/nix/var/nix/profiles/zag-worker"
REGISTRY="\${NPM_REGISTRY:-https://registry.npmmirror.com/}"
PROFILE_FILE=/etc/profile.d/playwright.sh

command -v node >/dev/null 2>&1 || {
  echo "Node.js 未就绪，Playwright 无法初始化" >&2
  exit 1
}
command -v pnpm >/dev/null 2>&1 || {
  echo "pnpm 未就绪，Playwright 无法初始化" >&2
  exit 1
}

DOWNLOAD_HOST="\${PLAYWRIGHT_DOWNLOAD_HOST:-\${WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST:-}}"
if [ -z "$DOWNLOAD_HOST" ]; then
  echo "Playwright 下载地址未配置：请设置环境变量 PLAYWRIGHT_DOWNLOAD_HOST 或在「Playwright (NixOS)」工作负载参数中填写 playwright_download_host 后重试" >&2
  exit 2
fi

export npm_config_registry="$REGISTRY"
export pnpm_config_registry="$REGISTRY"
export PLAYWRIGHT_DOWNLOAD_HOST="$DOWNLOAD_HOST"

# 先持久化下载地址（可幂等重写）
\${SUDO} tee "$PROFILE_FILE" >/dev/null <<EOF
export PLAYWRIGHT_DOWNLOAD_HOST="$DOWNLOAD_HOST"
EOF
\${SUDO} chmod 644 "$PROFILE_FILE"

if ! command -v playwright >/dev/null 2>&1; then
  pnpm add -g playwright
fi

if [ ! -x "$PROFILE/bin/chromium" ] && [ ! -x "$PROFILE/bin/chromium-browser" ]; then
  sudo -H nix profile install --profile "$PROFILE" nixpkgs#chromium
fi
hash -r

PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=""
for candidate in "$PROFILE/bin/chromium" "$PROFILE/bin/chromium-browser"; do
  if [ -x "$candidate" ]; then
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$candidate"
    break
  fi
done
if [ -z "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]; then
  _chromium_path="$(command -v chromium 2>/dev/null || :)"
  if [ -n "$_chromium_path" ] && [ -x "$_chromium_path" ]; then
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$_chromium_path"
  fi
fi
if [ -z "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ] || [ ! -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]; then
  echo "Chromium 可执行文件不可用（期望位于 $PROFILE/bin 或 PATH）" >&2
  exit 1
fi

# 解析路径后再持久化浏览器路径（最终两项导出齐全）
\${SUDO} tee "$PROFILE_FILE" >/dev/null <<EOF
export PLAYWRIGHT_DOWNLOAD_HOST="$DOWNLOAD_HOST"
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"
EOF
\${SUDO} chmod 644 "$PROFILE_FILE"
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH

[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ] || {
  echo "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH 不可执行：$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" >&2
  exit 1
}
"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version
playwright --version

GLOBAL_ROOT="$(pnpm root -g 2>/dev/null || :)"
NODE_PATH_VALUE="\${NODE_PATH:-}"
if [ -n "$GLOBAL_ROOT" ]; then
  if [ -n "$NODE_PATH_VALUE" ]; then
    NODE_PATH_VALUE="$GLOBAL_ROOT:$NODE_PATH_VALUE"
  else
    NODE_PATH_VALUE="$GLOBAL_ROOT"
  fi
fi
if [ -z "$NODE_PATH_VALUE" ]; then
  echo "无法定位全局 Playwright 模块（pnpm root -g 为空）" >&2
  exit 1
fi
timeout 45s env NODE_PATH="$NODE_PATH_VALUE" PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" node -e '
const { chromium } = require("playwright");
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    headless: true,
    timeout: 30000,
    args: ["--no-sandbox"],
  });
  await browser.close();
})().catch((err) => {
  process.stderr.write(String(err) + "\\n");
  process.exit(1);
});
' || {
  echo "Playwright headless 启动 Chromium 校验失败：$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" >&2
  exit 1
}
`;

/**
 * Docker (NixOS) v2：对齐 Ubuntu V6 的地址校验/托管配置判定/备份/清理/重启/生效硬校验。
 */
export const DOCKER_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
DOCKER_BIN="$(command -v docker || echo /usr/bin/docker)"
DOCKERD_BIN="$(command -v dockerd || echo /usr/bin/dockerd)"

if [ ! -x "$DOCKER_BIN" ] || [ ! -x "$DOCKERD_BIN" ]; then
  echo "NixOS 镜像缺少预装 docker/dockerd" >&2
  exit 1
fi

# [zag:mirrors-parse-begin]
REGISTRY_MIRRORS_RAW="\${DOCKER_REGISTRY_MIRRORS-\${WORKLOAD_PARAM_DOCKER_REGISTRY_MIRRORS-}}"
REGISTRY_MIRRORS=()
if [ -n "\${REGISTRY_MIRRORS_RAW//[[:space:]]/}" ]; then
  IFS=',' read -r -a _mirror_items <<< "$REGISTRY_MIRRORS_RAW"
  for _item in "\${_mirror_items[@]}"; do
    _item="\${_item#"\${_item%%[![:space:]]*}"}"
    _item="\${_item%"\${_item##*[![:space:]]}"}"
    while [ "\${_item%/}" != "$_item" ]; do _item="\${_item%/}"; done
    [ -z "$_item" ] && continue
    case "$_item" in
      http://*|https://*) ;;
      *) echo "镜像仓库镜像地址非法（需以 http:// 或 https:// 开头）：$_item" >&2; exit 2 ;;
    esac
    case "$_item" in
      *\\"*|*\\\\*|*[[:space:]]*) echo "镜像仓库镜像地址包含非法字符：$_item" >&2; exit 2 ;;
    esac
    REGISTRY_MIRRORS+=("$_item")
  done
fi
# [zag:mirrors-parse-end]

# [zag:mirrors-json-begin]
render_registry_mirrors_json() {
  local first=1 item out='{"registry-mirrors":['
  for item in "$@"; do
    if [ "$first" -eq 1 ]; then first=0; else out+=','; fi
    out+="\\"$item\\""
  done
  out+=']}'
  printf '%s' "$out"
}

is_managed_daemon_json() {
  local file="$1" compact
  [ -f "$file" ] || return 1
  compact="$(
    \${SUDO} cat "$file" | tr -d '[:space:]'
  )" || return 1
  printf '%s' "$compact" | grep -Eq '^\\{"registry-mirrors":\\[[^]]*\\]\\}$'
}
# [zag:mirrors-json-end]

# [zag:mirrors-apply-begin]
DAEMON_JSON=/etc/docker/daemon.json
DAEMON_CHANGED=0
DAEMON_MANAGED_REMOVED=0
if [ "\${#REGISTRY_MIRRORS[@]}" -eq 0 ]; then
  echo "未配置镜像加速，Docker Hub 将默认直连"
  if is_managed_daemon_json "$DAEMON_JSON"; then
    \${SUDO} rm -f "$DAEMON_JSON"
    DAEMON_CHANGED=1
    DAEMON_MANAGED_REMOVED=1
  elif [ -e "$DAEMON_JSON" ]; then
    echo "警告：$DAEMON_JSON 非本平台生成，保留既有配置" >&2
  fi
else
  TARGET_JSON="$(render_registry_mirrors_json "\${REGISTRY_MIRRORS[@]}")"
  if is_managed_daemon_json "$DAEMON_JSON"; then
    CURRENT_JSON="$(\${SUDO} cat "$DAEMON_JSON" | tr -d '[:space:]')"
    if [ "$CURRENT_JSON" != "$TARGET_JSON" ]; then
      \${SUDO} tee "$DAEMON_JSON" >/dev/null <<< "$TARGET_JSON"
      DAEMON_CHANGED=1
    fi
  elif [ -e "$DAEMON_JSON" ]; then
    BACKUP="$DAEMON_JSON.pre-zag-$(date +%Y%m%d%H%M%S)-$$"
    \${SUDO} cp -p "$DAEMON_JSON" "$BACKUP"
    echo "警告：$DAEMON_JSON 含非本平台配置，已备份为 $BACKUP 并写入镜像加速配置" >&2
    \${SUDO} tee "$DAEMON_JSON" >/dev/null <<< "$TARGET_JSON"
    DAEMON_CHANGED=1
  else
    \${SUDO} mkdir -p /etc/docker
    \${SUDO} tee "$DAEMON_JSON" >/dev/null <<< "$TARGET_JSON"
    DAEMON_CHANGED=1
  fi
  echo "已配置镜像加速：\${REGISTRY_MIRRORS[*]}"
fi
# [zag:mirrors-apply-end]

dockerd_running() { "$DOCKER_BIN" info >/dev/null 2>&1; }
if [ "$DAEMON_CHANGED" -eq 1 ] && dockerd_running; then
  echo "镜像加速配置已变更，重启 dockerd 生效"
  \${SUDO} pkill -TERM -x dockerd || true
  for _ in $(seq 1 10); do dockerd_running || break; sleep 1; done
  if dockerd_running; then \${SUDO} pkill -KILL -x dockerd || true; sleep 1; fi
fi
if ! dockerd_running; then
  \${SUDO} mkdir -p /var/log
  \${SUDO} sh -c "nohup $DOCKERD_BIN -G worker >/var/log/dockerd.log 2>&1 &"
  for _ in $(seq 1 30); do
    if dockerd_running; then echo "dockerd 已就绪"; break; fi
    sleep 1
  done
fi
if ! dockerd_running; then
  echo "dockerd 未在 30s 内就绪" >&2
  tail -n 50 /var/log/dockerd.log >&2 || true
  exit 1
fi

# 启动 dockerd -G worker（配置变更先重启，未运行则拉起）
# 硬校验 docker version 与 docker buildx version
"$DOCKER_BIN" version
"$DOCKER_BIN" buildx version

# [zag:mirrors-verify-begin]
if [ "\${#REGISTRY_MIRRORS[@]}" -gt 0 ]; then
  INFO_MIRRORS="$("$DOCKER_BIN" info --format '{{json .RegistryConfig.Mirrors}}')"
  for _m in "\${REGISTRY_MIRRORS[@]}"; do
    case "$INFO_MIRRORS" in
      *"$_m"*) ;;
      *) echo "镜像加速配置未生效：docker info 未包含 $_m（当前：$INFO_MIRRORS）" >&2; exit 1 ;;
    esac
  done
  echo "镜像加速已生效：\${REGISTRY_MIRRORS[*]}"
elif [ "$DAEMON_MANAGED_REMOVED" -eq 1 ] && [ -e "$DAEMON_JSON" ]; then
  echo "镜像加速配置清理失败：$DAEMON_JSON 仍存在" >&2
  exit 1
fi
# [zag:mirrors-verify-end]
`;

/**
 * Aspire (NixOS) v2：前置 .NET/Docker 校验 + 条件补建系统软链 + 单引号延时展开 PATH profile +
 * 安装后 aspire --version 硬校验。
 */
export const ASPIRE_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
export DOTNET_CLI_TELEMETRY_OPTOUT=1

command -v dotnet >/dev/null 2>&1 || {
  echo ".NET 未就绪，Aspire 无法初始化" >&2
  exit 1
}

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "Docker 未就绪，Aspire 无法初始化" >&2
  exit 1
fi

ensure_aspire_profile() {
  printf '%s\\n' 'export PATH="$HOME/.local/bin:$PATH"' | \${SUDO} tee /etc/profile.d/aspire.sh >/dev/null
  \${SUDO} chmod 644 /etc/profile.d/aspire.sh
}

ensure_aspire_symlink_if_present() {
  if [ -x "$HOME/.local/bin/aspire" ]; then
    \${SUDO} ln -sfn "$HOME/.local/bin/aspire" /usr/local/bin/aspire
  fi
}

# [zag:aspire-idempotent-begin]
if command -v aspire >/dev/null 2>&1 || [ -x "$HOME/.local/bin/aspire" ]; then
  ensure_aspire_symlink_if_present
  ensure_aspire_profile
  export PATH="$HOME/.local/bin:$PATH"
  aspire --version || {
    echo "Aspire CLI 校验失败" >&2
    exit 1
  }
  exit 0
fi
# [zag:aspire-idempotent-end]

ASPIRE_CLI_URL="\${ASPIRE_CLI_URL:-\${WORKLOAD_PARAM_ASPIRE_CLI_URL:-}}"
if [ -z "$ASPIRE_CLI_URL" ]; then
  echo "Aspire CLI 下载地址未设置：请在「Aspire (NixOS)」工作负载参数中填写 aspire_cli_url 后重试" >&2
  exit 2
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
curl -fsSL "$ASPIRE_CLI_URL" -o "$TMP_DIR/aspire-cli.tar.gz"
mkdir -p "$HOME/.local/bin"
tar -xzf "$TMP_DIR/aspire-cli.tar.gz" -C "$HOME/.local/bin"
chmod +x "$HOME/.local/bin/aspire"

ASPIRE_BIN="$HOME/.local/bin/aspire"
[ -x "$ASPIRE_BIN" ] || {
  echo "Aspire CLI 安装后未找到 $ASPIRE_BIN" >&2
  exit 1
}

ensure_aspire_symlink_if_present
ensure_aspire_profile
export PATH="$HOME/.local/bin:$PATH"

[ -L /usr/local/bin/aspire ] || [ -x /usr/local/bin/aspire ] || {
  echo "Aspire 系统入口创建失败：/usr/local/bin/aspire" >&2
  exit 1
}
command -v aspire >/dev/null 2>&1 || {
  echo "Aspire 未加入 PATH（$HOME/.local/bin 不在 PATH）" >&2
  exit 1
}
aspire --version || {
  echo "Aspire CLI 校验失败" >&2
  exit 1
}
`;
