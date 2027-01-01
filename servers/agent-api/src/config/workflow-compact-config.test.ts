import { afterEach, describe, expect, it, vi } from 'vitest';

const ENV_KEYS = [
  'WORKFLOW_COMPACT_IDLE_FALLBACK_MS',
  'WORKFLOW_COMPACT_ACTIVITY_WATCH_MS',
  'WORKFLOW_COMPACT_FLOW_TTL_MS',
] as const;
const originals: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) originals[key] = process.env[key];

function restoreEnv() {
  for (const key of ENV_KEYS) {
    const original = originals[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
}

afterEach(() => {
  vi.resetModules();
  restoreEnv();
});

describe('workflow compact config strict env parsing (Issue #946)', () => {
  it('defaults to 5000ms idle fallback / 20000ms activity watch / 300000ms flow ttl', async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.workflowCompactIdleFallbackMs).toBe(5_000);
    expect(config.workflowCompactActivityWatchMs).toBe(20_000);
    expect(config.workflowCompactFlowTtlMs).toBe(300_000);
  });

  it('treats blank values as defaults and accepts explicit positive integers', async () => {
    process.env.WORKFLOW_COMPACT_IDLE_FALLBACK_MS = '   ';
    process.env.WORKFLOW_COMPACT_ACTIVITY_WATCH_MS = '15000';
    process.env.WORKFLOW_COMPACT_FLOW_TTL_MS = '600000';
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.workflowCompactIdleFallbackMs).toBe(5_000);
    expect(config.workflowCompactActivityWatchMs).toBe(15_000);
    expect(config.workflowCompactFlowTtlMs).toBe(600_000);
  });

  it.each(['0', '-1', '1.5', 'abc'])('fails fast on invalid env value %s', async (bad) => {
    for (const key of ENV_KEYS) {
      restoreEnv();
      process.env[key] = bad;
      vi.resetModules();
      await expect(import('./index.js')).rejects.toThrow(`Invalid ${key}`);
    }
  });
});
