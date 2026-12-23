import { afterEach, describe, expect, it, vi } from 'vitest';

const originalLease = process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS;
const originalInterval = process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS;

afterEach(() => {
  vi.resetModules();
  if (originalLease === undefined) delete process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS;
  else process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS = originalLease;
  if (originalInterval === undefined) delete process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS;
  else process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS = originalInterval;
});

describe('workflow concurrency config strict env parsing (Issue #882)', () => {
  it('defaults to 120000ms lease and 10000ms reconcile interval', async () => {
    delete process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS;
    delete process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS;
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.workflowDequeueClaimLeaseMs).toBe(120_000);
    expect(config.workflowConcurrencyReconcileIntervalMs).toBe(10_000);
  });

  it('accepts explicit positive integers', async () => {
    process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS = '60000';
    process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS = '5000';
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.workflowDequeueClaimLeaseMs).toBe(60_000);
    expect(config.workflowConcurrencyReconcileIntervalMs).toBe(5_000);
  });

  it.each(['0', '-1', '1.5', 'abc'])('fails fast on invalid env value %s', async (bad) => {
    process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS = bad;
    vi.resetModules();
    await expect(import('./index.js')).rejects.toThrow('Invalid WORKFLOW_DEQUEUE_CLAIM_LEASE_MS');
    if (originalLease === undefined) delete process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS;
    else process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS = originalLease;
    process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS = bad;
    vi.resetModules();
    await expect(import('./index.js')).rejects.toThrow(
      'Invalid WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS',
    );
  });
});
