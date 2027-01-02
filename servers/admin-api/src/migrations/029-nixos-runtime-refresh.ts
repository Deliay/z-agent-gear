import { logger } from '../observability/logger.js';
import { CloudWorkload } from '../models/cloud-workload.js';
import {
  DOTNET_NIXOS_SCRIPT as DOTNET_NIXOS_SCRIPT_V1,
  MONGODB_NIXOS_SCRIPT as MONGODB_NIXOS_SCRIPT_V1,
  NODEJS_NIXOS_SCRIPT as NODEJS_NIXOS_SCRIPT_V1,
  PLAYWRIGHT_NIXOS_SCRIPT as PLAYWRIGHT_NIXOS_SCRIPT_V1,
} from './028-container-workloads-and-nixos.js';

const log = logger.child({ component: 'migration/029-nixos-runtime-refresh' });

/**
 * 029-nixos-runtime-refresh：刷新 4 条 NixOS 预置标准工作负载脚本与 Playwright 默认下载源。
 *
 * 刷新口径（提案 §3.5 / 实现计划 D3）：
 * - 仅处理 `workloadKind='standard'` 且 `isPreset=true` 的 4 条 NixOS 预置（优先按 presetKey 定位，
 *   缺失时按精确 name 回退；回退命中非标准/非预置项时跳过，禁止误改同名自定义/容器/Harness）；
 * - `initScript` 按完整字节相等精确匹配已知历史版本才替换为目标脚本；已是目标版本跳过；
 *   其他内容视为管理员定制，打结构化 `warn`（reason=customized-skip）且不覆盖；
 * - `playwright-nixos` 的 `paramSchema` 中 `playwright_download_host.defaultValue` 仅当命中历史内置
 *   默认值集合时更新为公开国内镜像；管理员自定义值保持并告警；
 * - 查不到记录仅 info 跳过（reason=missing-skip），不重建已删除预置项；
 * - 每条更新使用含当前历史值的条件更新（filters + arrayFilters），避免覆盖并发管理员编辑；
 * - 历史迁移 028 保持不可变：旧脚本常量只读复用，全新部署 028 → 029 与存量升级结果一致；
 * - 重复执行幂等，不产生重复文档/账本（账本由 runner 按迁移名写入）。
 */
export const name = '029-nixos-runtime-refresh';

export const PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT =
  'https://registry.npmmirror.com/-/binary/playwright';

/**
 * 历史内置默认值集合：覆盖 028 源码内网默认值（带/不带尾斜杠形态）与基线曾出现的
 * 公开镜像旧值；管理员改成其他地址时不覆盖。
 */
export const PLAYWRIGHT_DOWNLOAD_HOST_HISTORICAL_VALUES: readonly string[] = [
  'https://nexus.internal.fffdan.com/repository/playwright-proxy',
  'https://nexus.internal.fffdan.com/repository/playwright-proxy/',
  'https://npmmirror.com/mirrors/playwright',
  'https://npmmirror.com/mirrors/playwright/',
];

/** Node.js (NixOS) v2：受控 sudo -H + 托管 profile + 版本切换清理/回落/硬校验 + 公开镜像源。 */
export const NODEJS_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

VERSION="\${WORKLOAD_PARAM_VERSION:-24}"
if ! [[ "$VERSION" =~ ^[0-9]{2}$ ]]; then
  echo "非法的 Node.js 主版本: $VERSION" >&2
  exit 2
fi

PROFILE="/nix/var/nix/profiles/zag-worker"
SYSTEM_NODE="/nix/var/nix/profiles/default/bin/node"
REGISTRY="\${NPM_REGISTRY:-https://registry.npmmirror.com/}"

