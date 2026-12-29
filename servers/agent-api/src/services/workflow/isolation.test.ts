import { describe, it, expect } from 'vitest';
import { resolveWorkflowIsolationMode } from './isolation.js';

const base = {
  creationOrigin: 'USER' as const,
  source: 'CONFIGURED' as const,
  requestedIsolationMode: undefined,
  configuredPreference: 'SUB_WORKER_PREFERRED' as const,
  controllerSupportsResourceScope: true,
};

describe('resolveWorkflowIsolationMode（T-WCIP-ISO1）', () => {
  it('USER + CONFIGURED 未显式：SUB_WORKER_PREFERRED + 支持 → SUB_WORKER（CONFIGURED_PREFERENCE）', () => {
    expect(resolveWorkflowIsolationMode(base)).toEqual({
      isolationMode: 'SUB_WORKER',
      resolutionSource: 'CONFIGURED_PREFERENCE',
    });
  });

  it('USER + CONFIGURED 未显式：SUB_WORKER_PREFERRED + 不支持/缺失 → 直接 SHARED（CONFIGURED_CAPABILITY_FALLBACK）', () => {
    for (const supported of [false, undefined, null]) {
      expect(
        resolveWorkflowIsolationMode({ ...base, controllerSupportsResourceScope: supported as never }),
      ).toEqual({ isolationMode: 'SHARED', resolutionSource: 'CONFIGURED_CAPABILITY_FALLBACK' });
    }
  });

  it('USER + CONFIGURED 未显式：偏好 SHARED 恒 SHARED（CONFIGURED_PREFERENCE），不依赖能力', () => {
    for (const supported of [true, false, undefined]) {
      expect(
        resolveWorkflowIsolationMode({
          ...base,
          configuredPreference: 'SHARED',
          controllerSupportsResourceScope: supported as never,
        }),
      ).toEqual({ isolationMode: 'SHARED', resolutionSource: 'CONFIGURED_PREFERENCE' });
    }
  });

  it('存量缺失/null 偏好按默认 SUB_WORKER_PREFERRED 解析', () => {
    for (const preference of [undefined, null, 'UNKNOWN']) {
      expect(
        resolveWorkflowIsolationMode({ ...base, configuredPreference: preference as never }),
      ).toEqual({ isolationMode: 'SUB_WORKER', resolutionSource: 'CONFIGURED_PREFERENCE' });
    }
  });

  it('显式 isolationMode 始终优先于偏好与能力', () => {
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        requestedIsolationMode: 'SHARED',
        configuredPreference: 'SUB_WORKER_PREFERRED',
        controllerSupportsResourceScope: true,
      }),
    ).toEqual({ isolationMode: 'SHARED', resolutionSource: 'EXPLICIT' });
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        requestedIsolationMode: 'SUB_WORKER',
        configuredPreference: 'SHARED',
        controllerSupportsResourceScope: false,
      }),
    ).toEqual({ isolationMode: 'SUB_WORKER', resolutionSource: 'EXPLICIT' });
  });

  it('USER + TEMPLATE/BLANK 未显式返回 null（DEFAULT），不受偏好影响', () => {
    for (const source of ['TEMPLATE', 'BLANK'] as const) {
      expect(
        resolveWorkflowIsolationMode({
          creationOrigin: 'USER',
          source,
          requestedIsolationMode: null,
          configuredPreference: 'SHARED',
          controllerSupportsResourceScope: true,
        }),
      ).toEqual({ isolationMode: null, resolutionSource: 'DEFAULT' });
    }
  });

  it('USER + TEMPLATE/BLANK 显式仍走 EXPLICIT', () => {
    expect(
      resolveWorkflowIsolationMode({
        creationOrigin: 'USER',
        source: 'BLANK',
        requestedIsolationMode: 'SUB_WORKER',
        configuredPreference: 'SHARED',
        controllerSupportsResourceScope: false,
      }),
    ).toEqual({ isolationMode: 'SUB_WORKER', resolutionSource: 'EXPLICIT' });
  });

  it('ISSUE_TRIGGER + CONFIGURED 按已配置工作流偏好与控制器能力解析', () => {
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        creationOrigin: 'ISSUE_TRIGGER',
      }),
    ).toEqual({ isolationMode: 'SUB_WORKER', resolutionSource: 'CONFIGURED_PREFERENCE' });
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        creationOrigin: 'ISSUE_TRIGGER',
        configuredPreference: 'SHARED',
      }),
    ).toEqual({ isolationMode: 'SHARED', resolutionSource: 'CONFIGURED_PREFERENCE' });
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        creationOrigin: 'ISSUE_TRIGGER',
        controllerSupportsResourceScope: false,
      }),
    ).toEqual({ isolationMode: 'SHARED', resolutionSource: 'CONFIGURED_CAPABILITY_FALLBACK' });
  });

  it('SESSION / AUTOMATION 忽略偏好与显式入参，返回 null 交由既有继承/共享口径', () => {
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        creationOrigin: 'SESSION',
        requestedIsolationMode: 'SUB_WORKER',
      }),
    ).toEqual({ isolationMode: null, resolutionSource: 'SESSION' });
    expect(
      resolveWorkflowIsolationMode({
        ...base,
        creationOrigin: 'AUTOMATION',
        requestedIsolationMode: 'SUB_WORKER',
      }),
    ).toEqual({ isolationMode: null, resolutionSource: 'AUTOMATION' });
  });
});
