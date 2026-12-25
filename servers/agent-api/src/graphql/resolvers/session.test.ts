import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../../services/session.js', () => ({
  sessionService: {
    findAllByUser: vi.fn(),
    findById: vi.fn(),
    getMessages: vi.fn(),
    getAcpCapabilities: vi.fn(),
    getAcpServerOptions: vi.fn(),
    create: vi.fn(),
    close: vi.fn(),
    delete: vi.fn(),
    addMessage: vi.fn(),
    cancelGeneration: vi.fn(),
    resume: vi.fn(),
    setMode: vi.fn(),
    setModel: vi.fn(),
    setConfigOption: vi.fn(),
    refreshAcpCapabilities: vi.fn(),
    refreshAcpServerOptions: vi.fn(),
    assertSessionWritable: vi.fn(),
    setArchived: vi.fn(),
    resolveSessionReadOnlyReason: vi.fn(),
    matchWorkspaceSessions: vi.fn(),
  },
}));

vi.mock('../../services/checkpoint-service.js', () => ({
  checkpointService: {
    isRevertInProgress: vi.fn(async () => false),
    listCheckpoints: vi.fn(),
    preview: vi.fn(),
    revert: vi.fn(),
    undo: vi.fn(),
  },
  CheckpointError: class CheckpointError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

const gitChangesMock = vi.hoisted(() => ({
  status: vi.fn(),
  diff: vi.fn(),
  getPullRequest: vi.fn(),
  resolveSessionPullRequestContext: vi.fn(),
  stage: vi.fn(),
  commit: vi.fn(),
  push: vi.fn(),
  createPullRequest: vi.fn(),
  generateCommitMessage: vi.fn(),
}));

vi.mock('../../services/git-changes-service.js', () => ({
  gitChangesService: gitChangesMock,
  GitChangesError: class GitChangesError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock('../../services/pty-token.js', () => ({
  allocatePtyId: vi.fn((sessionId: string) => `${sessionId}:pty-1`),
  issuePtyToken: vi.fn(),
}));

vi.mock('../../config/index.js', () => ({
  config: { controllerApiPublicEndpoint: 'http://localhost:35273' },
}));

vi.mock('../../services/working-directory.js', () => ({
  workingDirectoryService: {
    findById: vi.fn(),
  },
}));

vi.mock('../../services/session-interaction-service.js', () => ({
  sessionInteractionService: {
    listBySession: vi.fn(),
  },
}));

vi.mock('../../services/session-import.js', () => ({
  sessionImportService: {
    listHistorySessions: vi.fn(),
    deleteHistorySession: vi.fn(),
    importSessions: vi.fn(),
  },
}));

vi.mock('../../services/model.js', () => ({
  modelService: {
    listSourceLibrary: vi.fn(),
  },
}));

vi.mock('../../services/cloud-host-service.js', () => ({
  cloudHostService: {
    mapCloudHost: vi.fn((host: Record<string, unknown>) => ({
      id: String(host._id),
      status: host.status,
      deletedAt: host.deletedAt ?? null,
    })),
  },
}));

vi.mock('../../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));

vi.mock('../../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));

vi.mock('../../models/session.js', () => ({
  SESSION_RUNTIME_KINDS: ['ACP_CONTROLLER', 'HOSTED_TOOL_LOOP'],
  normalizeSessionRuntimeKind: (runtimeKind?: string | null) =>
    runtimeKind === 'HOSTED_TOOL_LOOP' ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER',
  Session: { find: vi.fn(), findOne: vi.fn() },
}));

vi.mock('../../services/session-review-service.js', () => ({
  sessionReviewService: { findById: vi.fn(), listByUser: vi.fn(), submit: vi.fn(), cancel: vi.fn() },
}));

vi.mock('../../services/session-queue.js', () => ({
  sessionQueueService: {
    enqueue: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    getQueuedPrompt: vi.fn(),
    assertOwnedSession: vi.fn(),
    listForSession: vi.fn(),
  },
}));

vi.mock('../../services/session-queue-dispatcher.js', () => ({
  sessionQueueDispatcher: {
    settleAfterMutation: vi.fn(),
    tryDispatch: vi.fn(),
    recoverStaleDispatching: vi.fn(),
  },
}));

vi.mock('../../services/session-queue-steering.js', () => ({
  sessionQueueSteeringService: {
    steer: vi.fn(),
  },
}));

const trackerMock = vi.hoisted(() => ({
  repoPullRequestDetailForSession: vi.fn(),
}));
vi.mock('../../services/github-tracker-service.js', () => ({
  githubTrackerService: trackerMock,
}));
const issueSessionMock = vi.hoisted(() => ({
  createSessionFromIssue: vi.fn(),
}));
vi.mock('../../services/github-issue-session.js', () => ({
  githubIssueSessionService: issueSessionMock,
}));
const prFeedbackMock = vi.hoisted(() => ({
  dispatchPrFeedbackToSession: vi.fn(),
}));
vi.mock('../../services/pr-feedback-dispatch.js', () => ({
  prFeedbackDispatchService: prFeedbackMock,
}));

import { sessionResolvers } from './session.js';
import { GitHubTrackerError } from '../../services/github-tracker-errors.js';
import { workingDirectoryResolvers } from './working-directory.js';
import { GitChangesError } from '../../services/git-changes-service.js';
import { checkpointService } from '../../services/checkpoint-service.js';
import { sessionService } from '../../services/session.js';
import { sessionImportService } from '../../services/session-import.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { modelService } from '../../services/model.js';
import { Controller } from '../../models/controller.js';
import { CloudHost } from '../../models/cloud-host.js';
import { Session } from '../../models/session.js';
import { sessionReviewService } from '../../services/session-review-service.js';
import { ReviewValidationError } from '../../services/session-review-validation.js';
import { sessionQueueService } from '../../services/session-queue.js';
import { sessionQueueDispatcher } from '../../services/session-queue-dispatcher.js';
import { sessionQueueSteeringService } from '../../services/session-queue-steering.js';
import { runWithWorkspace } from '../../services/workspace-context.js';
import { allocatePtyId, issuePtyToken } from '../../services/pty-token.js';
import { config } from '../../config/index.js';
import type { AuthContext } from './auth.js';

function createContext(): AuthContext {
  return { currentUser: { id: 'user-1', username: 'u' } };
}

function chain(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

const context = { currentUser: { id: 'user-1' } } as never;
const parent = { controllerId: 'ctrl-1', userId: 'user-1' } as never;

describe('Session field resolvers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-SR1: features 返回快照内 features 的深拷贝', () => {
    const features = [{ id: 'session.load', status: 'supported', detail: null }];
    const session = { agentCapabilities: { features } };

    const result = sessionResolvers.Session.features(session);

    expect(result).toEqual(features);
    expect(result).not.toBe(features);
    result[0].id = 'mutated';
    expect(features[0].id).toBe('session.load');
  });

  it('T-SR2: 无快照/脏数据返回 []', () => {
    expect(sessionResolvers.Session.features({})).toEqual([]);
    expect(sessionResolvers.Session.features({ agentCapabilities: null })).toEqual([]);
    expect(sessionResolvers.Session.features({ agentCapabilities: { features: 'oops' } })).toEqual([]);
    expect(sessionResolvers.Session.agentCapabilities({})).toBeNull();
  });

  it('T-SR3: availableModels 按平台库/前缀/兜底分组', async () => {
    vi.mocked(modelService.listSourceLibrary).mockResolvedValue([
      { name: 'gpt-4o', scope: 'global' },
      { name: 'my-model', scope: 'user' },
    ]);

    const result = await sessionResolvers.Session.availableModels(
      {
        availableModels: [
          { id: 'gpt-4o', name: 'gpt-4o' },
          { id: 'my-model', name: 'my-model' },
          { id: 'opencode-go/kimi-k3', name: 'Kimi K3' },
          { id: 'local-llm', name: 'Local LLM' },
        ],
      },
      {},
      createContext(),
    );

    expect(result.map((m: { group: string }) => m.group)).toEqual([
      '平台内置',
      '自定义',
      'Agent 自带',
      '来源未知',
    ]);
    expect(result.map((m: { basis: string }) => m.basis)).toEqual([
      '按平台模型库比对（平台内置）',
      '按平台模型库比对（自定义）',
      '按标识前缀判定（opencode-go）',
      '无法判定',
    ]);
  });

  it('T-SR4: 同一 context 两次解析只调用一次 listSourceLibrary', async () => {
    vi.mocked(modelService.listSourceLibrary).mockResolvedValue([]);
    const ctx = createContext();
    const session = { availableModels: [{ id: 'a/b', name: 'B' }] };

    await sessionResolvers.Session.availableModels(session, {}, ctx);
    await sessionResolvers.Session.availableModels(session, {}, ctx);

    expect(modelService.listSourceLibrary).toHaveBeenCalledTimes(1);
  });

  it('T-SR5: 空 availableModels 不查库，返回 []', async () => {
    const result = await sessionResolvers.Session.availableModels(
      { availableModels: [] },
      {},
      createContext(),
    );

    expect(result).toEqual([]);
    expect(modelService.listSourceLibrary).not.toHaveBeenCalled();
  });
});

describe('sessionResolvers.Session cloud host read-only fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('D-1 controllerType returns the controller type without relying on controllers list', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      chain({ type: 'cloud' }) as never,
    );

    await expect(
      sessionResolvers.Session.controllerType(parent, {}, context),
    ).resolves.toBe('cloud');
    expect(Controller.findOne).toHaveBeenCalledWith({ _id: 'ctrl-1', userId: 'user-1' });
  });

  it('D-1 cloudHost returns the soft-deleted host for read-only rendering', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(chain({ type: 'cloud' }) as never);
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain({ _id: 'cloud-1', status: 'STOPPED', deletedAt: new Date() }) as never,
    );

    const result = await sessionResolvers.Session.cloudHost(parent, {}, context);

    expect(result).toMatchObject({ id: 'cloud-1', status: 'STOPPED' });
    expect((result as { deletedAt: Date | null }).deletedAt).toBeInstanceOf(Date);
    // 软删除留档必须可返回：不过滤 deletedAt
    expect(CloudHost.findOne).toHaveBeenCalledWith({
      controllerId: 'ctrl-1',
      userId: 'user-1',
    });
  });

  it('cloudHost returns null for non-cloud controllers', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(chain({ type: 'local' }) as never);

    await expect(
      sessionResolvers.Session.cloudHost(parent, {}, context),
    ).resolves.toBeNull();
    expect(CloudHost.findOne).not.toHaveBeenCalled();
  });

  it('returns null without authentication', async () => {
    const anon = { currentUser: null } as never;
    await expect(sessionResolvers.Session.controllerType(parent, {}, anon)).resolves.toBeNull();
    await expect(sessionResolvers.Session.cloudHost(parent, {}, anon)).resolves.toBeNull();
  });

  it('T-SR-TEAM: 工作区上下文内不再按 userId 过滤（团队租户可查看他人创建的控制器）', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(chain({ type: 'cloud' }) as never);
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain({ _id: 'cloud-1', status: 'RUNNING', deletedAt: null }) as never,
    );

    await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: 'tenant-team',
        type: 'global',
        role: 'admin',
        readOnly: false,
        globalWorkspaceId: 'ws-team',
      },
      async () => {
        await sessionResolvers.Session.controllerType(parent, {}, context);
        await sessionResolvers.Session.cloudHost(parent, {}, context);
      },
    );

    expect(Controller.findOne).toHaveBeenCalledWith({ _id: 'ctrl-1' });
    expect(CloudHost.findOne).toHaveBeenCalledWith({ controllerId: 'ctrl-1' });
  });
});

