import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logger as rootLogger } from '../observability/logger.js';
import { createTestLogger } from '../observability/testing.js';
import { CloudWorkload } from '../models/cloud-workload.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from '../services/billing/testing/mongo.js';
import {
  run as run028,
  NODEJS_NIXOS_SCRIPT as OLD_NODEJS_NIXOS_SCRIPT,
  DOTNET_NIXOS_SCRIPT as OLD_DOTNET_NIXOS_SCRIPT,
  MONGODB_NIXOS_SCRIPT as OLD_MONGODB_NIXOS_SCRIPT,
  PLAYWRIGHT_NIXOS_SCRIPT as OLD_PLAYWRIGHT_NIXOS_SCRIPT,
} from './028-container-workloads-and-nixos.js';

const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const migration = await import('./029-nixos-runtime-refresh.js');
childSpy.mockRestore();

const OLD_PLAYWRIGHT_DEFAULT = 'https://nexus.internal.fffdan.com/repository/playwright-proxy';

function bashSyntaxCheck(script: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'zag-nixos-refresh-script-'));
  try {
    const file = join(dir, 'script.sh');
    writeFileSync(file, script, 'utf8');
    execFileSync('bash', ['-n', file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const NIXOS_PARAM = {
  key: 'playwright_download_host',
  label: 'Playwright 下载代理地址',
  type: 'text' as const,
  options: [] as string[],
  defaultValue: OLD_PLAYWRIGHT_DEFAULT,
};

const NODEJS_PARAM_SCHEMA = [
  {
    key: 'version',
    label: 'Node.js 版本',
    type: 'select' as const,
    options: ['20', '22', '24'],
    defaultValue: '24',
  },
  {
    key: 'package_manager',
    label: '包管理器',
    type: 'multi_select' as const,
    options: ['npm', 'pnpm', 'yarn', 'bun'],
    defaultValue: ['pnpm'],
  },
];

async function seedNixosPresets():
Promise<void> {
  const ubuntu = await CloudWorkload.create({
    name: 'Ubuntu',
    initScript: null,
    presetKey: 'ubuntu-container',
    isPreset: true,
    workloadKind: 'container',
    containerKey: 'ubuntu-container',
    containerImage: 'registry.example/ubuntu:latest',
  });
  const nixos = await CloudWorkload.create({
    name: 'NixOS',
    initScript: null,
    presetKey: 'nixos-container',
    isPreset: true,
    workloadKind: 'container',
    containerKey: 'nixos-container',
    containerImage: 'registry.example/nixos:latest',
  });
  void ubuntu;
  void nixos;
  await CloudWorkload.create({
    name: 'Node.js (NixOS)',
    initScript: OLD_NODEJS_NIXOS_SCRIPT,
    paramSchema: NODEJS_PARAM_SCHEMA,
    dependsOnWorkloadIds: [],
    presetKey: 'nodejs-nixos',
    isPreset: true,
    workloadKind: 'standard',
    visibility: 'public',
    visibleTenantIds: [],
  });
  await CloudWorkload.create({
    name: '.NET (NixOS)',
    initScript: OLD_DOTNET_NIXOS_SCRIPT,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    presetKey: 'dotnet-nixos',
    isPreset: true,
    workloadKind: 'standard',
    visibility: 'public',
    visibleTenantIds: [],
  });
  await CloudWorkload.create({
    name: 'MongoDB (NixOS)',
    initScript: OLD_MONGODB_NIXOS_SCRIPT,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    presetKey: 'mongodb-nixos',
    isPreset: true,
    workloadKind: 'standard',
    visibility: 'public',
    visibleTenantIds: [],
  });
  await CloudWorkload.create({
    name: 'Playwright (NixOS)',
    initScript: OLD_PLAYWRIGHT_NIXOS_SCRIPT,
    paramSchema: [NIXOS_PARAM],
    dependsOnWorkloadIds: [],
    presetKey: 'playwright-nixos',
    isPreset: true,
    workloadKind: 'standard',
    visibility: 'public',
    visibleTenantIds: [],
  });
}

describe('migration 029-nixos-runtime-refresh', () => {
  beforeAll(async () => {
    await connectTestDb();
  }, 60000);
  afterAll(async () => {
    await disconnectTestDb();
  });
  beforeEach(async () => {
    await clearTestDb();
    testLog.reset();
  });

  it('exposes the migration name and syntactically valid target scripts', () => {
    expect(migration.name).toBe('029-nixos-runtime-refresh');
    const scripts = [
      migration.NODEJS_NIXOS_SCRIPT_V2,
      migration.DOTNET_NIXOS_SCRIPT_V2,
      migration.MONGODB_NIXOS_SCRIPT_V2,
      migration.PLAYWRIGHT_NIXOS_SCRIPT_V2,
    ];
    for (const script of scripts) {
      expect(script.startsWith('#!/usr/bin/env bash\nset -euo pipefail')).toBe(true);
      bashSyntaxCheck(script);
    }
    expect(migration.PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT).toBe(
      'https://registry.npmmirror.com/-/binary/playwright',
    );
    // 历史默认值必须覆盖 028 内网值（带/不带尾斜杠）与探索期公开镜像基线值
    expect(migration.PLAYWRIGHT_DOWNLOAD_HOST_HISTORICAL_VALUES).toEqual(
      expect.arrayContaining([
        OLD_PLAYWRIGHT_DEFAULT,
        `${OLD_PLAYWRIGHT_DEFAULT}/`,
        'https://npmmirror.com/mirrors/playwright',
      ]),
    );
  });

  it('T-SCRIPT-1~3: target scripts contain the NixOS runtime contract markers', () => {
    const nodejs = migration.NODEJS_NIXOS_SCRIPT_V2;
    expect(nodejs).toContain('/nix/var/nix/profiles/zag-worker');
    expect(nodejs).toContain('sudo -H nix profile list');
    expect(nodejs).toContain('sudo -H nix profile remove');
    expect(nodejs).toContain('sudo -H nix profile install');
    expect(nodejs).toContain('jq');
    expect(nodejs).toContain('nodejs_');
    expect(nodejs).toContain('/nix/var/nix/profiles/default/bin/node');
    expect(nodejs).toContain('hash -r');
    expect(nodejs).toContain('command -v node');
    expect(nodejs).toContain('https://registry.npmmirror.com/');
    expect(nodejs).toContain('npm config set registry');
    expect(nodejs).toContain('pnpm config set registry');
    expect(nodejs).not.toContain('nexus.internal.fffdan.com');
    expect(nodejs).not.toContain('nix profile install "nixpkgs#nodejs_');

    const dotnet = migration.DOTNET_NIXOS_SCRIPT_V2;
    expect(dotnet).toContain('sudo -H nix profile install --profile');
    expect(dotnet).toContain('nixpkgs#dotnet-sdk_10');
    expect(dotnet).toContain("dotnet --list-sdks | grep -q '^10\\.'");
    expect(dotnet).toContain('hash -r');
    expect(dotnet).not.toContain('nix profile install "$NIX_ATTR"');
    expect(dotnet).not.toContain('nexus.internal.fffdan.com');

    const mongodb = migration.MONGODB_NIXOS_SCRIPT_V2;
    expect(mongodb).toContain('sudo -H env NIXPKGS_ALLOW_UNFREE=1');
    expect(mongodb).toContain('--impure');
    expect(mongodb).toContain('nixpkgs#mongodb');
    expect(mongodb).toContain('command -v mongod');
    expect(mongodb).toContain('mongod --version');
    expect(mongodb).not.toContain('NIXPKGS_ALLOW_UNFREE=1 nix profile install');
    expect(mongodb).not.toContain('nexus.internal.fffdan.com');

    const playwright = migration.PLAYWRIGHT_NIXOS_SCRIPT_V2;
    expect(playwright).toContain('WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST');
    expect(playwright).toContain('PLAYWRIGHT_DOWNLOAD_HOST');
    expect(playwright).toContain('https://registry.npmmirror.com/-/binary/playwright');
    expect(playwright).toContain('/etc/profile.d/playwright.sh');
    expect(playwright).toContain('PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH');
    expect(playwright).toContain('pnpm add -g playwright');
    expect(playwright).toContain('sudo -H nix profile install --profile');
    expect(playwright).toContain('nixpkgs#chromium');
    expect(playwright).not.toContain('|| true');
    expect(playwright).toContain('[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]');
    expect(playwright).toContain('"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version');
    expect(playwright).toContain('playwright --version');
    expect(playwright).not.toContain('nexus.internal.fffdan.com');
  });

  it('T-MIG29-1: refreshes 4 old NixOS scripts and playwright default while preserving identity fields', async () => {
    await seedNixosPresets();
    const before = await CloudWorkload.find({ presetKey: { $in: ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos'] } })
      .sort({ presetKey: 1 })
      .lean();
    const idsBefore = new Map(before.map((doc) => [doc.presetKey, String(doc._id)]));

    await migration.run();

    const byKey = new Map(
      (
        await CloudWorkload.find({ presetKey: { $in: ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos'] } })
          .sort({ presetKey: 1 })
          .lean()
      ).map((doc) => [doc.presetKey as string, doc]),
    );

    expect(byKey.get('nodejs-nixos')?.initScript).toBe(migration.NODEJS_NIXOS_SCRIPT_V2);
    expect(byKey.get('dotnet-nixos')?.initScript).toBe(migration.DOTNET_NIXOS_SCRIPT_V2);
    expect(byKey.get('mongodb-nixos')?.initScript).toBe(migration.MONGODB_NIXOS_SCRIPT_V2);
    expect(byKey.get('playwright-nixos')?.initScript).toBe(migration.PLAYWRIGHT_NIXOS_SCRIPT_V2);
    expect(byKey.get('playwright-nixos')?.paramSchema).toEqual([
      expect.objectContaining({
        key: 'playwright_download_host',
        label: 'Playwright 下载代理地址',
        type: 'text',
        options: [],
        defaultValue: 'https://registry.npmmirror.com/-/binary/playwright',
      }),
    ]);
    expect(byKey.get('nodejs-nixos')?.paramSchema).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'version', defaultValue: '24' }),
        expect.objectContaining({ key: 'package_manager', defaultValue: ['pnpm'] }),
      ]),
    );
    expect(byKey.get('dotnet-nixos')?.paramSchema).toEqual([]);
    expect(byKey.get('mongodb-nixos')?.paramSchema).toEqual([]);

    for (const key of ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos']) {
      const doc = byKey.get(key)!;
      expect(String(doc._id)).toBe(idsBefore.get(key));
      expect(doc.name).toBe(before.find((item) => item.presetKey === key)?.name);
      expect(doc.isPreset).toBe(true);
      expect(doc.workloadKind).toBe('standard');
      expect(doc.visibility).toBe('public');
      expect(doc.visibleTenantIds).toEqual([]);
    }
    expect(byKey.get('playwright-nixos')?.initScript).not.toContain('nexus.internal.fffdan.com');
    expect(byKey.get('playwright-nixos')?.paramSchema[0]?.defaultValue).not.toContain(
      'nexus.internal.fffdan.com',
    );
  });

  it('T-MIG29-2: repeated execution is idempotent without writes', async () => {
    await seedNixosPresets();
    await migration.run();
    const first = await CloudWorkload.find({
      presetKey: { $in: ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos'] },
    })
      .sort({ presetKey: 1 })
      .lean();
    testLog.reset();

    await migration.run();

    const second = await CloudWorkload.find({
      presetKey: { $in: ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos'] },
    })
      .sort({ presetKey: 1 })
      .lean();
    expect(second).toEqual(first);
    expect(testLog.records.some((record) => record.msg === 'initScript refreshed')).toBe(false);
    expect(testLog.records.some((record) => record.msg === 'playwright_download_host default refreshed')).toBe(
      false,
    );
  });

  it('T-MIG29-3: preserves admin-customized script/default and logs structured warn', async () => {
    await seedNixosPresets();
    const customScript = '#!/usr/bin/env bash\necho "# admin-custom-script-MARKER"\n';
    const customDefault = 'https://custom.example.test/playwright-proxy';
    await CloudWorkload.updateOne(
      { presetKey: 'nodejs-nixos' },
      { $set: { initScript: customScript } },
    );
    await CloudWorkload.updateOne(
      { presetKey: 'playwright-nixos' },
      { $set: { 'paramSchema.0.defaultValue': customDefault } },
    );
    const playwrightDoc = await CloudWorkload.findOne({ presetKey: 'playwright-nixos' }).lean();

    await migration.run();

    const nodejs = await CloudWorkload.findOne({ presetKey: 'nodejs-nixos' }).lean();
    expect(nodejs?.initScript).toBe(customScript);
    const dotnet = await CloudWorkload.findOne({ presetKey: 'dotnet-nixos' }).lean();
    expect(dotnet?.initScript).toBe(migration.DOTNET_NIXOS_SCRIPT_V2);
    const mongodb = await CloudWorkload.findOne({ presetKey: 'mongodb-nixos' }).lean();
    expect(mongodb?.initScript).toBe(migration.MONGODB_NIXOS_SCRIPT_V2);
    const playwright = await CloudWorkload.findOne({ presetKey: 'playwright-nixos' }).lean();
    expect(playwright?.initScript).toBe(migration.PLAYWRIGHT_NIXOS_SCRIPT_V2);
    expect(playwright?.paramSchema[0]?.defaultValue).toBe(customDefault);

    const warns = testLog.records.filter(
      (record) => record.level === 'warn' && record.reason === 'customized-skip',
    );
    expect(warns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          presetKey: 'nodejs-nixos',
          workloadId: String(nodejs?._id),
        }),
        expect.objectContaining({
          presetKey: 'playwright-nixos',
          workloadId: String(playwrightDoc?._id),
        }),
      ]),
    );
    // 日志不输出脚本全文
    expect(JSON.stringify(testLog.records)).not.toContain('admin-custom-script-MARKER');
  });

  it('T-MIG29-4: does not recreate deleted presets and leaves non-target rows untouched', async () => {
    await seedNixosPresets();
    await CloudWorkload.deleteOne({ presetKey: 'mongodb-nixos' });

    const ubuntuPlaywright = await CloudWorkload.findOneAndUpdate(
      { presetKey: 'ubuntu-container' },
      { $set: { initScript: '#!/usr/bin/env bash\necho ubuntu-container\n' } },
      { new: true },
    );
    const oldUbuntu = await CloudWorkload.create({
      name: 'Playwright',
      initScript: '#!/usr/bin/env bash\necho old-ubuntu-playwright\n',
      paramSchema: [],
      presetKey: 'playwright',
      isPreset: true,
      workloadKind: 'standard',
    });
    const harness = await CloudWorkload.create({
      name: 'OpenCode（Harness）',
      initScript: '#!/usr/bin/env bash\necho harness\n',
      paramSchema: [],
      presetKey: 'harness-opencode',
      isPreset: true,
      workloadKind: 'harness',
      harnessKey: 'opencode',
    });
    const custom = await CloudWorkload.create({
      name: 'Custom NixOS-like',
      initScript: '#!/usr/bin/env bash\necho custom\n',
      paramSchema: [],
      presetKey: null,
      isPreset: false,
      workloadKind: 'standard',
    });
    // 同名但非标准/非预置的保护：按 name 回退时不得修改（先移除目标预置以规避同名唯一索引）
    await CloudWorkload.deleteOne({ presetKey: 'dotnet-nixos' });
    await CloudWorkload.create({
      name: '.NET (NixOS)',
      initScript: '#!/usr/bin/env bash\necho protected-by-name\n',
      paramSchema: [],
      presetKey: null,
      isPreset: false,
      workloadKind: 'harness',
      harnessKey: 'dotnet-protected',
    });
    // 记录数：ubuntu,nixos,nodejs,playwright,mongodb(delete→no),oldUbuntu,harness,custom,protected = 8
    const countBefore = await CloudWorkload.countDocuments();

    await migration.run();

    expect(await CloudWorkload.countDocuments()).toBe(countBefore);
    expect(await CloudWorkload.findOne({ presetKey: 'mongodb-nixos' })).toBeNull();
    expect(
      testLog.records.some(
        (record) =>
          record.component === 'migration/029-nixos-runtime-refresh' &&
          record.presetKey === 'mongodb-nixos' &&
          record.reason === 'missing-skip',
      ),
    ).toBe(true);

    for (const unchanged of [
      ubuntuPlaywright,
      oldUbuntu,
      harness,
      custom,
    ]) {
      const fresh = await CloudWorkload.findById(unchanged!._id).lean();
      expect(fresh?.initScript).toBe(
        unchanged!.initScript,
      );
      expect(fresh?.paramSchema).toEqual(unchanged!.paramSchema);
    }
    const protectedByName = await CloudWorkload.findOne({
      name: '.NET (NixOS)',
      presetKey: null,
    }).lean();
    expect(protectedByName?.initScript).toBe('#!/usr/bin/env bash\necho protected-by-name\n');

    // 真正按 presetKey 命中的其他两项仍刷新
    expect((await CloudWorkload.findOne({ presetKey: 'nodejs-nixos' }).lean())?.initScript).toBe(
      migration.NODEJS_NIXOS_SCRIPT_V2,
    );
    expect((await CloudWorkload.findOne({ presetKey: 'playwright-nixos' }).lean())?.initScript).toBe(
      migration.PLAYWRIGHT_NIXOS_SCRIPT_V2,
    );
  });

  it('T-MIG29-5: fresh 028 -> 029 result matches upgrade-path result byte-for-byte', async () => {
    await run028();
    await migration.run();
    const fresh = await CloudWorkload.find({
      presetKey: { $in: ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos'] },
    })
      .sort({ presetKey: 1 })
      .lean();
    expect(fresh).toHaveLength(4);
    const snapshot = fresh.map((doc) => ({
      presetKey: doc.presetKey,
      name: doc.name,
      initScript: doc.initScript,
      paramSchema: doc.paramSchema,
      isPreset: doc.isPreset,
      workloadKind: doc.workloadKind,
      visibility: doc.visibility,
    }));
    expect(snapshot.map((item) => item.initScript)).toEqual([
      migration.DOTNET_NIXOS_SCRIPT_V2,
      migration.MONGODB_NIXOS_SCRIPT_V2,
      migration.NODEJS_NIXOS_SCRIPT_V2,
      migration.PLAYWRIGHT_NIXOS_SCRIPT_V2,
    ]);

    // 存量升级：先 028 播种，再手工回退为旧版本，然后仅执行 029
    await clearTestDb();
    await run028();
    await CloudWorkload.updateOne(
      { presetKey: 'nodejs-nixos' },
      { $set: { initScript: OLD_NODEJS_NIXOS_SCRIPT } },
    );
    await CloudWorkload.updateOne(
      { presetKey: 'dotnet-nixos' },
      { $set: { initScript: OLD_DOTNET_NIXOS_SCRIPT } },
    );
    await CloudWorkload.updateOne(
      { presetKey: 'mongodb-nixos' },
      { $set: { initScript: OLD_MONGODB_NIXOS_SCRIPT } },
    );
    await CloudWorkload.updateOne(
      { presetKey: 'playwright-nixos' },
      {
        $set: {
          initScript: OLD_PLAYWRIGHT_NIXOS_SCRIPT,
          'paramSchema.0.defaultValue': OLD_PLAYWRIGHT_DEFAULT,
        },
      },
    );
    await migration.run();
    const upgraded = await CloudWorkload.find({
      presetKey: { $in: ['nodejs-nixos', 'dotnet-nixos', 'mongodb-nixos', 'playwright-nixos'] },
    })
      .sort({ presetKey: 1 })
      .lean();
    const upgradedSnapshot = upgraded.map((doc) => ({
      presetKey: doc.presetKey,
      name: doc.name,
      initScript: doc.initScript,
      paramSchema: doc.paramSchema,
      isPreset: doc.isPreset,
      workloadKind: doc.workloadKind,
      visibility: doc.visibility,
    }));
    expect(upgradedSnapshot).toEqual(snapshot);
  });
});
