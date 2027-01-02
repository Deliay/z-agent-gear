import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql,
  createFrontUserToken,
  ensureAdminLogin,
} from './helpers.js';
import {
  BASE_MIGRATION_NAME,
  CONTAINER_KEYS,
  LEGACY_INTERNAL_HOSTS,
  NIXOS_PRESET_KEY_BY_NAME,
  NIXOS_PRESET_NAMES,
  OLD_UBUNTU_PRESET_NAMES,
  PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
  PLAYWRIGHT_DOWNLOAD_HOST_HISTORICAL_VALUES,
  REFRESH_MIGRATION_NAME,
  TARGET_SCRIPT_SHA256,
  getParam,
  mongoDb,
  parseNixosPresets,
  readAdminMigrations,
  readPresetDocs,
  resolveContainerId,
  restoreWorkload,
  sha256,
  toParamInputs,
  uniqueSuffix,
  type ParamFieldInput,
  type WorkloadNode,
  type WorkloadParamNode,
} from './nixos-runtime-refresh-support.js';

const WORKLOAD_FIELDS = `
  id name initScript postScript
  paramSchema { key label type options defaultValue }
  dependsOnWorkloadIds isPreset workloadKind harnessType containerKey containerImage
  visibility visibleTenantIds createdAt updatedAt
`;

const LIST = `
  query AdminCloudWorkloads {
    adminCloudWorkloads { ${WORKLOAD_FIELDS} }
  }
`;

const UPDATE = `
  mutation AdminUpdateCloudWorkload($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) { ${WORKLOAD_FIELDS} }
  }
`;

const CREATE = `
  mutation AdminCreateCloudWorkload($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) { ${WORKLOAD_FIELDS} }
  }
`;

const DELETE = `mutation AdminDeleteCloudWorkload($id: ID!) { adminDeleteCloudWorkload(id: $id) }`;

const INTROSPECT = `
  query IntrospectWorkloadSchema {
    __schema {
      types {
        name
        fields(includeDeprecated: true) { name }
        inputFields { name }
      }
    }
  }
`;

const SCRIPT_MAX_BYTES = 16 * 1024;
const HAS_MONGO = Boolean(process.env.MONGODB_URI);
const UPGRADE_PHASE = process.env.NIXOS_REFRESH_UPGRADE_PHASE === 'verify';
const NIXOS_PRESET_NAME_SET = new Set<string>(NIXOS_PRESET_NAMES);

function requireNoErrors<T>(res: { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> }): T {
  expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
  expect(res.data).toBeDefined();
  return res.data as T;
}

async function fetchWorkloads(token: string): Promise<WorkloadNode[]> {
  const res = await adminGql<{ adminCloudWorkloads: WorkloadNode[] }>(LIST, undefined, token);
  return requireNoErrors(res).adminCloudWorkloads;
}

function presetText(workload: WorkloadNode): string {
  return [
    workload.initScript ?? '',
    workload.postScript ?? '',
    ...(workload.paramSchema ?? []).map((param) => JSON.stringify(param.defaultValue)),
  ].join('\n');
}

function expectNoLegacyInternalHost(workload: WorkloadNode, label = workload.name): void {
  const text = presetText(workload);
  for (const host of LEGACY_INTERNAL_HOSTS) {
    expect(text, `${label} must not contain legacy internal host ${host}`).not.toContain(host);
  }
}

function expectCommonPresetShape(presets: Map<string, WorkloadNode>): void {
  for (const name of NIXOS_PRESET_NAMES) {
    const preset = presets.get(name)!;
    expect(preset.isPreset, `${name} isPreset`).toBe(true);
    expect(preset.workloadKind, `${name} workloadKind`).toBe('STANDARD');
    expect(preset.harnessType, `${name} harnessType`).toBeNull();
    expect(preset.containerKey, `${name} containerKey`).toBeNull();
    expect(preset.containerImage, `${name} containerImage`).toBeNull();
  }
}

function expectStructuredAuthError(res: { errors?: Array<{ message: string; extensions?: { code?: string } }> }): void {
  expect(res.errors, JSON.stringify(res.errors)).toBeDefined();
  expect(res.errors![0].message).toBe('Not authenticated');
  expect(res.errors![0].extensions?.code).toBe('UNAUTHENTICATED');
}

