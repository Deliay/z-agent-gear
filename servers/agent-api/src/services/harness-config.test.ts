import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../models/harness-config.js', () => ({
  HarnessConfig: {
    findOne: vi.fn(),
  },
}));

import { HarnessConfig } from '../models/harness-config.js';
import {
  DEFAULT_COMPACT_COMMAND,
  _clearCompactCommandCache,
  resolveCompactCommand,
} from './harness-config.js';

function leanQuery(result: unknown) {
  return { lean: vi.fn().mockResolvedValue(result) } as never;
}

describe('resolveCompactCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _clearCompactCommandCache();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-15T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('T-HCR1: 内置/自定义 harnessKey 均按 harnessKey 读只读镜像值', async () => {
    for (const acp of ['opencode', 'kimi_code', 'deepseek_harness', 'my_agent']) {
      _clearCompactCommandCache();
      vi.mocked(HarnessConfig.findOne).mockReturnValue(
        leanQuery({ compactCommand: `/compact-${acp}` }),
      );
      await expect(resolveCompactCommand(acp)).resolves.toBe(`/compact-${acp}`);
      expect(HarnessConfig.findOne).toHaveBeenCalledWith({ harnessKey: acp });
    }
  });

  it('T-HCR2: 格式非法 key → 默认 /compact 且不查库', async () => {
    await expect(resolveCompactCommand('Bad_Key')).resolves.toBe(DEFAULT_COMPACT_COMMAND);
    expect(DEFAULT_COMPACT_COMMAND).toBe('/compact');
    expect(HarnessConfig.findOne).not.toHaveBeenCalled();
  });

  it('T-HCR2b: 镜像无配置行 → 默认 /compact', async () => {
    vi.mocked(HarnessConfig.findOne).mockReturnValue(leanQuery(null));
    await expect(resolveCompactCommand('opencode')).resolves.toBe(DEFAULT_COMPACT_COMMAND);
  });

  it('T-HCR3: 60s 缓存：第二次调用无 DB 查询；过期后重新查询', async () => {
    vi.mocked(HarnessConfig.findOne).mockReturnValue(leanQuery({ compactCommand: '/cached' }));

    await resolveCompactCommand('opencode');
    await resolveCompactCommand('opencode');
    expect(HarnessConfig.findOne).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_001);
    vi.mocked(HarnessConfig.findOne).mockReturnValue(leanQuery({ compactCommand: '/fresh' }));
    await expect(resolveCompactCommand('opencode')).resolves.toBe('/fresh');
    expect(HarnessConfig.findOne).toHaveBeenCalledTimes(2);
  });

  it('T-HCR3b: 查询失败不缓存（下次重试）', async () => {
    vi.mocked(HarnessConfig.findOne).mockReturnValueOnce({
      lean: vi.fn().mockRejectedValue(new Error('mongo down')),
    } as never);
    await expect(resolveCompactCommand('opencode')).resolves.toBe(DEFAULT_COMPACT_COMMAND);

    vi.mocked(HarnessConfig.findOne).mockReturnValue(leanQuery({ compactCommand: '/recovered' }));
    await expect(resolveCompactCommand('opencode')).resolves.toBe('/recovered');
    expect(HarnessConfig.findOne).toHaveBeenCalledTimes(2);
  });

  it('T-HCR4: 合法 key 归一后查询 harnessKey；自定义 key 同构', async () => {
    vi.mocked(HarnessConfig.findOne).mockReturnValue(leanQuery(null));
    await resolveCompactCommand('claude_code');
    expect(HarnessConfig.findOne).toHaveBeenCalledWith({ harnessKey: 'claude_code' });
  });
});
