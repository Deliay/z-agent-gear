import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { CloudWorkload } from '../models/cloud-workload.js';
import { DOCKER_REGISTRY_MIRRORS_PARAM } from './021-docker-registry-mirrors.js';
import { ASPIRE_CLI_PARAM } from './004-aspire-cli-source.js';

const log = logger.child({ component: 'migration/028-container-workloads-and-nixos' });

export const name = '028-container-workloads-and-nixos';

export const UBUNTU_CONTAINER_KEY = 'ubuntu-container';
export const NIXOS_CONTAINER_KEY = 'nixos-container';

export const DEFAULT_UBUNTU_WORKER_IMAGE =
  process.env.DEFAULT_UBUNTU_WORKER_IMAGE?.trim() ||
  'core.harbor.internal.fffdan.com/zero-tools/worker:latest';

export const DEFAULT_NIXOS_WORKER_IMAGE =
  process.env.DEFAULT_NIXOS_WORKER_IMAGE?.trim() ||
  'core.harbor.internal.fffdan.com/zero-tools/worker-nixos:latest';

/** Docker (NixOS)：复用镜像系统层预装 docker/dockerd/buildx，配置 registry-mirrors 并按需拉起 dockerd。 */
export const DOCKER_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
DOCKER_BIN="$(command -v docker || echo /usr/bin/docker)"
DOCKERD_BIN="$(command -v dockerd || echo /usr/bin/dockerd)"

if [ ! -x "$DOCKER_BIN" ] || [ ! -x "$DOCKERD_BIN" ]; then
  echo "NixOS 镜像缺少预装 docker/dockerd" >&2
  exit 1
fi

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
    REGISTRY_MIRRORS+=("$_item")
  done
fi

DAEMON_JSON=/etc/docker/daemon.json
DAEMON_CHANGED=0
if [ "\${#REGISTRY_MIRRORS[@]}" -gt 0 ]; then
  first=1; out='{"registry-mirrors":['
  for _m in "\${REGISTRY_MIRRORS[@]}"; do
    if [ "$first" -eq 1 ]; then first=0; else out+=','; fi
    out+="\\"$_m\\""
  done
  out+=']}'
  \${SUDO} mkdir -p /etc/docker
  CUR="$(\${SUDO} cat "$DAEMON_JSON" 2>/dev/null | tr -d '[:space:]' || true)"
  if [ "$CUR" != "$out" ]; then
    \${SUDO} tee "$DAEMON_JSON" >/dev/null <<< "$out"
    DAEMON_CHANGED=1
  fi
fi

dockerd_running() { "$DOCKER_BIN" info >/dev/null 2>&1; }
if [ "$DAEMON_CHANGED" -eq 1 ] && dockerd_running; then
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

"$DOCKER_BIN" version
"$DOCKER_BIN" buildx version
`;

/** Node.js (NixOS)：复用系统预装 Node.js 24 / pnpm 12.16.1，支持通过 Nix 切换版本与配置包管理器。 */
export const NODEJS_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

VERSION="\${WORKLOAD_PARAM_VERSION:-24}"
if ! [[ "$VERSION" =~ ^[0-9]{2}$ ]]; then
  echo "非法的 Node.js 主版本: $VERSION" >&2
  exit 2
fi

CURRENT_MAJOR="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\\1/' || true)"
if [ "$CURRENT_MAJOR" != "$VERSION" ]; then
  nix profile install "nixpkgs#nodejs_\${VERSION}"
fi

REGISTRY="\${NPM_REGISTRY:-https://nexus.internal.fffdan.com/repository/npm-proxy/}"
npm config set registry "$REGISTRY"

PACKAGE_MANAGERS="\${WORKLOAD_PARAM_PACKAGE_MANAGER:-[]}"
while IFS= read -r pm; do
  [ -z "$pm" ] && continue
  case "$pm" in
    npm|pnpm) command -v "$pm" >/dev/null 2>&1 || npm install -g "$pm" ;;
    yarn|bun) command -v "$pm" >/dev/null 2>&1 || pnpm add -g "$pm" ;;
    *) echo "未知包管理器: $pm" >&2; exit 2 ;;
  esac
done < <(node -e 'const v = JSON.parse(process.argv[1] || "[]"); for (const x of v) process.stdout.write(x + "\\n")' "$PACKAGE_MANAGERS")

node -v
npm -v
pnpm -v
npm config get registry
`;

