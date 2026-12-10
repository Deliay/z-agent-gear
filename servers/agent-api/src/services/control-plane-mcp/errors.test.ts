import { describe, it, expect } from 'vitest';
import { ControlPlaneError, toToolError } from './errors.js';

describe('T-CPMCP5 工具错误映射', () => {
  it('global workspace is read-only → READ_ONLY_WORKSPACE', () => {
    expect(toToolError(new Error('global workspace is read-only')).code).toBe(
      'READ_ONLY_WORKSPACE',
    );
  });

  it('Session not found / session is ended / revert in progress → SESSION_NOT_FOUND', () => {
    expect(toToolError(new Error('Session not found')).code).toBe('SESSION_NOT_FOUND');
    expect(toToolError(new Error('session is ended')).code).toBe('SESSION_NOT_FOUND');
    expect(toToolError(new Error('revert in progress')).code).toBe('SESSION_NOT_FOUND');
  });

  it('工作区不存在/不属于控制器 → WORKSPACE_NOT_FOUND', () => {
    expect(toToolError(new Error('Workspace not found')).code).toBe('WORKSPACE_NOT_FOUND');
  });

  it('未知/其余 → INTERNAL_ERROR，ControlPlaneError 原样返回', () => {
    expect(toToolError(new Error('boom')).code).toBe('INTERNAL_ERROR');
    const original = new ControlPlaneError('RESOURCE_NOT_FOUND');
    expect(toToolError(original)).toBe(original);
  });
});
