import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  triggerFindById: vi.fn(),
  triggerUpdateOne: vi.fn(),
  triggerCreate: vi.fn(),
  triggerFind: vi.fn(),
  controllerFindById: vi.fn(),
  workspaceFindOne: vi.fn(),
  linkageFindById: vi.fn(),
  linkageFind: vi.fn(),
  workspaceModelFindOne: vi.fn(),
  findOwnedRawHostByController: vi.fn(),
  defaultWorkspace: vi.fn(),
  systemWorkspaceContext: vi.fn(),
}));

vi.mock('../../models/issue-workflow-trigger.js', () => ({
  ISSUE_TRIGGER_STATUSES: [],
  IssueWorkflowTrigger: {
    findById: h.triggerFindById,
    updateOne: h.triggerUpdateOne,
    create: h.triggerCreate,
    find: h.triggerFind,
  },
}));
vi.mock('../../models/controller.js', () => ({
  Controller: { findById: h.controllerFindById, findOne: vi.fn() },
}));
vi.mock('../../models/working-directory.js', () => ({
  WorkingDirectory: { findOne: h.workspaceFindOne },
}));
vi.mock('../../models/cloud-host-issues-linkage.js', () => ({
  CloudHostIssuesLinkage: { findById: h.linkageFindById, find: h.linkageFind },
}));
vi.mock('../../models/workspace.js', () => ({
  Workspace: { findOne: h.workspaceModelFindOne },
}));
vi.mock('../workspace-service.js', () => ({
  workspaceService: { systemWorkspaceContext: h.systemWorkspaceContext },
}));
vi.mock('../cloud-host-service.js', () => ({
  cloudHostService: {
    findOwnedRawHostByController: h.findOwnedRawHostByController,
    defaultWorkingDirectory: h.defaultWorkspace,
    defaultWorkspace: h.defaultWorkspace,
  },
}));

import { IssuesTriggerRunner, handleIssuesEvent } from './issues-event-handler.js';

function chain(value: unknown) {
  const builder = {
    lean: vi.fn().mockResolvedValue(value),
    select: vi.fn(() => builder),
  };
  return builder;
}

const triggerId = '507f1f77bcf86cd799439001';
const controllerId = '507f1f77bcf86cd799439002';
const linkageId = '507f1f77bcf86cd799439003';
const workspaceId = '507f1f77bcf86cd799439004';

function localTrigger(overrides: Record<string, unknown> = {}) {
  return {
    _id: triggerId,
    status: 'PENDING_WORKSPACE',
    userId: 'user-1',
    controllerId,
    linkageId,
    workspaceId,
    repoFullName: 'Deliay/z-agent-gear',
    ...overrides,
  };
}

function mockLocalController(status = 'online') {
  h.controllerFindById.mockImplementation(() =>
    chain({ _id: controllerId, type: 'local', status, workspaceId: 'ws-tenant' }),
  );
}

describe('IssuesTriggerRunner 本地控制器工作区准备（T-LIEH*）', () => {
  let runner: IssuesTriggerRunner;

  beforeEach(() => {
    vi.clearAllMocks();
    runner = new IssuesTriggerRunner({ pollIntervalMs: 1 });
    h.triggerFindById.mockImplementation(() => chain(localTrigger()));
    h.triggerUpdateOne.mockResolvedValue({});
    h.systemWorkspaceContext.mockResolvedValue({
      id: 'ws-tenant',
      tenantId: 'tenant-1',
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    });
    h.linkageFindById.mockImplementation(() => chain({ controllerWorkspaceId: workspaceId }));
    h.workspaceFindOne.mockImplementation(() => chain({ _id: workspaceId, controllerId }));
    mockLocalController();
  });

  it('T-LIEH1 本地在线 + 工作区存在 → 直接 markWorkspaceReady，无 clone / setup 调用', async () => {
    await runner.advance(triggerId);

    expect(h.triggerUpdateOne).toHaveBeenCalledWith(
      { _id: triggerId, status: 'PENDING_WORKSPACE' },
      { $set: { workingDirectoryId: workspaceId, workspaceId, status: 'PENDING_INSTANTIATE' } },
    );
    expect(h.findOwnedRawHostByController).not.toHaveBeenCalled();
    expect(h.defaultWorkspace).not.toHaveBeenCalled();
  });

  it('T-LIEH2 本地离线 → LOCAL_CONTROLLER_OFFLINE 明确失败不降级', async () => {
    mockLocalController('offline');

    await runner.advance(triggerId);

    expect(h.triggerUpdateOne).toHaveBeenCalledWith(
      { _id: triggerId, status: { $nin: ['COMPLETED', 'FAILED'] } },
      { $set: { status: 'FAILED', failureReason: 'LOCAL_CONTROLLER_OFFLINE' } },
    );
    expect(h.findOwnedRawHostByController).not.toHaveBeenCalled();
  });

  it('T-LIEH2b 工作区缺失 / 不属于该控制器 → LOCAL_WORKSPACE_NOT_READY', async () => {
    h.workspaceFindOne.mockImplementation(() => chain(null));

    await runner.advance(triggerId);

    expect(h.triggerUpdateOne).toHaveBeenCalledWith(
      { _id: triggerId, status: { $nin: ['COMPLETED', 'FAILED'] } },
      { $set: { status: 'FAILED', failureReason: 'LOCAL_WORKSPACE_NOT_READY' } },
    );
  });

  it('T-LIEH3 云电脑路径保持原口径（RUNNING + 复用已有工作区）', async () => {
    h.controllerFindById.mockImplementation(() =>
      chain({ _id: controllerId, type: 'cloud', status: 'online', workspaceId: 'ws-tenant' }),
    );
    h.findOwnedRawHostByController.mockResolvedValue({
      status: 'RUNNING',
      workspaceId: workspaceId,
    });
    h.workspaceFindOne.mockImplementation(() => chain({ _id: workspaceId, controllerId }));

    await runner.advance(triggerId);

    expect(h.findOwnedRawHostByController).toHaveBeenCalledWith(controllerId, 'user-1');
    expect(h.triggerUpdateOne).toHaveBeenCalledWith(
      { _id: triggerId, status: 'PENDING_WORKSPACE' },
      { $set: { workingDirectoryId: workspaceId, workspaceId, status: 'PENDING_INSTANTIATE' } },
    );
  });
});

