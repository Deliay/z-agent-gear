import { describe, it, expect, vi, beforeEach } from 'vitest';
const h = vi.hoisted(() => ({ redis: { set: vi.fn(), getdel: vi.fn() } }));
vi.mock('../middleware/redis.js', () => ({ getRedisClient: () => h.redis }));
vi.mock('../observability/logger.js', () => ({ logger: { child: () => ({ info: vi.fn() }) } }));
import { consumePtyToken, issuePtyToken } from './pty-token.js';

const base = { userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: 's', controllerId: 'c', cwd: '/r', ptyId: 's:p' };
describe('pty-token 启动模式扩展', () => {
  beforeEach(() => { vi.clearAllMocks(); h.redis.set.mockResolvedValue('OK'); });
  it('TUI_ATTACH 携带 command/takeoverPtyId/launchMode；审计不泄漏 token/command', async () => {
    const issued = await issuePtyToken({ ...base, launchMode: 'TUI_ATTACH', command: ['cli', '--secret-arg'] } as never);
    const payload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({ launchMode: 'TUI_ATTACH', takeoverPtyId: 's:p', command: ['cli', '--secret-arg'] });
    expect(JSON.stringify(issued)).not.toContain('--secret-arg');
  });
  it('PTY_CLI 不允许 command；SHELL 兼容旧 claims 缺省', async () => {
    await expect(issuePtyToken({ ...base, launchMode: 'PTY_CLI', command: ['x'] } as never)).rejects.toThrow('invalid pty token claims');
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(base));
    await expect(consumePtyToken('old')).resolves.toEqual(base);
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify({ ...base, launchMode: 'PTY_CLI' }));
    await expect(consumePtyToken('cli')).resolves.toMatchObject({ launchMode: 'PTY_CLI' });
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify({ ...base, launchMode: 'PTY_CLI', command: ['x'] }));
    await expect(consumePtyToken('bad')).resolves.toBeNull();
  });
});
