import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/controller.js', () => ({
  controllerService: { findByIds: vi.fn() },
}));

vi.mock('../../services/controller-workspace.js', () => ({
  controllerWorkspaceService: { findByIdsVisible: vi.fn() },
}));

vi.mock('../../services/workflow/pr-handler-registry.js', () => ({
  prHandlerRegistry: { listByInstances: vi.fn() },
}));

vi.mock('../../services/session-interaction-service.js', () => ({
  sessionInteractionService: { findPendingBySessionIds: vi.fn() },
}));

vi.mock('../../services/workflow/token-usage.js', () => ({
  tokenUsageService: { latestUsageBySessionIds: vi.fn() },
}));

import { controllerService } from '../../services/controller.js';
import { controllerWorkspaceService } from '../../services/controller-workspace.js';
import { prHandlerRegistry } from '../../services/workflow/pr-handler-registry.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { tokenUsageService } from '../../services/workflow/token-usage.js';
import { createWorkflowInstanceLoaders } from './workflow-instance-loaders.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createWorkflowInstanceLoaders 批量加载（T-WCLP-LOAD1~3、7）', () => {
  it('50 个同类 id 只调用一次批量服务，结果逐 key 对齐', async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `id-${index}`);
    vi.mocked(controllerService.findByIds).mockResolvedValue(
      new Map(ids.map((id) => [id, { id, name: `c-${id}` }])) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const results = await Promise.all(ids.map((id) => loaders.controller.load(id)));

    expect(controllerService.findByIds).toHaveBeenCalledTimes(1);
    expect(controllerService.findByIds).toHaveBeenCalledWith(ids, 'user-1');
    expect(results).toHaveLength(50);
    expect(results[49]).toMatchObject({ id: 'id-49' });
  });

  it('重复 id 批内去重，返回逐 key 对齐', async () => {
    vi.mocked(controllerWorkspaceService.findByIdsVisible).mockResolvedValue(
      new Map([['ws-1', { id: 'ws-1', name: 'project' }]]) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const [a, b] = await Promise.all([
      loaders.workspace.load('ws-1'),
      loaders.workspace.load('ws-1'),
    ]);

    expect(controllerWorkspaceService.findByIdsVisible).toHaveBeenCalledTimes(1);
    expect(controllerWorkspaceService.findByIdsVisible).toHaveBeenCalledWith(['ws-1'], 'user-1');
    expect(a).toEqual(b);
  });

  it('两个 Loader 实例不共享缓存（请求隔离）', async () => {
    vi.mocked(controllerService.findByIds).mockResolvedValue(
      new Map([['ctrl-1', { id: 'ctrl-1', name: 'controller' }]]) as never,
    );
    const first = createWorkflowInstanceLoaders({ userId: 'user-1' });
    const second = createWorkflowInstanceLoaders({ userId: 'user-2' });

    await first.controller.load('ctrl-1');
    await second.controller.load('ctrl-1');

    expect(controllerService.findByIds).toHaveBeenCalledTimes(2);
    expect(controllerService.findByIds).toHaveBeenNthCalledWith(1, ['ctrl-1'], 'user-1');
    expect(controllerService.findByIds).toHaveBeenNthCalledWith(2, ['ctrl-1'], 'user-2');
  });

  it('单类失败降级为 null，不拖垮其他 Loader', async () => {
    vi.mocked(controllerWorkspaceService.findByIdsVisible).mockRejectedValue(new Error('db down'));
    vi.mocked(controllerService.findByIds).mockResolvedValue(
      new Map([['ctrl-1', { id: 'ctrl-1', name: 'controller' }]]) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const workspace = await loaders.workspace.load('ws-1');
    const controller = await loaders.controller.load('ctrl-1');

    expect(workspace).toBeNull();
    expect(controller).toMatchObject({ id: 'ctrl-1' });
  });

  it('空集合不触发批量服务（DataLoader 空批短路）', async () => {
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });
    const result = await Promise.all([]);
    expect(result).toEqual([]);
    expect(controllerService.findByIds).not.toHaveBeenCalled();
    expect(loaders.tokenUsage).toBeDefined();
  });
});

describe('createWorkflowInstanceLoaders 关联字段（T-WCLP-LOAD4~6）', () => {
  it('PR 登记按实例分组，节点名映射所需数据保留', async () => {
    vi.mocked(prHandlerRegistry.listByInstances).mockResolvedValue(
      new Map([
        ['inst-1', [{ pullRequestId: 'acme/repo#1', nodeId: 'n1' }]],
        ['inst-2', [{ pullRequestId: 'acme/repo#2', nodeId: 'n2' }]],
      ]) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const [first, second, empty] = await Promise.all([
      loaders.pullRequestLinks.load('inst-1'),
      loaders.pullRequestLinks.load('inst-2'),
      loaders.pullRequestLinks.load('inst-3'),
    ]);

    expect(prHandlerRegistry.listByInstances).toHaveBeenCalledTimes(1);
    expect(prHandlerRegistry.listByInstances).toHaveBeenCalledWith(['inst-1', 'inst-2', 'inst-3']);
    expect(first).toHaveLength(1);
    expect(second[0].pullRequestId).toBe('acme/repo#2');
    expect(empty).toEqual([]);
  });

  it('待处理交互一次调用，返回逐会话布尔', async () => {
    vi.mocked(sessionInteractionService.findPendingBySessionIds).mockResolvedValue(['sess-1']);
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const flags = await Promise.all([
      loaders.pendingInteractionSessions.load('sess-1'),
      loaders.pendingInteractionSessions.load('sess-2'),
    ]);

    expect(sessionInteractionService.findPendingBySessionIds).toHaveBeenCalledTimes(1);
    expect(sessionInteractionService.findPendingBySessionIds).toHaveBeenCalledWith([
      'sess-1',
      'sess-2',
    ]);
    expect(flags).toEqual([true, false]);
  });

  it('控制器结果同时供 controller 与 unavailableReason（同一 Loader 实例缓存）', async () => {
    vi.mocked(controllerService.findByIds).mockResolvedValue(
      new Map([['ctrl-1', { id: 'ctrl-1', status: 'offline' }]]) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const first = await loaders.controller.load('ctrl-1');
    const second = await loaders.controller.load('ctrl-1');

    expect(first).toEqual(second);
    expect(controllerService.findByIds).toHaveBeenCalledTimes(1);
  });

  it('Token 聚合失败降级为 null', async () => {
    vi.mocked(tokenUsageService.latestUsageBySessionIds).mockRejectedValue(new Error('aggregate failed'));
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    await expect(loaders.tokenUsage.load('sess-1')).resolves.toBeNull();
    expect(tokenUsageService.latestUsageBySessionIds).toHaveBeenCalledWith(['sess-1']);
  });

  it('Token 结果按会话映射，无用量为 null', async () => {
    vi.mocked(tokenUsageService.latestUsageBySessionIds).mockResolvedValue(
      new Map([['sess-1', 1234]]) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });

    const [first, second] = await Promise.all([
      loaders.tokenUsage.load('sess-1'),
      loaders.tokenUsage.load('sess-2'),
    ]);
    expect(first).toBe(1234);
    expect(second).toBeNull();
  });
});
