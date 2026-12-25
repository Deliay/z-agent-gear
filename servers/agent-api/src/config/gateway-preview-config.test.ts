import { afterEach, describe, expect, it, vi } from 'vitest';

const KEYS = [
  'GATEWAY_PREVIEW_SECRET',
  'GATEWAY_PREVIEW_TOKEN_TTL_SECONDS',
  'GATEWAY_WS_HANDSHAKE_TIMEOUT_MS',
  'GATEWAY_WS_IDLE_TIMEOUT_MS',
  'GATEWAY_WS_MAX_PER_CONTROLLER',
  'GATEWAY_MAX_RESPONSE_BYTES',
] as const;

const saved: Record<string, string | undefined> = {};
for (const key of KEYS) saved[key] = process.env[key];

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.resetModules();
});

describe('gateway preview config (Issue #891)', () => {
  it('defaults for preview/ws/response limits', async () => {
    for (const key of KEYS) delete process.env[key];
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.gatewayPreviewSecret).toBe('');
    expect(config.gatewayPreviewTokenTtlSeconds).toBe(7200);
    expect(config.gatewayWsHandshakeTimeoutMs).toBe(5000);
    expect(config.gatewayWsIdleTimeoutMs).toBe(600_000);
    expect(config.gatewayWsMaxPerController).toBe(16);
    expect(config.gatewayMaxResponseBytes).toBe(20 * 1024 * 1024);
  });

  it('reads explicit overrides', async () => {
    process.env.GATEWAY_PREVIEW_SECRET = 'explicit-secret';
    process.env.GATEWAY_PREVIEW_TOKEN_TTL_SECONDS = '60';
    process.env.GATEWAY_WS_HANDSHAKE_TIMEOUT_MS = '1234';
    process.env.GATEWAY_WS_IDLE_TIMEOUT_MS = '4321';
    process.env.GATEWAY_WS_MAX_PER_CONTROLLER = '3';
    process.env.GATEWAY_MAX_RESPONSE_BYTES = '1024';
    vi.resetModules();
    const { config } = await import('./index.js');
    expect(config.gatewayPreviewSecret).toBe('explicit-secret');
    expect(config.gatewayPreviewTokenTtlSeconds).toBe(60);
    expect(config.gatewayWsHandshakeTimeoutMs).toBe(1234);
    expect(config.gatewayWsIdleTimeoutMs).toBe(4321);
    expect(config.gatewayWsMaxPerController).toBe(3);
    expect(config.gatewayMaxResponseBytes).toBe(1024);
  });

  it.each(KEYS.slice(1))('fails fast on invalid %s', async (key) => {
    for (const other of KEYS) delete process.env[other];
    process.env[key] = '0';
    vi.resetModules();
    await expect(import('./index.js')).rejects.toThrow(key);
  });
});
