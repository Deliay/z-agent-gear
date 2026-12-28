import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/controller.js', () => ({
  controllerService: { findAllByUser: vi.fn() },
}));

vi.mock('../../services/working-directory.js', () => ({
  workingDirectoryService: { findAllByUser: vi.fn() },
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

vi.mock('../../services/quick-jump/quick-jump-search-service.js', () => ({
  quickJumpSearchService: { search: vi.fn() },
}));

vi.mock('../../services/needs-you/needs-you-inbox-service.js', () => ({
  needsYouInboxService: { list: vi.fn(), count: vi.fn() },
}));

import { homeResolvers } from './home.js';
import { controllerService } from '../../services/controller.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { sessionService } from '../../services/session.js';
import { workflowInstanceService } from '../../services/workflow/instance.js';
import { configuredWorkflowService } from '../../services/workflow/configured.js';
import { workflowTemplateService } from '../../services/workflow/template.js';
import { buildWorkspaceContext } from './workspace.js';
import { todoService } from '../../services/todo-service.js';
import { gatewayService } from '../../services/gateway.js';
import { worktreeService } from '../../services/worktree.js';
import { quickJumpSearchService } from '../../services/quick-jump/quick-jump-search-service.js';
import { needsYouInboxService } from '../../services/needs-you/needs-you-inbox-service.js';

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
    vi.mocked(workingDirectoryService.findAllByUser).mockResolvedValue([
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
    vi.mocked(needsYouInboxService.count).mockResolvedValue(4 as never);
    vi.mocked(needsYouInboxService.list).mockResolvedValue({
      items: [],
      totalCount: 0,
      truncated: false,
      partial: false,
    } as never);
    vi.mocked(quickJumpSearchService.search).mockResolvedValue({
      items: [],
      truncated: false,
      partial: false,
    } as never);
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
    expect(workingDirectoryService.findAllByUser).toHaveBeenCalledWith('user-1');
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
    expect(needsYouInboxService.count).toHaveBeenCalledWith('user-1');
    expect(result.needsYouCount).toBe(4);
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

  it('WorkingDirectory.worktrees 惰性解析，失败降级为空列表', async () => {
    vi.mocked(worktreeService.list).mockResolvedValue([{ path: '/wt/1' }] as never);
    const ok = await homeResolvers.WorkingDirectory.worktrees(
      { id: 'ws-1', controllerId: 'ctrl-1' },
      {},
      ctx,
    );
    expect(ok).toHaveLength(1);
    expect(worktreeService.list).toHaveBeenCalledWith('ctrl-1', 'ws-1', 'user-1');

    vi.mocked(worktreeService.list).mockRejectedValue(new Error('relay timeout'));
    const degraded = await homeResolvers.WorkingDirectory.worktrees(
      { id: 'ws-1', controllerId: 'ctrl-1' },
      {},
      ctx,
    );
    expect(degraded).toEqual([]);
  });
});


describe('home resolvers - quickJumpSearch / needsYouInbox / needsYouCount', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(needsYouInboxService.count).mockResolvedValue(4 as never);
    vi.mocked(needsYouInboxService.list).mockResolvedValue({
      items: [],
      totalCount: 0,
      truncated: false,
      partial: false,
    } as never);
    vi.mocked(quickJumpSearchService.search).mockResolvedValue({
      items: [{ id: 's1', kind: 'SESSION', title: 'S', subtitle: null, route: '/sessions/s1', workspaceId: 'w1', updatedAt: null }],
      truncated: false,
      partial: false,
    } as never);
  });

  it('quickJumpSearch：未认证拒绝；空/空白 query 短路且不调用服务', async () => {
    await expect(
      homeResolvers.Query.quickJumpSearch({}, { query: 'x' }, emptyCtx),
    ).rejects.toThrow('Not authenticated');
    const empty = await homeResolvers.Query.quickJumpSearch({}, { query: '   ' }, ctx);
    expect(empty).toEqual({ items: [], truncated: false, partial: false });
    expect(quickJumpSearchService.search).not.toHaveBeenCalled();
  });

  it('quickJumpSearch：长度 >100 与 limit 越界/非整数 BAD_USER_INPUT；默认 20 与边界 1/50 合法', async () => {
    for (const args of [
      { query: 'a'.repeat(101) },
      { query: 'ok', limit: 0 },
      { query: 'ok', limit: 51 },
      { query: 'ok', limit: -1 },
      { query: 'ok', limit: 1.5 },
    ]) {
      await expect(
        homeResolvers.Query.quickJumpSearch({}, args, ctx),
      ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    }
    expect(quickJumpSearchService.search).not.toHaveBeenCalled();

    await homeResolvers.Query.quickJumpSearch({}, { query: '  login  ' }, ctx);
    expect(quickJumpSearchService.search).toHaveBeenLastCalledWith('user-1', '  login  ', 20);
    await homeResolvers.Query.quickJumpSearch({}, { query: 'a', limit: 1 }, ctx);
    expect(quickJumpSearchService.search).toHaveBeenLastCalledWith('user-1', 'a', 1);
    await homeResolvers.Query.quickJumpSearch({}, { query: 'a', limit: 50 }, ctx);
    expect(quickJumpSearchService.search).toHaveBeenLastCalledWith('user-1', 'a', 50);

    const result = await homeResolvers.Query.quickJumpSearch({}, { query: 'login' }, ctx);
    expect(result.items).toHaveLength(1);
  });

  it('quickJumpSearch：服务异常降级为空且不泄露内部错误细节', async () => {
    vi.mocked(quickJumpSearchService.search).mockRejectedValueOnce(
      new Error('mongo stack internal /secret/path'),
    );
    const result = await homeResolvers.Query.quickJumpSearch({}, { query: 'login' }, ctx);
    expect(result).toEqual({ items: [], truncated: false, partial: true });
    expect(JSON.stringify(result)).not.toContain('mongo');
  });

  it('needsYouInbox：未认证拒绝；limit 默认 50、1..100 边界、越界 BAD_USER_INPUT', async () => {
    await expect(homeResolvers.Query.needsYouInbox({}, {}, emptyCtx)).rejects.toThrow(
      'Not authenticated',
    );
    for (const limit of [0, 101, -1, 2.5]) {
      await expect(
        homeResolvers.Query.needsYouInbox({}, { limit }, ctx),
      ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    }
    expect(needsYouInboxService.list).not.toHaveBeenCalled();

    await homeResolvers.Query.needsYouInbox({}, {}, ctx);
    expect(needsYouInboxService.list).toHaveBeenLastCalledWith('user-1', 50);
    await homeResolvers.Query.needsYouInbox({}, { limit: 1 }, ctx);
    expect(needsYouInboxService.list).toHaveBeenLastCalledWith('user-1', 1);
    await homeResolvers.Query.needsYouInbox({}, { limit: 100 }, ctx);
    expect(needsYouInboxService.list).toHaveBeenLastCalledWith('user-1', 100);
  });

  it('needsYouInbox：服务异常降级为空 partial=true 不泄露细节', async () => {
    vi.mocked(needsYouInboxService.list).mockRejectedValueOnce(new Error('internal db error'));
    const result = await homeResolvers.Query.needsYouInbox({}, {}, ctx);
    expect(result).toEqual({ items: [], totalCount: 0, truncated: false, partial: true });
    expect(JSON.stringify(result)).not.toContain('internal db');
  });

  it('homeOverview.needsYouCount 单分支失败降级 0，不拖垮其他字段', async () => {
    vi.mocked(controllerService.findAllByUser).mockResolvedValue([] as never);
    vi.mocked(sessionService.findAllByUser).mockResolvedValue([] as never);
    vi.mocked(workingDirectoryService.findAllByUser).mockResolvedValue([] as never);
    vi.mocked(workflowInstanceService.list).mockResolvedValue([] as never);
    vi.mocked(todoService.getTodoList).mockResolvedValue([] as never);
    vi.mocked(todoService.getUnreadTodoCount).mockResolvedValue(0 as never);
    vi.mocked(configuredWorkflowService.listForUser).mockResolvedValue([] as never);
    vi.mocked(workflowTemplateService.listForUser).mockResolvedValue([] as never);
    vi.mocked(buildWorkspaceContext).mockResolvedValue({ myWorkspaces: [], myTenants: [] } as never);
    vi.mocked(needsYouInboxService.count).mockRejectedValueOnce(new Error('count failed'));
    const result = await homeResolvers.Query.homeOverview({}, {}, ctx);
    expect(result.needsYouCount).toBe(0);
    expect(result.controllers).toEqual([]);
  });
});
