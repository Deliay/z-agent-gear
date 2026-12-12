import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/controller.js', () => ({
  controllerService: { findAllByUser: vi.fn() },
}));

vi.mock('../../services/controller-workspace.js', () => ({
  controllerWorkspaceService: { findAllByUser: vi.fn() },
}));

vi.mock('../../services/session.js', () => ({
  sessionService: { findAllByUser: vi.fn() },
}));

vi.mock('../../services/workflow/instance.js', () => ({
  workflowInstanceService: { list: vi.fn() },
}));

vi.mock('../../services/workflow/configured.js', () => ({
  configuredWorkflowService: { listForUser: vi.fn() },
}));

vi.mock('../../services/workflow/template.js', () => ({
  workflowTemplateService: { listForUser: vi.fn() },
}));

vi.mock('./workspace.js', () => ({
  buildWorkspaceContext: vi.fn(),
}));

vi.mock('../../services/todo-service.js', () => ({
  todoService: { getTodoList: vi.fn(), getUnreadTodoCount: vi.fn() },
}));

vi.mock('../../services/gateway.js', () => ({
  gatewayService: { findAllByController: vi.fn() },
}));

vi.mock('../../services/worktree.js', () => ({
  worktreeService: { list: vi.fn() },
}));

import { homeResolvers } from './home.js';
import { controllerService } from '../../services/controller.js';
import { controllerWorkspaceService } from '../../services/controller-workspace.js';
import { sessionService } from '../../services/session.js';
import { workflowInstanceService } from '../../services/workflow/instance.js';
import { configuredWorkflowService } from '../../services/workflow/configured.js';
import { workflowTemplateService } from '../../services/workflow/template.js';
import { buildWorkspaceContext } from './workspace.js';
import { todoService } from '../../services/todo-service.js';
import { gatewayService } from '../../services/gateway.js';
import { worktreeService } from '../../services/worktree.js';

const ctx = { currentUser: { id: 'user-1', username: 'u' } } as never;
const emptyCtx = { currentUser: null } as never;

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

const instanceDoc = {
  _id: oid('inst-1'),
  configuredWorkflowId: oid('cfg-1'),
  controllerId: oid('ctrl-1'),
  workspaceId: oid('ws-1'),
  name: '需求A开发',
  currentNodeNames: ['技术方案'],
  nodes: [
    {
      nodeId: 'n1',
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      status: 'READY',
      stage: '阶段一',
      sessionId: null,
      createdAt: new Date('2026-08-01'),
      startedAt: null,
      reworkedAt: null,
      reworkCount: 0,
      rejectInfo: {},
    },
    {
      nodeId: 'n2',
      nodeKey: 'exec',
      type: 'AI',
      name: 'AI执行',
      status: 'INITIALIZING',
      stage: '阶段一',
      sessionId: null,
      createdAt: new Date('2026-08-01'),
      startedAt: null,
      reworkedAt: null,
      reworkCount: 0,
      rejectInfo: {},
    },
  ],
  blackboard: new Map(),
  blackboardTrash: new Map(),
  blackboardUpdatedAt: new Map(),
  archivedAt: null,
  createdAt: new Date('2026-08-01'),
  updatedAt: new Date('2026-08-02'),
};