describe('sessionResolvers.Mutation.createSession', () => {
  const context = { currentUser: { id: 'user-1', username: 'u' } } as never;
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('treats an explicit empty mcpServerIds array as "no MCP"', async () => {
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-1' } as never);

    await sessionResolvers.Mutation.createSession(
      {},
      {
        input: {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          mcpServerIds: [],
        },
      },
      context,
    );

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ mcpServerIds: [] }),
    );
  });

  it('passes undefined when mcpServerIds is omitted so controller defaults apply', async () => {
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-1' } as never);

    await sessionResolvers.Mutation.createSession(
      {},
      { input: { controllerId: 'ctrl-1', acpServerType: 'opencode', workspaceId: 'ws-1' } },
      context,
    );

    const arg = vi.mocked(sessionService.create).mock.calls[0][1] as Record<string, unknown>;
    expect(arg.mcpServerIds).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(arg, 'mcpServerIds')).toBe(true);
  });

  it('forwards customMcpServerIds (null normalized to undefined)', async () => {
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-1' } as never);

    await sessionResolvers.Mutation.createSession(
      {},
      {
        input: {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          customMcpServerIds: ['64b0000000000000000000c1'],
        },
      },
      context,
    );

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ customMcpServerIds: ['64b0000000000000000000c1'] }),
    );
  });

  it('forwards modeId/modelId and normalizes null to undefined', async () => {
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-1' } as never);

    await sessionResolvers.Mutation.createSession(
      {},
      {
        input: {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          modeId: 'plan',
          modelId: null,
        },
      },
      context,
    );

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ modeId: 'plan', modelId: undefined }),
    );
  });
});

describe('sessionResolvers.Mutation.refreshAcpServerOptions', () => {
  const context = { currentUser: { id: 'user-1', username: 'u' } } as never;

  it('delegates to the service with the authenticated user', async () => {
    vi.mocked(sessionService.refreshAcpServerOptions).mockResolvedValue({
      modes: [],
      models: [],
      currentModeId: null,
      currentModelId: null,
      probedAt: null,
    } as never);

    await sessionResolvers.Mutation.refreshAcpServerOptions(
      {},
      { controllerId: 'ctrl-1', acpServerType: 'opencode' },
      context,
    );

    expect(sessionService.refreshAcpServerOptions).toHaveBeenCalledWith(
      'ctrl-1',
      'opencode',
      'user-1',
    );
  });

  it('requires authentication', async () => {
    await expect(
      sessionResolvers.Mutation.refreshAcpServerOptions(
        {},
        { controllerId: 'ctrl-1', acpServerType: 'opencode' },
        { currentUser: null } as never,
      ),
    ).rejects.toThrow('Not authenticated');
  });
});