describe('NixOS runtime refresh API (Issue #971)', () => {
  let token = '';

  beforeAll(async () => {
    token = await ensureAdminLogin();
  });

  it('API-NIX1: 4 NixOS presets exist with stable identity/structure and container dependencies', async () => {
    const all = await fetchWorkloads(token);
    const presets = parseNixosPresets(all);
    expectCommonPresetShape(presets);

    // 精确 name 唯一
    for (const name of NIXOS_PRESET_NAMES) {
      expect(all.filter((workload) => workload.name === name), `unique name ${name}`).toHaveLength(1);
    }

    const nixosContainerId = resolveContainerId(all, 'nixos-container');
    const nodejsNixosId = presets.get('Node.js (NixOS)')!.id;
    expect(presets.get('Node.js (NixOS)')!.dependsOnWorkloadIds).toContain(nixosContainerId);
    expect(presets.get('.NET (NixOS)')!.dependsOnWorkloadIds).toContain(nixosContainerId);
    expect(presets.get('MongoDB (NixOS)')!.dependsOnWorkloadIds).toContain(nixosContainerId);
    expect(presets.get('Playwright (NixOS)')!.dependsOnWorkloadIds).toContain(nixosContainerId);
    expect(presets.get('Playwright (NixOS)')!.dependsOnWorkloadIds).toContain(nodejsNixosId);

    const nodejsKeys = presets.get('Node.js (NixOS)')!.paramSchema.map((param) => param.key);
    expect(nodejsKeys).toEqual(expect.arrayContaining(['version', 'package_manager']));
    expect(getParam(presets.get('Playwright (NixOS)')!, 'playwright_download_host')).toBeDefined();
    expect(presets.get('.NET (NixOS)')!.paramSchema).toEqual([]);
    expect(presets.get('MongoDB (NixOS)')!.paramSchema).toEqual([]);
  });

  it('API-NIX2: nodejs-nixos script contract and parameter defaults', async () => {
    const all = await fetchWorkloads(token);
    const presets = parseNixosPresets(all);
    const nodejs = presets.get('Node.js (NixOS)')!;
    const script = nodejs.initScript ?? '';

    expect(script).toContain('/nix/var/nix/profiles/zag-worker');
    expect(script).toContain('sudo -H');
    expect(script).toContain('nix profile list');
    expect(script).toContain('nix profile remove');
    expect(script).toContain('nix profile install');
    expect(script).toContain('jq');
    expect(script).toContain('nodejs_');
    // 目标等于系统默认预装版本时回落系统版本
    expect(script).toContain('/nix/var/nix/profiles/default/bin/node');
    expect(script).toContain('hash -r');
    expect(script).toContain('command -v node');
    expect(script).toContain('node -v');
    expect(script).toContain('exit 1');
    expect(script).toContain('https://registry.npmmirror.com/');
    expect(script).toContain('npm config set registry');
    expect(script).toContain('pnpm config set registry');
    expect(script).toContain('npm install -g');
    expect(script).toContain('pnpm add -g');
    expectNoLegacyInternalHost(nodejs);
    expect(script).not.toContain('nix profile install "nixpkgs#nodejs_');

    const versionParam = getParam(nodejs, 'version');
    expect(versionParam).toMatchObject({
      type: 'SELECT',
      options: ['20', '22', '24'],
      defaultValue: '24',
    });
    const packageManagerParam = getParam(nodejs, 'package_manager');
    expect(packageManagerParam).toMatchObject({
      type: 'MULTI_SELECT',
      options: ['npm', 'pnpm', 'yarn', 'bun'],
      defaultValue: ['pnpm'],
    });
  });

  it('API-NIX3: dotnet-nixos script contract', async () => {
    const all = await fetchWorkloads(token);
    const presets = parseNixosPresets(all);
    const dotnet = presets.get('.NET (NixOS)')!;
    const script = dotnet.initScript ?? '';

    expect(script).toContain('sudo -H');
    expect(script).toContain('/nix/var/nix/profiles/zag-worker');
    expect(script).toContain('--profile');
    expect(script).toContain('nixpkgs#dotnet-sdk_10');
    expect(script).toContain('dotnet --list-sdks');
    expect(script).toContain("grep -q '^10\\.'");
    expect(script).toContain('hash -r');
    expect(script).toContain('command -v dotnet');
    expect(script).toContain('exit 1');
    expect(script).not.toContain('nix profile install "$NIX_ATTR"');
    expectNoLegacyInternalHost(dotnet);
    expect(dotnet.paramSchema).toEqual([]);
  });

  it('API-NIX4: mongodb-nixos script contract', async () => {
    const all = await fetchWorkloads(token);
    const presets = parseNixosPresets(all);
    const mongodb = presets.get('MongoDB (NixOS)')!;
    const script = mongodb.initScript ?? '';

    expect(script).toContain('sudo -H env NIXPKGS_ALLOW_UNFREE=1');
    expect(script).toContain('--impure');
    expect(script).toContain('/nix/var/nix/profiles/zag-worker');
    expect(script).toContain('--profile');
    expect(script).toContain('nixpkgs#mongodb');
    expect(script).toContain('command -v mongod');
    expect(script).toContain('mongod --version');
    expect(script).not.toContain('NIXPKGS_ALLOW_UNFREE=1 nix profile install');
    expectNoLegacyInternalHost(mongodb);
    expect(mongodb.paramSchema).toEqual([]);
  });

  it('API-NIX5: playwright-nixos script contract and public default download host', async () => {
    const all = await fetchWorkloads(token);
    const presets = parseNixosPresets(all);
    const playwright = presets.get('Playwright (NixOS)')!;
    const script = playwright.initScript ?? '';

    const downloadParams = playwright.paramSchema.filter(
      (param) => param.key === 'playwright_download_host',
    );
    expect(downloadParams).toHaveLength(1);
    expect(downloadParams[0]).toMatchObject({
      key: 'playwright_download_host',
      label: 'Playwright 下载代理地址',
      type: 'TEXT',
      options: [],
      defaultValue: PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
    });

    expect(script).toContain('WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST');
    expect(script).toContain('PLAYWRIGHT_DOWNLOAD_HOST');
    // V3 脚本不内置默认下载 URL（默认值唯一来源为 paramSchema）
    expect(script).not.toContain(PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT);
    expect(script).toContain('/etc/profile.d/playwright.sh');
    expect(script).toContain('export PLAYWRIGHT_DOWNLOAD_HOST=');
    expect(script).toContain('export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=');
    expect(script).toContain('pnpm add -g playwright');
    expect(script).toContain('sudo -H');
    expect(script).toContain('--profile');
    expect(script).toContain('nixpkgs#chromium');
    expect(script).not.toContain('|| true');
    expect(script).toContain('[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]');
    expect(script).toContain('"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version');
    expect(script).toContain('playwright --version');
    expectNoLegacyInternalHost(playwright);
  });

  it('API-NIX6: admin edits to preset script/default are readable and not reset by read path', async () => {
    const all = await fetchWorkloads(token);
    const presets = parseNixosPresets(all);
    const nodejs = presets.get('Node.js (NixOS)')!;
    const playwright = presets.get('Playwright (NixOS)')!;
    const originalNodejs = structuredClone(nodejs);
    const originalPlaywright = structuredClone(playwright);
    const suffix = uniqueSuffix();
    const customScript = `#!/usr/bin/env bash\nset -euo pipefail\necho "api-nix6-${suffix}"\n# api-nix6-${suffix}\n`;
    const customDefault = `https://custom.example.test/playwright-${suffix}`;

    const updatedParamSchema: ParamFieldInput[] = toParamInputs(playwright).map((param) =>
      param.key === 'playwright_download_host' ? { ...param, defaultValue: customDefault } : param,
    );

    try {
      const nodejsUpdate = await adminGql(UPDATE, {
        id: nodejs.id,
        input: { initScript: customScript },
      }, token);
      requireNoErrors(nodejsUpdate);

      const playwrightUpdate = await adminGql(UPDATE, {
        id: playwright.id,
        input: { paramSchema: updatedParamSchema },
      }, token);
      requireNoErrors(playwrightUpdate);

      const first = await fetchWorkloads(token);
      const firstPresets = parseNixosPresets(first);
      expect(firstPresets.get('Node.js (NixOS)')!.initScript).toBe(customScript);
      expect(
        getParam(firstPresets.get('Playwright (NixOS)')!, 'playwright_download_host')?.defaultValue,
      ).toBe(customDefault);

      // 其他字段与其他 2 条 NixOS 预置不变
      expect(firstPresets.get('Node.js (NixOS)')!.dependsOnWorkloadIds).toEqual(
        originalNodejs.dependsOnWorkloadIds,
      );
      expect(firstPresets.get('Playwright (NixOS)')!.initScript).toBe(originalPlaywright.initScript);
      expect(firstPresets.get('.NET (NixOS)')!.initScript).toBe(presets.get('.NET (NixOS)')!.initScript);
      expect(firstPresets.get('MongoDB (NixOS)')!.initScript).toBe(
        presets.get('MongoDB (NixOS)')!.initScript,
      );
      expect(firstPresets.get('Node.js (NixOS)')!.paramSchema).toEqual(originalNodejs.paramSchema);

      // 连续两次列表查询结果一致，读取路径无隐式重置/二次刷新覆盖
      const second = await fetchWorkloads(token);
      const secondPresets = parseNixosPresets(second);
      expect(secondPresets.get('Node.js (NixOS)')!.initScript).toBe(customScript);
      expect(
        getParam(secondPresets.get('Playwright (NixOS)')!, 'playwright_download_host')?.defaultValue,
      ).toBe(customDefault);
    } finally {
      await restoreWorkload(originalNodejs, token);
      await restoreWorkload(originalPlaywright, token);
    }

    const restored = parseNixosPresets(await fetchWorkloads(token));
    expect(restored.get('Node.js (NixOS)')!.initScript).toBe(originalNodejs.initScript);
    expect(restored.get('Node.js (NixOS)')!.paramSchema).toEqual(originalNodejs.paramSchema);
    expect(restored.get('Playwright (NixOS)')!.initScript).toBe(originalPlaywright.initScript);
    expect(restored.get('Playwright (NixOS)')!.paramSchema).toEqual(originalPlaywright.paramSchema);
  });

  it.skipIf(!HAS_MONGO)(
    'API-NIX6 (需 MONGODB_URI): admin edits persist in DB and are restored by finally',
    async () => {
      const db = await mongoDb();
      const all = await fetchWorkloads(token);
      const presets = parseNixosPresets(all);
      const nodejs = presets.get('Node.js (NixOS)')!;
      const playwright = presets.get('Playwright (NixOS)')!;
      const originalNodejs = structuredClone(nodejs);
      const originalPlaywright = structuredClone(playwright);
      const suffix = uniqueSuffix();
      const customScript = `#!/usr/bin/env bash\necho "api-nix6-db-${suffix}"\n`;
      const customDefault = `https://custom.example.test/playwright-db-${suffix}`;

      try {
        const updateNodejs = await adminGql(UPDATE, {
          id: nodejs.id,
          input: { initScript: customScript },
        }, token);
        requireNoErrors(updateNodejs);
        const updatePlaywright = await adminGql(UPDATE, {
          id: playwright.id,
          input: {
            paramSchema: toParamInputs(playwright).map((param) =>
              param.key === 'playwright_download_host'
                ? { ...param, defaultValue: customDefault }
                : param,
            ),
          },
        }, token);
        requireNoErrors(updatePlaywright);

        const nodejsDoc = await db
          .collection('cloudworkloads')
          .findOne({ presetKey: 'nodejs-nixos' });
        expect(nodejsDoc?.initScript).toBe(customScript);
        const playwrightDoc = await db
          .collection('cloudworkloads')
          .findOne({ presetKey: 'playwright-nixos' });
        const param = (playwrightDoc?.paramSchema as WorkloadParamNode[] | undefined)?.find(
          (item) => item.key === 'playwright_download_host',
        );
        expect(param?.defaultValue).toBe(customDefault);
      } finally {
        await restoreWorkload(originalNodejs, token);
        await restoreWorkload(originalPlaywright, token);
      }

      const restoredNodejs = await db
        .collection('cloudworkloads')
        .findOne({ presetKey: 'nodejs-nixos' });
      expect(restoredNodejs?.initScript).toBe(originalNodejs.initScript);
      const restoredPlaywright = await db
        .collection('cloudworkloads')
        .findOne({ presetKey: 'playwright-nixos' });
      const restoredParam = (restoredPlaywright?.paramSchema as WorkloadParamNode[] | undefined)?.find(
        (item) => item.key === 'playwright_download_host',
      );
      expect(restoredParam?.defaultValue).toBe(
        getParam(originalPlaywright, 'playwright_download_host')?.defaultValue,
      );
    },
  );

  it('API-NIX7: contract/auth/tenant isolation/error semantics zero regression', async () => {
    const arbitraryId = new mongoose.Types.ObjectId().toString();
    const markerSuffix = uniqueSuffix();
    const anonMarker = `api-nix7-anon-${markerSuffix}`;
    const invalidMarker = `api-nix7-invalid-${markerSuffix}`;
    const frontMarker = `api-nix7-front-${markerSuffix}`;

    // 1) 无 token
    expectStructuredAuthError(await adminGql(LIST));
    expectStructuredAuthError(
      await adminGql(UPDATE, { id: arbitraryId, input: { name: anonMarker } }),
    );

    // 2) 非法 token
    expectStructuredAuthError(await adminGql(LIST, undefined, 'not-a-valid-admin-token'));
    expectStructuredAuthError(
      await adminGql(
        UPDATE,
        { id: arbitraryId, input: { name: invalidMarker } },
        'not-a-valid-admin-token',
      ),
    );

    // 3) 前台用户 JWT（agent-api 签发）必须被 admin-api 拒绝
    const frontToken = await createFrontUserToken();
    expectStructuredAuthError(await adminGql(LIST, undefined, frontToken));
    expectStructuredAuthError(
      await adminGql(UPDATE, { id: arbitraryId, input: { name: frontMarker } }, frontToken),
    );

    // 拒绝后未产生任何写入
    const afterAuthAttempts = await fetchWorkloads(token);
    expect(afterAuthAttempts.some((workload) => workload.name === anonMarker)).toBe(false);
    expect(afterAuthAttempts.some((workload) => workload.name === invalidMarker)).toBe(false);
    expect(afterAuthAttempts.some((workload) => workload.name === frontMarker)).toBe(false);

    // 4) Schema 字段集合与 contracts/admin-cloud-workload.graphql 一致（无新增/删除/改名）
    const schemaRes = await adminGql<{
      __schema: {
        types: Array<{
          name: string;
          fields: Array<{ name: string }> | null;
          inputFields: Array<{ name: string }> | null;
        }>;
      };
    }>(INTROSPECT, undefined, token);
    const schema = requireNoErrors(schemaRes).__schema;
    const typeByName = new Map(schema.types.map((type) => [type.name, type]));
    const fieldNames = (name: string) =>
      (typeByName.get(name)?.fields ?? []).map((field) => field.name).sort();
    const inputFieldNames = (name: string) =>
      (typeByName.get(name)?.inputFields ?? []).map((field) => field.name).sort();

    expect(fieldNames('CloudWorkload')).toEqual(
      [
        'id',
        'name',
        'initScript',
        'postScript',
        'paramSchema',
        'dependsOnWorkloadIds',
        'isPreset',
        'workloadKind',
        'harnessType',
        'harnessKey',
        'containerKey',
        'containerImage',
        'displayName',
        'acpCommand',
        'acpArgs',
        'protocolMode',
        'ptyCliCommand',
        'hookEnvName',
        'probeCommand',
        'visibility',
        'visibleTenantIds',
        'createdAt',
        'updatedAt',
      ].sort(),
    );
    expect(fieldNames('CloudWorkload')).not.toContain('presetKey');
    expect(fieldNames('CloudWorkload')).toContain('containerKey');
    expect(fieldNames('CloudWorkloadParamField')).toEqual(
      ['key', 'label', 'type', 'options', 'defaultValue'].sort(),
    );
    expect(inputFieldNames('UpdateCloudWorkloadInput')).toEqual(
      [
        'name',
        'initScript',
        'postScript',
        'paramSchema',
        'dependsOnWorkloadIds',
        'displayName',
        'containerImage',
        'acpCommand',
        'acpArgs',
        'protocolMode',
        'ptyCliCommand',
        'hookEnvName',
        'probeCommand',
        'compactCommand',
        'visibility',
        'visibleTenantIds',
      ].sort(),
    );

    // 5) 不存在 id 与超长脚本的错误文案逐字一致，且不写入预置文档
    const missingId = new mongoose.Types.ObjectId().toString();
    const missingRes = await adminGql(UPDATE, {
      id: missingId,
      input: { name: `api-nix7-missing-${markerSuffix}` },
    }, token);
    expect(missingRes.errors?.[0].message).toBe('Workload not found');

    const presetsBefore = parseNixosPresets(await fetchWorkloads(token));
    const nodejs = presetsBefore.get('Node.js (NixOS)')!;
    const oversized = await adminGql(UPDATE, {
      id: nodejs.id,
      input: { initScript: 'a'.repeat(SCRIPT_MAX_BYTES + 1) },
    }, token);
    expect(oversized.errors?.[0].message).toBe('initScript must be at most 16 KiB');

    const presetsAfter = parseNixosPresets(await fetchWorkloads(token));
    for (const name of NIXOS_PRESET_NAMES) {
      expect(presetsAfter.get(name)!.initScript).toBe(presetsBefore.get(name)!.initScript);
      expect(presetsAfter.get(name)!.paramSchema).toEqual(presetsBefore.get(name)!.paramSchema);
    }
  });

  it('API-NIX8: unrelated workloads unchanged, only playwright-nixos has download param, repeated reads stable', async () => {
    const suffix = uniqueSuffix();
    const customName = `api-nix8-custom-${suffix}`;
    let customId: string | null = null;

    try {
      const createdRes = await adminGql<{ adminCreateCloudWorkload: WorkloadNode }>(CREATE, {
        input: {
          name: customName,
          initScript: `#!/usr/bin/env bash\necho "api-nix8-${suffix}"\n`,
          paramSchema: [
            {
              key: 'api_nix8_param',
              label: 'API NIX8 参数',
              type: 'TEXT',
              options: [],
              defaultValue: `api-nix8-${suffix}`,
            },
          ],
        },
      }, token);
      const created = requireNoErrors(createdRes).adminCreateCloudWorkload;
      customId = created.id;

      const first = await fetchWorkloads(token);
      const firstPresets = parseNixosPresets(first);
      expectCommonPresetShape(firstPresets);

      const playwright = firstPresets.get('Playwright (NixOS)')!;
      expect(getParam(playwright, 'playwright_download_host')?.defaultValue).toBe(
        PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
      );
      for (const name of ['Node.js (NixOS)', '.NET (NixOS)', 'MongoDB (NixOS)']) {
        expect(getParam(firstPresets.get(name)!, 'playwright_download_host')).toBeUndefined();
        expect(
          firstPresets.get(name)!.paramSchema.some(
            (param) => param.key === 'playwright_download_host',
          ),
        ).toBe(false);
      }
      for (const name of NIXOS_PRESET_NAMES) {
        expectNoLegacyInternalHost(firstPresets.get(name)!);
      }

      // 无关对照组：旧 Ubuntu 预置项、容器行、Harness 与自定义项
      for (const name of OLD_UBUNTU_PRESET_NAMES) {
        expect(first.find((workload) => workload.name === name), `UBUNTU preset ${name}`).toBeTruthy();
      }
      for (const containerKey of CONTAINER_KEYS) {
        expect(resolveContainerId(first, containerKey), `container ${containerKey}`).toBeTruthy();
      }
      expect(first.some((workload) => workload.workloadKind === 'HARNESS')).toBe(true);
      expect(first.some((workload) => workload.id === customId)).toBe(true);

      const unrelatedSnapshot = new Map(
        first
          .filter((workload) => !NIXOS_PRESET_NAME_SET.has(workload.name))
          .map((workload) => [
            workload.id,
            {
              initScript: workload.initScript,
              postScript: workload.postScript,
              paramSchema: workload.paramSchema,
              workloadKind: workload.workloadKind,
              containerKey: workload.containerKey,
            },
          ]),
      );

      const second = await fetchWorkloads(token);
      const secondPresets = parseNixosPresets(second);
      expect(second.map((workload) => workload.id)).toEqual(first.map((workload) => workload.id));

      for (const name of NIXOS_PRESET_NAMES) {
        expect(secondPresets.get(name)!.initScript).toBe(firstPresets.get(name)!.initScript);
        expect(secondPresets.get(name)!.paramSchema).toEqual(firstPresets.get(name)!.paramSchema);
      }
      for (const workload of second.filter(
        (item) => !NIXOS_PRESET_NAME_SET.has(item.name),
      )) {
        expect(unrelatedSnapshot.get(workload.id)).toEqual({
          initScript: workload.initScript,
          postScript: workload.postScript,
          paramSchema: workload.paramSchema,
          workloadKind: workload.workloadKind,
          containerKey: workload.containerKey,
        });
      }

      // 历史默认值集合包含旧值（防止精确匹配刷新误删历史兼容）
      expect(PLAYWRIGHT_DOWNLOAD_HOST_HISTORICAL_VALUES).toEqual(
        expect.arrayContaining([
          'https://nexus.internal.fffdan.com/repository/playwright-proxy',
          'https://npmmirror.com/mirrors/playwright',
        ]),
      );
    } finally {
      if (customId) {
        await adminGql(DELETE, { id: customId }, token).catch(() => {});
      }
    }
  });

  it.skipIf(!HAS_MONGO)(
    'API-NIX8B (需 MONGODB_URI): DB/GraphQL byte consistency, presetKey uniqueness, unrelated docs and migration ledger idempotent',
    async () => {
      const db = await mongoDb();
      const presetKeys = NIXOS_PRESET_NAMES.map((name) => NIXOS_PRESET_KEY_BY_NAME[name]);
      const gqlList = await fetchWorkloads(token);
      const presets = parseNixosPresets(gqlList);
      expectCommonPresetShape(presets);

      const docs = await readPresetDocs(db, presetKeys);
      expect(docs).toHaveLength(4);

      for (const name of NIXOS_PRESET_NAMES) {
        const key = NIXOS_PRESET_KEY_BY_NAME[name];
        const matches = await db.collection('cloudworkloads').find({ presetKey: key }).toArray();
        expect(matches, `presetKey ${key} unique`).toHaveLength(1);
        const doc = matches[0];
        const gql = presets.get(name)!;

        expect(String(doc._id)).toBe(gql.id);
        expect(doc.name).toBe(name);
        expect(doc.presetKey).toBe(key);
        expect(doc.initScript).toBe(gql.initScript);
        expect(doc.postScript).toBe(gql.postScript);
        expect(doc.isPreset).toBe(true);
        expect(doc.workloadKind).toBe('standard');
        expect(doc.visibility).toBe('public');
        expect(doc.visibleTenantIds).toEqual([]);
        expect((doc.dependsOnWorkloadIds as unknown[] | undefined)?.map(String)).toEqual(
          gql.dependsOnWorkloadIds,
        );

        const dbParams = (doc.paramSchema as WorkloadParamNode[] | undefined) ?? [];
        const gqlParams = gql.paramSchema ?? [];
        expect(
          dbParams.map((param) => ({
            key: param.key,
            label: param.label,
            type: param.type.toUpperCase(),
            options: param.options ?? [],
            defaultValue: param.defaultValue,
          })),
        ).toEqual(gqlParams);

        if (key === 'playwright-nixos') {
          const dbDownload = dbParams.find((param) => param.key === 'playwright_download_host');
          expect(dbDownload?.defaultValue).toBe(PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT);
          expect(doc.initScript ?? '').not.toContain(PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT);
          expect(doc.initScript ?? '').not.toContain('nexus.internal.fffdan.com');
          expect(JSON.stringify(dbParams)).not.toContain('nexus.internal.fffdan.com');
        } else {
          expect(dbParams.some((param) => param.key === 'playwright_download_host')).toBe(false);
        }
      }

      // 全局 presetKey 不重复
      const duplicates = await db
        .collection('cloudworkloads')
        .aggregate<{ _id: string; count: number }>([
          { $match: { presetKey: { $type: 'string' } } },
          { $group: { _id: '$presetKey', count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
        ])
        .toArray();
      expect(duplicates).toEqual([]);

      // 无关文档（旧 Ubuntu 预置/容器/Harness/自定义）在重复查询前后不变
      const unrelatedFilter = { presetKey: { $nin: presetKeys } };
      const snapshotUnrelated = async () =>
        (
          await db
            .collection('cloudworkloads')
            .find(unrelatedFilter)
            .sort({ _id: 1 })
            .toArray()
        ).map((doc) => ({
          id: String(doc._id),
          name: doc.name,
          presetKey: doc.presetKey,
          initScript: doc.initScript,
          postScript: doc.postScript,
          paramSchema: doc.paramSchema,
          dependsOnWorkloadIds: (doc.dependsOnWorkloadIds as unknown[] | undefined)?.map(String),
          workloadKind: doc.workloadKind,
          visibility: doc.visibility,
          visibleTenantIds: doc.visibleTenantIds,
        }));
      const unrelatedBefore = await snapshotUnrelated();
      const totalBefore = await db.collection('cloudworkloads').countDocuments();
      const idsBefore = presets;
      expect(unrelatedBefore.length).toBeGreaterThan(0);

      const repeatA = parseNixosPresets(await fetchWorkloads(token));
      const repeatB = parseNixosPresets(await fetchWorkloads(token));
      for (const name of NIXOS_PRESET_NAMES) {
        expect(repeatA.get(name)!.id).toBe(idsBefore.get(name)!.id);
        expect(repeatB.get(name)!.id).toBe(idsBefore.get(name)!.id);
        expect(repeatA.get(name)!.initScript).toBe(idsBefore.get(name)!.initScript);
        expect(repeatB.get(name)!.initScript).toBe(idsBefore.get(name)!.initScript);
      }
      expect(await snapshotUnrelated()).toEqual(unrelatedBefore);
      expect(await db.collection('cloudworkloads').countDocuments()).toBe(totalBefore);

      // 4 条预置 _id 未重建/重复
      const docsAfter = await readPresetDocs(db, presetKeys);
      expect(docsAfter.map((doc) => String(doc._id)).sort()).toEqual(
        docs.map((doc) => String(doc._id)).sort(),
      );

      // 迁移账本：028 与 029 各 1 条，无重复
      const migrations = await readAdminMigrations(db);
      expect(migrations.filter((item) => item.name === BASE_MIGRATION_NAME)).toHaveLength(1);
      expect(migrations.filter((item) => item.name === REFRESH_MIGRATION_NAME)).toHaveLength(1);
      expect(migrations.find((item) => item.name === BASE_MIGRATION_NAME)?.executedAt).toBeTruthy();
      expect(migrations.find((item) => item.name === REFRESH_MIGRATION_NAME)?.executedAt).toBeTruthy();
      const migrationNameCounts = new Map<string, number>();
      for (const item of migrations) {
        migrationNameCounts.set(item.name, (migrationNameCounts.get(item.name) ?? 0) + 1);
      }
      expect([...migrationNameCounts.entries()].filter(([, count]) => count > 1)).toEqual([]);
    },
  );

  it.skipIf(!UPGRADE_PHASE)(
    'API-NIX9 (需两阶段存量升级夹具 / 需 MONGODB_URI): two-phase upgrade converges, keeps admin customization and deleted preset',
    async () => {
      expect(process.env.MONGODB_URI, 'API-NIX9 verify 阶段需要 MONGODB_URI').toBeTruthy();
      const db = await mongoDb();
      const all = await fetchWorkloads(token);
      const byName = new Map(all.map((workload) => [workload.name, workload]));

      const nodejs = byName.get('Node.js (NixOS)');
      const dotnet = byName.get('.NET (NixOS)');
      const playwright = byName.get('Playwright (NixOS)');
      expect(nodejs, 'Node.js (NixOS) should exist after upgrade').toBeTruthy();
      expect(dotnet, '.NET (NixOS) should exist after upgrade').toBeTruthy();
      expect(playwright, 'Playwright (NixOS) should exist after upgrade').toBeTruthy();

      // 未定制项：目标标准脚本字节一致 + Playwright 公开默认源
      expect(nodejs!.initScript && sha256(nodejs!.initScript)).toBe(
        TARGET_SCRIPT_SHA256['nodejs-nixos'],
      );
      expect(playwright!.initScript && sha256(playwright!.initScript)).toBe(
        TARGET_SCRIPT_SHA256['playwright-nixos'],
      );
      expect(getParam(playwright!, 'playwright_download_host')?.defaultValue).toBe(
        PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
      );
      expectNoLegacyInternalHost(nodejs!);
      expectNoLegacyInternalHost(playwright!);

      // 管理员定制项保留（不为目标标准脚本）
      expect(dotnet!.initScript).toContain('# customized-dotnet-');
      expect(dotnet!.initScript && sha256(dotnet!.initScript)).not.toBe(
        TARGET_SCRIPT_SHA256['dotnet-nixos'],
      );

      // 已删除项不重建（GraphQL 按精确 name 不存在；DB 无 presetKey）
      expect(byName.has('MongoDB (NixOS)')).toBe(false);
      expect(all.some((workload) => workload.name === 'MongoDB (NixOS)')).toBe(false);
      expect(
        await db.collection('cloudworkloads').countDocuments({ presetKey: 'mongodb-nixos' }),
      ).toBe(0);

      // GraphQL 与 DB 字节一致
      for (const [name, workload] of [
        ['Node.js (NixOS)', nodejs!],
        ['.NET (NixOS)', dotnet!],
        ['Playwright (NixOS)', playwright!],
      ] as const) {
        const key = NIXOS_PRESET_KEY_BY_NAME[name];
        const doc = await db.collection('cloudworkloads').findOne({ presetKey: key });
        expect(doc, `DB doc ${key}`).toBeTruthy();
        expect(doc!.initScript).toBe(workload.initScript);
        expect(String(doc!._id)).toBe(workload.id);
      }

      // 028 账本仍在，刷新迁移新增 1 条
      const migrations = await readAdminMigrations(db);
      expect(migrations.filter((item) => item.name === BASE_MIGRATION_NAME)).toHaveLength(1);
      expect(migrations.filter((item) => item.name === REFRESH_MIGRATION_NAME)).toHaveLength(1);

      // 028 播种的容器与依赖未被改写
      const nixosContainerId = resolveContainerId(all, 'nixos-container');
      expect(nodejs!.dependsOnWorkloadIds).toContain(nixosContainerId);
      expect(playwright!.dependsOnWorkloadIds).toContain(nixosContainerId);

      // 重复读取稳定（NIX9 夹具中 MongoDB (NixOS) 已删除，这里不调用 parseNixosPresets）
      const secondList = await fetchWorkloads(token);
      const secondByName = new Map(secondList.map((workload) => [workload.name, workload]));
      expect(secondByName.get('Node.js (NixOS)')!.initScript).toBe(nodejs!.initScript);
      expect(secondByName.get('.NET (NixOS)')!.initScript).toBe(dotnet!.initScript);
      expect(secondByName.get('Playwright (NixOS)')!.initScript).toBe(playwright!.initScript);
      expect(
        getParam(secondByName.get('Playwright (NixOS)')!, 'playwright_download_host')?.defaultValue,
      ).toBe(PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT);
      expect(secondByName.has('MongoDB (NixOS)')).toBe(false);

      // 两阶段夹具由 QA 脚本在运行前后备份/恢复（或重播种 028 后复跑默认 NIX1~NIX8 确认环境洁净）。
    },
  );
});
