import { describe, expect, it } from 'vitest';
import type { ControllerResourceScopeCapabilitiesData } from '@/graphql/types';
import type { ResourceScopeData } from '@/graphql/workflow';
import {
  RESOURCE_SCOPE_POLL_INTERVAL_FAST,
  RESOURCE_SCOPE_POLL_INTERVAL_NORMAL,
  RESOURCE_SCOPE_STATUS_MATRIX,
  canRetryStaleBindingsOnly,
  childKindLabel,
  controllerSupportsResourceScope,
  degradeHint,
  failedStaleBindings,
  isolationModeDescription,
  isolationModeLabel,
  releasedStaleBindings,
  resolveDefaultIsolationMode,
  resolveInstantiateIsolationMode,
  resourceScopeStatusBadge,
  resourceScopeStatusLabel,
  resourceScopeSummary,
  rootPathForScope,
  scopeDegradeReasonText,
  scopePollInterval,
  scopeReleaseErrorText,
  shouldPollScope,
  shouldShowReleaseResource,
  shouldShowResourceScopeDegradeHint,
  shouldShowRetryRelease,
  shouldShowUnreleasedBadge,
  staleBindingControllerLabel,
  staleBindingLabel,
  staleBindingStatusLabel,
  workflowIsolationPreferenceLabel,
} from '../resource-scope';

const STATUS_LABELS = {
  NONE: '未启用',
  PROVISIONING: '创建中',
  ACTIVE: '生效中',
  DEGRADED: '已降级',
  RELEASING: '释放中',
  RELEASED: '已释放',
  RELEASE_FAILED: '释放失败',
} as const;

