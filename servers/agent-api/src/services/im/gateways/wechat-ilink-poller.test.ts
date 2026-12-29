import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ getUpdates: vi.fn() }));
vi.mock('../im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ getUpdates: (...a: unknown[]) => mocks.getUpdates(...a) }),
}));
import { WechatIlinkPoller } from './wechat-ilink-poller.js';

describe('WechatIlinkPoller 游标持久化边界', () => {
  beforeEach(() => vi.clearAllMocks());

  it('onMessages 成功后前移游标；失败时不前移游标', async () => {
    const saved: Array<string | null> = [];
    let calls = 0;
    mocks.getUpdates.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return { ok: true, messages: [{ message_id: 'm1' }], nextCursor: 'c2' };
      return { ok: false, messages: [], nextCursor: 'c2' };
    });
    const onMessages = vi.fn(async () => undefined);
    const poller = new WechatIlinkPoller(
      { _id: 'c1', platform: 'WECHAT', mode: 'ILINK_POLLING', publicConfig: {} },
      { botToken: 'bt' },
      { getCursor: async () => 'c1', saveCursor: async (c) => { saved.push(c); }, onMessages },
    );
    poller.start();
    await vi.waitFor(() => expect(saved).toContain('c2'));
    await poller.stop();
    expect(onMessages).toHaveBeenCalledWith([{ message_id: 'm1' }]);

    const saved2: Array<string | null> = [];
    let calls2 = 0;
    mocks.getUpdates.mockImplementation(async () => {
      calls2 += 1;
      if (calls2 === 1) return { ok: true, messages: [{ message_id: 'm2' }], nextCursor: 'c3' };
      return { ok: false, messages: [], nextCursor: 'c3' };
    });
    const failing = vi.fn(async () => { throw new Error('db down'); });
    const poller2 = new WechatIlinkPoller(
      { _id: 'c2', platform: 'WECHAT', mode: 'ILINK_POLLING', publicConfig: {} },
      { botToken: 'bt' },
      { getCursor: async () => 'c1', saveCursor: async (c) => { saved2.push(c); }, onMessages: failing },
    );
    poller2.start();
    await vi.waitFor(() => expect(failing).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    await poller2.stop();
    expect(saved2).toEqual([]);
  });
});
