import { describe, it, expect, beforeEach, vi } from 'vitest';
import { logger as rootLogger } from '../observability/logger.js';
import { createTestLogger } from '../observability/testing.js';
import { run as run028 } from './028-container-workloads-and-nixos.js';
import {
  ASPIRE_NIXOS_SCRIPT,
  DOCKER_NIXOS_SCRIPT,
  GITHUB_NIXOS_SCRIPT,
  PLAYWRIGHT_NIXOS_SCRIPT,
} from './028-container-workloads-and-nixos.js';
import {
  PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
  PLAYWRIGHT_NIXOS_SCRIPT_V2,
} from './029-nixos-runtime-refresh.js';
import { ASPIRE_CLI_PARAM } from './004-aspire-cli-source.js';
import { DOCKER_REGISTRY_MIRRORS_PARAM } from './021-docker-registry-mirrors.js';
import {
  ASPIRE_NIXOS_PARAM_SCHEMA,
  ASPIRE_NIXOS_SCRIPT_V2,
  DOCKER_NIXOS_PARAM_SCHEMA,
  DOCKER_NIXOS_SCRIPT_V2,
  GITHUB_NIXOS_PARAM_SCHEMA,
  GITHUB_NIXOS_SCRIPT_V2,
  PLAYWRIGHT_NIXOS_PARAM_SCHEMA,
  PLAYWRIGHT_NIXOS_SCRIPT_V3,
} from './nixos-preset-scripts.js';

type FakeDoc = Record<string, any>;

