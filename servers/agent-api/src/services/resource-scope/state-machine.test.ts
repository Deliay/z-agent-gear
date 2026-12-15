import { describe, it, expect } from 'vitest';
import {
  deriveCanRelease,
  deriveCanRetryRelease,
  deriveResourceUnreleased,
  deriveRuntimeProjection,
  isValidScopeId,
  nextStaleBindingMerge,
  resolveDefaultIsolationMode,
  resolveRetryMode,
  type StaleBindingLike,
} from './state-machine.js';
import type { ResourceScopeStatus } from '../../models/resource-scope.js';

const ALL_STATUSES: ResourceScopeStatus[] = [
  'NONE',
  'PROVISIONING',
  'ACTIVE',
  'DEGRADED',
  'RELEASING',
  'RELEASED',
  'RELEASE_FAILED',
];

const failedBinding: StaleBindingLike = {
  controllerId: 'a'.repeat(24),
  generation: 1,
  status: 'RELEASE_FAILED',
  error: 'CONTROLLER_OFFLINE',
  recordedAt: new Date('2026-12-14T00:00:00Z'),
};
const releasedBinding: StaleBindingLike = {
  controllerId: 'b'.repeat(24),
  generation: 2,
  status: 'RELEASED',
  error: null,
  recordedAt: new Date('2026-12-14T01:00:00Z'),
};

describe('resource scope state machine（T-WFRS1）', () => {
  it('resourceUnreleased 全状态 × staleBindings 组合', () => {
    const unreleased = new Set(['PROVISIONING', 'ACTIVE', 'DEGRADED', 'RELEASING', 'RELEASE_FAILED']);
    for (const status of ALL_STATUSES) {
      expect(deriveResourceUnreleased(status, []), status).toBe(unreleased.has(status));
      if (status === 'RELEASED') {
        expect(deriveResourceUnreleased(status, [releasedBinding])).toBe(false);
      } else {
        expect(deriveResourceUnreleased(status, [failedBinding])).toBe(true);
      }
      expect(deriveResourceUnreleased(status, [releasedBinding])).toBe(unreleased.has(status));
    }
  });

  it('canRelease 仅 ACTIVE / DEGRADED', () => {
    for (const status of ALL_STATUSES) {
      expect(deriveCanRelease(status), status).toBe(status === 'ACTIVE' || status === 'DEGRADED');
    }
  });

  it('canRetryRelease 口径（RELEASE_FAILED 或 ACTIVE/DEGRADED + 失败旧绑定）', () => {
    for (const status of ALL_STATUSES) {
      const expected =
        status === 'RELEASE_FAILED' ||
        ((status === 'ACTIVE' || status === 'DEGRADED') && true);
      expect(deriveCanRetryRelease(status, [failedBinding]), status).toBe(expected);
      expect(deriveCanRetryRelease(status, [releasedBinding]), status).toBe(
        status === 'RELEASE_FAILED',
      );
      expect(deriveCanRetryRelease(status, []), status).toBe(status === 'RELEASE_FAILED');
    }
  });

  it('runtime 仅 ACTIVE 且非空时透出，不暴露路径字段', () => {
    expect(
      deriveRuntimeProjection({
        status: 'ACTIVE',
        runtime: { cgroupV2: true, dockerProxy: false, tmpPath: '/secret', proxySocket: '/secret.sock' },
      }),
    ).toEqual({ cgroupV2: true, dockerProxy: false });
    expect(
      deriveRuntimeProjection({
        status: 'DEGRADED',
        runtime: { cgroupV2: true, dockerProxy: true },
      }),
    ).toBeNull();
    expect(deriveRuntimeProjection({ status: 'ACTIVE', runtime: null })).toBeNull();
  });

  it('默认隔离模式：云电脑 SUB_WORKER，非云电脑 SHARED', () => {
    expect(resolveDefaultIsolationMode({ type: 'cloud' })).toBe('SUB_WORKER');
    expect(resolveDefaultIsolationMode({ type: 'local' })).toBe('SHARED');
    expect(resolveDefaultIsolationMode({ type: 'github' })).toBe('SHARED');
    expect(resolveDefaultIsolationMode(null)).toBe('SHARED');
  });

  it('scopeId 仅接受 ObjectId hex', () => {
    expect(isValidScopeId('a'.repeat(24))).toBe(true);
    expect(isValidScopeId('ABCDEF'.padEnd(24, '0'))).toBe(false);
    expect(isValidScopeId('../../etc')).toBe(false);
    expect(isValidScopeId('a'.repeat(23))).toBe(false);
    expect(isValidScopeId(undefined)).toBe(false);
  });

  it('旧绑定合并按 controllerId+generation 去重更新', () => {
    const merged = nextStaleBindingMerge([failedBinding], {
      ...failedBinding,
      status: 'RELEASED',
      error: null,
    });
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe('RELEASED');
    expect(merged[0].error).toBeNull();
    const added = nextStaleBindingMerge(merged, releasedBinding);
    expect(added).toHaveLength(2);
    expect(added[1].controllerId).toBe(releasedBinding.controllerId);
  });

  it('retry 模式解析', () => {
    expect(resolveRetryMode('RELEASE_FAILED', [])).toBe('FULL');
    expect(resolveRetryMode('ACTIVE', [failedBinding])).toBe('STALE_ONLY');
    expect(resolveRetryMode('DEGRADED', [failedBinding])).toBe('STALE_ONLY');
    expect(resolveRetryMode('ACTIVE', [releasedBinding])).toBe('INVALID');
    expect(resolveRetryMode('RELEASED', [])).toBe('INVALID');
  });
});
