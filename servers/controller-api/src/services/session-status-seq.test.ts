import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: {
    findOneAndUpdate: vi.fn(),
  },
}));

import { Session } from '../models/session.js';
import { nextStatusSeq } from './session-status-seq.js';

const findOneAndUpdate = vi.mocked(Session.findOneAndUpdate);

describe('nextStatusSeq（T-NTC1：statusSeq 源头分配）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('并发自增不重号：10 次并发得到 1..10', async () => {
    let counter = 0;
    findOneAndUpdate.mockImplementation((async () => {
      // 模拟 Mongo $inc 的原子性：每次调用拿到唯一递增值
      counter += 1;
      return { statusSeq: counter };
    }) as never);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => nextStatusSeq('sess-1')),
    );

    expect(results).toHaveLength(10);
    expect([...results].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(findOneAndUpdate).toHaveBeenCalledTimes(10);
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'sess-1' },
      { $inc: { statusSeq: 1 } },
      { new: true, projection: { statusSeq: 1 } },
    );
  });

  it('文档不存在（已删除）返回 null', async () => {
    findOneAndUpdate.mockResolvedValue(null as never);
    await expect(nextStatusSeq('missing')).resolves.toBeNull();
  });

  it('返回值缺失 / 非数值时返回 null（宁漏勿重）', async () => {
    findOneAndUpdate.mockResolvedValue({} as never);
    await expect(nextStatusSeq('sess-1')).resolves.toBeNull();

    findOneAndUpdate.mockResolvedValue({ statusSeq: Number.NaN } as never);
    await expect(nextStatusSeq('sess-1')).resolves.toBeNull();
  });

  it('空 sessionId 直接返回 null 且不查库', async () => {
    await expect(nextStatusSeq('')).resolves.toBeNull();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});