// ---------------------------------------------------------------------------
// 会话管理优化（T-RES1~3）：archiveSession / sessions(archived) / readOnlyReason /
// workspaceArchiveImpact
// ---------------------------------------------------------------------------

describe('sessionResolvers 会话归档与只读（T-RES1~3）', () => {
  const context = createContext();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-RES1: 未认证拒绝（archiveSession / workspaceArchiveImpact / sessions）', async () => {
    const anon = { currentUser: null } as never;

    await expect(
      sessionResolvers.Mutation.archiveSession({}, { id: 's-1', archived: true }, anon),
    ).rejects.toThrow('Not authenticated');
    await expect(
      workingDirectoryResolvers.Mutation.workspaceArchiveImpact({}, { id: 'ws-1' }, anon),
    ).rejects.toThrow('Not authenticated');
    await expect(sessionResolvers.Query.sessions({}, {}, anon)).rejects.toThrow(
      'Not authenticated',
    );
    expect(sessionService.setArchived).not.toHaveBeenCalled();
    expect(sessionService.findAllByUser).not.toHaveBeenCalled();
  });

  it('archiveSession 透传 userId/id/archived，服务层错误文案原样透传', async () => {
    vi.mocked(sessionService.setArchived).mockResolvedValue(true as never);
    await expect(
      sessionResolvers.Mutation.archiveSession({}, { id: 's-1', archived: true }, context),
    ).resolves.toBe(true);
    expect(sessionService.setArchived).toHaveBeenCalledWith('user-1', 's-1', true);

    vi.mocked(sessionService.setArchived).mockRejectedValue(new Error('Session not found'));
    await expect(
      sessionResolvers.Mutation.archiveSession({}, { id: 's-1', archived: true }, context),
    ).rejects.toThrow('Session not found');

    vi.mocked(sessionService.setArchived).mockRejectedValue(
      new Error('ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED'),
    );
    await expect(
      sessionResolvers.Mutation.archiveSession({}, { id: 's-1', archived: true }, context),
    ).rejects.toThrow('ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED');
  });

  it('T-RES2: Query.sessions 透传 archived（与 includeWorkflowSessions/controllerId 正交）', async () => {
    vi.mocked(sessionService.findAllByUser).mockResolvedValue([] as never);

    await sessionResolvers.Query.sessions(
      {},
      { archived: true, includeWorkflowSessions: true, controllerId: 'ctrl-1' },
      context,
    );
    expect(sessionService.findAllByUser).toHaveBeenCalledWith('user-1', {
      controllerId: 'ctrl-1',
      includeWorkflowSessions: true,
      archived: true,
    });

    await sessionResolvers.Query.sessions({}, {}, context);
    expect(sessionService.findAllByUser).toHaveBeenLastCalledWith('user-1', {
      controllerId: undefined,
      includeWorkflowSessions: undefined,
      archived: undefined,
    });
  });

  it('T-RES2b: workspaceArchiveImpact 与连带共用匹配函数，仅计未归档会话', async () => {
    vi.mocked(workingDirectoryService.findById).mockResolvedValue({
      id: 'ws-1',
      controllerId: 'ctrl-1',
      path: '/home/user/project',
      name: 'project',
    } as never);
    vi.mocked(sessionService.matchWorkspaceSessions).mockResolvedValue([
      { _id: 's-1', archivedAt: null },
      { _id: 's-2', archivedAt: new Date() },
      { _id: 's-3' },
    ] as never);

    await expect(
      workingDirectoryResolvers.Mutation.workspaceArchiveImpact({}, { id: 'ws-1' }, context),
    ).resolves.toEqual({ sessionCount: 2 });

    expect(sessionService.matchWorkspaceSessions).toHaveBeenCalledWith(
      { _id: 'ws-1', controllerId: 'ctrl-1', path: '/home/user/project', name: 'project' },
      'user-1',
    );

    vi.mocked(workingDirectoryService.findById).mockResolvedValue(null);
    await expect(
      workingDirectoryResolvers.Mutation.workspaceArchiveImpact({}, { id: 'ws-1' }, context),
    ).rejects.toThrow('Workspace not found');
  });

  it('T-RES3: Session.readOnlyReason 透出四态，未认证返回 null', async () => {
    vi.mocked(sessionService.resolveSessionReadOnlyReason).mockResolvedValue('WORKSPACE_MISSING');
    await expect(
      sessionResolvers.Session.readOnlyReason(parent, {}, context),
    ).resolves.toBe('WORKSPACE_MISSING');
    expect(sessionService.resolveSessionReadOnlyReason).toHaveBeenCalledWith(parent, 'user-1');

    vi.mocked(sessionService.resolveSessionReadOnlyReason).mockResolvedValue('CLOUD_HOST_DESTROYED');
    await expect(
      sessionResolvers.Session.readOnlyReason(parent, {}, context),
    ).resolves.toBe('CLOUD_HOST_DESTROYED');

    vi.mocked(sessionService.resolveSessionReadOnlyReason).mockResolvedValue(null);
    await expect(
      sessionResolvers.Session.readOnlyReason(parent, {}, context),
    ).resolves.toBeNull();

    await expect(
      sessionResolvers.Session.readOnlyReason(parent, {}, { currentUser: null } as never),
    ).resolves.toBeNull();
    expect(sessionService.resolveSessionReadOnlyReason).toHaveBeenCalledTimes(3);
  });
});

describe('Query.sessionInteractions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未认证抛 Not authenticated', async () => {
    await expect(
      sessionResolvers.Query.sessionInteractions({}, { sessionId: 'sess-1' }, { currentUser: null } as never),
    ).rejects.toThrow('Not authenticated');
  });

  it('非归属会话抛 Session not found（不查交互）', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue(null);
    await expect(
      sessionResolvers.Query.sessionInteractions({}, { sessionId: 'sess-1' }, context),
    ).rejects.toThrow('Session not found');
    expect(sessionInteractionService.listBySession).not.toHaveBeenCalled();
  });

  it('归属校验用 sessionService.findById(userId)；只读会话放行并按 createdAt 升序返回', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' } as never);
    const rows = [
      { id: 'i-1', interactionId: 'req-1', status: 'ACCEPTED' },
      { id: 'i-2', interactionId: 'req-2', status: 'PENDING' },
    ];
    vi.mocked(sessionInteractionService.listBySession).mockResolvedValue(rows as never);

    await expect(
      sessionResolvers.Query.sessionInteractions({}, { sessionId: 'sess-1' }, context),
    ).resolves.toEqual(rows);
    expect(sessionService.findById).toHaveBeenCalledWith('sess-1', 'user-1');
    expect(sessionInteractionService.listBySession).toHaveBeenCalledWith('sess-1');
  });
});

