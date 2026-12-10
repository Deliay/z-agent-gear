import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ControlPlaneAuth } from './types.js';

const mocks = vi.hoisted(() => ({
  runInWorkspace: vi.fn(),
  resolveResourceWorkspace: vi.fn(),
  sessionCreate: vi.fn(),
  sessionFindById: vi.fn(),
  enqueue: vi.fn(),
  sendUserMessage: vi.fn(),
  configuredFindById: vi.fn(),
  instantiate: vi.fn(),
  sendMessageByHuman: vi.fn(),
}));

vi.mock('./workspace-scope.js', () => ({
  runInWorkspace: mocks.runInWorkspace,
  runInAllowedWorkspaces: vi.fn(),
  resolveVisibleAllowlist: vi.fn(),
  resolveResourceWorkspace: mocks.resolveResourceWorkspace,
  assertWorkspaceAllowed: vi.fn(),
  toAuthenticatedUser: vi.fn(),
}));

vi.mock('../session.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../session.js')>();
  return {
    ...actual,
    sessionService: { create: mocks.sessionCreate, findById: mocks.sessionFindById },
  };
});

vi.mock('../session-queue.js', () => ({
  sessionQueueService: { enqueue: mocks.enqueue },
}));

vi.mock('../session-message-service.js', () => ({
  sessionMessageService: { sendUserMessage: mocks.sendUserMessage },
  SESSION_MESSAGE_ERRORS: { notFound: 'Session not found', ended: 'session is ended', revertInProgress: 'revert in progress' },
}));

vi.mock('../workflow/configured.js', () => ({
  configuredWorkflowService: { findById: mocks.configuredFindById },
}));

vi.mock('../workflow/instance.js', () => ({
  workflowInstanceService: { instantiate: mocks.instantiate },
}));

vi.mock('../workgroup/service.js', () => ({
  workgroupService: { sendMessageByHuman: mocks.sendMessageByHuman },
}));

import { executeTool } from './tools.js';
import { WorkgroupError } from '../workgroup/errors.js';

const WS = '507f1f77bcf86cd799439011';
const PROJECT = '507f1f77bcf86cd799439012';
const CONTROLLER = '507f1f77bcf86cd799439013';
const auth: ControlPlaneAuth = {
  patId: 'p1',
  userId: 'u1',
  tenantId: 't1',
  workspaceIds: [WS],
  scopes: [
    'SESSIONS_READ',
    'SESSIONS_WRITE',
    'WORKFLOWS_READ',
    'WORKFLOWS_TRIGGER',
    'WORKGROUPS_DISPATCH',
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runInWorkspace.mockImplementation(
    async (_auth: unknown, _id: string, fn: (ctx: { id: string }) => Promise<unknown>) => fn({ id: WS }),
  );
});