function makeScope(overrides: Partial<ResourceScopeData> = {}): ResourceScopeData {
  return {
    id: 'scope-1',
    rootKind: 'WORKFLOW',
    rootId: 'wf-1',
    rootName: '根流程',
    controllerId: 'ctrl-1',
    isolationMode: 'SUB_WORKER',
    status: 'ACTIVE',
    degradeReason: null,
    releaseError: null,
    activeSessionCount: 2,
    children: [{ kind: 'WORKGROUP', id: 'wg-1', name: '子组' }],
    gateways: [
      {
        id: 'gw-1',
        controllerId: 'ctrl-1',
        name: 'web',
        port: 3000,
        status: 'active',
        createdAt: '',
        endpoint: 'https://example.com/api/gateway/ctrl-1/web/',
        resourceScopeId: 'scope-1',
      },
    ],
    staleBindings: [],
    canRelease: true,
    canRetryRelease: false,
    resourceUnreleased: true,
    runtime: { cgroupV2: true, dockerProxy: false },
    releasedAt: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

const capabilities = (
  supported: boolean,
): ControllerResourceScopeCapabilitiesData => ({
  supported,
  cgroupV2: supported,
  dockerProxy: true,
  platform: 'linux',
});

describe('resource-scope 展示纯函数（T-WFRS-WEB2）', () => {
  it('7 态文案与语义 token 映射齐全且无硬编码色值', () => {
    for (const [status, label] of Object.entries(STATUS_LABELS)) {
      expect(resourceScopeStatusLabel(status)).toBe(label);
      const visual = resourceScopeStatusBadge(status);
      expect(visual.label).toBe(label);
      expect(visual.badge).toMatch(/bg-|text-/);
      expect(visual.dot).toMatch(/bg-/);
      expect(visual.badge).not.toMatch(/(?:slate|gray|red|blue|green|amber|yellow)-/);
    }
    expect(Object.keys(RESOURCE_SCOPE_STATUS_MATRIX)).toEqual(Object.keys(STATUS_LABELS));
    expect(resourceScopeStatusLabel(null)).toBe('');
    expect(resourceScopeStatusBadge('UNKNOWN').label).toBe('UNKNOWN');
  });

  it('模式标签与说明', () => {
    expect(isolationModeLabel('SUB_WORKER')).toBe('子工作隔离模式');
    expect(isolationModeLabel('SHARED')).toBe('普通共享模式');
    expect(isolationModeLabel(null)).toBe('');
    expect(isolationModeDescription('SUB_WORKER')).toContain('进程域');
    expect(isolationModeDescription('SHARED')).toContain('不建立进程域');
  });

  it('默认隔离模式：云容器 SUB_WORKER；本地/非云容器/未知 SHARED', () => {
    expect(resolveDefaultIsolationMode({ type: 'cloud' })).toBe('SUB_WORKER');
    expect(resolveDefaultIsolationMode({ type: 'local' })).toBe('SHARED');
    expect(resolveDefaultIsolationMode({ type: 'github' })).toBe('SHARED');
    expect(resolveDefaultIsolationMode(null)).toBe('SHARED');
  });

  it('控制器能力缺失/不支持判定与降级文案', () => {
    expect(degradeHint).toBe('当前控制器不支持进程域隔离，仅回收平台侧资源（会话 / 端口映射）');
    expect(controllerSupportsResourceScope({ resourceScopeCapabilities: capabilities(true) })).toBe(
      true,
    );
    expect(controllerSupportsResourceScope({ resourceScopeCapabilities: capabilities(false) })).toBe(
      false,
    );
    expect(controllerSupportsResourceScope({ resourceScopeCapabilities: null })).toBe(false);
    expect(controllerSupportsResourceScope({})).toBe(false);
    expect(shouldShowResourceScopeDegradeHint({ resourceScopeCapabilities: capabilities(true) })).toBe(
      false,
    );
    expect(shouldShowResourceScopeDegradeHint({ resourceScopeCapabilities: capabilities(false) })).toBe(
      true,
    );
    expect(shouldShowResourceScopeDegradeHint({})).toBe(true);
    expect(shouldShowResourceScopeDegradeHint(null)).toBe(false);
  });

  it('资源摘要计数与子流程/链接文案', () => {
    const scope = makeScope({
      activeSessionCount: 3,
      children: [
        { kind: 'WORKFLOW', id: 'wf-2', name: '子流程' },
        { kind: 'WORKGROUP', id: 'wg-2', name: '子组' },
      ],
    });
    expect(resourceScopeSummary(scope)).toEqual({
      activeSessionCount: 3,
      childCount: 2,
      gatewayCount: 1,
    });
    expect(resourceScopeSummary(null)).toEqual({
      activeSessionCount: 0,
      childCount: 0,
      gatewayCount: 0,
    });
    expect(childKindLabel('WORKFLOW')).toBe('工作流');
    expect(childKindLabel('WORKGROUP')).toBe('工作组');
    expect(rootPathForScope('WORKFLOW', 'wf-1')).toBe('/workflows/wf-1');
    expect(rootPathForScope('WORKGROUP', 'wg-1')).toBe('/workgroups/wg-1');
  });

  it('旧控制器残留标签与失败/成功拆分（controllerName 缺失回退 controllerId）', () => {
    const failed = {
      controllerId: 'ctrl-old',
      controllerName: '旧主机',
      status: 'RELEASE_FAILED' as const,
      error: 'controller offline',
      recordedAt: '2026-12-14T00:00:00Z',
    };
    const failedNoName = {
      ...failed,
      controllerName: null,
    };
    const released = {
      ...failed,
      controllerName: '旧主机-2',
      status: 'RELEASED' as const,
      error: null,
    };
    const scope = makeScope({ staleBindings: [failed, failedNoName, released] });
    expect(staleBindingControllerLabel(failed)).toBe('旧主机');
    expect(staleBindingControllerLabel(failedNoName)).toBe('ctrl-old');
    expect(staleBindingLabel(failed)).toBe('旧控制器残留进程域（旧主机）');
    expect(staleBindingStatusLabel('RELEASE_FAILED')).toBe('清理失败');
    expect(staleBindingStatusLabel('RELEASED')).toBe('已清理');
    expect(failedStaleBindings(scope)).toHaveLength(2);
    expect(releasedStaleBindings(scope)).toHaveLength(1);
    expect(failedStaleBindings(null)).toEqual([]);
  });

  it('轮询判定：仅 PROVISIONING / RELEASING 短间隔轮询', () => {
    expect(shouldPollScope('PROVISIONING')).toBe(true);
    expect(shouldPollScope('RELEASING')).toBe(true);
    for (const status of ['NONE', 'ACTIVE', 'DEGRADED', 'RELEASED', 'RELEASE_FAILED', null]) {
      expect(shouldPollScope(status)).toBe(false);
    }
    expect(scopePollInterval('RELEASING')).toBe(RESOURCE_SCOPE_POLL_INTERVAL_FAST);
    expect(scopePollInterval('ACTIVE')).toBe(RESOURCE_SCOPE_POLL_INTERVAL_NORMAL);
  });

  it('未释放标识只认服务端派生布尔', () => {
    expect(shouldShowUnreleasedBadge(true)).toBe(true);
    expect(shouldShowUnreleasedBadge(false)).toBe(false);
    expect(shouldShowUnreleasedBadge(null)).toBe(false);
    expect(shouldShowUnreleasedBadge(undefined)).toBe(false);
  });

  it('按钮显隐严格按服务端派生布尔与状态语义', () => {
    const active = makeScope({ status: 'ACTIVE', canRelease: true, canRetryRelease: false });
    expect(shouldShowReleaseResource(active)).toBe(true);
    expect(shouldShowRetryRelease(active)).toBe(false);
    expect(canRetryStaleBindingsOnly(active)).toBe(false);

    const failedState = makeScope({
      status: 'RELEASE_FAILED',
      canRelease: false,
      canRetryRelease: true,
    });
    expect(shouldShowReleaseResource(failedState)).toBe(false);
    expect(shouldShowRetryRelease(failedState)).toBe(true);
    expect(canRetryStaleBindingsOnly(failedState)).toBe(false);

    const failedBinding = {
      controllerId: 'ctrl-old',
      controllerName: '旧主机',
      status: 'RELEASE_FAILED' as const,
      error: 'offline',
      recordedAt: '',
    };
    const activeWithStale = makeScope({
      status: 'ACTIVE',
      canRelease: true,
      canRetryRelease: true,
      staleBindings: [failedBinding],
    });
    expect(canRetryStaleBindingsOnly(activeWithStale)).toBe(true);
    // 即使存在失败旧绑定，服务端未派生 canRetryRelease=true 时前端不自行拼接
    const serverSaysNo = makeScope({
      status: 'DEGRADED',
      canRelease: true,
      canRetryRelease: false,
      staleBindings: [failedBinding],
    });
    expect(canRetryStaleBindingsOnly(serverSaysNo)).toBe(false);
  });

  it('降级/失败原因文案', () => {
    expect(scopeDegradeReasonText(makeScope({ status: 'DEGRADED', degradeReason: 'cgroup 不可写' }))).toBe(
      `${degradeHint}（原因：cgroup 不可写）`,
    );
    expect(scopeDegradeReasonText(makeScope({ status: 'DEGRADED', degradeReason: null }))).toBe(
      degradeHint,
    );
    expect(scopeDegradeReasonText(makeScope({ status: 'ACTIVE' }))).toBe('');
    expect(
      scopeReleaseErrorText(makeScope({ status: 'RELEASE_FAILED', releaseError: 'timeout' })),
    ).toBe('timeout');
    expect(scopeReleaseErrorText(makeScope({ status: 'RELEASE_FAILED', releaseError: null }))).toBe(
      '资源释放失败，请稍后重试',
    );
    expect(scopeReleaseErrorText(makeScope({ status: 'ACTIVE' }))).toBe('');
  });
});

describe('工作流优先执行模式展示与实例化自动预选（T-WCIP-WEB1）', () => {
  const supported = { resourceScopeCapabilities: capabilities(true) };
  const unsupported = { resourceScopeCapabilities: capabilities(false) };
  const missing = { resourceScopeCapabilities: null };

  it('偏好标签：两态与缺失/空值归一 SUB_WORKER_PREFERRED', () => {
    expect(workflowIsolationPreferenceLabel('SUB_WORKER_PREFERRED')).toBe('子工作隔离模式优先');
    expect(workflowIsolationPreferenceLabel('SHARED')).toBe('普通共享模式');
    expect(workflowIsolationPreferenceLabel(undefined)).toBe('子工作隔离模式优先');
    expect(workflowIsolationPreferenceLabel(null)).toBe('子工作隔离模式优先');
  });

  it('resolveInstantiateIsolationMode 覆盖已配置偏好 × 控制器能力矩阵', () => {
    expect(
      resolveInstantiateIsolationMode({
        source: 'CONFIGURED',
        preference: 'SHARED',
        controller: supported,
      }),
    ).toEqual({
      mode: 'SHARED',
      explanation: '该已配置工作流优先使用普通共享模式',
    });

    expect(
      resolveInstantiateIsolationMode({
        source: 'CONFIGURED',
        preference: 'SHARED',
        controller: unsupported,
      }),
    ).toEqual({
      mode: 'SHARED',
      explanation: '该已配置工作流优先使用普通共享模式',
    });

    expect(
      resolveInstantiateIsolationMode({
        source: 'CONFIGURED',
        preference: 'SUB_WORKER_PREFERRED',
        controller: supported,
      }),
    ).toEqual({
      mode: 'SUB_WORKER',
      explanation: '当前控制器支持子工作隔离，已按优先执行模式自动选择子工作隔离模式',
    });

    for (const controller of [unsupported, missing, {}, null]) {
      expect(
        resolveInstantiateIsolationMode({
          source: 'CONFIGURED',
          preference: 'SUB_WORKER_PREFERRED',
          controller,
        }),
      ).toEqual({
        mode: 'SHARED',
        explanation: '当前控制器不支持子工作隔离，已按优先执行模式自动使用普通共享模式',
      });
    }

    // 存量缺失偏好按 SUB_WORKER_PREFERRED 归一
    expect(
      resolveInstantiateIsolationMode({
        source: 'CONFIGURED',
        preference: undefined,
        controller: supported,
      }),
    ).toEqual({
      mode: 'SUB_WORKER',
      explanation: '当前控制器支持子工作隔离，已按优先执行模式自动选择子工作隔离模式',
    });
  });

  it('resolveInstantiateIsolationMode TEMPLATE / BLANK 维持既有默认且无自动解析说明', () => {
    expect(
      resolveInstantiateIsolationMode({
        source: 'TEMPLATE',
        preference: 'SHARED',
        controller: { type: 'cloud', ...supported },
      }),
    ).toEqual({ mode: 'SUB_WORKER', explanation: null });
    expect(
      resolveInstantiateIsolationMode({
        source: 'BLANK',
        preference: 'SUB_WORKER_PREFERRED',
        controller: { type: 'local', ...supported },
      }),
    ).toEqual({ mode: 'SHARED', explanation: null });
  });

  it('降级提示仅在当前实际选中 SUB_WORKER 且控制器不支持时展示', () => {
    expect(shouldShowResourceScopeDegradeHint(unsupported, 'SUB_WORKER')).toBe(true);
    expect(shouldShowResourceScopeDegradeHint(missing, 'SUB_WORKER')).toBe(true);
    expect(shouldShowResourceScopeDegradeHint(unsupported, 'SHARED')).toBe(false);
    expect(shouldShowResourceScopeDegradeHint(supported, 'SUB_WORKER')).toBe(false);
    expect(shouldShowResourceScopeDegradeHint(null, 'SUB_WORKER')).toBe(false);
    // 旧单参调用保持既有行为
    expect(shouldShowResourceScopeDegradeHint(unsupported)).toBe(true);
    expect(shouldShowResourceScopeDegradeHint(supported)).toBe(false);
  });
});
