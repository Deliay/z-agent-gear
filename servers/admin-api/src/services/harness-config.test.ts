import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  model: {
    find: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
  },
  workload: {
    find: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('../models/harness-config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/harness-config.js')>();
  return { ...actual, HarnessConfig: h.model };
});

vi.mock('../models/cloud-workload.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/cloud-workload.js')>();
  return { ...actual, CloudWorkload: h.workload };
});

import {
  DEFAULT_COMPACT_COMMAND,
  UNSET_UPDATED_AT,
  HarnessConfigService,
  validateCompactCommand,
} from './harness-config.js';
import { BUILTIN_HARNESS_KEYS, RESERVED_ACP_HARNESS_KEYS } from '../models/harness-config.js';

const service = new HarnessConfigService();

function leanList(value: unknown[]) {
  return { lean: async () => value };
}
function leanOne(value: unknown) {
  return { lean: async () => value };
}

function workload(key: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: `id-${key}`,
    harnessKey: key,
    name: key,
    displayName: key,
    isPreset: (BUILTIN_HARNESS_KEYS as readonly string[]).includes(key),
    ...overrides,
  };
}

describe('harness-config 服务（T-HCA）', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.workload.find.mockReturnValue(leanList([]));
    h.workload.findOne.mockReturnValue(leanOne(null));
  });

  describe('T-HCA1: upsert 校验矩阵', () => {
    function expectInvalid(raw: unknown) {
      expect(() => validateCompactCommand(raw)).toThrow(/^invalid compact command$/);
    }

    it('空串 / 纯空白 / 超 64 字符 / 不以 `/` 开头 → invalid compact command', () => {
      expectInvalid('');
      expectInvalid('   ');
      expectInvalid(`/${'a'.repeat(64)}`);
      expectInvalid('compact');
      expectInvalid('#compact');
      expectInvalid(undefined);
      expectInvalid(null);
      expectInvalid(42);
    });

    it('边界值：单字符 `/` 与 trim 后恰好 64 字符合法', () => {
      expect(validateCompactCommand('/')).toBe('/');
      const atLimit = `/${'a'.repeat(63)}`;
      expect(atLimit).toHaveLength(64);
      expect(validateCompactCommand(`  ${atLimit}  `)).toBe(atLimit);
    });

    it('合法值 upsert 成功：按 harnessKey 落库并返回视图', async () => {
      h.workload.findOne.mockReturnValue(leanOne(workload('opencode')));
      h.model.findOneAndUpdate.mockReturnValue(
        leanOne({
          harnessKey: 'opencode',
          compactCommand: '/trimmed',
          updatedAt: new Date('2026-01-02T03:04:05.000Z'),
        }),
      );

      const view = await service.upsertConfig('opencode', '  /trimmed  ');

      expect(h.model.findOneAndUpdate).toHaveBeenCalledWith(
        { harnessKey: 'opencode' },
        {
          $set: {
            harnessKey: 'opencode',
            compactCommand: '/trimmed',
            tuiAttachCommand: [],
            harnessType: 'OPENCODE',
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      );
      expect(view).toEqual({
        harnessKey: 'opencode',
        displayName: 'opencode',
        source: 'BUILTIN',
        compactCommand: '/trimmed',
        protocolMode: 'ACP',
        tuiAttachCommand: [],
        ptyCliCommand: [],
        hookEnvName: null,
        updatedAt: '2026-01-02T03:04:05.000Z',
      });
    });

    it('非法 compactCommand 在落库前被拒绝（不写库）', async () => {
      await expect(service.upsertConfig('kimi_code', 'no-slash')).rejects.toThrow(
        /^invalid compact command$/,
      );
      expect(h.model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('非法 key → invalid harness key（不写库）', async () => {
      await expect(service.upsertConfig('CLAUDE_CODE' as never, '/compact')).rejects.toThrow(
        /^invalid harness key$/,
      );
      await expect(service.upsertConfig('not-exist', '/compact')).rejects.toThrow(
        /^invalid harness key$/,
      );
      expect(h.model.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('T-HCA2: listConfigs 返回内置 + 自定义全集', () => {
    it('空库：内置三项全量返回并归一为默认 /compact（updatedAt 稳定占位）', async () => {
      h.model.find.mockReturnValue(leanList([]));

      const list = await service.listConfigs();

      expect(h.model.find).toHaveBeenCalledWith({});
      expect(list.map((item) => item.harnessKey)).toEqual([...BUILTIN_HARNESS_KEYS, ...RESERVED_ACP_HARNESS_KEYS]);
      expect(list).toHaveLength(BUILTIN_HARNESS_KEYS.length + RESERVED_ACP_HARNESS_KEYS.length);
      for (const item of list) {
        expect(item).toMatchObject({
          compactCommand: DEFAULT_COMPACT_COMMAND,
          source: 'BUILTIN',
          updatedAt: UNSET_UPDATED_AT,
        });
      }
      expect(UNSET_UPDATED_AT).toBe(new Date(0).toISOString());
    });

    it('部分落库 + 自定义：库内值优先，其余以默认值补齐', async () => {
      h.workload.find.mockReturnValue(
        leanList([workload('kimi_code'), workload('my_agent', { isPreset: false })]),
      );
      h.model.find.mockReturnValue(
        leanList([
          {
            harnessKey: 'kimi_code',
            compactCommand: '/kimi-compact',
            updatedAt: new Date('2026-02-03T04:05:06.000Z'),
          },
        ]),
      );

      const list = await service.listConfigs();
      const byKey = new Map(list.map((item) => [item.harnessKey, item]));

      expect(list.map((item) => item.harnessKey)).toEqual([
        ...BUILTIN_HARNESS_KEYS,
        ...RESERVED_ACP_HARNESS_KEYS,
        'my_agent',
      ]);
      expect(byKey.get('kimi_code')).toEqual({
        harnessKey: 'kimi_code',
        displayName: 'kimi_code',
        source: 'BUILTIN',
        compactCommand: '/kimi-compact',
        protocolMode: 'ACP',
        tuiAttachCommand: [],
        ptyCliCommand: [],
        hookEnvName: null,
        updatedAt: '2026-02-03T04:05:06.000Z',
      });
      expect(byKey.get('my_agent')).toMatchObject({
        source: 'CUSTOM',
        compactCommand: DEFAULT_COMPACT_COMMAND,
      });
      expect(byKey.get('opencode')).toMatchObject({
        compactCommand: DEFAULT_COMPACT_COMMAND,
        updatedAt: UNSET_UPDATED_AT,
      });
    });
  });
});
