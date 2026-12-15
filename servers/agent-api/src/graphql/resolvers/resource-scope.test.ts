import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceScopeError } from '../../services/resource-scope/errors.js';

const state = vi.hoisted(() => ({
  root: null as Record<string, unknown> | null,
  scope: null as Record<string, unknown> | null,
  view: { id: 'scope-1', status: 'RELEASED' } as Record<string, unknown> | null,
  manualReleaseScope: vi.fn(),
  retryRelease: vi.fn(),
}));

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findOne: vi.fn(() => ({
      select: () => ({ lean: async () => state.root }),
    })),
  },
}));
vi.mock('../../models/workgroup.js', () => ({
  Workgroup: {
    findOne: vi.fn(() => ({
      select: () => ({ lean: async () => state.root }),
    })),
  },
}));
vi.mock('../../services/resource-scope/service.js', () => ({
  resourceScopeService: {
    getScope: vi.fn(async () => state.scope),
    manualReleaseScope: (...args: unknown[]) => state.manualReleaseScope(...args),
    retryRelease: (...args: unknown[]) => state.retryRelease(...args),
    getReadModel: vi.fn(async () => state.view),
  },
}));

import { resourceScopeResolvers } from './resource-scope.js';

const baseCtx = {
  currentUser: { id: 'user-1', tenantId: 'user-1' },
  tenantId: 'user-1',
  workspaceAccess: { id: 'ws-1', tenantId: 'user-1', type: 'normal', role: 'admin', readOnly: false, globalWorkspaceId: 'ws-g' },
};

beforeEach(() => {
  vi.clearAllMocks();
  state.root = { name: 'root', resourceScopeId: 'a'.repeat(24), resourceScopeRelation: 'OWNED' };
  state.scope = { _id: 'a'.repeat(24), status: 'ACTIVE', staleBindings: [] };
  state.view = { id: 'a'.repeat(24), status: 'RELEASED' };
  state.manualReleaseScope.mockResolvedValue({ status: 'RELEASED' });
  state.retryRelease.mockResolvedValue({ status: 'RELEASED' });
});

const release = resourceScopeResolvers.Mutation.releaseResourceScope as any;
const retry = resourceScopeResolvers.Mutation.retryReleaseResourceScope as any;

describe('resource scope GraphQL resolver（T-WFRS15）', () => {
  it('未登录拒绝', async () => {
    await expect(
      release({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, { currentUser: null }),
    ).rejects.toThrow('Not authenticated');
  });

  it('只读工作区拒绝且零副作用', async () => {
    await expect(
      release(
        {},
        { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) },
        { ...baseCtx, workspaceAccess: { ...baseCtx.workspaceAccess, readOnly: true } },
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(state.manualReleaseScope).not.toHaveBeenCalled();
  });

  it('非根所有者返回 RESOURCE_SCOPE_NOT_ROOT', async () => {
    state.root = { name: 'child', resourceScopeId: 'a'.repeat(24), resourceScopeRelation: 'INHERITED' };
    await expect(
      release({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx),
    ).rejects.toMatchObject({ extensions: { code: 'RESOURCE_SCOPE_NOT_ROOT' } });
  });

  it('不存在根返回 NOT_FOUND', async () => {
    state.root = null;
    await expect(
      release({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx),
    ).rejects.toMatchObject({ extensions: { code: 'NOT_FOUND' } });
  });

  it('ACTIVE 根调用 manualReleaseScope(MANUAL) 并返回最新读模型', async () => {
    const result = await release({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx);
    expect(state.manualReleaseScope).toHaveBeenCalledWith('a'.repeat(24), 'MANUAL');
    expect(result).toEqual({ id: 'a'.repeat(24), status: 'RELEASED' });
  });

  it('RELEASED/RELEASING 幂等由 service 锁内判定并返回当前读模型', async () => {
    state.manualReleaseScope.mockResolvedValue({ _id: 'a'.repeat(24), status: 'RELEASED' });
    state.view = { id: 'a'.repeat(24), status: 'RELEASED', canRelease: false };
    const result = await release({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx);
    expect(state.manualReleaseScope).toHaveBeenCalledWith('a'.repeat(24), 'MANUAL');
    expect(result).toEqual(state.view);
  });

  it('service 状态校验错误映射 INVALID_STATE', async () => {
    state.manualReleaseScope.mockRejectedValue(
      new ResourceScopeError('INVALID_STATE', '当前状态不允许释放'),
    );
    await expect(
      release({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx),
    ).rejects.toMatchObject({ extensions: { code: 'INVALID_STATE' } });
  });

  it('retryRelease 委托 service 锁内校验并映射 INVALID_STATE', async () => {
    await retry({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx);
    expect(state.retryRelease).toHaveBeenCalledWith('a'.repeat(24));

    state.retryRelease.mockRejectedValue(
      new ResourceScopeError('INVALID_STATE', '当前状态不允许重试释放'),
    );
    await expect(
      retry({}, { rootKind: 'WORKFLOW', rootId: 'b'.repeat(24) }, baseCtx),
    ).rejects.toMatchObject({ extensions: { code: 'INVALID_STATE' } });
  });
});
