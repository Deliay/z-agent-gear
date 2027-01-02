import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { adminGql, ensureAdminLogin } from './helpers.js';
import {
  LEGACY_INTERNAL_HOSTS,
  PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
  mongoDb,
  readAdminMigrations,
  toParamInputs,
  uniqueSuffix,
  type ParamFieldInput,
  type WorkloadNode,
  type WorkloadParamNode,
} from './nixos-runtime-refresh-support.js';

const HARNESS_ENABLED = process.env.HARNESS_ENABLED === 'true';
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

const WORKLOAD_FIELDS = `
  id name initScript postScript
  paramSchema { key label type options defaultValue }
  dependsOnWorkloadIds isPreset workloadKind harnessKey containerKey containerImage
  visibility visibleTenantIds
`;

const LIST = `
  query AdminCloudWorkloads {
    adminCloudWorkloads { ${WORKLOAD_FIELDS} }
  }
`;

const CREATE = `
  mutation AdminCreateCloudWorkload($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) { ${WORKLOAD_FIELDS} }
  }
`;

const UPDATE = `
  mutation AdminUpdateCloudWorkload($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) { ${WORKLOAD_FIELDS} }
  }
`;

const DELETE = `mutation AdminDeleteCloudWorkload($id: ID!) { adminDeleteCloudWorkload(id: $id) }`;

const NIXOS_TARGET_NAMES = [
  'Github (NixOS)',
  'Playwright (NixOS)',
  'Docker (NixOS)',
  'Aspire (NixOS)',
] as const;
const NIXOS_TARGET_KEYS = ['github-nixos', 'playwright-nixos', 'docker-nixos', 'aspire-nixos'];
const MIGRATION_NAMES = [
  '028-container-workloads-and-nixos',
  '029-nixos-runtime-refresh',
  '030-nixos-preset-fixes',
] as const;

function requireNoErrors<T>(res: {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}): T {
  expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
  expect(res.data).toBeDefined();
  return res.data as T;
}

async function fetchWorkloads(token: string): Promise<WorkloadNode[]> {
  const res = await adminGql<{ adminCloudWorkloads: WorkloadNode[] }>(LIST, undefined, token);
  return requireNoErrors(res).adminCloudWorkloads;
}

function byName(list: WorkloadNode[], name: string): WorkloadNode {
  const matches = list.filter((workload) => workload.name === name);
  expect(matches, `unique workload ${name}`).toHaveLength(1);
  return matches[0];
}

function paramsByKey(workload: WorkloadNode): Record<string, WorkloadParamNode> {
  const result: Record<string, WorkloadParamNode> = {};
  for (const param of workload.paramSchema ?? []) result[param.key] = param;
  return result;
}

function presetSnapshot(workload: WorkloadNode) {
  return {
    id: workload.id,
    name: workload.name,
    initScript: workload.initScript,
    paramSchema: workload.paramSchema,
    dependsOnWorkloadIds: workload.dependsOnWorkloadIds,
    workloadKind: workload.workloadKind,
    isPreset: workload.isPreset,
  };
}

function assertNoLegacyInternalHost(text: string, label: string): void {
  for (const host of LEGACY_INTERNAL_HOSTS) {
    expect(text, `${label} must not contain legacy host ${host}`).not.toContain(host);
  }
}

describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)('NixOS preset workloads fix API (Issue #972)', () => {
  let token = '';

  beforeAll(async () => {
    token = await ensureAdminLogin();
  });

  it('API-NPF-ADM1: 4 条 NixOS 预置参数与脚本目标标志、7 条预置依赖与 Ubuntu 回归', async () => {
    const all = await fetchWorkloads(token);
    const githubNixos = byName(all, 'Github (NixOS)');
    const playwrightNixos = byName(all, 'Playwright (NixOS)');
    const dockerNixos = byName(all, 'Docker (NixOS)');
    const aspireNixos = byName(all, 'Aspire (NixOS)');
    const nixosContainer = byName(all, 'NixOS');
    const ubuntuContainer = byName(all, 'Ubuntu');
    const github = byName(all, 'Github');

    // 7 条 NixOS 预置均为 STANDARD/isPreset 且依赖 nixos-container
    const nixosPresets = [
      githubNixos,
      playwrightNixos,
      dockerNixos,
      aspireNixos,
      byName(all, 'Node.js (NixOS)'),
      byName(all, '.NET (NixOS)'),
      byName(all, 'MongoDB (NixOS)'),
    ];
    for (const preset of nixosPresets) {
      expect(preset.workloadKind, preset.name).toBe('STANDARD');
      expect(preset.isPreset, preset.name).toBe(true);
      expect(preset.dependsOnWorkloadIds, preset.name).toContain(nixosContainer.id);
    }
    expect(nixosContainer.workloadKind).toBe('CONTAINER');
    expect(nixosContainer.initScript).toBeNull();
    expect(ubuntuContainer.workloadKind).toBe('CONTAINER');
    expect(ubuntuContainer.initScript).toBeNull();

    // github-nixos 最终参数定义
    expect(githubNixos.paramSchema).toEqual([
      { key: 'repoFullName', label: '仓库', type: 'TEXT', options: [], defaultValue: '' },
      {
        key: 'targetPath',
        label: 'Clone 前缀地址',
        type: 'TEXT',
        options: [],
        defaultValue: '/home/worker/workspace',
      },
    ]);

    const githubScript = githubNixos.initScript ?? '';
    expect(githubScript).toContain('# zag-gh-wrapper:v1');
    expect(githubScript).toContain('ZAG_GH_WRAPPER_SKIP_TOKEN');
    expect(githubScript).toContain('/nix/var/nix/profiles/default/bin/gh');
    expect(githubScript).toContain('agent-gear');
    expect(githubScript).toContain('command -v gh');
    expect(githubScript).toContain('/usr/local/bin/gh');
    assertNoLegacyInternalHost(githubScript, 'github-nixos script');

    // playwright-nixos V3 数据
    const playwrightScript = playwrightNixos.initScript ?? '';
    expect(playwrightScript).not.toContain('|| true');
    expect(playwrightScript).toContain('/nix/var/nix/profiles/zag-worker');
    expect(playwrightScript).toContain('sudo -H');
    expect(playwrightScript).toContain('--profile');
    expect(playwrightScript).toContain('npm_config_registry');
    expect(playwrightScript).toContain('pnpm_config_registry');
    expect(playwrightScript).toContain('hash -r');
    expect(playwrightScript).toContain('WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST');
    expect(playwrightScript).toContain('PLAYWRIGHT_DOWNLOAD_HOST');
    expect(playwrightScript).toContain('PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH');
    expect(playwrightScript).toContain('/etc/profile.d/playwright.sh');
    expect(playwrightScript).toContain('export PLAYWRIGHT_DOWNLOAD_HOST=');
    expect(playwrightScript).toContain('export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=');
    expect(playwrightScript).toContain('playwright --version');
    expect(playwrightScript).toContain('"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version');
    expect(playwrightScript).toContain('chromium.launch');
    // V3 不内置默认下载 URL
    expect(playwrightScript).not.toContain(PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT);
    const playwrightParams = paramsByKey(playwrightNixos);
    expect(Object.keys(playwrightParams)).toEqual(['playwright_download_host']);
    expect(playwrightParams.playwright_download_host).toMatchObject({
      key: 'playwright_download_host',
      label: 'Playwright 下载代理地址',
      type: 'TEXT',
      options: [],
      defaultValue: PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
    });
    expect(JSON.stringify(playwrightNixos.paramSchema)).not.toContain(
      'nexus.internal.fffdan.com',
    );
    assertNoLegacyInternalHost(playwrightScript, 'playwright-nixos script');

    // docker-nixos V2 数据
    const dockerScript = dockerNixos.initScript ?? '';
    expect(dockerScript).toContain('daemon.json');
    expect(dockerScript).toContain('registry-mirrors');
    expect(dockerScript).toContain('[[:space:]]');
    expect(dockerScript).toContain('DAEMON_MANAGED_REMOVED');
    expect(dockerScript).toContain('docker info');
    expect(dockerScript).toContain('docker buildx version');
    expect(paramsByKey(dockerNixos)).toHaveProperty('docker_registry_mirrors');
    assertNoLegacyInternalHost(dockerScript, 'docker-nixos script');

    // aspire-nixos V2 数据
    const aspireScript = aspireNixos.initScript ?? '';
    expect(aspireScript).toContain('.NET 未就绪，Aspire 无法初始化');
    expect(aspireScript).toContain('Docker 未就绪，Aspire 无法初始化');
    expect(aspireScript).toContain('/usr/local/bin/aspire');
    expect(aspireScript).toContain('/etc/profile.d/aspire.sh');
    expect(aspireScript).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(aspireScript).toContain("'export PATH=\"$HOME/.local/bin:$PATH\"'");
    expect(aspireScript).toContain('aspire --version');
    expect(paramsByKey(aspireNixos)).toHaveProperty('aspire_cli_url');
    assertNoLegacyInternalHost(aspireScript, 'aspire-nixos script');

    // Ubuntu Github 回归
    const githubParams = paramsByKey(github);
    expect(githubParams.repoFullName).toMatchObject({
      key: 'repoFullName',
      label: '仓库',
      type: 'TEXT',
      options: [],
      defaultValue: '',
    });
    expect(githubParams.targetPath).toMatchObject({
      key: 'targetPath',
      label: 'Clone 前缀地址',
      type: 'TEXT',
      options: [],
      defaultValue: '/home/worker/workspace',
    });
    expect(github.initScript ?? '').toContain('# zag-gh-wrapper:v1');
    expect(github.initScript ?? '').not.toContain('/nix/var/nix/profiles/default/bin/gh');

    // DB 断言
    const db = await mongoDb();
    const nixosContainerDoc = await db
      .collection('cloudworkloads')
      .findOne({ presetKey: 'nixos-container' });
    expect(nixosContainerDoc).toBeTruthy();
    const docs = await db
      .collection('cloudworkloads')
      .find({ presetKey: { $in: NIXOS_TARGET_KEYS } })
      .sort({ presetKey: 1 })
      .toArray();
    expect(docs).toHaveLength(4);
    const expectedNames: Record<string, string> = {
      'github-nixos': 'Github (NixOS)',
      'playwright-nixos': 'Playwright (NixOS)',
      'docker-nixos': 'Docker (NixOS)',
      'aspire-nixos': 'Aspire (NixOS)',
    };
    const gqlById = new Map(all.map((workload) => [workload.id, workload]));
    for (const doc of docs) {
      const key = doc.presetKey as string;
      expect(doc.name).toBe(expectedNames[key]);
      expect(doc.workloadKind).toBe('standard');
      expect(doc.isPreset).toBe(true);
      expect((doc.dependsOnWorkloadIds as unknown[]).map(String)).toContain(
        String(nixosContainerDoc!._id),
      );
      const gql = gqlById.get(String(doc._id))!;
      expect(gql.initScript).toBe(doc.initScript);
    }
    const githubDoc = docs.find((doc) => doc.presetKey === 'github-nixos')!;
    expect(
      (githubDoc.paramSchema as WorkloadParamNode[]).map((param) => ({
        key: param.key,
        label: param.label,
        type: param.type,
        options: param.options,
        defaultValue: param.defaultValue,
      })),
    ).toEqual([
      { key: 'repoFullName', label: '仓库', type: 'text', options: [], defaultValue: '' },
      {
        key: 'targetPath',
        label: 'Clone 前缀地址',
        type: 'text',
        options: [],
        defaultValue: '/home/worker/workspace',
      },
    ]);
  });

  it('API-NPF-ADM2: 迁移账本幂等、管理员受控编辑 Docker (NixOS) 参数并可恢复', async () => {
    const originalAll = await fetchWorkloads(token);
    const originalDocker = byName(originalAll, 'Docker (NixOS)');
    const originalGithub = byName(originalAll, 'Github (NixOS)');
    const originalDockerSnapshot = presetSnapshot(originalDocker);
    const originalGithubSnapshot = presetSnapshot(originalGithub);
    const originalDockerParams = originalDocker.paramSchema;
    const customUrl = `https://custom.example.test/docker-mirror-${uniqueSuffix()}`;
    const updatedParams: ParamFieldInput[] = toParamInputs(originalDocker).map((param) =>
      param.key === 'docker_registry_mirrors'
        ? { ...param, defaultValue: customUrl }
        : param,
    );

    let stepTwoSnapshots: Record<string, ReturnType<typeof presetSnapshot>> = {};
    let restoreResult: Awaited<ReturnType<typeof adminGql>> | null = null;
    let restoreAll: WorkloadNode[] = [];
    let customResidual = -1;

    try {
      // 1) 受控编辑 Docker (NixOS) 参数默认值
      const update = await adminGql<{ adminUpdateCloudWorkload: WorkloadNode }>(
        UPDATE,
        { id: originalDocker.id, input: { paramSchema: updatedParams } },
        token,
      );
      const updated = requireNoErrors(update).adminUpdateCloudWorkload;
      expect(paramsByKey(updated).docker_registry_mirrors.defaultValue).toBe(customUrl);
      expect(paramsByKey(updated).docker_registry_mirrors.label).toBe(
        paramsByKey(originalDocker).docker_registry_mirrors.label,
      );

      const afterEdit = await fetchWorkloads(token);
      const editedDocker = byName(afterEdit, 'Docker (NixOS)');
      expect(paramsByKey(editedDocker).docker_registry_mirrors.defaultValue).toBe(customUrl);
      expect(editedDocker.initScript).toBe(originalDocker.initScript);
      expect(editedDocker.initScript ?? '').toContain('daemon.json');
      expect(editedDocker.initScript ?? '').toContain('docker info');
      const editedGithub = byName(afterEdit, 'Github (NixOS)');
      expect(presetSnapshot(editedGithub)).toEqual(originalGithubSnapshot);

      // 2) 两次查询稳定无漂移
      const queryA = await fetchWorkloads(token);
      const queryB = await fetchWorkloads(token);
      for (const name of NIXOS_TARGET_NAMES) {
        const a = byName(queryA, name);
        const b = byName(queryB, name);
        expect(presetSnapshot(b)).toEqual(presetSnapshot(a));
        stepTwoSnapshots[name] = presetSnapshot(a);
      }
      const playwright = byName(queryA, 'Playwright (NixOS)');
      expect(paramsByKey(playwright).playwright_download_host.defaultValue).toBe(
        PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
      );
      expect(playwright.initScript ?? '').not.toContain('nexus.internal.fffdan.com');
      expect(JSON.stringify(playwright.paramSchema)).not.toContain('nexus.internal.fffdan.com');
      for (const name of NIXOS_TARGET_NAMES) {
        assertNoLegacyInternalHost(byName(queryA, name).initScript ?? '', `${name} script`);
      }

      // 3) 迁移账本与预置文档唯一性
      const db = await mongoDb();
      const migrations = await readAdminMigrations(db);
      for (const migrationName of MIGRATION_NAMES) {
        const matches = migrations.filter((item) => item.name === migrationName);
        expect(matches, `migration ${migrationName}`).toHaveLength(1);
        expect(Number.isNaN(Date.parse(String(matches[0].executedAt)))).toBe(false);
      }
      const nameCounts = new Map<string, number>();
      for (const item of migrations) {
        nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
      }
      expect([...nameCounts.entries()].filter(([, count]) => count > 1)).toEqual([]);
      for (const key of NIXOS_TARGET_KEYS) {
        expect(
          await db.collection('cloudworkloads').countDocuments({ presetKey: key }),
          `presetKey ${key}`,
        ).toBe(1);
      }
      const duplicatePresets = await db
        .collection('cloudworkloads')
        .aggregate<{ _id: string; count: number }>([
          { $match: { presetKey: { $type: 'string' } } },
          { $group: { _id: '$presetKey', count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
        ])
        .toArray();
      expect(duplicatePresets).toEqual([]);
      for (const name of NIXOS_TARGET_NAMES) {
        expect(
          await db.collection('cloudworkloads').countDocuments({ name }),
          `name ${name}`,
        ).toBe(1);
      }
    } finally {
      // 4) 恢复原始 paramSchema
      restoreResult = await adminGql(UPDATE, {
        id: originalDocker.id,
        input: { paramSchema: toParamInputs(originalDocker) },
      }, token);
      restoreAll = await fetchWorkloads(token);
      const db = await mongoDb();
      customResidual = await db
        .collection('cloudworkloads')
        .countDocuments({ 'paramSchema.defaultValue': customUrl });
    }

    expect(restoreResult?.errors).toBeUndefined();
    const restoredDocker = byName(restoreAll, 'Docker (NixOS)');
    expect(restoredDocker.paramSchema).toEqual(originalDockerParams);
    expect(paramsByKey(restoredDocker).docker_registry_mirrors.defaultValue).toBe(
      paramsByKey(originalDocker).docker_registry_mirrors.defaultValue,
    );
    expect(customResidual).toBe(0);
    for (const name of NIXOS_TARGET_NAMES) {
      const restored = byName(restoreAll, name);
      const stepTwo = stepTwoSnapshots[name];
      expect(restored.initScript).toBe(stepTwo.initScript);
      expect(restored.id).toBe(stepTwo.id);
      expect(restored.name).toBe(stepTwo.name);
      expect(restored.dependsOnWorkloadIds).toEqual(stepTwo.dependsOnWorkloadIds);
      expect(restored.workloadKind).toBe(stepTwo.workloadKind);
      expect(restored.isPreset).toBe(stepTwo.isPreset);
      if (name !== 'Docker (NixOS)') {
        expect(restored.paramSchema).toEqual(stepTwo.paramSchema);
      }
    }
    expect(restoredDocker.initScript).toBe(originalDockerSnapshot.initScript);
  });

  it('API-NPF-ADM3: Ubuntu/容器既有预置与无关自定义工作负载零回归', async () => {
    const suffix = uniqueSuffix();
    const standardName = `npf-unrelated-${suffix}`;
    const harnessName = `npf-harness-${suffix}`;
    const harnessKey = `qa_${suffix}`;
    const createdIds: string[] = [];

    try {
      const standardRes = await adminGql<{ adminCreateCloudWorkload: WorkloadNode }>(
        CREATE,
        {
          input: {
            name: standardName,
            initScript: 'echo unrelated',
            workloadKind: 'STANDARD',
            visibility: 'PUBLIC',
          },
        },
        token,
      );
      const standard = requireNoErrors(standardRes).adminCreateCloudWorkload;
      createdIds.push(standard.id);

      const harnessRes = await adminGql<{ adminCreateCloudWorkload: WorkloadNode }>(
        CREATE,
        {
          input: {
            name: harnessName,
            initScript: 'echo harness',
            workloadKind: 'HARNESS',
            harnessKey,
            acpCommand: 'qa-acp',
            acpArgs: [],
            visibility: 'PUBLIC',
          },
        },
        token,
      );
      const harness = requireNoErrors(harnessRes).adminCreateCloudWorkload;
      createdIds.push(harness.id);

      const all = await fetchWorkloads(token);
      expect(byName(all, 'Github').workloadKind).toBe('STANDARD');
      expect(byName(all, 'Playwright').workloadKind).toBe('STANDARD');
      expect(byName(all, 'Docker').workloadKind).toBe('STANDARD');
      expect(byName(all, 'Aspire').workloadKind).toBe('STANDARD');
      expect(byName(all, 'NixOS').workloadKind).toBe('CONTAINER');
      expect(byName(all, 'NixOS').initScript).toBeNull();
      expect(byName(all, 'Ubuntu').workloadKind).toBe('CONTAINER');
      expect(byName(all, 'Ubuntu').initScript).toBeNull();

      const github = byName(all, 'Github');
      expect(paramsByKey(github).repoFullName).toMatchObject({
        label: '仓库',
        defaultValue: '',
      });
      expect(paramsByKey(github).targetPath).toMatchObject({
        label: 'Clone 前缀地址',
        defaultValue: '/home/worker/workspace',
      });
      const githubScript = github.initScript ?? '';
      expect(githubScript).toContain('# zag-gh-wrapper:v1');
      expect(githubScript).toContain('${SUDO} apt-get install -y gh');
      expect(githubScript).not.toContain('/nix/var/nix/profiles/default/bin/gh');

      for (const name of ['Playwright', 'Docker', 'Aspire']) {
        const workload = byName(all, name);
        expect(workload.initScript, name).toBeTruthy();
      }
      expect(paramsByKey(byName(all, 'Playwright'))).toHaveProperty('playwright_download_host');
      expect(paramsByKey(byName(all, 'Docker'))).toHaveProperty('docker_registry_mirrors');
      expect(paramsByKey(byName(all, 'Aspire'))).toHaveProperty('aspire_cli_url');

      const customStandard = byName(all, standardName);
      expect(customStandard.initScript).toBe('echo unrelated');
      expect(customStandard.paramSchema).toEqual([]);
      const customHarness = byName(all, harnessName);
      expect(customHarness.initScript).toBe('echo harness');
      expect(customHarness.paramSchema).toEqual([]);

      const db = await mongoDb();
      for (const id of createdIds) {
        const doc = await db
          .collection('cloudworkloads')
          .findOne({ _id: new mongoose.Types.ObjectId(id) });
        expect(doc?.presetKey ?? null).toBeNull();
      }

      // 匿名调用仍被既有鉴权拒绝
      const anonymous = await adminGql(LIST);
      expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');
    } finally {
      for (const id of createdIds.reverse()) {
        await adminGql(DELETE, { id }, token).catch(() => undefined);
      }
    }
    const after = await fetchWorkloads(token);
    expect(after.some((workload) => workload.name === standardName)).toBe(false);
    expect(after.some((workload) => workload.name === harnessName)).toBe(false);
  });
});
