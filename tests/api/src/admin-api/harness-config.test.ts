import { describe, it, expect, beforeAll } from 'vitest';
import { adminGql, ensureAdminLogin } from './helpers.js';

/**
 * Harness 平台配置后台 API（T-HCA-API1 / T-HCA-API2）。
 *
 * 契约：`contracts/admin-harness.graphql`
 * - `harnessconfigs` 唯一写方 admin-api；agent-api 只读镜像；
 * - `adminHarnessConfigs` 返回内置 + 自定义 Harness 全集（未配置以默认 `/compact` 归一）；
 * - `upsertHarnessConfig(harnessKey)` 校验失败逐字 `invalid compact command` / `invalid harness key`。
 */
const ADMIN_HARNESS_CONFIGS = `
  query AdminHarnessConfigs {
    adminHarnessConfigs { harnessKey displayName source compactCommand updatedAt }
  }
`;

const UPSERT_HARNESS_CONFIG = `
  mutation UpsertHarnessConfig($harnessKey: String!, $compactCommand: String!) {
    upsertHarnessConfig(harnessKey: $harnessKey, compactCommand: $compactCommand) {
      harnessKey displayName source compactCommand updatedAt
    }
  }
`;

const BUILTIN_HARNESS_KEYS = ['opencode', 'kimi_code', 'deepseek_harness'] as const;

interface HarnessConfigData {
  harnessKey: string;
  displayName: string;
  source: string;
  compactCommand: string;
  updatedAt: string;
}

describe('Admin Harness Config API (T-HCA-API)', () => {
  let token = '';

  beforeAll(async () => {
    token = await ensureAdminLogin();
    expect(token).toBeTruthy();
  }, 30_000);

  it('T-HCA-API1: 未认证 → Not authenticated；认证后返回内置三项（默认 /compact）', async () => {
    const anonymous = await adminGql<{ adminHarnessConfigs: HarnessConfigData[] }>(ADMIN_HARNESS_CONFIGS);
    expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');

    const authed = await adminGql<{ adminHarnessConfigs: HarnessConfigData[] }>(ADMIN_HARNESS_CONFIGS, undefined, token);
    expect(authed.errors).toBeUndefined();
    const configs = authed.data!.adminHarnessConfigs;
    for (const key of BUILTIN_HARNESS_KEYS) {
      expect(configs.some((config) => config.harnessKey === key)).toBe(true);
    }
    for (const config of configs) {
      expect(config.displayName).toBeTruthy();
      expect(['BUILTIN', 'CUSTOM']).toContain(config.source);
      expect(typeof config.compactCommand).toBe('string');
      expect(config.compactCommand.startsWith('/')).toBe(true);
      expect(config.updatedAt).toBeTruthy();
    }
  }, 30_000);

  it('T-HCA-API2: 校验矩阵逐字错误；合法 upsert 后回读；重复 upsert 幂等更新', async () => {
    const invalidValues = ['', '   ', 'x'.repeat(65), 'compact'];
    for (const value of invalidValues) {
      const res = await adminGql(UPSERT_HARNESS_CONFIG, { harnessKey: 'opencode', compactCommand: value }, token);
      expect(res.errors?.[0]?.message).toBe('invalid compact command');
    }

    const invalidKey = await adminGql(
      UPSERT_HARNESS_CONFIG,
      { harnessKey: 'Bad_Key', compactCommand: '/compact' },
      token,
    );
    expect(invalidKey.errors?.[0]?.message).toBe('invalid harness key');

    const missingKey = await adminGql(
      UPSERT_HARNESS_CONFIG,
      { harnessKey: 'not-exist', compactCommand: '/compact' },
      token,
    );
    expect(missingKey.errors?.[0]?.message).toBe('invalid harness key');

    const updated = await adminGql<{ upsertHarnessConfig: HarnessConfigData }>(
      UPSERT_HARNESS_CONFIG,
      { harnessKey: 'kimi_code', compactCommand: '  /compact-kimi  ' },
      token,
    );
    expect(updated.errors).toBeUndefined();
    expect(updated.data!.upsertHarnessConfig).toMatchObject({
      harnessKey: 'kimi_code',
      // trim 后落库
      compactCommand: '/compact-kimi',
    });

    const listed = await adminGql<{ adminHarnessConfigs: HarnessConfigData[] }>(ADMIN_HARNESS_CONFIGS, undefined, token);
    const kimi = listed.data!.adminHarnessConfigs.find((c) => c.harnessKey === 'kimi_code');
    expect(kimi?.compactCommand).toBe('/compact-kimi');

    // 重复 upsert 幂等更新（不报「配置已存在」）
    const again = await adminGql<{ upsertHarnessConfig: HarnessConfigData }>(
      UPSERT_HARNESS_CONFIG,
      { harnessKey: 'kimi_code', compactCommand: '/compact' },
      token,
    );
    expect(again.errors).toBeUndefined();
    expect(again.data!.upsertHarnessConfig.compactCommand).toBe('/compact');
  }, 30_000);
});
