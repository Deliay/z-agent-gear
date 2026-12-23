import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const h = vi.hoisted(() => ({
  config: { internalApiToken: 'test-internal-token-123456' },
}));

vi.mock('../config/index.js', () => ({ config: h.config }));

import {
  isInternalBearerAuthorized,
  requireInternalBearer,
  timingSafeEquals,
} from './internal-auth.js';

describe('internal-auth 共享内部 Bearer 鉴权', () => {
  beforeEach(() => {
    h.config.internalApiToken = 'test-internal-token-123456';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('timingSafeEquals', () => {
    it('accepts equal strings', () => {
      expect(timingSafeEquals('same-token', 'same-token')).toBe(true);
    });

    it('rejects different same-length strings and length differences', () => {
      expect(timingSafeEquals('same-token', 'diff-token')).toBe(false);
      expect(timingSafeEquals('short', 'longer-token')).toBe(false);
      expect(timingSafeEquals('', 'non-empty')).toBe(false);
    });
  });

  describe('isInternalBearerAuthorized', () => {
    function reqWith(header?: unknown): Request {
      return { headers: header === undefined ? {} : { authorization: header } } as unknown as Request;
    }

    it('rejects every request when token config is empty', () => {
      h.config.internalApiToken = '';
      expect(isInternalBearerAuthorized(reqWith('Bearer '))).toBe(false);
      expect(isInternalBearerAuthorized(reqWith(''))).toBe(false);
    });

    it('requires a string Bearer header matching the configured token', () => {
      expect(isInternalBearerAuthorized(reqWith())).toBe(false);
      expect(isInternalBearerAuthorized(reqWith(['Bearer test-internal-token-123456']))).toBe(false);
      expect(isInternalBearerAuthorized(reqWith('test-internal-token-123456'))).toBe(false);
      expect(isInternalBearerAuthorized(reqWith('Bearer '))).toBe(false);
      expect(isInternalBearerAuthorized(reqWith('Bearer wrong-token'))).toBe(false);
      expect(isInternalBearerAuthorized(reqWith('Bearer test-internal-token-123456'))).toBe(true);
    });
  });

  describe('requireInternalBearer', () => {
    function mockRes() {
      const res = {
        statusCode: 200,
        body: undefined as unknown,
        status: vi.fn(),
        json: vi.fn(),
      };
      res.status.mockImplementation((code: number) => {
        res.statusCode = code;
        return res;
      });
      res.json.mockImplementation((payload: unknown) => {
        res.body = payload;
        return res;
      });
      return res;
    }

    it.each([
      ['missing header', undefined],
      ['empty bearer', 'Bearer '],
      ['wrong token', 'Bearer wrong-token'],
      ['missing scheme', 'test-internal-token-123456'],
    ])('rejects %s with 401 UNAUTHORIZED and never calls next', (_label, header) => {
      const req = {
        headers: header === undefined ? {} : { authorization: header },
      } as unknown as Request;
      const res = mockRes();
      const next = vi.fn();

      requireInternalBearer(req, res as unknown as Response, next as unknown as NextFunction);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.body).toEqual({ error: 'UNAUTHORIZED' });
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects all requests when config token is empty', () => {
      h.config.internalApiToken = '';
      const req = { headers: { authorization: 'Bearer anything' } } as unknown as Request;
      const res = mockRes();
      const next = vi.fn();

      requireInternalBearer(req, res as unknown as Response, next as unknown as NextFunction);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.body).toEqual({ error: 'UNAUTHORIZED' });
      expect(next).not.toHaveBeenCalled();
    });

    it('calls next for a valid internal bearer token', () => {
      const req = {
        headers: { authorization: 'Bearer test-internal-token-123456' },
      } as unknown as Request;
      const res = mockRes();
      const next = vi.fn();

      requireInternalBearer(req, res as unknown as Response, next as unknown as NextFunction);

      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('never echoes the configured token or Authorization header in the 401 body', () => {
      const req = {
        headers: { authorization: 'Bearer wrong-token-should-not-leak' },
      } as unknown as Request;
      const res = mockRes();
      const next = vi.fn();

      requireInternalBearer(req, res as unknown as Response, next as unknown as NextFunction);

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('wrong-token-should-not-leak');
      expect(serialized).not.toContain(h.config.internalApiToken);
    });
  });
});