/** .NET (NixOS)：通过 Nix profile 安装 .NET 10 SDK。 */
export const DOTNET_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

export DOTNET_CLI_TELEMETRY_OPTOUT=1
if command -v dotnet >/dev/null 2>&1 && dotnet --list-sdks | grep -q '^10\\.'; then
  echo ".NET 10 SDK 已安装"
  dotnet --list-sdks
  exit 0
fi

NIX_ATTR="\${DOTNET_NIX_ATTR:-nixpkgs#dotnet-sdk_10}"
nix profile install "$NIX_ATTR"

command -v dotnet >/dev/null 2>&1 || {
  echo "dotnet 未安装成功（$NIX_ATTR）" >&2
  exit 1
}
dotnet --list-sdks
`;

/** Aspire (NixOS)：下载并安装 Aspire CLI（nix-ld 兼容）。 */
export const ASPIRE_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

export DOTNET_CLI_TELEMETRY_OPTOUT=1
if command -v aspire >/dev/null 2>&1; then
  aspire --version
  exit 0
fi

ASPIRE_CLI_URL="\${ASPIRE_CLI_URL:-\${WORKLOAD_PARAM_ASPIRE_CLI_URL:-}}"
if [ -z "$ASPIRE_CLI_URL" ]; then
  echo "ASPIRE_CLI_URL 未配置" >&2
  exit 2
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
curl -fsSL "$ASPIRE_CLI_URL" -o "$TMP_DIR/aspire.tar.gz"
mkdir -p "$HOME/.local/bin"
tar -xzf "$TMP_DIR/aspire.tar.gz" -C "$HOME/.local/bin"
chmod +x "$HOME/.local/bin/aspire"
export PATH="$HOME/.local/bin:$PATH"
aspire --version
`;

/** Github (NixOS)：复用镜像预装 gh，配置平台凭据 wrapper（零 apt-get）。 */
export const GITHUB_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
REAL_GH="$(command -v gh || true)"
if [ -z "$REAL_GH" ] || [ ! -x "$REAL_GH" ]; then
  echo "NixOS 镜像缺少预装 gh" >&2
  exit 1
fi

WRAPPER_PATH="/usr/local/bin/gh"
if [ "$REAL_GH" = "$WRAPPER_PATH" ]; then
  REAL_GH="/nix/var/nix/profiles/default/bin/gh"
fi

\${SUDO} tee "$WRAPPER_PATH" >/dev/null <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec "$REAL_GH" "\\$@"
EOF
\${SUDO} chmod 0755 "$WRAPPER_PATH"
gh --version
`;

/** Playwright (NixOS)：pnpm 全局安装 Playwright + 通过 Nix 提供 Chromium 运行环境。 */
export const PLAYWRIGHT_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=
DOWNLOAD_HOST="\${WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST:-https://nexus.internal.fffdan.com/repository/playwright-proxy}"
ENV_LINE="export PLAYWRIGHT_DOWNLOAD_HOST=\\"$DOWNLOAD_HOST\\""
printf '%s\\n' "$ENV_LINE" | \${SUDO} tee /etc/profile.d/playwright.sh >/dev/null
\${SUDO} chmod 644 /etc/profile.d/playwright.sh
export PLAYWRIGHT_DOWNLOAD_HOST="$DOWNLOAD_HOST"

if ! command -v playwright >/dev/null 2>&1; then
  pnpm add -g playwright
fi
if ! command -v chromium >/dev/null 2>&1; then
  nix profile install nixpkgs#chromium || true
fi
playwright --version
`;

/** MongoDB (NixOS)：通过 Nix profile 安装 MongoDB。 */
export const MONGODB_NIXOS_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

if command -v mongod >/dev/null 2>&1; then
  mongod --version
  exit 0
fi