describe('home resolvers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(controllerService.findAllByUser).mockResolvedValue([
      { id: 'ctrl-1', name: '控制器1' },
    ] as never);
    vi.mocked(sessionService.findAllByUser).mockImplementation(
      (_userId: string, options?: { archived?: boolean }) =>
        Promise.resolve(
          (options?.archived
            ? [{ id: 's-arch' }]
            : [{ id: 's-1' }, { id: 's-2' }]) as never,
        ),
    );
    vi.mocked(controllerWorkspaceService.findAllByUser).mockResolvedValue([
      { id: 'ws-1', controllerId: 'ctrl-1', name: 'project' },
    ] as never);
    vi.mocked(workflowInstanceService.list).mockResolvedValue([instanceDoc] as never);
    vi.mocked(configuredWorkflowService.listForUser).mockResolvedValue([
      { _id: oid('cfg-1'), name: '已配置A', nodes: [] },
    ] as never);
    vi.mocked(workflowTemplateService.listForUser).mockResolvedValue([
      { _id: oid('tpl-1'), name: '模板A', nodes: [] },
    ] as never);
    vi.mocked(buildWorkspaceContext).mockResolvedValue({
      myWorkspaces: [{ id: 'ws-1', name: 'project' }],
      myTenants: [{ tenant: { id: 'tenant-1', name: 't', type: 'team', memberCount: 0 }, role: 'admin' }],
    } as never);
    vi.mocked(todoService.getTodoList).mockResolvedValue([{ id: 'todo-1' }] as never);
    vi.mocked(todoService.getUnreadTodoCount).mockResolvedValue(3 as never);
  });

  it('未认证拒绝', async () => {
    await expect(homeResolvers.Query.homeOverview({}, {}, emptyCtx)).rejects.toThrow(
      'Not authenticated',
    );
  });

  it('并行组合各信息流，sessionTotalCount 与 sessions 同口径', async () => {
    const result = await homeResolvers.Query.homeOverview({}, {}, ctx);

    expect(controllerService.findAllByUser).toHaveBeenCalledWith('user-1');
    expect(sessionService.findAllByUser).toHaveBeenCalledWith('user-1', {
      includeWorkflowSessions: false,
      archived: false,
    });
    expect(controllerWorkspaceService.findAllByUser).toHaveBeenCalledWith('user-1');
    expect(workflowInstanceService.list).toHaveBeenCalledWith('user-1', { archived: false });
    expect(configuredWorkflowService.listForUser).toHaveBeenCalledWith('user-1');
    expect(workflowTemplateService.listForUser).toHaveBeenCalledWith('user-1');
    expect(buildWorkspaceContext).toHaveBeenCalledTimes(1);

    expect(result.controllers).toHaveLength(1);
    expect(result.sessions).toHaveLength(2);
    expect(result.sessionTotalCount).toBe(2);
    expect(result.workspaces).toHaveLength(1);
    expect(result.workflowInstances[0]).toMatchObject({ id: 'inst-1', name: '需求A开发' });
    expect(result.todos).toHaveLength(1);
    expect(result.unreadTodoCount).toBe(3);
    // 归档字段已退出 homeOverview
    expect(result).not.toHaveProperty('archivedSessions');
    expect(result).not.toHaveProperty('archivedWorkflowInstances');
    // 新分支随轮询返回
    expect(result.configuredWorkflows).toHaveLength(1);
    expect(result.workflowTemplates).toHaveLength(1);
    expect(result.workspaceContext.myWorkspaces).toHaveLength(1);
    expect(result.workspaceContext.myTenants).toHaveLength(1);
  });

  it('homeOverview.workflowInstances 透出 nodes { id type status } 供索引页四档分桶（T-WFUX6）', async () => {
    const result = await homeResolvers.Query.homeOverview({}, {}, ctx);

    expect(result.workflowInstances[0].nodes).toEqual([
      expect.objectContaining({ id: 'n1', type: 'HUMAN', status: 'READY' }),
      expect.objectContaining({ id: 'n2', type: 'AI', status: 'INITIALIZING' }),
    ]);
    // 索引页「待审批」口径依赖 HUMAN + READY 可判定
    expect(
      result.workflowInstances[0].nodes.some(
        (node) =>
          (node as { type?: unknown }).type === 'HUMAN' && (node as { status?: unknown }).status === 'READY',
      ),
    ).toBe(true);
  });

  it('单分支失败降级为空值，其余信息流正常', async () => {
    vi.mocked(workflowInstanceService.list).mockRejectedValue(new Error('mongo 挂了'));

    const result = await homeResolvers.Query.homeOverview({}, {}, ctx);

    expect(result.workflowInstances).toEqual([]);
    // 其余分支不受影响
    expect(result.controllers).toHaveLength(1);
    expect(result.sessionTotalCount).toBe(2);
    expect(result.unreadTodoCount).toBe(3);
  });

  it('新分支失败仅降级该分支', async () => {
    vi.mocked(configuredWorkflowService.listForUser).mockRejectedValue(new Error('mongo 挂了'));
    vi.mocked(buildWorkspaceContext).mockRejectedValue(new Error('mongo 挂了'));

    const result = await homeResolvers.Query.homeOverview({}, {}, ctx);

    expect(result.configuredWorkflows).toEqual([]);
    expect(result.workspaceContext).toEqual({ myWorkspaces: [], myTenants: [] });
    // 其他新分支正常
    expect(result.workflowTemplates).toHaveLength(1);
    expect(result.sessions).toEqual([{ id: 's-1' }, { id: 's-2' }]);
  });

  it('Controller.gateways 惰性解析，失败降级为空列表', async () => {
    vi.mocked(gatewayService.findAllByController).mockResolvedValue({
      gateways: [{ id: 'gw-1' }],
      total: 1,
      limit: 10,
    } as never);

    const ok = await homeResolvers.Controller.gateways({ id: 'ctrl-1' }, {}, ctx);
    expect(ok.gateways).toHaveLength(1);
    expect(gatewayService.findAllByController).toHaveBeenCalledWith('ctrl-1', 'user-1');

    vi.mocked(gatewayService.findAllByController).mockRejectedValue(new Error('relay timeout'));
    const degraded = await homeResolvers.Controller.gateways({ id: 'ctrl-1' }, {}, ctx);
    expect(degraded).toEqual({ gateways: [], total: 0, limit: 0 });
  });

  it('ControllerWorkspace.worktrees 惰性解析，失败降级为空列表', async () => {
    vi.mocked(worktreeService.list).mockResolvedValue([{ path: '/wt/1' }] as never);
    const ok = await homeResolvers.ControllerWorkspace.worktrees(
      { id: 'ws-1', controllerId: 'ctrl-1' },
      {},
      ctx,
    );
    expect(ok).toHaveLength(1);
    expect(worktreeService.list).toHaveBeenCalledWith('ctrl-1', 'ws-1', 'user-1');

    vi.mocked(worktreeService.list).mockRejectedValue(new Error('relay timeout'));
    const degraded = await homeResolvers.ControllerWorkspace.worktrees(
      { id: 'ws-1', controllerId: 'ctrl-1' },
      {},
      ctx,
    );
    expect(degraded).toEqual([]);
  });
});