describe('sessionResolvers 输入透传（T-ATT/T-ADIR/T-CUR）', () => {
  const context = { currentUser: { id: 'user-1' } } as never;
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-ADIR3 createSession 透传 additionalDirectories 到 create', async () => {
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-1' } as never);

    await sessionResolvers.Mutation.createSession(
      {},
      {
        input: {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          additionalDirectories: ['/tmp/extra'],
        },
      },
      context,
    );

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ additionalDirectories: ['/tmp/extra'] }),
    );
  });

  it('T-ATT2 sendSessionMessage 透传 attachments 到 addMessage', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' } as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined as never);
    vi.mocked(sessionService.addMessage).mockResolvedValue({ id: 'msg-1' } as never);

    const attachments = [
      { type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' },
      { type: 'resource_link', uri: 'https://example.com/a.txt', name: 'a.txt' },
    ];
    await sessionResolvers.Mutation.sendSessionMessage(
      {},
      { sessionId: 'sess-1', content: 'hi', type: 'text', attachments },
      context,
    );

    expect(sessionService.addMessage).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ attachments }),
      { workspaceId: null, runtimeKind: 'ACP_CONTROLLER' },
    );
  });

  it('T-CKS3b sendSessionMessage 在回滚在途时拒 REVERT_IN_PROGRESS（G7）', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' } as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined as never);
    vi.mocked(checkpointService.isRevertInProgress).mockResolvedValueOnce(true);

    await expect(
      sessionResolvers.Mutation.sendSessionMessage(
        {},
        { sessionId: 'sess-1', content: 'hi', type: 'text' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'revert in progress' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-CKS1c revert/undo 只读错误逐字透传 session is ended（非 internal error）', async () => {
    vi.mocked(checkpointService.revert).mockRejectedValueOnce(new Error('session is ended'));
    await expect(
      sessionResolvers.Mutation.revertSessionToCheckpoint(
        {},
        { sessionId: 'sess-1', checkpointId: 'cp-1', mode: 'CODE_ONLY' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'session is ended' });

    vi.mocked(checkpointService.undo).mockRejectedValueOnce(new Error('session is ended'));
    await expect(
      sessionResolvers.Mutation.undoCheckpointRevert(
        {},
        { sessionId: 'sess-1', preRevertCheckpointId: 'pre-1' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'session is ended' });
  });

  it('T-ADIR3 resumeSession 透传 additionalDirectories 到 resume', async () => {
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' } as never);

    await sessionResolvers.Mutation.resumeSession(
      {},
      { id: 'sess-1', additionalDirectories: ['/tmp/extra'] },
      context,
    );

    expect(sessionService.resume).toHaveBeenCalledWith('sess-1', 'user-1', undefined, ['/tmp/extra']);
  });

  it('T-CG1 cancelGeneration 仅白名单透传只读拒绝文案', async () => {
    vi.mocked(sessionService.cancelGeneration).mockRejectedValueOnce(
      new Error('session is ended'),
    );
    await expect(
      sessionResolvers.Mutation.cancelGeneration(
        {},
        { sessionId: 'sess-1' },
        context,
      ),
    ).rejects.toThrow('session is ended');
  });

  it('T-CG2 cancelGeneration 未知基础设施异常收敛 internal error（不泄露原文）', async () => {
    vi.mocked(sessionService.cancelGeneration).mockRejectedValueOnce(
      new Error('connect ECONNREFUSED 127.0.0.1:6379 (collection: sessions)'),
    );
    await expect(
      sessionResolvers.Mutation.cancelGeneration(
        {},
        { sessionId: 'sess-1' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'internal error' });
  });

  it('T-CUR1 listHistorySessions 透传 cursor 并返回分页结构', async () => {
    vi.mocked(sessionImportService.listHistorySessions).mockResolvedValue({
      sessions: [],
      nextCursor: 'page-2',
    } as never);

    const result = await sessionResolvers.Query.listHistorySessions(
      {},
      { controllerId: 'ctrl-1', workspaceId: 'ws-1', cursor: 'page-1' },
      context,
    );

    expect(sessionImportService.listHistorySessions).toHaveBeenCalledWith(
      'user-1', 'ctrl-1', 'ws-1', 'opencode', 'page-1',
    );
    expect(result).toEqual({ sessions: [], nextCursor: 'page-2' });
  });
});

describe('Query.sessionReviews / sessionReview（契约 §3.2 增量）', () => {
  const SESSION_A = '64b000000000000000000001';
  const SESSION_B = '64b000000000000000000002';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockSessionTitles(rows: Array<{ _id: string; title?: string | null }>) {
    vi.mocked(Session.find).mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue(rows),
      }),
    } as never);
  }

  it('T-SR8 status 与 statuses 同时给出：逐字 BAD_USER_INPUT，且不调用服务层', async () => {
    await expect(
      sessionResolvers.Query.sessionReviews(
        {},
        { status: 'PENDING', statuses: ['APPROVED'], sessionId: SESSION_A },
        context,
      ),
    ).rejects.toMatchObject({
      message: 'Provide either status or statuses, not both',
      extensions: { code: 'BAD_USER_INPUT' },
    });
    expect(sessionReviewService.listByUser).not.toHaveBeenCalled();
  });

  it('T-SR7/T-SR10 sessionReviews 透传 statuses 并批量补齐 sessionTitle', async () => {
    vi.mocked(sessionReviewService.listByUser).mockResolvedValue([
      { id: 'r1', sessionId: SESSION_A },
      { id: 'r2', sessionId: SESSION_B },
    ] as never);
    mockSessionTitles([{ _id: SESSION_A, title: '重构会话' }]);

    const result = await sessionResolvers.Query.sessionReviews(
      {},
      { statuses: ['PENDING'] },
      context,
    );

    expect(sessionReviewService.listByUser).toHaveBeenCalledWith('user-1', {
      status: undefined,
      statuses: ['PENDING'],
      sessionId: undefined,
    });
    expect(result).toEqual([
      { id: 'r1', sessionId: SESSION_A, sessionTitle: '重构会话' },
      { id: 'r2', sessionId: SESSION_B, sessionTitle: null },
    ]);
  });

  it('T-SR10 sessionReview(id) 补齐 sessionTitle；不存在返回 null（不查标题）', async () => {
    vi.mocked(sessionReviewService.findById).mockResolvedValue({ id: 'r1', sessionId: SESSION_A } as never);
    mockSessionTitles([{ _id: SESSION_A, title: '接口优化' }]);

    await expect(
      sessionResolvers.Query.sessionReview({}, { id: 'r1' }, context),
    ).resolves.toEqual({ id: 'r1', sessionId: SESSION_A, sessionTitle: '接口优化' });

    vi.mocked(sessionReviewService.findById).mockResolvedValue(null as never);
    vi.mocked(Session.find).mockClear();

    await expect(
      sessionResolvers.Query.sessionReview({}, { id: 'missing' }, context),
    ).resolves.toBeNull();
    expect(Session.find).not.toHaveBeenCalled();
  });

  it('未认证拒绝 sessionReview / sessionReviews', async () => {
    const emptyCtx = { currentUser: null } as never;
    await expect(
      sessionResolvers.Query.sessionReviews({}, {}, emptyCtx),
    ).rejects.toThrow('Not authenticated');
    await expect(
      sessionResolvers.Query.sessionReview({}, { id: 'r1' }, emptyCtx),
    ).rejects.toThrow('Not authenticated');
  });
});