NIX_ATTR="\${MONGODB_NIX_ATTR:-nixpkgs#mongodb}"
NIXPKGS_ALLOW_UNFREE=1 nix profile install --impure "$NIX_ATTR"
mongod --version
`;

interface ContainerPresetDef {
  presetKey: string;
  name: string;
  displayName: string;
  containerKey: string;
  containerImage: string;
}

interface NixosStandardPresetDef {
  presetKey: string;
  name: string;
  initScript: string;
  paramSchema: Array<{
    key: string;
    label: string;
    type: 'select' | 'multi_select' | 'text' | 'boolean';
    options: string[];
    defaultValue: unknown;
  }>;
  extraDependsOnPresetKeys?: string[];
}

const CONTAINER_PRESETS: readonly ContainerPresetDef[] = [
  {
    presetKey: UBUNTU_CONTAINER_KEY,
    name: 'Ubuntu',
    displayName: 'Ubuntu',
    containerKey: UBUNTU_CONTAINER_KEY,
    containerImage: DEFAULT_UBUNTU_WORKER_IMAGE,
  },
  {
    presetKey: NIXOS_CONTAINER_KEY,
    name: 'NixOS',
    displayName: 'NixOS',
    containerKey: NIXOS_CONTAINER_KEY,
    containerImage: DEFAULT_NIXOS_WORKER_IMAGE,
  },
];

const NIXOS_STANDARD_PRESETS: readonly NixosStandardPresetDef[] = [
  {
    presetKey: 'docker-nixos',
    name: 'Docker (NixOS)',
    initScript: DOCKER_NIXOS_SCRIPT,
    paramSchema: [DOCKER_REGISTRY_MIRRORS_PARAM],
  },
  {
    presetKey: 'nodejs-nixos',
    name: 'Node.js (NixOS)',
    initScript: NODEJS_NIXOS_SCRIPT,
    paramSchema: [
      {
        key: 'version',
        label: 'Node.js 版本',
        type: 'select',
        options: ['20', '22', '24'],
        defaultValue: '24',
      },
      {
        key: 'package_manager',
        label: '包管理器',
        type: 'multi_select',
        options: ['npm', 'pnpm', 'yarn', 'bun'],
        defaultValue: ['pnpm'],
      },
    ],
  },
  {
    presetKey: 'dotnet-nixos',
    name: '.NET (NixOS)',
    initScript: DOTNET_NIXOS_SCRIPT,
    paramSchema: [],
  },
  {
    presetKey: 'aspire-nixos',
    name: 'Aspire (NixOS)',
    initScript: ASPIRE_NIXOS_SCRIPT,
    paramSchema: [ASPIRE_CLI_PARAM],
    extraDependsOnPresetKeys: ['docker-nixos', 'dotnet-nixos'],
  },
  {
    presetKey: 'github-nixos',
    name: 'Github (NixOS)',
    initScript: GITHUB_NIXOS_SCRIPT,
    paramSchema: [],
  },
  {
    presetKey: 'playwright-nixos',
    name: 'Playwright (NixOS)',
    initScript: PLAYWRIGHT_NIXOS_SCRIPT,
    paramSchema: [
      {
        key: 'playwright_download_host',
        label: 'Playwright 下载代理地址',
        type: 'text',
        options: [],
        defaultValue: 'https://nexus.internal.fffdan.com/repository/playwright-proxy',
      },
    ],
    extraDependsOnPresetKeys: ['nodejs-nixos'],
  },
  {
    presetKey: 'mongodb-nixos',
    name: 'MongoDB (NixOS)',
    initScript: MONGODB_NIXOS_SCRIPT,
    paramSchema: [],
  },
];

async function ensureContainerPreset(preset: ContainerPresetDef): Promise<string> {
  const existing =
    (await CloudWorkload.findOne({ presetKey: preset.presetKey }).lean()) ??
    (await CloudWorkload.findOne({ containerKey: preset.containerKey }).lean()) ??
    (await CloudWorkload.findOne({ name: preset.name }).lean());
  if (existing) {
    log.info({ presetKey: preset.presetKey }, 'container preset already exists, skipping');
    return String((existing as { _id: unknown })._id);
  }
  const created = await CloudWorkload.create({
    name: preset.name,
    displayName: preset.displayName,
    initScript: null,
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    presetKey: preset.presetKey,
    isPreset: true,
    workloadKind: 'container',
    containerKey: preset.containerKey,
    containerImage: preset.containerImage,
    visibility: 'public',
    visibleTenantIds: [],
  });
  log.info({ presetKey: preset.presetKey }, 'container preset created');
  return String(created._id);
}

/** 递归检测节点是否已直接或传递依赖任一 container 工作负载。 */
function hasTransitiveContainerDep(
  id: string,
  graph: Map<string, string[]>,
  containerIds: Set<string>,
  visited = new Set<string>(),
): boolean {
  if (visited.has(id)) return false;
  visited.add(id);
  for (const dep of graph.get(id) ?? []) {
    if (containerIds.has(dep) || hasTransitiveContainerDep(dep, graph, containerIds, visited)) {
      return true;
    }
  }
  return false;
}

export async function run(): Promise<void> {
  // 1) 确保内置容器镜像工作负载（ubuntu-container / nixos-container）
  const ubuntuId = await ensureContainerPreset(CONTAINER_PRESETS[0]);
  const nixosId = await ensureContainerPreset(CONTAINER_PRESETS[1]);

  // 2) 清洗存量 standard 工作负载：尚未直接或传递依赖任意 container 的项追加 ubuntu-container
  const allDocs = (await CloudWorkload.find(
    {},
    { _id: 1, name: 1, presetKey: 1, workloadKind: 1, dependsOnWorkloadIds: 1 },
  ).lean()) as Array<Record<string, unknown>>;

  const containerIds = new Set<string>(
    allDocs
      .filter((doc) => String(doc.workloadKind ?? 'standard').toLowerCase() === 'container')
      .map((doc) => String(doc._id)),
  );
  containerIds.add(ubuntuId);
  containerIds.add(nixosId);

  const graph = new Map<string, string[]>();
  for (const doc of allDocs) {
    const deps = Array.isArray(doc.dependsOnWorkloadIds)
      ? (doc.dependsOnWorkloadIds as unknown[]).map(String)
      : [];
    graph.set(String(doc._id), deps);
  }

  let cleanedCount = 0;
  for (const doc of allDocs) {
    const kind = String(doc.workloadKind ?? 'standard').toLowerCase();
    if (kind !== 'standard') continue;
    const id = String(doc._id);
    if (hasTransitiveContainerDep(id, graph, containerIds)) continue;
    const currentDeps = graph.get(id) ?? [];
    if (currentDeps.length >= 5) {
      log.warn(
        { workloadId: id, name: doc.name },
        'existing standard workload already has 5 dependencies; skipping ubuntu-container auto-attach',
      );
      continue;
    }
    const nextDeps = [...currentDeps, ubuntuId];
    await CloudWorkload.updateOne(
      { _id: doc._id },
      { $set: { dependsOnWorkloadIds: nextDeps.map((depId) => new mongoose.Types.ObjectId(depId)) } },
    );
    graph.set(id, nextDeps);
    cleanedCount += 1;
  }
  log.info({ cleanedCount, ubuntuId }, 'existing standard workloads cleaned to depend on ubuntu-container');

  // 3) 播种 7 条 NixOS 对等预制标准工作负载（全部依赖 nixos-container）
  const presetIdByKey = new Map<string, string>();
  for (const preset of NIXOS_STANDARD_PRESETS) {
    const existing =
      (await CloudWorkload.findOne({ presetKey: preset.presetKey }).lean()) ??
      (await CloudWorkload.findOne({ name: preset.name }).lean());
    if (existing) {
      presetIdByKey.set(preset.presetKey, String((existing as { _id: unknown })._id));
      log.info({ presetKey: preset.presetKey }, 'nixos preset workload already exists, skipping');
      continue;
    }

    const depIds: string[] = [];
    for (const depKey of preset.extraDependsOnPresetKeys ?? []) {
      const depId = presetIdByKey.get(depKey);
      if (depId && !depIds.includes(depId)) depIds.push(depId);
    }
    if (!depIds.includes(nixosId)) depIds.push(nixosId);

    const created = await CloudWorkload.create({
      name: preset.name,
      initScript: preset.initScript,
      postScript: null,
      paramSchema: preset.paramSchema,
      dependsOnWorkloadIds: depIds.map((depId) => new mongoose.Types.ObjectId(depId)),
      presetKey: preset.presetKey,
      isPreset: true,
      workloadKind: 'standard',
      visibility: 'public',
      visibleTenantIds: [],
    });
    presetIdByKey.set(preset.presetKey, String(created._id));
    log.info({ presetKey: preset.presetKey }, 'nixos preset workload created');
  }
}