describe('T-CPMCPD 调度工具', () => {
  it('T-CPMCPD1 create_session 投影 CreateSessionInput，initialPrompt 入队 QUEUE', async () => {
    mocks.sessionCreate.mockResolvedValue({ id: 'sess1', status: 'creating' });
    mocks.enqueue.mockResolvedValue({ id: 'q1' });

    const result = await executeTool(auth, 'create_session', {
      workspaceId: WS,
      controllerId: CONTROLLER,
      projectWorkspaceId: PROJECT,
      acpServerType: 'opencode',
      initialPrompt: 'hello',
    });
    expect(result.error).toBeUndefined();
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        controllerId: CONTROLLER,
        workspaceId: PROJECT,
        resourceWorkspaceId: WS,
        acpServerType: 'opencode',
      }),
    );
    expect(mocks.enqueue).toHaveBeenCalledWith('sess1', 'u1', {
      content: 'hello',
      mode: 'QUEUE',
    });
    expect(result.data).toMatchObject({
      sessionId: 'sess1',
      queuedPromptId: 'q1',
      initialPromptAccepted: true,
    });
  });

  it('T-CPMCPD1 无 initialPrompt：不建队列，accepted=null', async () => {
    mocks.sessionCreate.mockResolvedValue({ id: 'sess2', status: 'creating' });
    const result = await executeTool(auth, 'create_session', {
      workspaceId: WS,
      controllerId: CONTROLLER,
      projectWorkspaceId: PROJECT,
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({
      queuedPromptId: null,
      initialPromptAccepted: null,
    });
  });

  it('T-CPMCPD1 入队失败：会话保留并返回真实错误码 QUEUE_FULL', async () => {
    mocks.sessionCreate.mockResolvedValue({ id: 'sess3', status: 'creating' });
    mocks.enqueue.mockRejectedValue(
      Object.assign(new Error('queue is full'), { extensions: { code: 'QUEUE_FULL' } }),
    );
    const result = await executeTool(auth, 'create_session', {
      workspaceId: WS,
      controllerId: CONTROLLER,
      projectWorkspaceId: PROJECT,
      initialPrompt: 'hello',
    });
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({
      sessionId: 'sess3',
      queuedPromptId: null,
      initialPromptAccepted: false,
      initialPromptError: 'QUEUE_FULL',
    });
  });

  it('T-CPMCPD1 畸形 id 参数 → VALIDATION_ERROR（不落 CastError/INTERNAL_ERROR）', async () => {
    for (const args of [
      { workspaceId: WS, controllerId: 'not-an-id', projectWorkspaceId: PROJECT },
      { workspaceId: WS, controllerId: CONTROLLER, projectWorkspaceId: 'bad' },
    ]) {
      const result = await executeTool(auth, 'create_session', args);
      expect(result.error?.code).toBe('VALIDATION_ERROR');
    }
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it('T-CPMCPD3 send_session_message：ended 会话拒绝且不写消息；running 正常；只读映射 SESSION_NOT_FOUND', async () => {
    mocks.resolveResourceWorkspace.mockResolvedValue(WS);

    mocks.sessionFindById.mockResolvedValue({ id: '507f1f77bcf86cd799439099', status: 'ended' });
    const ended = await executeTool(auth, 'send_session_message', {
      sessionId: '507f1f77bcf86cd799439099',
      text: 'hi',
    });
    expect(ended.error?.code).toBe('SESSION_NOT_FOUND');
    expect(mocks.sendUserMessage).not.toHaveBeenCalled();

    mocks.sessionFindById.mockResolvedValue({ id: '507f1f77bcf86cd799439099', status: 'running' });
    mocks.sendUserMessage.mockResolvedValue({
      id: 'msg1',
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    const ok = await executeTool(auth, 'send_session_message', {
      sessionId: '507f1f77bcf86cd799439099',
      text: 'hi',
    });
    expect(ok.data).toMatchObject({ messageId: 'msg1' });

    // 共享链路仍可把只读/不存在统一映射为 SESSION_NOT_FOUND（保持既有语义）
    mocks.sendUserMessage.mockRejectedValue(new Error('session is ended'));
    const shared = await executeTool(auth, 'send_session_message', {
      sessionId: '507f1f77bcf86cd799439099',
      text: 'hi',
    });
    expect(shared.error?.code).toBe('SESSION_NOT_FOUND');
  });

  it('T-CPMCPD4 trigger_workflow 用配置快照投影节点、name 缺省配置名', async () => {
    mocks.resolveResourceWorkspace.mockResolvedValue(WS);
    mocks.configuredFindById.mockResolvedValue({
      name: '配置名',
      controllerId: CONTROLLER,
      nodes: [
        {
          nodeKey: 'input',
          type: 'HUMAN',
          name: '输入',
          stage: 's1',
          dependsOn: [],
          requiresWorktree: false,
          linkUpstreamPullRequest: false,
        },
      ],
    });
    mocks.instantiate.mockResolvedValue({
      _id: 'i1',
      name: '配置名',
      nodes: [{ status: 'READY' }],
    });

    const result = await executeTool(auth, 'trigger_workflow', {
      workspaceId: WS,
      configuredWorkflowId: '507f1f77bcf86cd799439099',
      controllerId: CONTROLLER,
      projectWorkspaceId: PROJECT,
    });
    expect(result.data).toMatchObject({
      instanceId: 'i1',
      name: '配置名',
      firstNodeStatus: 'READY',
    });
    const input = mocks.instantiate.mock.calls[0][1];
    expect(input).toMatchObject({
      source: 'CONFIGURED',
      workspaceId: PROJECT,
      name: '配置名',
    });
    expect(input.nodes[0]).toMatchObject({ nodeKey: 'input', type: 'HUMAN', stage: 's1' });
  });

  it('T-CPMCPD4 trigger_workflow 缺参数/配置不存在 → VALIDATION_ERROR / RESOURCE_NOT_FOUND', async () => {
    const invalid = await executeTool(auth, 'trigger_workflow', {
      workspaceId: WS,
      configuredWorkflowId: 'bad',
      controllerId: CONTROLLER,
      projectWorkspaceId: PROJECT,
    });
    expect(invalid.error?.code).toBe('VALIDATION_ERROR');

    mocks.resolveResourceWorkspace.mockResolvedValue(WS);
    mocks.configuredFindById.mockResolvedValue(null);
    const missing = await executeTool(auth, 'trigger_workflow', {
      workspaceId: WS,
      configuredWorkflowId: '507f1f77bcf86cd799439099',
      controllerId: CONTROLLER,
      projectWorkspaceId: PROJECT,
    });
    expect(missing.error?.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('T-CPMCPD5 dispatch_workgroup_task 走 sendMessageByHuman；只读映射 READ_ONLY_WORKSPACE', async () => {
    mocks.resolveResourceWorkspace.mockResolvedValue(WS);
    mocks.sendMessageByHuman.mockResolvedValue({
      id: 'm1',
      slug: 'topic',
      subject: 'sub',
      sender: 'human',
    });
    const ok = await executeTool(auth, 'dispatch_workgroup_task', {
      workgroupId: '507f1f77bcf86cd799439099',
      task: '继续',
    });
    expect(ok.data).toMatchObject({ messageId: 'm1', slug: 'topic', sender: 'human' });
    expect(mocks.sendMessageByHuman).toHaveBeenCalledWith('u1', '507f1f77bcf86cd799439099', {
      body: '继续',
    });

    mocks.sendMessageByHuman.mockRejectedValue(
      new WorkgroupError('FORBIDDEN', 'global workspace is read-only'),
    );
    const readonly = await executeTool(auth, 'dispatch_workgroup_task', {
      workgroupId: '507f1f77bcf86cd799439099',
      task: '继续',
    });
    expect(readonly.error?.code).toBe('READ_ONLY_WORKSPACE');
  });
});