describe('Mutation.cancelSessionReview（T-RXP9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未认证拒绝，不调用服务层', async () => {
    await expect(
      sessionResolvers.Mutation.cancelSessionReview(
        {},
        { id: 'r1' },
        { currentUser: null } as never,
      ),
    ).rejects.toThrow('Not authenticated');
    expect(sessionReviewService.cancel).not.toHaveBeenCalled();
  });

  it('透传 currentUser.id 与 id，成功返回终态 SessionReview', async () => {
    const cancelled = {
      id: 'r1',
      sessionId: 's1',
      status: 'CANCELLED',
      cancelReason: 'user_cancelled',
      resolvedAt: '2026-12-14T01:00:00.000Z',
    };
    vi.mocked(sessionReviewService.cancel).mockResolvedValue(cancelled as never);

    await expect(
      sessionResolvers.Mutation.cancelSessionReview({}, { id: 'r1' }, context),
    ).resolves.toEqual(cancelled);
    expect(sessionReviewService.cancel).toHaveBeenCalledWith('user-1', 'r1');
  });

  it('CAS 失败文案原样透传（Review not found or already resolved）', async () => {
    vi.mocked(sessionReviewService.cancel).mockRejectedValue(
      new Error('Review not found or already resolved'),
    );
    await expect(
      sessionResolvers.Mutation.cancelSessionReview({}, { id: 'r1' }, context),
    ).rejects.toThrow('Review not found or already resolved');
  });
});

describe('sessionResolvers 待发队列（T-PQG1~3，Issue #720）', () => {
  const ctx = { currentUser: { id: 'user-1' } } as never;
  const item = {
    id: 'qp-1',
    sessionId: 'sess-1',
    content: 'hi',
    parts: [],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-PQG1: 未认证拒绝全部队列入口', async () => {
    const empty = { currentUser: null } as never;
    await expect(
      sessionResolvers.Mutation.enqueueSessionPrompt({}, { sessionId: 's', content: 'x' }, empty),
    ).rejects.toThrow('Not authenticated');
    await expect(
      sessionResolvers.Mutation.dispatchQueuedPrompt({}, { sessionId: 's' }, empty),
    ).rejects.toThrow('Not authenticated');
    await expect(
      sessionResolvers.Query.queuedPrompt({}, { sessionId: 's', queuedPromptId: 'q' }, empty),
    ).rejects.toThrow('Not authenticated');
  });

  it('T-PQG1b: 非归属会话错误逐字透传 Session not found', async () => {
    vi.mocked(sessionQueueService.enqueue).mockRejectedValueOnce(
      new GraphQLError('Session not found'),
    );
    await expect(
      sessionResolvers.Mutation.enqueueSessionPrompt({}, { sessionId: 'sess-x', content: 'x' }, ctx),
    ).rejects.toThrow('Session not found');
  });

  it('T-PQG1c: 只读会话 session is ended 逐字透传（白名单）', async () => {
    vi.mocked(sessionQueueService.remove).mockRejectedValueOnce(new Error('session is ended'));
    await expect(
      sessionResolvers.Mutation.removeQueuedPrompt({}, { sessionId: 'sess-1', queuedPromptId: 'qp-1' }, ctx),
    ).rejects.toThrow('session is ended');
  });

  it('T-PQG2: QUEUE_FULL / QUEUED_PROMPT_NOT_FOUND extensions.code 透传', async () => {
    vi.mocked(sessionQueueService.enqueue).mockRejectedValueOnce(
      new GraphQLError('queue is full', { extensions: { code: 'QUEUE_FULL' } }),
    );
    await expect(
      sessionResolvers.Mutation.enqueueSessionPrompt({}, { sessionId: 'sess-1', content: 'x' }, ctx),
    ).rejects.toMatchObject({ extensions: { code: 'QUEUE_FULL' } });

    vi.mocked(sessionQueueService.update).mockRejectedValueOnce(
      new GraphQLError('queued prompt not found or already dispatched', {
        extensions: { code: 'QUEUED_PROMPT_NOT_FOUND' },
      }),
    );
    await expect(
      sessionResolvers.Mutation.updateQueuedPrompt(
        {},
        { sessionId: 'sess-1', queuedPromptId: 'qp-x', content: 'x' },
        ctx,
      ),
    ).rejects.toMatchObject({ extensions: { code: 'QUEUED_PROMPT_NOT_FOUND' } });
  });

  it('T-PQG2b: 白名单外基础设施异常遮蔽为 internal error', async () => {
    vi.mocked(sessionQueueService.enqueue).mockRejectedValueOnce(new Error('Mongo connection refused'));
    await expect(
      sessionResolvers.Mutation.enqueueSessionPrompt({}, { sessionId: 'sess-1', content: 'x' }, ctx),
    ).rejects.toThrow('internal error');
  });

  it('T-PQG3: enqueue 空闲态后置派发返回本次项快照', async () => {
    vi.mocked(sessionQueueService.enqueue).mockResolvedValue(item as never);
    vi.mocked(sessionQueueDispatcher.settleAfterMutation).mockResolvedValue({
      ...item,
      status: 'DISPATCHING',
    } as never);

    const result = await sessionResolvers.Mutation.enqueueSessionPrompt(
      {},
      { sessionId: 'sess-1', content: 'hi', parts: undefined, attachments: undefined, mode: 'QUEUE' },
      ctx,
    );
    expect(sessionQueueService.enqueue).toHaveBeenCalledWith('sess-1', 'user-1', expect.objectContaining({
      content: 'hi',
      mode: 'QUEUE',
    }));
    expect(sessionQueueDispatcher.settleAfterMutation).toHaveBeenCalledWith('sess-1', 'qp-1', item, 'enqueue');
    expect(result).toMatchObject({ status: 'DISPATCHING' });
  });

  it('T-PQG3b: dispatchQueuedPrompt 幂等返回 null；steerSession 委托 steering 编排', async () => {
    vi.mocked(sessionQueueService.assertOwnedSession).mockResolvedValue({} as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined as never);
    vi.mocked(sessionQueueDispatcher.tryDispatch).mockResolvedValue(null as never);

    await expect(
      sessionResolvers.Mutation.dispatchQueuedPrompt({}, { sessionId: 'sess-1' }, ctx),
    ).resolves.toBeNull();
    expect(sessionQueueDispatcher.tryDispatch).toHaveBeenCalledWith('sess-1', 'explicit');

    vi.mocked(sessionQueueSteeringService.steer).mockResolvedValue(item as never);
    await sessionResolvers.Mutation.steerSession(
      {},
      { sessionId: 'sess-1', content: '纠正', queuedPromptId: 'qp-1' },
      ctx,
    );
    expect(sessionQueueSteeringService.steer).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      expect.objectContaining({ content: '纠正', queuedPromptId: 'qp-1' }),
    );
  });

  it('T-PQD8: Session.queuedPrompts 读路径先做滞留复查再取摘要投影', async () => {
    vi.mocked(sessionQueueService.listForSession).mockResolvedValue([item] as never);
    const result = await sessionResolvers.Session.queuedPrompts(
      { id: 'sess-1', _id: 'sess-1' },
    );
    expect(sessionQueueDispatcher.recoverStaleDispatching).toHaveBeenCalledWith('sess-1');
    expect(sessionQueueService.listForSession).toHaveBeenCalledWith('sess-1');
    expect(result).toEqual([item]);
  });
});

