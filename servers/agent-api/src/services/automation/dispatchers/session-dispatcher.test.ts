import { beforeEach, describe, expect, it, vi } from 'vitest';

const controllerFindOne = vi.fn();
const directoryFindOne = vi.fn();
const createSessionMock = vi.fn();
const awaitSessionIdleMock = vi.fn();
const enqueueMock = vi.fn();
const tryDispatchMock = vi.fn();
const getAvailableServerTypesMock = vi.fn();

vi.mock('../../../models/controller.js', () => ({
  Controller: { findOne: (...args: unknown[]) => controllerFindOne(...args) },
}));
vi.mock('../../../models/working-directory.js', () => ({
  WorkingDirectory: { findOne: (...args: unknown[]) => directoryFindOne(...args) },
}));
vi.mock('../../session.js', () => ({
  sessionService: {
    create: (...args: unknown[]) => createSessionMock(...args),
    awaitSessionIdle: (...args: unknown[]) => awaitSessionIdleMock(...args),
  },
}));
vi.mock('../../session-queue.js', () => ({
  sessionQueueService: { enqueue: (...args: unknown[]) => enqueueMock(...args) },
}));
vi.mock('../../session-queue-dispatcher.js', () => ({
  sessionQueueDispatcher: { tryDispatch: (...args: unknown[]) => tryDispatchMock(...args) },
}));
vi.mock('../../workflow/capability.js', () => ({
  getAvailableServerTypes: (...args: unknown[]) => getAvailableServerTypesMock(...args),
}));

const { SessionTargetDispatcher } = await import('./session-dispatcher.js');
const dispatcher = new SessionTargetDispatcher();

function input(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u1',
    tenantId: 't1',
    workspaceId: 'w1',
    trigger: {
      id: 'trig1',
      tenantId: 't1',
      workspaceId: 'w1',
      name: '告警会话',
      kind: 'WEBHOOK' as const,
      targetKind: 'SESSION' as const,
      targetConfig: {
        workflow: null,
        session: {
          controllerId: 'controller1',
          workingDirectoryId: 'dir1',
          controllerName: null,
          workingDirectoryName: null,
          acpServerType: 'opencode',
          modelId: null,
          modeId: null,
          titleTemplate: '告警-{{payload.id}}',
          initNewWorktree: false,
          systemPrompt: null,
        },
        workgroup: null,
        bot: null,
      },
      createdByUserId: 'u1',
    },
    source: 'WEBHOOK' as const,
    sourceSummary: 'Webhook push',
    renderedPrompt: '请排查故障',
    renderTemplate: async (template: string | null | undefined) =>
      template ? template.replace('{{payload.id}}', '101') : '',
    ...overrides,
  };
}

describe('SessionTargetDispatcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    controllerFindOne.mockReturnValue({ select: () => ({ lean: async () => ({ status: 'online' }) }) });
    directoryFindOne.mockReturnValue({ lean: async () => ({ _id: 'dir1' }) });
    getAvailableServerTypesMock.mockResolvedValue(['opencode']);
    createSessionMock.mockResolvedValue({ id: '507f1f77bcf86cd799439011' });
    awaitSessionIdleMock.mockResolvedValue('idling');
    enqueueMock.mockResolvedValue({ id: 'qp1', status: 'PENDING' });
    tryDispatchMock.mockResolvedValue({ id: 'qp1', status: 'DISPATCHING' });
  });

  it('预设标题落入 create；等待会话 idling 后显式派发首条指令且写入 AcpMessage', async () => {
    const result = await dispatcher.dispatch(input());
    expect(result).toEqual({ createdResourceType: 'SESSION', createdResourceId: '507f1f77bcf86cd799439011' });
    expect(createSessionMock).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        controllerId: 'controller1',
        workingDirectoryId: 'dir1',
        acpServerType: 'opencode',
        title: '告警-101',
      }),
    );
    expect(enqueueMock).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'u1', {
      content: '请排查故障',
      mode: 'QUEUE',
    });
    expect(awaitSessionIdleMock).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
    expect(tryDispatchMock).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'explicit');
  });

  it('空模板渲染仅创建会话、不入队空消息也不等待空闲', async () => {
    await dispatcher.dispatch(input({ renderedPrompt: '   ' }));
    expect(createSessionMock).toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(awaitSessionIdleMock).not.toHaveBeenCalled();
    expect(tryDispatchMock).not.toHaveBeenCalled();
  });

  it('会话超时/终态未进入 idling → AUTOMATION_DISPATCH_FAILED（可审计失败）', async () => {
    awaitSessionIdleMock.mockResolvedValue('timeout');
    await expect(dispatcher.dispatch(input())).rejects.toMatchObject({
      code: 'AUTOMATION_DISPATCH_FAILED',
    });
    expect(tryDispatchMock).not.toHaveBeenCalled();
  });

  it('显式派发返回 null → AUTOMATION_DISPATCH_FAILED', async () => {
    tryDispatchMock.mockResolvedValue(null);
    await expect(dispatcher.dispatch(input())).rejects.toMatchObject({
      code: 'AUTOMATION_DISPATCH_FAILED',
    });
    expect(awaitSessionIdleMock).toHaveBeenCalledTimes(2);
  });

  it('控制器离线 → TARGET_CONTROLLER_OFFLINE', async () => {
    controllerFindOne.mockReturnValue({ select: () => ({ lean: async () => ({ status: 'offline' }) }) });
    await expect(dispatcher.dispatch(input())).rejects.toMatchObject({ code: 'TARGET_CONTROLLER_OFFLINE' });
    expect(createSessionMock).not.toHaveBeenCalled();
  });
});
