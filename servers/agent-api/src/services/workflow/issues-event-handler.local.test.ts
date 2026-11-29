import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  triggerFindById: vi.fn(),
  triggerUpdateOne: vi.fn(),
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
    create: vi.fn(),
    find: vi.fn(),
  },
}));
vi.mock('../../models/controller.js', () => ({
  Controller: { findById: h.controllerFindById, findOne: vi.fn() },
}));
vi.mock('../../models/controller-workspace.js', () => ({
  ControllerWorkspace: { findOne: h.workspaceFindOne },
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
    defaultWorkspace: h.defaultWorkspace,
  },
}));

import { IssuesTriggerRunner } from './issues-event-handler.js';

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
      { $set: { workspaceId, status: 'PENDING_INSTANTIATE' } },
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
      { $set: { workspaceId, status: 'PENDING_INSTANTIATE' } },
    );
  });
});