describe('Git 变更 GraphQL resolver（T-GDCG1~2）', () => {
  const ctx = { currentUser: { id: 'user-1' } } as never;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未认证全部 Query/Mutation 拒绝', async () => {
    const anon = { currentUser: null } as never;
    await expect(sessionResolvers.Query.sessionGitStatus({}, { sessionId: 's1' }, anon)).rejects.toThrow(
      'Not authenticated',
    );
    await expect(
      sessionResolvers.Mutation.stageSessionGitFiles(
        {},
        { sessionId: 's1', paths: ['a.ts'], staged: true },
        anon,
      ),
    ).rejects.toThrow('Not authenticated');
  });

  it('sessionGitStatus 委托服务并透传 userId', async () => {
    gitChangesMock.status.mockResolvedValue({ isGitRepo: true, totalCount: 1 });
    const result = await sessionResolvers.Query.sessionGitStatus({}, { sessionId: 's1' }, ctx);
    expect(gitChangesMock.status).toHaveBeenCalledWith('s1', 'user-1');
    expect(result).toMatchObject({ isGitRepo: true, totalCount: 1 });
  });

  it('GitChangesError 带 extensions.code；NOT_FOUND 仅透传文案', async () => {
    gitChangesMock.diff.mockRejectedValue(new GitChangesError('基准分支不存在，无法对比', 'BASE_REF_NOT_FOUND'));
    await expect(
      sessionResolvers.Query.sessionGitDiff({}, { sessionId: 's1', scope: 'VS_BASE' }, ctx),
    ).rejects.toMatchObject({
      message: '基准分支不存在，无法对比',
      extensions: { code: 'BASE_REF_NOT_FOUND' },
    });

    gitChangesMock.diff.mockRejectedValue(new GitChangesError('Session not found', 'NOT_FOUND'));
    await expect(
      sessionResolvers.Query.sessionGitDiff({}, { sessionId: 's1', scope: 'WORKING_TREE' }, ctx),
    ).rejects.toMatchObject({ message: 'Session not found' });
  });

  it('只读/归属守卫逐字透传，白名单外遮蔽 internal error', async () => {
    gitChangesMock.stage.mockRejectedValue(new Error('session is ended'));
    await expect(
      sessionResolvers.Mutation.stageSessionGitFiles(
        {},
        { sessionId: 's1', paths: ['a.ts'], staged: true },
        ctx,
      ),
    ).rejects.toThrow('session is ended');

    gitChangesMock.commit.mockRejectedValue(new Error('database exploded'));
    await expect(
      sessionResolvers.Mutation.commitSessionChanges({}, { sessionId: 's1', message: 'feat: x' }, ctx),
    ).rejects.toThrow('internal error');
  });

  it('写 Mutation 业务失败走 payload 不抛 GraphQL 错误', async () => {
    gitChangesMock.commit.mockResolvedValue({
      success: false,
      commitSha: null,
      status: null,
      code: 'NOTHING_TO_COMMIT',
      error: '没有可提交的变更',
    });
    const result = await sessionResolvers.Mutation.commitSessionChanges(
      {},
      { sessionId: 's1', message: 'feat: x' },
      ctx,
    );
    expect(result).toMatchObject({ success: false, code: 'NOTHING_TO_COMMIT' });

    gitChangesMock.stage.mockResolvedValue({
      success: false,
      status: null,
      code: 'VALIDATION_ERROR',
      error: 'paths must not be empty',
    });
    const staged = await sessionResolvers.Mutation.stageSessionGitFiles(
      {},
      { sessionId: 's1', paths: [], staged: true },
      ctx,
    );
    expect(staged).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  });

  it('5 Mutation 全部接线（stage/commit/push/PR/AI）', async () => {
    gitChangesMock.generateCommitMessage.mockResolvedValue({ message: 'feat: x', model: 'm', truncatedInput: false });
    gitChangesMock.push.mockResolvedValue({ success: true, branch: 'feat/x' });
    gitChangesMock.createPullRequest.mockResolvedValue({ success: true, created: true });
    gitChangesMock.getPullRequest.mockResolvedValue(null);

    await sessionResolvers.Mutation.generateSessionCommitMessage({}, { sessionId: 's1' }, ctx);
    await sessionResolvers.Mutation.pushSessionBranch({}, { sessionId: 's1' }, ctx);
    await sessionResolvers.Mutation.createSessionPullRequest({}, { sessionId: 's1', title: 't' }, ctx);
    await sessionResolvers.Query.sessionPullRequest({}, { sessionId: 's1' }, ctx);

    expect(gitChangesMock.generateCommitMessage).toHaveBeenCalledWith('s1', 'user-1', 'WORKING_TREE');
    expect(gitChangesMock.push).toHaveBeenCalledWith('s1', 'user-1');
    expect(gitChangesMock.createPullRequest).toHaveBeenCalledWith('s1', 'user-1', expect.objectContaining({ title: 't' }));
    expect(gitChangesMock.getPullRequest).toHaveBeenCalledWith('s1', 'user-1');
  });
});

