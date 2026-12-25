import { afterEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  derivePreviewSigningKey,
  signGatewayPreviewToken,
  verifyGatewayPreviewToken,
} from './gateway-preview-token.js';
import { config } from '../config/index.js';
import { buildGatewayBasePath, buildGatewayEndpoint } from './gateway-endpoint.js';

const BASE_INPUT = {
  userId: 'user-1',
  tenantId: 'tenant-1',
  workspaceId: 'ws-1',
  controllerId: 'ctrl-1',
  gatewayName: 'app-main',
  sessionId: 'sess-1',
};

const EXPECTED = {
  userId: 'user-1',
  tenantId: 'tenant-1',
  workspaceId: 'ws-1',
  controllerId: 'ctrl-1',
  gatewayName: 'app-main',
};

afterEach(() => {
  vi.useRealTimers();
});

describe('gateway-preview-token', () => {
  it('signs and verifies a bound preview token with same-origin basePath/endpoint', () => {
    const result = signGatewayPreviewToken(BASE_INPUT);
    expect(result.token).toBeTruthy();
    expect(result.previewNonce).toMatch(/^[a-f0-9]{32}$/);
    expect(result.basePath).toBe(buildGatewayBasePath('ctrl-1', 'app-main'));
    expect(result.endpoint).toBe(buildGatewayEndpoint(config.publicBaseUrl, 'ctrl-1', 'app-main'));
    expect(Date.parse(result.expiresAt)).toBeGreaterThan(Date.now());

    const claims = verifyGatewayPreviewToken(result.token, EXPECTED);
    expect(claims).toMatchObject({
      typ: 'gateway-preview',
      sub: 'user-1',
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      controllerId: 'ctrl-1',
      gatewayName: 'app-main',
      sessionId: 'sess-1',
      previewNonce: result.previewNonce,
    });
  });

  it('issues a fresh random previewNonce per call', () => {
    const a = signGatewayPreviewToken(BASE_INPUT);
    const b = signGatewayPreviewToken(BASE_INPUT);
    expect(a.previewNonce).not.toBe(b.previewNonce);
  });

  it('rejects expired tokens', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const { token } = signGatewayPreviewToken(BASE_INPUT);
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z').getTime() + (config.gatewayPreviewTokenTtlSeconds + 1) * 1000);
    expect(() => verifyGatewayPreviewToken(token, EXPECTED)).toThrow();
  });

  it('rejects a normal login JWT (key isolation + typ check)', () => {
    const loginToken = jwt.sign({ userId: 'user-1' }, config.jwtSecret, { expiresIn: '1h' });
    expect(() => verifyGatewayPreviewToken(loginToken, EXPECTED)).toThrow();
  });

  it('derives a separate signing key from jwtSecret unless explicit secret is provided', () => {
    const derived = derivePreviewSigningKey('jwt-secret', '');
    expect(derived).toBeTruthy();
    expect(derived).not.toBe('jwt-secret');
    expect(derivePreviewSigningKey('jwt-secret', '')).toBe(derived);
    expect(derivePreviewSigningKey('jwt-secret', 'explicit')).toBe('explicit');
  });

  it('rejects cross-user / cross-tenant / cross-workspace / cross-controller / cross-gateway reuse', () => {
    const { token } = signGatewayPreviewToken(BASE_INPUT);
    const variants = [
      { ...EXPECTED, userId: 'user-2' },
      { ...EXPECTED, tenantId: 'tenant-2' },
      { ...EXPECTED, workspaceId: 'ws-2' },
      { ...EXPECTED, controllerId: 'ctrl-2' },
      { ...EXPECTED, gatewayName: 'app-other' },
      { ...EXPECTED, workspaceId: null },
    ];
    for (const expected of variants) {
      expect(() => verifyGatewayPreviewToken(token, expected)).toThrow();
    }
  });

  it('matches workspaceId null exactly', () => {
    const { token } = signGatewayPreviewToken({ ...BASE_INPUT, workspaceId: null, sessionId: null });
    const claims = verifyGatewayPreviewToken(token, { ...EXPECTED, workspaceId: null });
    expect(claims.workspaceId).toBeNull();
    expect(claims.sessionId).toBeNull();
    expect(() => verifyGatewayPreviewToken(token, { ...EXPECTED, workspaceId: 'ws-1' })).toThrow();

    const { token: withWorkspace } = signGatewayPreviewToken(BASE_INPUT);
    expect(() => verifyGatewayPreviewToken(withWorkspace, { ...EXPECTED, workspaceId: null })).toThrow();
  });
});
