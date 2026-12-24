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

describe('config cloudControllerDestroyTimeoutMs (T-845-CFG1~3)', () => {
  const KEY = 'CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS';
  const original = process.env[KEY];

  afterEach(() => {
    if (original === undefined) delete process.env[KEY];
    else process.env[KEY] = original;
    vi.resetModules();
  });

  it('defaults to 180000 when missing or blank; keeps other timeouts at baseline', async () => {
    delete process.env[KEY];
    vi.resetModules();
    let { config } = await import('./index.js');
    expect(config.cloudControllerDestroyTimeoutMs).toBe(180_000);
    expect(config.cloudHostSetupStepTimeoutMs).toBe(600_000);

    process.env[KEY] = '   ';
    vi.resetModules();
    ({ config } = await import('./index.js'));
    expect(config.cloudControllerDestroyTimeoutMs).toBe(180_000);
  });

  it('reads a positive integer override', async () => {
    process.env[KEY] = '90000';
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.cloudControllerDestroyTimeoutMs).toBe(90_000);
  });

  it('falls back to 180000 on invalid values (non-number/zero/negative/decimal)', async () => {
    for (const value of ['abc', '0', '-1', '1.5']) {
      process.env[KEY] = value;
      vi.resetModules();
      const { config } = await import('./index.js');
      expect(config.cloudControllerDestroyTimeoutMs, value).toBe(180_000);
    }
  });
});

describe('config reconcile and distributed lock additions', () => {
  const keys = [
    'CLOUD_HOST_RECONCILE_INTERVAL_MS',
    'CLOUD_HOST_RECONCILE_AFTER_MS',
    'CLOUD_HOST_RECONCILE_BATCH_SIZE',
    'DISTRIBUTED_LOCK_TTL_MS',
    'DISTRIBUTED_LOCK_RENEW_INTERVAL_MS',
    'DISTRIBUTED_LOCK_WAIT_MS',
    'DISTRIBUTED_LOCK_CALLBACK_WAIT_MS',
    'MODEL_REFRESH_PENDING_TTL_MS',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  for (const key of keys) saved[key] = process.env[key];

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    vi.resetModules();
  });

  it('applies defaults and reads overrides, allowing <=0 reconcile interval to disable', async () => {
    for (const key of keys) delete process.env[key];
    vi.resetModules();
    let { config } = await import('./index.js');
    expect(config.cloudHostReconcileIntervalMs).toBe(60_000);
    expect(config.cloudHostReconcileAfterMs).toBe(120_000);
    expect(config.cloudHostReconcileBatchSize).toBe(50);
    expect(config.distributedLockTtlMs).toBe(30_000);
    expect(config.distributedLockRenewIntervalMs).toBe(10_000);
    expect(config.distributedLockWaitMs).toBe(30_000);
    expect(config.distributedLockCallbackWaitMs).toBe(4_000);
    expect(config.modelRefreshPendingTtlMs).toBe(300_000);

    process.env.CLOUD_HOST_RECONCILE_INTERVAL_MS = '0';
    process.env.CLOUD_HOST_RECONCILE_AFTER_MS = '5000';
    process.env.CLOUD_HOST_RECONCILE_BATCH_SIZE = '7';
    process.env.DISTRIBUTED_LOCK_TTL_MS = '12000';
    process.env.DISTRIBUTED_LOCK_RENEW_INTERVAL_MS = '4000';
    process.env.DISTRIBUTED_LOCK_WAIT_MS = '9000';
    process.env.DISTRIBUTED_LOCK_CALLBACK_WAIT_MS = '2500';
    process.env.MODEL_REFRESH_PENDING_TTL_MS = '60000';
    vi.resetModules();
    ({ config } = await import('./index.js'));
    expect(config.cloudHostReconcileIntervalMs).toBe(0);
    expect(config.cloudHostReconcileAfterMs).toBe(5000);
    expect(config.cloudHostReconcileBatchSize).toBe(7);
    expect(config.distributedLockTtlMs).toBe(12000);
    expect(config.distributedLockRenewIntervalMs).toBe(4000);
    expect(config.distributedLockWaitMs).toBe(9000);
    expect(config.distributedLockCallbackWaitMs).toBe(2500);
    expect(config.modelRefreshPendingTtlMs).toBe(60000);

    process.env.CLOUD_HOST_RECONCILE_INTERVAL_MS = '-5';
    vi.resetModules();
    expect((await import('./index.js')).config.cloudHostReconcileIntervalMs).toBe(-5);
  });

  it('fails fast on invalid explicit values', async () => {
    const cases: Array<[string, string]> = [
      ['CLOUD_HOST_RECONCILE_INTERVAL_MS', 'abc'],
      ['CLOUD_HOST_RECONCILE_INTERVAL_MS', '1.5'],
      ['CLOUD_HOST_RECONCILE_AFTER_MS', '0'],
      ['CLOUD_HOST_RECONCILE_BATCH_SIZE', '-1'],
      ['DISTRIBUTED_LOCK_TTL_MS', 'abc'],
      ['DISTRIBUTED_LOCK_RENEW_INTERVAL_MS', '0'],
      ['DISTRIBUTED_LOCK_WAIT_MS', '-2'],
      ['DISTRIBUTED_LOCK_CALLBACK_WAIT_MS', '1.5'],
      ['MODEL_REFRESH_PENDING_TTL_MS', '0'],
    ];
    for (const [key, value] of cases) {
      for (const other of keys) delete process.env[other];
      process.env[key] = value;
      vi.resetModules();
      let error: unknown;
      try {
        await import('./index.js');
      } catch (err) {
        error = err;
      }
      expect(error, `${key}=${value}`).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(key);
    }
  });
});
