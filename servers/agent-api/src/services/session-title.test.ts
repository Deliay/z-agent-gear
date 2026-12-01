import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: {
    find: vi.fn(),
  },
}));

import { Session } from '../models/session.js';
import { enrichSessionTitles } from './session-title.js';

const OID_A = '64b000000000000000000001';
const OID_B = '64b000000000000000000002';

function mockTitles(rows: Array<{ _id: string; title?: string | null }>) {
  vi.mocked(Session.find).mockReturnValue({
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(rows),
    }),
  } as never);
}

describe('enrichSessionTitles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-SR10 批量回填 sessionTitle：一次查询且按 sessionId 映射标题', async () => {
    mockTitles([
      { _id: OID_A, title: '重构会话' },
      { _id: OID_B, title: '接口优化' },
    ]);

    const enriched = await enrichSessionTitles([
      { id: 'r1', sessionId: OID_A },
      { id: 'r2', sessionId: OID_B },
      { id: 'r3', sessionId: OID_A },
    ]);

    expect(Session.find).toHaveBeenCalledTimes(1);
    expect(Session.find).toHaveBeenCalledWith({ _id: { $in: [OID_A, OID_B] } });
    expect(enriched).toEqual([
      { id: 'r1', sessionId: OID_A, sessionTitle: '重构会话' },
      { id: 'r2', sessionId: OID_B, sessionTitle: '接口优化' },
      { id: 'r3', sessionId: OID_A, sessionTitle: '重构会话' },
    ]);
  });

  it('T-SR10 会话已删除 / 标题缺失 / 非法 id 统一补 null', async () => {
    mockTitles([{ _id: OID_A, title: null }]);

    const enriched = await enrichSessionTitles([
      { id: 'r1', sessionId: OID_A },
      { id: 'r2', sessionId: OID_B },
      { id: 'r3', sessionId: 'not-an-object-id' },
    ]);

    expect(enriched.map((item) => item.sessionTitle)).toEqual([null, null, null]);
  });

  it('T-SR10 空列表 / 全部非法 id 不访问 sessions 集合', async () => {
    await expect(enrichSessionTitles([])).resolves.toEqual([]);
    await expect(enrichSessionTitles([{ id: 'r1', sessionId: 'nope' }])).resolves.toEqual([
      { id: 'r1', sessionId: 'nope', sessionTitle: null },
    ]);
    expect(Session.find).not.toHaveBeenCalled();
  });
});