describe('交互式 PTY 令牌签发（T-PTYG）', () => {
  const sessionDoc = { id: 'sess-1', controllerId: 'ctrl-1', userId: 'user-1' };

  function controllerChain(value: unknown) {
    return { select: () => ({ lean: async () => value }) } as never;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    (config as { controllerApiPublicEndpoint: string }).controllerApiPublicEndpoint = 'http://localhost:35273';
    vi.mocked(sessionService.findById).mockResolvedValue(sessionDoc as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined as never);
    vi.mocked(Session.findOne).mockReturnValue({
      lean: async () => ({
        _id: 'sess-1',
        controllerId: 'ctrl-1',
        tenantId: 'tenant-1',
        workspaceId: 'workspace-1',
        cwd: '/repo',
        worktreePath: '/repo/.worktrees/feat',
      }),
    } as never);
    vi.mocked(Controller.findOne).mockReturnValue(controllerChain({ ptyAvailable: true }));
    vi.mocked(issuePtyToken).mockResolvedValue({
      token: 'a'.repeat(64),
      ptyId: 'sess-1:pty-1',
      expiresAt: '2026-12-09T00:01:00.000Z',
    } as never);
  });

  it('T-PTYG1: 非归属会话逐字 Session not found', async () => {
    vi.mocked(sessionService.findById).mockResolvedValueOnce(null);
    await expect(
      sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-x' }, createContext()),
    ).rejects.toThrow('Session not found');
  });

  it('T-PTYG1b: 只读六场景逐字 session is ended 且零令牌签发', async () => {
    vi.mocked(sessionService.assertSessionWritable).mockRejectedValueOnce(new Error('session is ended'));
    await expect(
      sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-1' }, createContext()),
    ).rejects.toThrow('session is ended');
    expect(issuePtyToken).not.toHaveBeenCalled();
  });

  it('T-PTYG1c: 全局工作区只读角色逐字 session is ended', async () => {
    const ctx: AuthContext = {
      currentUser: { id: 'user-1' },
      workspaceAccess: { id: 'ws', tenantId: 't', type: 'global', role: 'developer', readOnly: true },
    };
    await expect(
      sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-1' }, ctx),
    ).rejects.toThrow('session is ended');
    expect(issuePtyToken).not.toHaveBeenCalled();
  });

  it('T-PTYG2: ptyAvailable=false 逐字 pty is not available', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(controllerChain({ ptyAvailable: false }));
    await expect(
      sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-1' }, createContext()),
    ).rejects.toThrow('pty is not available');
  });

  it('T-PTYG2b: endpoint 缺失逐字 pty endpoint is not configured', async () => {
    (config as { controllerApiPublicEndpoint: string }).controllerApiPublicEndpoint = '';
    await expect(
      sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-1' }, createContext()),
    ).rejects.toThrow('pty endpoint is not configured');
  });

  it('T-PTYG2c: cwd 服务端锁定 worktreePath 优先并返回七字段', async () => {
    const result = await sessionResolvers.Mutation.createSessionPtyToken(
      {},
      { sessionId: 'sess-1' },
      createContext(),
    );
    expect(issuePtyToken).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        tenantId: 'tenant-1',
        workspaceId: 'workspace-1',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        cwd: '/repo/.worktrees/feat',
        ptyId: 'sess-1:pty-1',
      }),
    );
    expect(allocatePtyId).toHaveBeenCalledWith('sess-1');
    expect(result).toMatchObject({
      token: 'a'.repeat(64),
      endpoint: 'http://localhost:35273',
      ptyId: 'sess-1:pty-1',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      cwd: '/repo/.worktrees/feat',
    });
  });

  it('T-PTYG2d: worktreePath 为空时回落 cwd', async () => {
    vi.mocked(Session.findOne).mockReturnValue({
      lean: async () => ({
        _id: 'sess-1',
        controllerId: 'ctrl-1',
        tenantId: 'tenant-1',
        workspaceId: 'workspace-1',
        cwd: '/repo',
        worktreePath: null,
      }),
    } as never);
    await sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-1' }, createContext());
    expect(issuePtyToken).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/repo' }));
  });

  it('T-PTYG2e: 白名单外异常遮蔽为 internal error', async () => {
    vi.mocked(issuePtyToken).mockRejectedValueOnce(new Error('redis down'));
    await expect(
      sessionResolvers.Mutation.createSessionPtyToken({}, { sessionId: 'sess-1' }, createContext()),
    ).rejects.toThrow('internal error');
  });

  it('T-PTYG2f: Session.ptyAvailable 派生 = controller true 且 endpoint 已配置', async () => {
    await expect(
      sessionResolvers.Session.ptyAvailable({ controllerId: 'ctrl-1' }, {}, createContext()),
    ).resolves.toBe(true);
    vi.mocked(Controller.findOne).mockReturnValue(controllerChain({ ptyAvailable: false }));
    await expect(
      sessionResolvers.Session.ptyAvailable({ controllerId: 'ctrl-1' }, {}, createContext()),
    ).resolves.toBe(false);
    (config as { controllerApiPublicEndpoint: string }).controllerApiPublicEndpoint = '';
    await expect(
      sessionResolvers.Session.ptyAvailable({ controllerId: 'ctrl-1' }, {}, createContext()),
    ).resolves.toBe(false);
  });
});