CURRENT_MAJOR="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\\1/' || true)"
if [ "$CURRENT_MAJOR" != "$VERSION" ]; then
  # 1) 精确清理托管 profile 中已有 Node.js 条目（jq 按条目名/attrPath/originalUrl 匹配 nodejs_<major>；
  #    不误删 dotnet / mongodb / chromium 等其他软件包）
  PROFILE_JSON="$(sudo -H nix profile list --profile "$PROFILE" --json 2>/dev/null || echo '{"elements":{}}')"
  NODE_ENTRIES="$(printf '%s' "$PROFILE_JSON" | jq -r '
    (.elements // {}) | to_entries[]
    | select(
        (.key | test("^nodejs(_[0-9]+)?$"))
        or ((.value.attrPath // "") | test("(^|[.])nodejs(_[0-9]+)?$"))
        or ((.value.originalUrl // "") | test("(^|[/#])nodejs(_[0-9]+)?$"))
      )
    | .key
  ' 2>/dev/null || true)"
  if [ -n "$NODE_ENTRIES" ]; then
    while IFS= read -r entry; do
      [ -z "$entry" ] && continue
      sudo -H nix profile remove --profile "$PROFILE" "$entry"
    done <<< "$NODE_ENTRIES"
  fi

  # 2) 目标主版本与系统默认预装版本一致时回落系统版本；否则安装目标版本到托管 profile
  SYSTEM_MAJOR=""
  if [ -x "$SYSTEM_NODE" ]; then
    SYSTEM_MAJOR="$("$SYSTEM_NODE" -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\\1/' || true)"
  fi
  if [ "$SYSTEM_MAJOR" != "$VERSION" ]; then
    sudo -H nix profile install --profile "$PROFILE" "nixpkgs#nodejs_\${VERSION}"
  fi

  hash -r
  command -v node >/dev/null 2>&1 || {
    echo "node 未安装成功（目标版本 $VERSION）" >&2
    exit 1
  }
  ACTUAL_MAJOR="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\\1/' || true)"
  if [ "$ACTUAL_MAJOR" != "$VERSION" ]; then
    echo "Node.js 版本校验失败：期望 $VERSION，实际 \${ACTUAL_MAJOR:-unknown}" >&2
    exit 1
  fi
fi

npm config set registry "$REGISTRY"
export npm_config_registry="$REGISTRY"
export pnpm_config_registry="$REGISTRY"

PACKAGE_MANAGERS="\${WORKLOAD_PARAM_PACKAGE_MANAGER:-[]}"
while IFS= read -r pm; do
  [ -z "$pm" ] && continue
  case "$pm" in
    npm|pnpm) command -v "$pm" >/dev/null 2>&1 || npm install -g "$pm" ;;
    yarn|bun) command -v "$pm" >/dev/null 2>&1 || pnpm add -g "$pm" ;;
    *) echo "未知包管理器: $pm" >&2; exit 2 ;;
  esac
done < <(node -e 'const v = JSON.parse(process.argv[1] || "[]"); for (const x of v) process.stdout.write(x + "\\n")' "$PACKAGE_MANAGERS")

if command -v pnpm >/dev/null 2>&1; then
  pnpm config set registry "$REGISTRY"
fi

node -v
npm -v
pnpm -v
npm config get registry
`;

/** .NET (NixOS) v2：受控 sudo -H 写入托管 profile + hash -r + dotnet 10. 硬校验。 */
export const DOTNET_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

export DOTNET_CLI_TELEMETRY_OPTOUT=1
PROFILE="/nix/var/nix/profiles/zag-worker"

if command -v dotnet >/dev/null 2>&1 && dotnet --list-sdks | grep -q '^10\\.'; then
  echo ".NET 10 SDK 已安装"
  dotnet --list-sdks
  exit 0
fi

NIX_ATTR="\${DOTNET_NIX_ATTR:-nixpkgs#dotnet-sdk_10}"
sudo -H nix profile install --profile "$PROFILE" "$NIX_ATTR"

hash -r
command -v dotnet >/dev/null 2>&1 || {
  echo "dotnet 未安装成功（$NIX_ATTR）" >&2
  exit 1
}
if ! dotnet --list-sdks | grep -q '^10\\.'; then
  echo ".NET 10 SDK 校验失败（$NIX_ATTR）" >&2
  exit 1
fi
dotnet --list-sdks
`;

/** MongoDB (NixOS) v2：受控 sudo -H env NIXPKGS_ALLOW_UNFREE=1 + --impure 写入托管 profile + 硬校验。 */
export const MONGODB_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

PROFILE="/nix/var/nix/profiles/zag-worker"

if command -v mongod >/dev/null 2>&1; then
  mongod --version
  exit 0
fi

NIX_ATTR="\${MONGODB_NIX_ATTR:-nixpkgs#mongodb}"
sudo -H env NIXPKGS_ALLOW_UNFREE=1 nix --extra-experimental-features 'nix-command flakes' profile install --profile "$PROFILE" --impure "$NIX_ATTR"

hash -r
command -v mongod >/dev/null 2>&1 || {
  echo "mongod 未安装成功（$NIX_ATTR）" >&2
  exit 1
}
mongod --version
`;

/** Playwright (NixOS) v2：公开镜像默认下载源 + 受控 Chromium 安装 + 双导出幂等写入 + 硬校验。 */
export const PLAYWRIGHT_NIXOS_SCRIPT_V2 = `#!/usr/bin/env bash
set -euo pipefail

PROFILE="/nix/var/nix/profiles/zag-worker"
REGISTRY="\${NPM_REGISTRY:-https://registry.npmmirror.com/}"
DOWNLOAD_HOST="\${WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST:-\${PLAYWRIGHT_DOWNLOAD_HOST:-https://registry.npmmirror.com/-/binary/playwright}}"

export npm_config_registry="$REGISTRY"
export pnpm_config_registry="$REGISTRY"
export PLAYWRIGHT_DOWNLOAD_HOST="$DOWNLOAD_HOST"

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
if [ -z "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ] || [ ! -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]; then
  echo "Chromium 可执行文件不可用（期望位于 $PROFILE/bin）" >&2
  exit 1
fi

sudo tee /etc/profile.d/playwright.sh >/dev/null <<EOF
export PLAYWRIGHT_DOWNLOAD_HOST="$DOWNLOAD_HOST"
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"
EOF
sudo chmod 644 /etc/profile.d/playwright.sh
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH

[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ] || {
  echo "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH 不可执行：$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" >&2
  exit 1
}
"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version
playwright --version
`;

interface NixosRefreshTarget {
  presetKey: string;
  name: string;
  oldScripts: readonly string[];
  newScript: string;
}

export const NIXOS_REFRESH_TARGETS: readonly NixosRefreshTarget[] = [
  {
    presetKey: 'nodejs-nixos',
    name: 'Node.js (NixOS)',
    oldScripts: [NODEJS_NIXOS_SCRIPT_V1],
    newScript: NODEJS_NIXOS_SCRIPT_V2,
  },
  {
    presetKey: 'dotnet-nixos',
    name: '.NET (NixOS)',
    oldScripts: [DOTNET_NIXOS_SCRIPT_V1],
    newScript: DOTNET_NIXOS_SCRIPT_V2,
  },
  {
    presetKey: 'mongodb-nixos',
    name: 'MongoDB (NixOS)',
    oldScripts: [MONGODB_NIXOS_SCRIPT_V1],
    newScript: MONGODB_NIXOS_SCRIPT_V2,
  },
  {
    presetKey: 'playwright-nixos',
    name: 'Playwright (NixOS)',
    oldScripts: [PLAYWRIGHT_NIXOS_SCRIPT_V1],
    newScript: PLAYWRIGHT_NIXOS_SCRIPT_V2,
  },
];

interface WorkloadParamDoc {
  key: string;
  defaultValue?: unknown;
}

interface WorkloadDoc {
  _id: unknown;
  initScript?: string | null;
  paramSchema?: WorkloadParamDoc[] | null;
  workloadKind?: string | null;
  isPreset?: boolean | null;
  presetKey?: string | null;
  name?: string | null;
}

type PresetLookup =
  | { kind: 'found'; doc: WorkloadDoc }
  | { kind: 'missing' }
  | { kind: 'skipped' };

async function findPreset(target: NixosRefreshTarget): Promise<PresetLookup> {
  const byKey = (await CloudWorkload.findOne({ presetKey: target.presetKey }).lean()) as WorkloadDoc | null;
  if (byKey) return { kind: 'found', doc: byKey };
  const byName = (await CloudWorkload.findOne({ name: target.name }).lean()) as WorkloadDoc | null;
  if (!byName) return { kind: 'missing' };
  if (byName.workloadKind !== 'standard' || byName.isPreset !== true) {
    log.info(
      {
        presetKey: target.presetKey,
        workloadId: String(byName._id),
        reason: 'non-target-skip',
      },
      'workload matched by name is not a standard preset, skipping',
    );
    return { kind: 'skipped' };
  }
  return { kind: 'found', doc: byName };
}

async function refreshScript(target: NixosRefreshTarget, doc: WorkloadDoc): Promise<boolean> {
  const current = doc.initScript;
  if (current === target.newScript) return false;
  if (typeof current !== 'string' || !target.oldScripts.includes(current)) {
    log.warn(
      {
        presetKey: target.presetKey,
        workloadId: String(doc._id),
        reason: 'customized-skip',
        field: 'initScript',
      },
      'initScript customized by admin, skipping',
    );
    return false;
  }
  const result = await CloudWorkload.updateOne(
    {
      _id: doc._id,
      workloadKind: 'standard',
      isPreset: true,
      initScript: current,
    },
    { $set: { initScript: target.newScript } },
  );
  if (result.modifiedCount > 0) {
    log.info(
      { presetKey: target.presetKey, workloadId: String(doc._id) },
      'initScript refreshed',
    );
    return true;
  }
  log.warn(
    {
      presetKey: target.presetKey,
      workloadId: String(doc._id),
      reason: 'concurrent-skip',
      field: 'initScript',
    },
    'initScript changed concurrently, skipping',
  );
  return false;
}

async function refreshPlaywrightDefault(doc: WorkloadDoc): Promise<boolean> {
  const presetKey = 'playwright-nixos';
  const field = Array.isArray(doc.paramSchema)
    ? doc.paramSchema.find((param) => param && param.key === 'playwright_download_host')
    : undefined;
  if (!field) {
    log.warn(
      {
        presetKey,
        workloadId: String(doc._id),
        reason: 'customized-skip',
        field: 'paramSchema.playwright_download_host',
      },
      'playwright_download_host parameter missing or customized, skipping',
    );
    return false;
  }
  const current = field.defaultValue;
  if (current === PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT) return false;
  if (
    typeof current !== 'string' ||
    !PLAYWRIGHT_DOWNLOAD_HOST_HISTORICAL_VALUES.includes(current)
  ) {
    log.warn(
      {
        presetKey,
        workloadId: String(doc._id),
        reason: 'customized-skip',
        field: 'paramSchema.playwright_download_host',
      },
      'playwright_download_host default customized by admin, skipping',
    );
    return false;
  }
  const result = await CloudWorkload.updateOne(
    {
      _id: doc._id,
      workloadKind: 'standard',
      isPreset: true,
      paramSchema: {
        $elemMatch: { key: 'playwright_download_host', defaultValue: current },
      },
    },
    { $set: { 'paramSchema.$[param].defaultValue': PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT } },
    {
      arrayFilters: [
        { 'param.key': 'playwright_download_host', 'param.defaultValue': current },
      ],
    },
  );
  if (result.modifiedCount > 0) {
    log.info(
      { presetKey, workloadId: String(doc._id) },
      'playwright_download_host default refreshed',
    );
    return true;
  }
  log.warn(
    {
      presetKey,
      workloadId: String(doc._id),
      reason: 'concurrent-skip',
      field: 'paramSchema.playwright_download_host',
    },
    'playwright_download_host default changed concurrently, skipping',
  );
  return false;
}

export async function run(): Promise<void> {
  let updatedScriptCount = 0;
  let updatedDefaultCount = 0;

  for (const target of NIXOS_REFRESH_TARGETS) {
    const lookup = await findPreset(target);
    if (lookup.kind === 'missing') {
      log.info(
        { presetKey: target.presetKey, reason: 'missing-skip' },
        'nixos preset workload not found, skipping (not recreated)',
      );
      continue;
    }
    if (lookup.kind === 'skipped') continue;
    const doc = lookup.doc;
    if (doc.workloadKind !== 'standard' || doc.isPreset !== true) {
      log.info(
        {
          presetKey: target.presetKey,
          workloadId: String(doc._id),
          reason: 'non-target-skip',
        },
        'workload is not a standard preset, skipping',
      );
      continue;
    }

    if (await refreshScript(target, doc)) updatedScriptCount += 1;
    if (target.presetKey === 'playwright-nixos') {
      if (await refreshPlaywrightDefault(doc)) updatedDefaultCount += 1;
    }
  }

  log.info(
    { updatedScripts: updatedScriptCount, updatedDefaults: updatedDefaultCount },
    'nixos runtime presets refresh completed',
  );
}
