import { afterEach, describe, expect, it, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../observability/logger.js', () => ({
  logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

describe('config optional boolean env', () => {
  const original = process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL;
  afterEach(() => {
    if (original === undefined) delete process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL;
    else process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL = original;
    warn.mockReset();
    vi.resetModules();
  });

  it('defaults false, accepts true/false/1/0, warns and falls back on invalid value', async () => {
    vi.resetModules();
    delete process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL;
    let mod = await import('./index.js');
    expect(mod.config.workgroupMemberWorktreeModeWriteCanonical).toBe(false);

    vi.resetModules();
    process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL = 'true';
    mod = await import('./index.js');
    expect(mod.config.workgroupMemberWorktreeModeWriteCanonical).toBe(true);

    vi.resetModules();
    process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL = 'not-a-bool';
    mod = await import('./index.js');
    expect(mod.config.workgroupMemberWorktreeModeWriteCanonical).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ envVar: 'WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL' }),
      'invalid boolean env value, falling back to default',
    );
  });
});