describe('submitSessionReview 错误映射（T-RLH30）', () => {
  it('校验错误映射 BAD_USER_INPUT + 逐字文案；不存在/已终态无扩展码', async () => {
    vi.mocked(sessionReviewService.submit).mockRejectedValueOnce(
      new ReviewValidationError('fileReviews must be a plain object'),
    );

    const validationError = await sessionResolvers.Mutation.submitSessionReview(
      {},
      { id: 'r1', input: { fileReviews: [], status: 'approve' } },
      context,
    ).catch((err: GraphQLError) => err);
    expect(validationError).toBeInstanceOf(GraphQLError);
    expect((validationError as GraphQLError).message).toBe(
      'fileReviews must be a plain object',
    );
    expect((validationError as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');

    vi.mocked(sessionReviewService.submit).mockRejectedValueOnce(
      new Error('Review not found or already resolved'),
    );
    const notFoundError = await sessionResolvers.Mutation.submitSessionReview(
      {},
      { id: 'r1', input: { fileReviews: {}, status: 'approve' } },
      context,
    ).catch((err: GraphQLError) => err);
    expect((notFoundError as GraphQLError).message).toBe(
      'Review not found or already resolved',
    );
    expect((notFoundError as GraphQLError).extensions?.code).toBeUndefined();
  });
});

describe('GitHub Tracker 会话 Query/Mutation 接线（Issue #892 / #515）', () => {
  it('未认证统一 Not authenticated（sessionPullRequestDetails / createSessionFromIssue / dispatchPrFeedbackToSession）', async () => {
    const empty = { currentUser: null } as unknown as AuthContext;
    await expect(
      sessionResolvers.Query.sessionPullRequestDetails({}, { sessionId: 's1' }, empty),
    ).rejects.toThrow('Not authenticated');
    await expect(
      sessionResolvers.Mutation.createSessionFromIssue({}, { input: {} as never }, empty),
    ).rejects.toThrow('Not authenticated');
    await expect(
      sessionResolvers.Mutation.dispatchPrFeedbackToSession(
        {},
        { sessionId: 's1', input: {} as never },
        empty,
      ),
    ).rejects.toThrow('Not authenticated');
  });

  it('sessionPullRequestDetails：无 PR 返回 null；有 PR 复用会话上下文读取并返回详情', async () => {
    const ctx = createContext();
    gitChangesMock.resolveSessionPullRequestContext.mockResolvedValueOnce(null);
    await expect(
      sessionResolvers.Query.sessionPullRequestDetails({}, { sessionId: 's1' }, ctx),
    ).resolves.toBeNull();

    gitChangesMock.resolveSessionPullRequestContext.mockResolvedValueOnce({
      pullRequest: { number: 42 },
      repoFullName: 'owner/repo',
      number: 42,
    });
    const detail = {
      repoFullName: 'owner/repo',
      source: 'GH_CLI',
      fetchedAt: '2026-12-21T00:00:00.000Z',
      pullRequest: { number: 42 },
    };
    trackerMock.repoPullRequestDetailForSession.mockResolvedValueOnce(detail);
    await expect(
      sessionResolvers.Query.sessionPullRequestDetails({}, { sessionId: 's1' }, ctx),
    ).resolves.toEqual(detail);
    expect(trackerMock.repoPullRequestDetailForSession).toHaveBeenCalledWith('user-1', {
      sessionId: 's1',
      repoFullName: 'owner/repo',
      number: 42,
    });
  });

  it('sessionPullRequestDetails 错误映射：Session not found 透传、GitHubTrackerError 带 extensions、未知错误 internal error', async () => {
    const ctx = createContext();
    gitChangesMock.resolveSessionPullRequestContext.mockRejectedValueOnce(new Error('Session not found'));
    await expect(
      sessionResolvers.Query.sessionPullRequestDetails({}, { sessionId: 'missing' }, ctx),
    ).rejects.toThrow('Session not found');

    gitChangesMock.resolveSessionPullRequestContext.mockResolvedValueOnce({
      pullRequest: { number: 42 },
      repoFullName: 'owner/repo',
      number: 42,
    });
    trackerMock.repoPullRequestDetailForSession.mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_PR_NOT_FOUND'),
    );
    await expect(
      sessionResolvers.Query.sessionPullRequestDetails({}, { sessionId: 's1' }, ctx),
    ).rejects.toMatchObject({
      message: 'pull request not found',
      extensions: { code: 'GITHUB_PR_NOT_FOUND' },
    });

    gitChangesMock.resolveSessionPullRequestContext.mockResolvedValueOnce({
      pullRequest: { number: 42 },
      repoFullName: 'owner/repo',
      number: 42,
    });
    trackerMock.repoPullRequestDetailForSession.mockRejectedValueOnce(new Error('database credentials leaked'));
    await expect(
      sessionResolvers.Query.sessionPullRequestDetails({}, { sessionId: 's1' }, ctx),
    ).rejects.toMatchObject({ message: 'internal error' });
  });

  it('createSessionFromIssue：返回 payload 全字段；预检查错误映射 extensions/安全文案/未知遮蔽', async () => {
    const ctx = createContext();
    const payload = {
      session: { id: 'sess-new' },
      queuedPrompt: { id: 'qp-1', mode: 'QUEUE', status: 'PENDING' },
      contextAccepted: true,
      code: null,
      error: null,
    };
    issueSessionMock.createSessionFromIssue.mockResolvedValueOnce(payload);
    const input = {
      repoFullName: 'owner/repo',
      issueNumber: 123,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      acpServerType: 'opencode',
    };
    await expect(
      sessionResolvers.Mutation.createSessionFromIssue({}, { input }, ctx),
    ).resolves.toEqual(payload);
    expect(issueSessionMock.createSessionFromIssue).toHaveBeenCalledWith('user-1', input);

    issueSessionMock.createSessionFromIssue.mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED'),
    );
    await expect(
      sessionResolvers.Mutation.createSessionFromIssue({}, { input }, ctx),
    ).rejects.toMatchObject({
      message: 'repository is not authorized',
      extensions: { code: 'GITHUB_REPO_NOT_AUTHORIZED' },
    });

    issueSessionMock.createSessionFromIssue.mockRejectedValueOnce(
      new Error('unsupported harness type: unknown-harness'),
    );
    await expect(
      sessionResolvers.Mutation.createSessionFromIssue({}, { input }, ctx),
    ).rejects.toThrow('unsupported harness type: unknown-harness');

    issueSessionMock.createSessionFromIssue.mockRejectedValueOnce(new Error('global workspace is read-only'));
    await expect(
      sessionResolvers.Mutation.createSessionFromIssue({}, { input }, ctx),
    ).rejects.toThrow('global workspace is read-only');

    issueSessionMock.createSessionFromIssue.mockRejectedValueOnce(new Error('internal secret'));
    await expect(
      sessionResolvers.Mutation.createSessionFromIssue({}, { input }, ctx),
    ).rejects.toMatchObject({ message: 'internal error' });
  });

  it('dispatchPrFeedbackToSession：透传 QueuedPrompt、GraphQLError/逐字只读文案/未知遮蔽', async () => {
    const ctx = createContext();
    const input = {
      repoFullName: 'owner/repo',
      pullRequestNumber: 42,
      checkRunIds: ['FAIL_1'],
      reviewThreadIds: ['TH_1'],
      customInstruction: 'fix',
      deliveryMode: 'QUEUE' as const,
    };
    const queued = { id: 'qp-1', mode: 'QUEUE', status: 'DISPATCHING' };
    prFeedbackMock.dispatchPrFeedbackToSession.mockResolvedValueOnce(queued);
    await expect(
      sessionResolvers.Mutation.dispatchPrFeedbackToSession({}, { sessionId: 's1', input }, ctx),
    ).resolves.toEqual(queued);
    expect(prFeedbackMock.dispatchPrFeedbackToSession).toHaveBeenCalledWith('user-1', 's1', input);

    prFeedbackMock.dispatchPrFeedbackToSession.mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_FEEDBACK_STALE'),
    );
    await expect(
      sessionResolvers.Mutation.dispatchPrFeedbackToSession({}, { sessionId: 's1', input }, ctx),
    ).rejects.toMatchObject({
      message: 'selected feedback is stale',
      extensions: { code: 'GITHUB_FEEDBACK_STALE' },
    });

    prFeedbackMock.dispatchPrFeedbackToSession.mockRejectedValueOnce(
      new GraphQLError('session is ended'),
    );
    await expect(
      sessionResolvers.Mutation.dispatchPrFeedbackToSession({}, { sessionId: 's1', input }, ctx),
    ).rejects.toThrow('session is ended');

    prFeedbackMock.dispatchPrFeedbackToSession.mockRejectedValueOnce(
      new GraphQLError('queue is full', { extensions: { code: 'QUEUE_FULL' } }),
    );
    await expect(
      sessionResolvers.Mutation.dispatchPrFeedbackToSession({}, { sessionId: 's1', input }, ctx),
    ).rejects.toMatchObject({ extensions: { code: 'QUEUE_FULL' } });

    prFeedbackMock.dispatchPrFeedbackToSession.mockRejectedValueOnce(new Error('connection string secret'));
    await expect(
      sessionResolvers.Mutation.dispatchPrFeedbackToSession({}, { sessionId: 's1', input }, ctx),
    ).rejects.toMatchObject({ message: 'internal error' });
  });
});

describe('Query.sessionFileContent Bot 归属校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('同工作区非本人 Bot 会话返回 Session not found 且不读取文件', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      chain({ _id: 'sess-1', botId: 'bot-1', userId: 'other-user', controllerId: 'ctrl-1' }),
    );
    await expect(
      sessionResolvers.Query.sessionFileContent(
        {},
        { sessionId: 'sess-1', path: 'src/a.ts' },
        context,
      ),
    ).rejects.toThrow('Session not found');
  });
});