describe('handleIssuesEvent 本地触发记录归属（T-LIEH4）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.triggerCreate.mockResolvedValue({ _id: triggerId });
    h.triggerUpdateOne.mockResolvedValue({});
  });

  it('controllerWorkspaceId 复制到 IssueWorkflowTrigger.workspaceId，tenantId 继承联动配置', async () => {
    const tenantId = '507f1f77bcf86cd799439020';
    h.linkageFind.mockImplementation(() =>
      chain([
        {
          _id: linkageId,
          userId: '507f1f77bcf86cd799439021',
          tenantId,
          controllerId,
          controllerWorkspaceId: workspaceId,
          configuredWorkflowId: '507f1f77bcf86cd799439022',
          labelName: 'start-dev',
          labelNameLower: 'start-dev',
          repoFullNames: ['Deliay/z-agent-gear'],
        },
      ]),
    );

    const result = await handleIssuesEvent({
      action: 'labeled',
      repoFullName: 'Deliay/z-agent-gear',
      issueId: 1001,
      issueNumber: 1,
      title: '本地触发',
      issueUrl: 'https://github.com/Deliay/z-agent-gear/issues/1',
      labels: ['start-dev'],
    } as never);

    expect(result.handled).toBe(true);
    expect(h.triggerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        controllerId,
        workspaceId,
        linkageId,
      }),
    );
  });
});

describe('handleIssuesEvent 同控制器多工作区同标签（T-LIEH5）', () => {
  it('同一仓库同标签的两条联动配置（不同 linkageId/工作区）各自创建触发记录', async () => {
    vi.clearAllMocks();
    const tenantId = '507f1f77bcf86cd799439030';
    const linkageA = '507f1f77bcf86cd799439031';
    const linkageB = '507f1f77bcf86cd799439032';
    const workspaceA = '507f1f77bcf86cd799439033';
    const workspaceB = '507f1f77bcf86cd799439034';
    h.linkageFind.mockImplementation(() =>
      chain([
        {
          _id: linkageA,
          userId: '507f1f77bcf86cd799439035',
          tenantId,
          controllerId,
          controllerWorkspaceId: workspaceA,
          configuredWorkflowId: '507f1f77bcf86cd799439036',
          labelName: 'start-dev',
          labelNameLower: 'start-dev',
          repoFullNames: ['a/b'],
        },
        {
          _id: linkageB,
          userId: '507f1f77bcf86cd799439035',
          tenantId,
          controllerId,
          controllerWorkspaceId: workspaceB,
          configuredWorkflowId: '507f1f77bcf86cd799439037',
          labelName: 'start-dev',
          labelNameLower: 'start-dev',
          repoFullNames: ['a/b'],
        },
      ]),
    );
    h.triggerCreate
      .mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439038' })
      .mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439039' });
    h.triggerUpdateOne.mockResolvedValue({});

    const result = await handleIssuesEvent({
      action: 'labeled',
      repoFullName: 'a/b',
      issueId: 9101,
      issueNumber: 1,
      title: '双工作区同标签',
      issueUrl: 'https://github.com/a/b/issues/1',
      labels: ['start-dev'],
    } as never);

    expect(h.triggerCreate).toHaveBeenCalledTimes(2);
    expect(h.triggerCreate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ linkageId: linkageA, workspaceId: workspaceA }),
    );
    expect(h.triggerCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ linkageId: linkageB, workspaceId: workspaceB }),
    );
    expect(result.results.filter((item) => item.action === 'CREATE_TRIGGER')).toHaveLength(2);
  });
});