const fake = vi.hoisted(() => {
  const state = {
    docs: [] as FakeDoc[],
    nextId: 1,
    reset() {
      state.docs = [];
      state.nextId = 1;
    },
    seed(doc: FakeDoc): FakeDoc {
      const stored: FakeDoc = {
        _id: doc._id ?? `doc-${state.nextId++}`,
        workloadKind: 'standard',
        isPreset: false,
        visibility: 'public',
        visibleTenantIds: [],
        dependsOnWorkloadIds: [],
        paramSchema: [],
        initScript: null,
        presetKey: null,
        name: '',
        ...doc,
      };
      state.docs.push(stored);
      return stored;
    },
    matches(doc: FakeDoc, filter: FakeDoc): boolean {
      return Object.entries(filter).every(([key, value]) => {
        if (value === null || value === undefined) return (doc[key] ?? null) === null;
        if (key === '_id') return String(doc._id) === String(value);
        return doc[key] === value;
      });
    },
    find(filter: FakeDoc) {
      return state.docs.filter((doc) => state.matches(doc, filter));
    },
    findOne(filter: FakeDoc) {
      return {
        lean: async () => {
          const found = state.docs.find((doc) => state.matches(doc, filter));
          return found ? { ...found } : null;
        },
      };
    },
    async updateOne(filter: FakeDoc, update: { $set?: FakeDoc }) {
      const found = state.docs.find((doc) => state.matches(doc, filter));
      if (!found) return { matchedCount: 0, modifiedCount: 0 };
      if (update.$set) Object.assign(found, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
  return { state };
});

vi.mock('../models/cloud-workload.js', () => ({
  CloudWorkload: {
    findOne: (filter: FakeDoc) => fake.state.findOne(filter),
    updateOne: (filter: FakeDoc, update: { $set?: FakeDoc }) => fake.state.updateOne(filter, update),
  },
}));

const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const migration = await import('./030-nixos-preset-fixes.js');
childSpy.mockRestore();

const TARGET_KEYS = ['github-nixos', 'playwright-nixos', 'docker-nixos', 'aspire-nixos'];

function clone<T>(value: T): T {
  return structuredClone(value);
}

function snapshot(doc: FakeDoc) {
  return {
    presetKey: doc.presetKey,
    name: doc.name,
    initScript: doc.initScript,
    paramSchema: clone(doc.paramSchema),
    dependsOnWorkloadIds: (doc.dependsOnWorkloadIds as unknown[]).map(String),
    workloadKind: doc.workloadKind,
    isPreset: doc.isPreset,
    visibility: doc.visibility,
    visibleTenantIds: clone(doc.visibleTenantIds),
  };
}

const LEGACY_PLAYWRIGHT_PARAM = {
  key: 'playwright_download_host',
  label: 'Playwright 下载代理地址',
  type: 'text',
  options: [],
  defaultValue: 'https://nexus.internal.fffdan.com/repository/playwright-proxy',
};

function seedBaseline028(): void {
  fake.state.seed({
    name: 'Ubuntu',
    presetKey: 'ubuntu-container',
    workloadKind: 'container',
    isPreset: true,
    containerKey: 'ubuntu-container',
    containerImage: 'registry.example/ubuntu:latest',
  });
  fake.state.seed({
    name: 'NixOS',
    presetKey: 'nixos-container',
    workloadKind: 'container',
    isPreset: true,
    containerKey: 'nixos-container',
    containerImage: 'registry.example/nixos:latest',
  });
  fake.state.seed({
    name: 'Github',
    presetKey: 'github',
    isPreset: true,
    workloadKind: 'standard',
    initScript: '#!/usr/bin/env bash\necho ubuntu-github\n',
    paramSchema: GITHUB_NIXOS_PARAM_SCHEMA.map((def) => ({ ...def })),
  });
  fake.state.seed({
    name: 'Github (NixOS)',
    presetKey: 'github-nixos',
    isPreset: true,
    workloadKind: 'standard',
    initScript: GITHUB_NIXOS_SCRIPT,
    paramSchema: [],
    dependsOnWorkloadIds: ['doc-2'],
  });
  fake.state.seed({
    name: 'Playwright (NixOS)',
    presetKey: 'playwright-nixos',
    isPreset: true,
    workloadKind: 'standard',
    initScript: PLAYWRIGHT_NIXOS_SCRIPT,
    paramSchema: [{ ...LEGACY_PLAYWRIGHT_PARAM }],
    dependsOnWorkloadIds: ['doc-2'],
  });
  fake.state.seed({
    name: 'Docker (NixOS)',
    presetKey: 'docker-nixos',
    isPreset: true,
    workloadKind: 'standard',
    initScript: DOCKER_NIXOS_SCRIPT,
    paramSchema: [{ ...DOCKER_REGISTRY_MIRRORS_PARAM }],
    dependsOnWorkloadIds: ['doc-2'],
  });
  fake.state.seed({
    name: 'Aspire (NixOS)',
    presetKey: 'aspire-nixos',
    isPreset: true,
    workloadKind: 'standard',
    initScript: ASPIRE_NIXOS_SCRIPT,
    paramSchema: [{ ...ASPIRE_CLI_PARAM }],
    dependsOnWorkloadIds: ['doc-2'],
  });
}

function byKey(key: string): FakeDoc | undefined {
  return fake.state.docs.find((doc) => doc.presetKey === key);
}

describe('migration 030-nixos-preset-fixes', () => {
  beforeEach(() => {
    fake.state.reset();
    testLog.reset();
  });

  it('exposes migration name and target definitions', () => {
    expect(migration.name).toBe('030-nixos-preset-fixes');
    expect(run028).toBeTypeOf('function');
    expect(PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT).toBe(
      'https://registry.npmmirror.com/-/binary/playwright',
    );
    expect(ASPIRE_NIXOS_PARAM_SCHEMA[0]).toEqual(ASPIRE_CLI_PARAM);
  });

  it('T-ADM-NPF-M1: 存量 4 条 028 旧脚本刷新 + github-nixos 参数补齐且身份字段不变', async () => {
    seedBaseline028();
    const before = fake.state.docs.map((doc) => ({
      key: doc.presetKey,
      id: doc._id,
      snapshot: snapshot(doc),
    }));

    await migration.run();

    expect(byKey('github-nixos')?.initScript).toBe(GITHUB_NIXOS_SCRIPT_V2);
    expect(byKey('github-nixos')?.paramSchema).toEqual(GITHUB_NIXOS_PARAM_SCHEMA);
    expect(byKey('playwright-nixos')?.initScript).toBe(PLAYWRIGHT_NIXOS_SCRIPT_V3);
    expect(byKey('docker-nixos')?.initScript).toBe(DOCKER_NIXOS_SCRIPT_V2);
    expect(byKey('aspire-nixos')?.initScript).toBe(ASPIRE_NIXOS_SCRIPT_V2);

    for (const key of TARGET_KEYS) {
      const doc = byKey(key)!;
      const orig = before.find((item) => item.key === key)!;
      expect(doc._id).toBe(orig.id);
      expect(doc.name).toBe(orig.snapshot.name);
      expect(doc.isPreset).toBe(true);
      expect(doc.workloadKind).toBe('standard');
      expect(doc.visibility).toBe('public');
      expect(doc.visibleTenantIds).toEqual([]);
      expect(doc.dependsOnWorkloadIds).toEqual(orig.snapshot.dependsOnWorkloadIds);
    }
    // 已有参数 key 默认值不覆盖（029 负责历史默认源刷新）
    expect(byKey('playwright-nixos')?.paramSchema[0]?.defaultValue).toBe(
      LEGACY_PLAYWRIGHT_PARAM.defaultValue,
    );
    expect(byKey('docker-nixos')?.paramSchema).toEqual([DOCKER_REGISTRY_MIRRORS_PARAM]);
    expect(byKey('aspire-nixos')?.paramSchema).toEqual([ASPIRE_CLI_PARAM]);

    const events = testLog.records.map((record) => record.event);
    expect(events.filter((event) => event === 'script_refreshed')).toHaveLength(4);
    expect(events).toContain('params_refreshed');
    for (const record of testLog.records) {
      expect(record.component).toBe('migration/030-nixos-preset-fixes');
    }
  });

  it('T-ADM-NPF-M2: 重复执行幂等（无写入、无重复文档、already_current）', async () => {
    seedBaseline028();
    await migration.run();
    const first = fake.state.docs.map((doc) => clone(snapshot(doc)));
    const count = fake.state.docs.length;
    testLog.reset();

    await migration.run();

    expect(fake.state.docs.map((doc) => snapshot(doc))).toEqual(first);
    expect(fake.state.docs.length).toBe(count);
    expect(testLog.records.some((record) => record.event === 'script_refreshed')).toBe(false);
    expect(testLog.records.some((record) => record.event === 'params_refreshed')).toBe(false);
    expect(
      testLog.records.filter((record) => record.event === 'already_current'),
    ).toHaveLength(4);
  });

  it('T-ADM-NPF-M3: 管理员定制脚本整条跳过并告警；已有参数默认值保留且仅补缺失 key', async () => {
    seedBaseline028();
    const customGithub = '#!/usr/bin/env bash\necho "# admin-custom-gh-MARKER"\n';
    const github = byKey('github-nixos')!;
    github.initScript = customGithub;
    const githubParamsBefore = clone(github.paramSchema);
    const customDockerMirror = 'https://custom.example.test/docker-mirror';
    byKey('docker-nixos')!.paramSchema = [
      { ...DOCKER_REGISTRY_MIRRORS_PARAM, defaultValue: customDockerMirror },
    ];
    byKey('aspire-nixos')!.paramSchema = [];

    await migration.run();

    expect(byKey('github-nixos')?.initScript).toBe(customGithub);
    expect(byKey('github-nixos')?.paramSchema).toEqual(githubParamsBefore);
    expect(byKey('playwright-nixos')?.initScript).toBe(PLAYWRIGHT_NIXOS_SCRIPT_V3);
    expect(byKey('docker-nixos')?.initScript).toBe(DOCKER_NIXOS_SCRIPT_V2);
    expect(byKey('docker-nixos')?.paramSchema[0]?.defaultValue).toBe(customDockerMirror);
    expect(byKey('aspire-nixos')?.initScript).toBe(ASPIRE_NIXOS_SCRIPT_V2);
    expect(byKey('aspire-nixos')?.paramSchema).toEqual([ASPIRE_CLI_PARAM]);

    const warn = testLog.records.find(
      (record) => record.level === 'warn' && record.event === 'customized_skipped',
    );
    expect(warn).toMatchObject({
      component: 'migration/030-nixos-preset-fixes',
      presetKey: 'github-nixos',
      workloadId: github._id,
    });
    expect(JSON.stringify(testLog.records)).not.toContain('admin-custom-gh-MARKER');
  });

  it('T-ADM-NPF-M4: 已删除预置不重建、非目标工作负载不变', async () => {
    seedBaseline028();
    fake.state.docs = fake.state.docs.filter((doc) => doc.presetKey !== 'aspire-nixos');
    const ubuntuGithub = clone(byKey('github')!);
    const nixosContainer = clone(byKey('nixos-container')!);
    const custom = fake.state.seed({
      name: 'Custom NixOS-like',
      initScript: '#!/usr/bin/env bash\necho custom\n',
      paramSchema: [],
      presetKey: null,
      isPreset: false,
      workloadKind: 'standard',
    });
    const harness = fake.state.seed({
      name: 'OpenCode（Harness）',
      initScript: '#!/usr/bin/env bash\necho harness\n',
      paramSchema: [],
      presetKey: 'harness-opencode',
      isPreset: true,
      workloadKind: 'harness',
      harnessKey: 'opencode',
    });
    const countBefore = fake.state.docs.length;

    await migration.run();

    expect(fake.state.docs.length).toBe(countBefore);
    expect(byKey('aspire-nixos')).toBeUndefined();
    expect(
      testLog.records.some(
        (record) => record.event === 'missing_skipped' && record.presetKey === 'aspire-nixos',
      ),
    ).toBe(true);
    expect(snapshot(byKey('github')!)).toEqual(snapshot(ubuntuGithub));
    expect(snapshot(byKey('nixos-container')!)).toEqual(snapshot(nixosContainer));
    expect(snapshot(fake.state.docs.find((doc) => doc._id === custom._id)!)).toEqual(
      snapshot(custom),
    );
    expect(snapshot(fake.state.docs.find((doc) => doc._id === harness._id)!)).toEqual(
      snapshot(harness),
    );
  });

  it('T-ADM-NPF-M5: 029 V2 → 030 V3 与 028 V1 → 030 V3 均收敛；缺参补齐公开镜像默认值', async () => {
    // 会话 A：已执行 029（playwright V2 + 公开默认源）
    seedBaseline028();
    byKey('playwright-nixos')!.initScript = PLAYWRIGHT_NIXOS_SCRIPT_V2;
    byKey('playwright-nixos')!.paramSchema = [
      { ...PLAYWRIGHT_NIXOS_PARAM_SCHEMA[0], defaultValue: PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT },
    ];
    await migration.run();
    expect(byKey('playwright-nixos')?.initScript).toBe(PLAYWRIGHT_NIXOS_SCRIPT_V3);
    expect(byKey('playwright-nixos')?.paramSchema[0]?.defaultValue).toBe(
      'https://registry.npmmirror.com/-/binary/playwright',
    );

    // 会话 B：028 V1 直接执行 030，缺参补齐为 029 公开镜像默认值
    fake.state.reset();
    seedBaseline028();
    byKey('playwright-nixos')!.paramSchema = [];
    await migration.run();
    expect(byKey('playwright-nixos')?.initScript).toBe(PLAYWRIGHT_NIXOS_SCRIPT_V3);
    expect(byKey('playwright-nixos')?.paramSchema).toEqual(PLAYWRIGHT_NIXOS_PARAM_SCHEMA);
    expect(byKey('playwright-nixos')?.paramSchema[0]?.defaultValue).toBe(
      'https://registry.npmmirror.com/-/binary/playwright',
    );
    expect(byKey('playwright-nixos')?.initScript ?? '').not.toContain('nexus.internal.fffdan.com');
    expect(JSON.stringify(byKey('playwright-nixos')?.paramSchema)).not.toContain(
      'nexus.internal.fffdan.com',
    );
  });

  it('T-ADM-NPF-M2b: 并发变更条件更新 0 匹配时不覆写且不伪报刷新', async () => {
    seedBaseline028();
    const github = byKey('github-nixos')!;
    const originalUpdateOne = fake.state.updateOne;
    vi.spyOn(fake.state, 'updateOne').mockImplementation(async (filter, update) => {
      if (filter.initScript === GITHUB_NIXOS_SCRIPT) {
        github.initScript = '#!/usr/bin/env bash\necho concurrent-edit\n';
      }
      return originalUpdateOne(filter, update);
    });

    await migration.run();

    expect(github.initScript).toBe('#!/usr/bin/env bash\necho concurrent-edit\n');
    expect(
      testLog.records.some(
        (record) => record.event === 'script_refreshed' && record.presetKey === 'github-nixos',
      ),
    ).toBe(false);
    expect(
      testLog.records.some(
        (record) => record.event === 'concurrent_skipped' && record.presetKey === 'github-nixos',
      ),
    ).toBe(true);
  });
});
