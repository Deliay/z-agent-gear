import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../models/session.js', () => ({
  SESSION_RUNTIME_KINDS: ['ACP_CONTROLLER', 'HOSTED_TOOL_LOOP'],
  normalizeSessionRuntimeKind: (runtimeKind?: string | null) =>
    runtimeKind === 'HOSTED_TOOL_LOOP' ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER',
  Session: {
    find: vi.fn(),
    findOne: vi.fn(),
    findById: vi.fn(),
    findOneAndUpdate: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    findOneAndDelete: vi.fn(),
    deleteOne: vi.fn(),
    create: vi.fn(),
    updateOne: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock('../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
  },
}));

vi.mock('../models/session-interaction.js', () => ({
  SessionInteraction: {
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/mcp-session-endpoint.js', () => ({
  McpSessionEndpoint: {
    findOne: vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    }),
    deleteOne: vi.fn(),
  },
}));

vi.mock('../models/session-plan.js', () => ({
  SessionPlan: {
    find: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    find: vi.fn(),
    create: vi.fn(),
    deleteMany: vi.fn(),
    countDocuments: vi.fn(),
  },
}));

vi.mock('../models/session-terminal.js', () => ({
  SessionTerminal: {
    find: vi.fn(() => ({ sort: vi.fn(() => ({ lean: vi.fn(async () => []) })) })),
    findOne: vi.fn(() => ({ lean: vi.fn(async () => null) })),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/session-queued-prompt.js', () => ({
  SessionQueuedPrompt: {
    find: vi.fn(() => ({ sort: vi.fn(() => ({ lean: vi.fn(async () => []) })) })),
    findOne: vi.fn(() => ({ lean: vi.fn(async () => null) })),
    countDocuments: vi.fn(async () => 0),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/session-checkpoint.js', () => ({
  SessionCheckpoint: {
    deleteMany: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('../models/subagent-node.js', () => ({
  SubagentNode: {
    find: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    findOne: vi.fn(),
  },
}));

vi.mock('../models/cloud-host.js', () => ({
  CloudHost: {
    findOne: vi.fn(),
  },
}));

vi.mock('../models/cloud-container.js', () => ({
  CloudContainer: {
    findOne: vi.fn(),
  },
}));

vi.mock('../models/working-directory.js', () => ({
  WorkingDirectory: {
    findOne: vi.fn(),
    find: vi.fn(),
    exists: vi.fn(),
  },
}));

vi.mock('../models/workgroup.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/workgroup.js')>();
  return {
    ...actual,
    Workgroup: {
      findOne: vi.fn(),
    },
  };
});

vi.mock('../models/workgroup-member.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/workgroup-member.js')>();
  return {
    ...actual,
    WorkgroupMember: {
      findOne: vi.fn(),
    },
  };
});

vi.mock('../models/mcp-server.js', () => ({
  McpServer: {
    countDocuments: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(async () => ({ _id: { toString: () => 'mcp-tools' } })),
    find: vi.fn(() => ({
      select: vi.fn(() => ({
        lean: vi.fn(async () => []),
      })),
    })),
  },
}));

vi.mock('../models/custom-mcp-server.js', () => ({
  CustomMcpServer: {
    find: vi.fn(() => ({
      select: vi.fn(() => ({
        lean: vi.fn(async () => []),
      })),
    })),
  },
}));

vi.mock('./session-preview-tools.js', () => ({
  SESSION_PREVIEW_TOOLS_SERVER_NAME: 'agent-session-preview-tools',
  ensureSessionPreviewToolsServer: vi.fn(async () => 'mcp-preview-tools'),
}));

vi.mock('./valut-tools.js', () => ({
  VALUT_TOOLS_SERVER_NAME: 'agent-valut-tools',
  ensureValutToolsServer: vi.fn(async () => 'mcp-valut-tools'),
}));

vi.mock('./custom-tools-mcp.js', () => ({
  CUSTOM_TOOLS_SERVER_NAME: 'agent-custom-tools',
  ensureCustomToolsServer: vi.fn(async () => 'mcp-custom-tools'),
}));

vi.mock('./knowledge-base-tools.js', () => ({
  KNOWLEDGE_BASE_TOOLS_SERVER_NAME: 'agent-knowledge-base-tools',
  ensureKnowledgeBaseToolsServer: vi.fn(async () => 'mcp-kb-tools'),
}));

vi.mock('./gateway-tools.js', () => ({
  GATEWAY_TOOLS_SERVER_NAME: 'agent-gateway-tools',
  ensureGatewayToolsServer: vi.fn(async () => 'mcp-gateway-tools'),
}));

vi.mock('./workgroup/platform-servers.js', () => ({
  WORKGROUP_TOOLS_SERVER_NAME: 'agent-workgroup-tools',
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME: 'agent-workgroup-member-tools',
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME: 'agent-workgroup-orchestrator-tools',
  ensureWorkgroupToolsServer: vi.fn(async () => 'mcp-workgroup-tools'),
  ensureMemberToolsServer: vi.fn(async () => 'mcp-workgroup-member-tools'),
  ensureOrchestratorToolsServer: vi.fn(async () => 'mcp-workgroup-orchestrator-tools'),
}));

vi.mock('./session-review-service.js', () => ({
  sessionReviewService: {
    cancelBySession: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('./mcp-endpoint.js', () => ({
  mcpEndpointService: {
    createEndpoint: vi.fn(),
    revokeEndpoint: vi.fn(),
    reissueEndpoint: vi.fn(),
  },
}));

vi.mock('./commit-settings-service.js', () => ({
  commitSettingsService: {
    resolveWorktreeCommitter: vi.fn(),
  },
}));

import { logger as rootLogger } from '../observability/logger.js';
import { createTestLogger } from '../observability/testing.js';

/**
 * 注入 createTestLogger：在被测模块加载前拦截 `rootLogger.child(...)`，把
 * session 日志写入内存 sink，断言 `records` 的结构化字段。
 */
const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const { sessionService, resolveInitialMcpServerIds, resolveInitialCustomMcpServerIds, SessionCommandFencedError } =
  await import('./session.js');
childSpy.mockRestore();
const { armSessionIdleWaiter, clearAllSessionIdleWaiters } = await import('./session-idle-waiter.js');
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { SubagentNode } from '../models/subagent-node.js';
import { SessionPlan } from '../models/session-plan.js';
import { McpSessionEndpoint } from '../models/mcp-session-endpoint.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudContainer } from '../models/cloud-container.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { Workgroup } from '../models/workgroup.js';
import { WorkgroupMember } from '../models/workgroup-member.js';
import { McpServer } from '../models/mcp-server.js';
import { CustomMcpServer } from '../models/custom-mcp-server.js';
import { getRedisClient } from '../middleware/redis.js';
import { mcpEndpointService } from './mcp-endpoint.js';
import { commitSettingsService } from './commit-settings-service.js';
import { sessionReviewService } from './session-review-service.js';
import { runWithWorkspace, getWorkspaceContext } from './workspace-context.js';
import { workspaceService } from './workspace-service.js';
import { WorkflowInstance } from '../models/workflow-instance.js';

const mockRedis = {
  set: vi.fn(),
  del: vi.fn(),
  get: vi.fn(),
  publish: vi.fn(),
};

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function mockSessionDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('sess-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    controllerName: 'dev-machine',
    acpServerType: 'opencode',
    status: 'creating',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    endedAt: null,
    toObject() { return { ...this }; },
    ...overrides,
  };
}

function mockMessageDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('msg-1'),
    sessionId: oid('sess-1'),
    direction: 'input',
    type: 'text',
    content: 'Hello',
    metadata: null,
    createdAt: new Date('2026-01-01'),
    toObject() { return { ...this }; },
    ...overrides,
  };
}

describe('SessionService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    // 清理上一用例遗留的 resume 在途门槛（生产由 session:status 事件自动释放）
    void sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'connecting' });
    vi.mocked(Session.updateOne).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
    // 默认成功（T-SPT6 后 create 恒装配 preview tools、必达 createEndpoint）；
    // 需要失败语义的用例在本用例内重新 mockRejectedValue 覆盖
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['agent-session-preview-tools'],
    } as never);
  });

  describe('findAllByUser', () => {
    it('should return mapped sessions for user', async () => {
      const docs = [mockSessionDoc(), mockSessionDoc({ _id: oid('sess-2') })];
      vi.mocked(Session.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(docs),
        }),
      } as never);

      const result = await sessionService.findAllByUser('user-1');

      expect(Session.find).toHaveBeenCalledWith({
        userId: 'user-1',
        workflowInstanceId: null,
        workgroupInstanceId: null,
        archivedAt: null,
        $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
      });
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('sess-1');
    });

    it('should return empty array when no sessions', async () => {
      vi.mocked(Session.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([]),
        }),
      } as never);

      const result = await sessionService.findAllByUser('user-1');
      expect(result).toEqual([]);
    });
  });

  describe('findById', () => {
    it('should return mapped session when found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const result = await sessionService.findById('sess-1', 'user-1');

      expect(Session.findOne).toHaveBeenCalledWith({ _id: 'sess-1', userId: 'user-1' });
      expect(result).not.toBeNull();
      expect(result!.id).toBe('sess-1');
      expect(result!.controllerName).toBe('dev-machine');
    });

    it('should return null when not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await sessionService.findById('sess-1', 'user-1');
      expect(result).toBeNull();
    });

    it('should null out authMethod kind values outside the enum', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({
          authMethods: [
            { id: 'a', kind: 'env_var', description: 'token' },
            { id: 'b', kind: 'oauth' },
            { id: 'c', kind: null },
            { id: 'd' },
          ],
        })),
      } as never);

      const result = await sessionService.findById('sess-1', 'user-1');

      const authMethods = result!.authMethods as Array<Record<string, unknown>>;
      expect(authMethods).toHaveLength(4);
      expect(authMethods[0].kind).toBe('env_var');
      expect(authMethods[1].kind).toBeNull();
      expect(authMethods[2].kind).toBeNull();
      expect(authMethods[3].kind).toBeNull();
    });

    it('should default authMethods to empty array when missing', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const result = await sessionService.findById('sess-1', 'user-1');
      expect(result!.authMethods).toEqual([]);
    });
  });

  describe('create', () => {
    it('should create session with controller name and workspace path', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({ controllerName: 'my-server' }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
      });

      expect(Controller.findOne).toHaveBeenCalledWith({ _id: 'ctrl-1', userId: 'user-1' });
      expect(WorkingDirectory.findOne).toHaveBeenCalledWith({ _id: 'ws-1', userId: 'user-1', controllerId: 'ctrl-1' });
      expect(Session.create).toHaveBeenCalledWith(expect.objectContaining({
        userId: 'user-1',
        controllerId: 'ctrl-1',
        controllerName: 'my-server',
        acpServerType: 'opencode',
        status: 'creating',
        cwd: '/home/user/project',
      }));
      expect(result.id).toBe('sess-1');
    });

    it('T-SS-TEAM3: 后台链路无 ALS 上下文时继承控制器的租户工作区与租户', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          name: 'cloud-ctrl',
          workspaceId: 'ws-team',
          tenantId: 'tenant-team',
          type: 'local',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-project',
      });

      expect(Session.create).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-team',
          tenantId: 'tenant-team',
        }),
      );
    });

    it('should throw when controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
      })).rejects.toThrow('Controller not found');
    });

    it('should throw when workspace not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
      })).rejects.toThrow('Working directory not found');
    });

    it('should create session with worktree when enableWorktree is true', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server', worktreeDir: '/worktrees' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
      } as never);

      mockRedis.publish.mockResolvedValue(1);
      mockRedis.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: true, worktreePath: '/worktrees/my-project/feat-123-abc12345', branch: 'my-project/feat-123-abc12345' }));

      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        controllerName: 'my-server',
        cwd: '/worktrees/my-project/feat-123-abc12345',
        worktreePath: '/worktrees/my-project/feat-123-abc12345',
        worktreeBranch: 'my-project/feat-123-abc12345',
      }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        enableWorktree: true,
        worktreeBranchSuffix: 'feat-123',
      });

      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:worktree:add"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:start"'),
      );
      // 验证分支名包含随机后缀
      const publishCalls = mockRedis.publish.mock.calls.map(c => String(c[1]));
      const addCall = publishCalls.find(c => c.includes('git:worktree:add'));
      expect(addCall).toBeDefined();
      expect(addCall).toMatch(/"branch":"my-project\/feat-123-[a-f0-9]+"/);
      expect(Session.create).toHaveBeenCalledWith(expect.objectContaining({
        worktreePath: '/worktrees/my-project/feat-123-abc12345',
        worktreeBranch: expect.stringMatching(/my-project\/feat-123-[a-f0-9]+/),
      }));
      expect(result.cwd).toBe('/worktrees/my-project/feat-123-abc12345');
    });

    describe('T-WF-C3 独立会话 worktree 提交人', () => {
      function mockWorktreeDeps() {
        vi.mocked(Controller.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ name: 'my-server', worktreeDir: '/worktrees' }),
        } as never);
        vi.mocked(WorkingDirectory.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
        } as never);
        mockRedis.publish.mockResolvedValue(1);
        mockRedis.get
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(JSON.stringify({ success: true, worktreePath: '/worktrees/my-project/feat-1-abc12345' }));
        vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
      }

      function addPayload():
        | {
            committer?: {
              name: string;
              email: string;
              coAuthorName?: string;
              coAuthorEmail?: string;
            };
          }
        | undefined {
        return mockRedis.publish.mock.calls
          .map((c) => JSON.parse(String(c[1])))
          .find((p: { type?: string }) => p.type === 'git:worktree:add') as
          | {
              committer?: {
                name: string;
                email: string;
                coAuthorName?: string;
                coAuthorEmail?: string;
              };
            }
          | undefined;
      }

      it('C3a: 未显式传入 → 按会话创建者实时解析并随 git:worktree:add 下发（含共同作者）', async () => {
        mockWorktreeDeps();
        vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue({
          name: 'Deliay',
          email: 'deliay@example.com',
          coAuthorName: 'zag-bot[bot]',
          coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
        });

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          enableWorktree: true,
          worktreeBranchSuffix: 'feat-1',
        });

        expect(commitSettingsService.resolveWorktreeCommitter).toHaveBeenCalledWith('user-1');
        expect(addPayload()?.committer).toEqual({
          name: 'Deliay',
          email: 'deliay@example.com',
          coAuthorName: 'zag-bot[bot]',
          coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
        });
      });

      it('C3b: 调用方显式传入（工作流节点复用实例快照）优先，不再查会话创建者', async () => {
        mockWorktreeDeps();
        const snapshot = { name: 'snapshot', email: 'snapshot@example.com' };

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          enableWorktree: true,
          worktreeBranchSuffix: 'feat-1',
          worktreeCommitter: snapshot,
        });

        expect(commitSettingsService.resolveWorktreeCommitter).not.toHaveBeenCalled();
        expect(addPayload()?.committer).toEqual(snapshot);
      });

      it('C3c: 显式 null → 不下发 committer（沿用容器级 bot）', async () => {
        mockWorktreeDeps();

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          enableWorktree: true,
          worktreeBranchSuffix: 'feat-1',
          worktreeCommitter: null,
        });

        expect(commitSettingsService.resolveWorktreeCommitter).not.toHaveBeenCalled();
        expect(addPayload()).toBeTruthy();
        expect(addPayload()).not.toHaveProperty('committer');
      });

      it('C3d: 非 worktree 会话不解析提交人、不发 git:worktree:add', async () => {
        vi.mocked(Controller.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
        } as never);
        vi.mocked(WorkingDirectory.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
        } as never);
        vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
        });

        expect(commitSettingsService.resolveWorktreeCommitter).not.toHaveBeenCalled();
        const types = mockRedis.publish.mock.calls.map((c) => JSON.parse(String(c[1])).type);
        expect(types).not.toContain('git:worktree:add');
      });

      it('T-LGS1: 本地控制器（type=local）+ Worktree 会话下发 committer；非 Worktree 不下发', async () => {
        vi.mocked(Controller.findOne).mockReturnValue({
          lean: vi
            .fn()
            .mockResolvedValue({ name: 'my-server', type: 'local', worktreeDir: '/worktrees' }),
        } as never);
        vi.mocked(WorkingDirectory.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
        } as never);
        mockRedis.publish.mockResolvedValue(1);
        mockRedis.get
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(
            JSON.stringify({ success: true, worktreePath: '/worktrees/my-project/feat-1-abc12345' }),
          );
        vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
        vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue({
          name: 'Deliay',
          email: 'deliay@example.com',
        });

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          enableWorktree: true,
          worktreeBranchSuffix: 'feat-1',
        });

        expect(commitSettingsService.resolveWorktreeCommitter).toHaveBeenCalledWith('user-1');
        expect(addPayload()?.committer).toEqual({
          name: 'Deliay',
          email: 'deliay@example.com',
        });
      });

      it('C3e: 已有 Worktree 会话按当前设置同步共同作者（不重建 Worktree）', async () => {
        vi.mocked(Controller.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ name: 'my-server', worktreeDir: '/worktrees' }),
        } as never);
        vi.mocked(WorkingDirectory.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
        } as never);
        vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue({
          name: 'Deliay',
          email: 'deliay@example.com',
          coAuthorName: 'zag-bot[bot]',
          coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
        });
        mockRedis.publish.mockResolvedValue(1);
        mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));
        vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          existingWorktreePath: '/worktrees/my-project/existing',
        });

        const types = mockRedis.publish.mock.calls.map((c) => JSON.parse(String(c[1])).type);
        expect(types).not.toContain('git:worktree:add');
        const coAuthorPayload = mockRedis.publish.mock.calls
          .map((c) => JSON.parse(String(c[1])))
          .find((p: { type?: string }) => p.type === 'git:worktree:coauthor');
        expect(coAuthorPayload).toMatchObject({
          controllerId: 'ctrl-1',
          worktreePath: '/worktrees/my-project/existing',
          coAuthor: {
            name: 'zag-bot[bot]',
            email: '123456+zag-bot[bot]@users.noreply.github.com',
          },
        });
        expect(commitSettingsService.resolveWorktreeCommitter).toHaveBeenCalledWith('user-1');
      });

      it('C3f: 已有 Worktree + 未勾选共同作者 → 下发空 coAuthor（worker 清理受管配置）', async () => {
        vi.mocked(Controller.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ name: 'my-server', worktreeDir: '/worktrees' }),
        } as never);
        vi.mocked(WorkingDirectory.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
        } as never);
        vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue({
          name: 'Deliay',
          email: 'deliay@example.com',
        });
        mockRedis.publish.mockResolvedValue(1);
        mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));
        vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

        await sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          existingWorktreePath: '/worktrees/my-project/existing',
        });

        const coAuthorPayload = mockRedis.publish.mock.calls
          .map((c) => JSON.parse(String(c[1])))
          .find((p: { type?: string }) => p.type === 'git:worktree:coauthor');
        expect(coAuthorPayload).toMatchObject({
          worktreePath: '/worktrees/my-project/existing',
        });
        expect(coAuthorPayload).not.toHaveProperty('coAuthor');
      });
    });

    it('should throw on worktree add failure (non-retryable error)', async () => {      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
      } as never);

      mockRedis.publish.mockResolvedValue(1);
      mockRedis.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: false, error: 'permission denied' }));

      await expect(sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        enableWorktree: true,
        worktreeBranchSuffix: 'feat-123',
      })).rejects.toThrow('WORKTREE_ADD_FAILED: permission denied');
    });

    it('should throw timeout when no worktree add result', async () => {
      vi.useFakeTimers();

      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
      } as never);

      mockRedis.publish.mockResolvedValue(1);
      mockRedis.get.mockResolvedValue(null); // never returns result

      const promise = sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        enableWorktree: true,
        worktreeBranchSuffix: 'feat-123',
      });
      promise.catch(() => {});

      await vi.advanceTimersByTimeAsync(31000);

      await expect(promise).rejects.toThrow('WORKTREE_ADD_FAILED: 等待 git worktree add 超时');

      vi.useRealTimers();
    });

    it('T-ADIR1 include additionalDirectories in acp:start command when provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        additionalDirectories: ['/tmp/extra-a', '/tmp/extra-b'],
      });

      const startCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:start"'));
      expect(startCall).toBeDefined();
      const payload = JSON.parse(String(startCall?.[1])) as { additionalDirectories?: string[] };
      expect(payload.additionalDirectories).toEqual(['/tmp/extra-a', '/tmp/extra-b']);
    });

    it('T-ADIR1 omit additionalDirectories when absent/empty', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        additionalDirectories: [],
      });

      const startCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:start"'));
      expect(String(startCall?.[1])).not.toContain('additionalDirectories');
    });

    it('should include modeId/modelId in acp:start command when provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        modeId: 'code',
        modelId: 'gpt-5',
      });

      const startCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:start"'));
      expect(startCall).toBeDefined();
      expect(String(startCall?.[1])).toContain('"modeId":"code"');
      expect(String(startCall?.[1])).toContain('"modelId":"gpt-5"');
    });

    it('should omit modeId/modelId from acp:start command when absent', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
      });

      const startCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:start"'));
      expect(String(startCall?.[1])).not.toContain('modeId');
      expect(String(startCall?.[1])).not.toContain('modelId');
    });

    it('should issue MCP endpoint and include it in acp:start when mcpServerIds provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
        token: 'mcp-token',
        serverNames: ['fluentui-mcp'],
      });

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        mcpServerIds: ['server-1'],
      });

      // T-SPT6：会话预览平台工具（mcp-preview-tools）恒装配并去重；custom 快照空数组
      expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
        'sess-1',
        'user-1',
        ['server-1', 'mcp-preview-tools', 'mcp-valut-tools', 'mcp-custom-tools', 'mcp-kb-tools', 'mcp-gateway-tools', 'mcp-workgroup-tools'],
        undefined,
        [],
        undefined,
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:start"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"mcpEndpoint":{"token":"mcp-token","serverNames":["fluentui-mcp"]}'),
      );
    });

    it('should assemble preview tools even without user MCP selection（T-SPT6）', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
        token: 'mcp-token',
        serverNames: ['agent-session-preview-tools'],
      });

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
      });

      // 用户未选 MCP 时仍装配会话预览平台工具（全部类型会话公共路径）
      expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
        'sess-1',
        'user-1',
        ['mcp-preview-tools', 'mcp-valut-tools', 'mcp-custom-tools', 'mcp-kb-tools', 'mcp-gateway-tools', 'mcp-workgroup-tools'],
        undefined,
        [],
        undefined,
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:start"'),
      );
    });

    it('should fail session creation when MCP endpoint issuance fails and mcpServerIds provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(Session.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(mcpEndpointService.createEndpoint).mockRejectedValue(new Error('SERVER_NOT_FOUND'));

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          mcpServerIds: ['server-1'],
        }),
      ).rejects.toThrow('MCP endpoint 创建失败');

      // Session should be cleaned up
      expect(Session.deleteOne).toHaveBeenCalledWith({ _id: expect.anything() });
    });

    it('should fail session creation when selected MCP servers are invalid or disabled', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      // Only 1 of the 2 requested servers is selectable
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          mcpServerIds: ['server-1', 'server-2'],
        }),
      ).rejects.toThrow('MCP_SERVER_NOT_FOUND');

      expect(Session.create).not.toHaveBeenCalled();
      expect(mcpEndpointService.createEndpoint).not.toHaveBeenCalled();
    });

    // --- 自定义 MCP 签发（Phase 3 / T-CF1）---

    function mockCustomMcpRows(rows: unknown[]) {
      vi.mocked(CustomMcpServer.find).mockReturnValue({
        select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(rows) }),
      } as never);
    }

    function mockCreatePrereqs() {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
    }

    it('T-CF1: 不可见/不存在的 customMcpServerIds 拒绝且不建会话', async () => {
      mockCreatePrereqs();
      // 可见集为空（不存在或跨工作区）：请求 1 条、命中 0 条
      mockCustomMcpRows([]);

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          mcpServerIds: [],
          customMcpServerIds: ['64b0000000000000000000c1'],
        }),
      ).rejects.toThrow('custom mcp server not found');

      expect(Session.create).not.toHaveBeenCalled();
      expect(mcpEndpointService.createEndpoint).not.toHaveBeenCalled();
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('T-CF1: 非法 customMcpServerIds 直接拒绝（不发起查询）', async () => {
      mockCreatePrereqs();

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          mcpServerIds: [],
          customMcpServerIds: ['not-an-object-id'],
        }),
      ).rejects.toThrow('custom mcp server not found');

      expect(CustomMcpServer.find).not.toHaveBeenCalled();
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('T-CF1: 可见 custom id 组装 [{id,name}] 快照并入 createEndpoint（custom-only 会话可签发）', async () => {
      mockCreatePrereqs();
      const customId = '64b0000000000000000000c1';
      mockCustomMcpRows([{ _id: { toString: () => customId }, name: 'custom-a' }]);
      vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
        token: 'mcp-token',
        serverNames: ['custom-a'],
      });

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        mcpServerIds: [],
        customMcpServerIds: [customId],
      });

      expect(CustomMcpServer.find).toHaveBeenCalledWith({ _id: { $in: [customId] } });
      expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
        'sess-1',
        'user-1',
        ['mcp-preview-tools', 'mcp-valut-tools', 'mcp-custom-tools', 'mcp-kb-tools', 'mcp-gateway-tools', 'mcp-workgroup-tools'],
        undefined,
        [{ id: customId, name: 'custom-a' }],
        undefined,
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"mcpEndpoint":{"token":"mcp-token","serverNames":["custom-a"]}'),
      );
    });

    it('T-CF1: custom 与个人 MCP 同时选择时快照一并下发', async () => {
      mockCreatePrereqs();
      const customId = '64b0000000000000000000c2';
      mockCustomMcpRows([{ _id: { toString: () => customId }, name: 'custom-a' }]);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
        token: 'mcp-token',
        serverNames: ['fluentui-mcp', 'custom-a'],
      });

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        mcpServerIds: ['server-1'],
        customMcpServerIds: [customId],
      });

      expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
        'sess-1',
        'user-1',
        ['server-1', 'mcp-preview-tools', 'mcp-valut-tools', 'mcp-custom-tools', 'mcp-kb-tools', 'mcp-gateway-tools', 'mcp-workgroup-tools'],
        undefined,
        [{ id: customId, name: 'custom-a' }],
        undefined,
      );
    });

    it('T-CF1: custom-only 会话签发失败同样 fail-fast 删会话', async () => {
      mockCreatePrereqs();
      vi.mocked(Session.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);
      const customId = '64b0000000000000000000c1';
      mockCustomMcpRows([{ _id: { toString: () => customId }, name: 'custom-a' }]);
      vi.mocked(mcpEndpointService.createEndpoint).mockRejectedValue(new Error('boom'));

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          mcpServerIds: [],
          customMcpServerIds: [customId],
        }),
      ).rejects.toThrow('MCP endpoint 创建失败');

      expect(Session.deleteOne).toHaveBeenCalledWith({ _id: expect.anything() });
    });

    it('should reject when both existingWorktreePath and enableWorktree are provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'proj' }),
      } as never);

      const err = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        enableWorktree: true,
        existingWorktreePath: '/tmp/conflict',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect(err.message).toContain('mutually exclusive');
      expect((err as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('should reject existingWorktreePath outside the workspace worktree scope', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', worktreeDir: '/worktrees' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
      } as never);

      const err = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/worktrees/other-project/feat-9',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('should reject existingWorktreePath that escapes the scope via path traversal', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', worktreeDir: '/worktrees' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
      } as never);

      const err = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/worktrees/my-project/../other-project/feat-9',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('should reuse an existing worktree without taking ownership (no worktreeBranch)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', worktreeDir: '/worktrees' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project', name: 'my-project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        cwd: '/worktrees/my-project/feat-1',
        worktreePath: '/worktrees/my-project/feat-1',
        worktreeBranch: null,
      }) as never);

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/worktrees/my-project/feat-1',
        worktreeBranchSuffix: 'feat-1',
      });

      const createArg = vi.mocked(Session.create).mock.calls[0][0] as Record<string, unknown>;
      expect(createArg.cwd).toBe('/worktrees/my-project/feat-1');
      expect(createArg.worktreePath).toBe('/worktrees/my-project/feat-1');
      expect(createArg.worktreeBranch).toBeUndefined();
      // Reusing a worktree must not trigger git:worktree:add
      expect(mockRedis.publish).not.toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:worktree:add"'),
      );
    });

    it('should accept an expanded default worktree path when homeDir is reported (T-A1)', async () => {
      // 未配置 worktreeDir → 生效默认 ~/.zag/worktrees；控制器上报 homeDir；existingWorktreePath 为展开后绝对路径
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', homeDir: '/home/user', platform: 'linux' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        cwd: '/home/user/.zag/worktrees/my-project/wf-abc',
        worktreePath: '/home/user/.zag/worktrees/my-project/wf-abc',
      }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/home/user/.zag/worktrees/my-project/wf-abc',
      });

      expect(result.cwd).toBe('/home/user/.zag/worktrees/my-project/wf-abc');
      expect(Session.create).toHaveBeenCalled();
    });

    it('should use a configured custom worktreeDir (absolute) for validation and generation (T-A2)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', worktreeDir: '/data/wt', homeDir: '/home/user', platform: 'linux' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        cwd: '/data/wt/my-project/wf-abc',
        worktreePath: '/data/wt/my-project/wf-abc',
      }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/data/wt/my-project/wf-abc',
      });

      expect(result.cwd).toBe('/data/wt/my-project/wf-abc');
    });

    it('should use a configured custom worktreeDir containing ~ for validation (T-A2 tilde)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', worktreeDir: '~/wt', homeDir: '/home/user', platform: 'linux' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        cwd: '/home/user/wt/my-project/wf-abc',
        worktreePath: '/home/user/wt/my-project/wf-abc',
      }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/home/user/wt/my-project/wf-abc',
      });

      expect(result.cwd).toBe('/home/user/wt/my-project/wf-abc');
    });

    it('should still reject a traversal path that escapes the expanded scope (T-A3)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', homeDir: '/home/user', platform: 'linux' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);

      const err = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/home/user/.zag/worktrees/my-project/../evil/feat-9',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('should reject an existingWorktreePath from another workspace (T-A3 other-ws)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', homeDir: '/home/user', platform: 'linux' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);

      const err = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/home/user/.zag/worktrees/other-project/wf-abc',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');
    });

    it('should throw a clear error when homeDir missing and effective dir contains ~ (T-A4)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);

      const err = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/home/user/.zag/worktrees/my-project/wf-abc',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe('BAD_USER_INPUT');
      expect(err.message).toContain('homeDir');
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('should correctly determine ownership for a win32 controller (T-A5)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', homeDir: 'C:\\Users\\dev', platform: 'win32' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: 'C:\\repo\\my-project', name: 'my-project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        cwd: 'C:\\Users\\dev\\.zag\\worktrees\\My-Project\\WF-ABC',
        worktreePath: 'C:\\Users\\dev\\.zag\\worktrees\\My-Project\\WF-ABC',
      }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: 'C:\\Users\\dev\\.zag\\worktrees\\My-Project\\WF-ABC',
      });

      expect(result.cwd).toBe('C:\\Users\\dev\\.zag\\worktrees\\My-Project\\WF-ABC');
    });

    it('should not depend on homeDir when effective dir is absolute (T-A6)', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', name: 'dev', worktreeDir: '/data/wt' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/repo/my-project', name: 'my-project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({
        cwd: '/data/wt/my-project/wf-abc',
        worktreePath: '/data/wt/my-project/wf-abc',
      }) as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        existingWorktreePath: '/data/wt/my-project/wf-abc',
      });

      expect(result.cwd).toBe('/data/wt/my-project/wf-abc');
    });
  });

  describe('updateStatus', () => {
    it('should update status and set Redis cache', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'running' }) as never);

      const result = await sessionService.updateStatus('sess-1', 'user-1', 'running');

      expect(result).toBe(true);
      expect(mockRedis.set).toHaveBeenCalledWith('session:sess-1:status', 'running');
    });

    it('should delete Redis cache when ended', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);

      await sessionService.updateStatus('sess-1', 'user-1', 'ended');

      expect(mockRedis.del).toHaveBeenCalledWith('session:sess-1:status');
    });

    it('should save externalSessionId when provided', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc() as never);

      await sessionService.updateStatus('sess-1', 'user-1', 'running', 'ext-123');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', userId: 'user-1' },
        expect.objectContaining({ externalSessionId: 'ext-123' }),
        { returnDocument: 'after' },
      );
    });

    it('should return false when session not found', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(null);

      const result = await sessionService.updateStatus('sess-1', 'user-1', 'running');
      expect(result).toBe(false);
    });
  });

  describe('close', () => {
    it('should delegate to updateStatus with ended', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);

      const result = await sessionService.close('sess-1', 'user-1');
      expect(result).toBe(true);
    });

    it('should revoke MCP endpoint on close for normal session', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);

      await sessionService.close('sess-1', 'user-1');

      expect(mcpEndpointService.revokeEndpoint).toHaveBeenCalledWith('sess-1');
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:stop"'),
      );
    });

    it('N-1: suppressFallback=true 时不触发会话结束兜底回调', async () => {
      const onEnded = vi.fn();
      sessionService.onSessionEnded(onEnded);
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ workflowInstanceId: oid('inst-1') })),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
        mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-1') }) as never,
      );

      await sessionService.close('sess-1', 'user-1', { suppressFallback: true });

      expect(onEnded).not.toHaveBeenCalled();
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:stop"'),
      );
    });

    it('waitForStopAck=true 时先清陈旧 ack、发 stop 后等待控制器回执（先停后删）', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'idling' })),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
        mockSessionDoc({ status: 'ended' }) as never,
      );
      mockRedis.get.mockResolvedValue(JSON.stringify({ stopped: true }));

      const result = await sessionService.close('sess-1', 'user-1', { waitForStopAck: true });

      expect(result).toBe(true);
      expect(mockRedis.del).toHaveBeenCalledWith('acp:stop:ack:sess-1');
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:stop"'),
      );
      expect(mockRedis.get).toHaveBeenCalledWith('acp:stop:ack:sess-1');
    });

    it('waitForStopAck=true 但会话已结束时不等待回执（无在途 ACP 进程）', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended' })),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
        mockSessionDoc({ status: 'ended' }) as never,
      );

      await sessionService.close('sess-1', 'user-1', { waitForStopAck: true });

      expect(mockRedis.get).not.toHaveBeenCalledWith('acp:stop:ack:sess-1');
    });

    it('should NOT revoke MCP endpoint on close for workflow node session (validity follows workflow)', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ workflowInstanceId: oid('inst-1') })),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
        mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-1') }) as never,
      );

      await sessionService.close('sess-1', 'user-1');

      expect(mcpEndpointService.revokeEndpoint).not.toHaveBeenCalled();
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:stop"'),
      );
    });
  });

  describe('closeByResourceScope（资源域释放受控关闭）', () => {
    it('登记受控关闭抑制（连续两次读取仍生效），并在 waitForStopAck 时先清旧 ack → 发 acp:stop → 等回执', async () => {
      const scopeId = oid('scope-1');
      const sessionDoc = mockSessionDoc({
        resourceScopeId: scopeId,
        status: 'running',
        workflowInstanceId: oid('inst-1'),
      });
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
        mockSessionDoc({ status: 'ended', resourceScopeId: scopeId }) as never,
      );
      mockRedis.get.mockResolvedValue(JSON.stringify({ reason: 'resource_scope_release' }));

      const result = await sessionService.closeByResourceScope(sessionDoc as never, {
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        reason: 'resource_scope_release',
        waitForStopAck: true,
      });

      expect(result).toBe(true);
      // TTL 抑制非一次性消费：覆盖 stopSessionWithAck + handleControllerStopped 两次 ended
      expect(sessionService.isControlledStop('sess-1')).toBe(true);
      expect(sessionService.isControlledStop('sess-1')).toBe(true);
      expect(mockRedis.del).toHaveBeenCalledWith('acp:stop:ack:sess-1');
      expect(mockRedis.get).toHaveBeenCalledWith('acp:stop:ack:sess-1');
      const delAckIndex = mockRedis.del.mock.calls.findIndex((c) => c[0] === 'acp:stop:ack:sess-1');
      const publishIndex = mockRedis.publish.mock.calls.findIndex((c) =>
        String(c[1]).includes('"type":"acp:stop"'),
      );
      const getIndex = mockRedis.get.mock.calls.findIndex((c) => c[0] === 'acp:stop:ack:sess-1');
      const delAckOrder = mockRedis.del.mock.invocationCallOrder[delAckIndex];
      const publishOrder = mockRedis.publish.mock.invocationCallOrder[publishIndex];
      const getOrder = mockRedis.get.mock.invocationCallOrder[getIndex];
      expect(delAckOrder).toBeLessThan(publishOrder);
      expect(publishOrder).toBeLessThan(getOrder);
      sessionService.clearControlledStop('sess-1');
    });

    it('waitForStopAck 超时仅告警，不抛出阻断后续回收', async () => {
      vi.useFakeTimers();
      try {
        const scopeId = oid('scope-1');
        const sessionDoc = mockSessionDoc({
          resourceScopeId: scopeId,
          status: 'idling',
          workflowInstanceId: oid('inst-1'),
        });
        vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
          mockSessionDoc({ status: 'ended', resourceScopeId: scopeId }) as never,
        );
        mockRedis.get.mockResolvedValue(null);

        const promise = sessionService.closeByResourceScope(sessionDoc as never, {
          tenantId: 'tenant-1',
          workspaceId: 'ws-1',
          reason: 'resource_scope_release',
          waitForStopAck: true,
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(promise).resolves.toBe(true);
        expect(mockRedis.get).toHaveBeenCalledWith('acp:stop:ack:sess-1');
        sessionService.clearControlledStop('sess-1');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('delete', () => {
    it('should delete session, messages, and Redis cache', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      // waitForStopAck polls until it gets the ack or times out
      mockRedis.get.mockResolvedValue(JSON.stringify({ stopped: true }));

      const result = await sessionService.delete('sess-1', 'user-1');

      expect(result).toBe(true);
      expect(AcpMessage.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-1' });
      expect(mockRedis.del).toHaveBeenCalledWith('session:sess-1:status');
      expect(mcpEndpointService.revokeEndpoint).toHaveBeenCalledWith('sess-1');
    });

    it('should wait for the ACP stop ack before cleaning a worktree', async () => {
      const sessionDoc = mockSessionDoc({ status: 'running', worktreePath: '/worktrees/project/branch', worktreeBranch: 'project/branch' });
      vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc) } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }) } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      // ack: first call returns null (no ack yet), second call returns ack (simulating delay)
      // then status: returns clean, then worktree remove: returns success
      mockRedis.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ stopped: true }))
        .mockResolvedValueOnce(JSON.stringify({ isClean: true }))
        .mockResolvedValueOnce(JSON.stringify({ success: true }));

      await sessionService.delete('sess-1', 'user-1');

      // First call should be the ack poll
      expect(mockRedis.get.mock.calls[0][0]).toBe('acp:stop:ack:sess-1');
      expect(mockRedis.del).toHaveBeenCalledWith('acp:stop:ack:sess-1');
    });

    it('should warn and continue when ACP stop ack times out', async () => {
      const sessionDoc = mockSessionDoc({ status: 'running' });
      vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc) } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      // Stub waitForStopAck to immediately return false (simulating timeout)
      const origWait = (sessionService as any).waitForStopAck.bind(sessionService);
      (sessionService as any).waitForStopAck = async () => false;
      testLog.reset();

      await sessionService.delete('sess-1', 'user-1');

      const rec = testLog.records.find((r) => r.level === 'warn' && String(r.msg).includes('ACP stop ack timeout'));
      expect(rec).toBeDefined();
      expect(rec?.sessionId).toBe('sess-1');
      (sessionService as any).waitForStopAck = origWait;
    });

    it('should return false when session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(null);

      const result = await sessionService.delete('sess-1', 'user-1');
      expect(result).toBe(false);
    });

    it('should clean up worktree on delete when worktreePath is set and clean', async () => {
      const sessionDoc = mockSessionDoc({ worktreePath: '/worktrees/project/branch', worktreeBranch: 'project/branch' });
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(sessionDoc),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);

      // Return results immediately to avoid waiting
      mockRedis.get
        .mockResolvedValueOnce(JSON.stringify({ stopped: true })) // ack → received
        .mockResolvedValueOnce(JSON.stringify({ isClean: true })) // status → clean
        .mockResolvedValueOnce(JSON.stringify({ success: true })); // remove → success

      const result = await sessionService.delete('sess-1', 'user-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:status"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:worktree:remove"'),
      );
    });

    it('should commit dirty worktree before removal on delete', async () => {
      const sessionDoc = mockSessionDoc({ worktreePath: '/worktrees/project/branch', worktreeBranch: 'project/branch' });
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(sessionDoc),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);

      mockRedis.get
        .mockResolvedValueOnce(JSON.stringify({ stopped: true })) // ack → received
        .mockResolvedValueOnce(JSON.stringify({ isClean: false })) // dirty
        .mockResolvedValueOnce(JSON.stringify({ success: true, commitHash: 'abc123' })) // commit
        .mockResolvedValueOnce(JSON.stringify({ success: true })); // remove

      const result = await sessionService.delete('sess-1', 'user-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:commit"'),
      );
    });

    it('should throw error when worktree removal fails', async () => {
      const sessionDoc = mockSessionDoc({ worktreePath: '/worktrees/project/branch', worktreeBranch: 'project/branch' });
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(sessionDoc),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);

      mockRedis.get
        .mockResolvedValueOnce(JSON.stringify({ stopped: true })) // ack → received
        .mockResolvedValueOnce(JSON.stringify({ isClean: true })) // clean, skip commit
        .mockResolvedValueOnce(JSON.stringify({ success: false, error: 'worktree not found' })); // remove fails

      await expect(sessionService.delete('sess-1', 'user-1')).rejects.toThrow('WORKTREE_REMOVE_FAILED');
    });

    it('should not throw error when worktree removal fails with "is not a working tree"', async () => {
      const sessionDoc = mockSessionDoc({ status: 'running', worktreePath: '/worktrees/project/branch', worktreeBranch: 'project/branch' });
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(sessionDoc),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);

      mockRedis.get
        .mockResolvedValueOnce(JSON.stringify({ stopped: true })) // ack → received
        .mockResolvedValueOnce(JSON.stringify({ isClean: true })) // clean, skip commit
        .mockResolvedValueOnce(JSON.stringify({ success: false, error: "fatal: '/path/to/worktree' is not a working tree" })); // remove fails with "is not a working tree"

      const result = await sessionService.delete('sess-1', 'user-1');
      expect(result).toBe(true);
    });

    it.each(['creating', 'connecting'])('should send acp:stop and wait for ack when deleting a %s session', async (status) => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status })),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      mockRedis.get.mockResolvedValue(JSON.stringify({ stopped: true }));

      const result = await sessionService.delete('sess-1', 'user-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:stop"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"reason":"user_delete"'),
      );
      expect(mockRedis.get).toHaveBeenCalledWith('acp:stop:ack:sess-1');
    });

    it('should clear any stale stop ack before requesting stop', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'running' })),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      mockRedis.get.mockResolvedValue(JSON.stringify({ stopped: true }));

      await sessionService.delete('sess-1', 'user-1');

      const delAckIndex = mockRedis.del.mock.calls.findIndex((c) => c[0] === 'acp:stop:ack:sess-1');
      expect(delAckIndex).toBeGreaterThanOrEqual(0);
      const delAckOrder = mockRedis.del.mock.invocationCallOrder[delAckIndex];
      const stopPublishIndex = mockRedis.publish.mock.calls.findIndex((c) => String(c[1]).includes('"type":"acp:stop"'));
      expect(stopPublishIndex).toBeGreaterThanOrEqual(0);
      const stopPublishOrder = mockRedis.publish.mock.invocationCallOrder[stopPublishIndex];
      expect(delAckOrder).toBeLessThan(stopPublishOrder);
    });

    it('should not run worktree cleanup on delete when the session only reused the worktree (no worktreeBranch)', async () => {
      const sessionDoc = mockSessionDoc({
        status: 'idling',
        worktreePath: '/worktrees/my-project/feat-1',
        worktreeBranch: null,
      });
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(sessionDoc),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      mockRedis.get.mockResolvedValue(JSON.stringify({ stopped: true }));

      const result = await sessionService.delete('sess-1', 'user-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).not.toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:worktree:remove"'),
      );
      expect(mockRedis.publish).not.toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:commit"'),
      );
      expect(mockRedis.publish).not.toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:status"'),
      );
    });
  });

  describe('getMessages', () => {
    it('should return mapped messages when no usage_update to filter', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const queryLean = vi.fn().mockResolvedValue([mockMessageDoc()]);
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1', { limit: 10 });

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('msg-1');
      expect(result[0].content).toBe('Hello');
    });

    it('should throw when session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(sessionService.getMessages('sess-1', 'user-1')).rejects.toThrow('Session not found');
    });

    it('should return recent 25 messages by default', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const mockMessages = Array.from({ length: 25 }, (_, i) => 
        mockMessageDoc({ _id: oid(`msg-${i + 1}`) })
      );

      const queryLean = vi.fn().mockResolvedValue(mockMessages);
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1');

      expect(AcpMessage.find).toHaveBeenCalledWith({ sessionId: 'sess-1', subagentId: null });
      expect(result).toHaveLength(25);
    });

    it('should return all messages when total is less than 25', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const mockMessages = Array.from({ length: 10 }, (_, i) => 
        mockMessageDoc({ _id: oid(`msg-${i + 1}`) })
      );

      const queryLean = vi.fn().mockResolvedValue(mockMessages.reverse());
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1');

      expect(result).toHaveLength(10);
    });

    it('should support before cursor for pagination', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const mockMessages = Array.from({ length: 25 }, (_, i) => 
        mockMessageDoc({ _id: oid(`msg-${i + 1}`) })
      );

      const queryLean = vi.fn().mockResolvedValue(mockMessages);
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      // 使用有效的ObjectId格式
      const beforeId = '507f1f77bcf86cd799439011';
      const result = await sessionService.getMessages('sess-1', 'user-1', { before: beforeId });

      expect(AcpMessage.find).toHaveBeenCalledWith({
        sessionId: 'sess-1',
        subagentId: null,
        _id: { $lt: expect.any(Object) },
      });
      expect(result).toHaveLength(25);
    });

    it('should clamp limit to 100 when exceeds maximum', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const mockMessages = Array.from({ length: 100 }, (_, i) => 
        mockMessageDoc({ _id: oid(`msg-${i + 1}`) })
      );

      const queryLean = vi.fn().mockResolvedValue(mockMessages.reverse());
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1', { limit: 200 });

      expect(result).toHaveLength(100);
    });

    it('should ignore invalid before cursor', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const mockMessages = Array.from({ length: 25 }, (_, i) => 
        mockMessageDoc({ _id: oid(`msg-${i + 1}`) })
      );

      const queryLean = vi.fn().mockResolvedValue(mockMessages.reverse());
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1', { before: 'invalid-id' });

      expect(AcpMessage.find).toHaveBeenCalledWith({ sessionId: 'sess-1', subagentId: null });
      expect(result).toHaveLength(25);
    });

    it('should return empty array for empty session', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const queryLean = vi.fn().mockResolvedValue([]);
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1');

      expect(result).toEqual([]);
    });

    it('should return messages in ascending order', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);

      const mockMessages = [
        mockMessageDoc({ _id: oid('msg-3') }),
        mockMessageDoc({ _id: oid('msg-2') }),
        mockMessageDoc({ _id: oid('msg-1') }),
      ];

      const queryLean = vi.fn().mockResolvedValue(mockMessages);
      const queryLimitChain = { lean: queryLean };
      const querySortChain = { limit: vi.fn().mockReturnValue(queryLimitChain) };
      const queryFind = { sort: vi.fn().mockReturnValue(querySortChain) };

      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1');

      expect(result[0].id).toBe('msg-1');
      expect(result[1].id).toBe('msg-2');
      expect(result[2].id).toBe('msg-3');
    });
  });

  describe('getMessages(subagentId) / getSubagents（T-SAGQ）', () => {
    it('T-SAGQ1: 指定 subagentId 时按该子会话流过滤并透出归属字段', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);
      const message = mockMessageDoc({ subagentId: 'sub-1', subagentPath: ['sub-1'] });
      const queryFind = {
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([message]) }),
        }),
      };
      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);

      const result = await sessionService.getMessages('sess-1', 'user-1', { subagentId: 'sub-1' });
      expect(AcpMessage.find).toHaveBeenCalledWith({ sessionId: 'sess-1', subagentId: 'sub-1' });
      expect(result[0]).toMatchObject({ subagentId: 'sub-1', subagentPath: ['sub-1'] });
    });

    it('T-SAGQ2: 未知 subagentId 返回空列表；非法格式抛 BAD_USER_INPUT', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);
      const queryFind = {
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
        }),
      };
      vi.mocked(AcpMessage.find).mockReturnValue(queryFind as never);
      await expect(
        sessionService.getMessages('sess-1', 'user-1', { subagentId: 'unknown' }),
      ).resolves.toEqual([]);
      // 显式 null 等价缺省 = 主会话流
      await expect(
        sessionService.getMessages('sess-1', 'user-1', { subagentId: null }),
      ).resolves.toEqual([]);
      expect(AcpMessage.find).toHaveBeenLastCalledWith({ sessionId: 'sess-1', subagentId: null });
      await expect(
        sessionService.getMessages('sess-1', 'user-1', { subagentId: '   ' }),
      ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    });

    it('T-SAGQ3: getSubagents 按 path 深度优先升序，含占位节点；他人会话报 Session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc()),
      } as never);
      vi.mocked(SubagentNode.find).mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { _id: 'n3', sessionId: 'sess-1', subagentId: 'sub-3', path: ['sub-1', 'sub-2', 'sub-3'], state: 'idle', createdAt: new Date('2026-01-03') },
          { _id: 'n1', sessionId: 'sess-1', subagentId: 'sub-1', path: ['sub-1'], state: null, createdAt: new Date('2026-01-01') },
          { _id: 'n2', sessionId: 'sess-1', subagentId: 'sub-2', path: ['sub-1', 'sub-2'], state: 'running', createdAt: new Date('2026-01-02') },
        ]),
      } as never);

      const result = await sessionService.getSubagents('sess-1', 'user-1');
      expect(result.map((node) => node.subagentId)).toEqual(['sub-1', 'sub-2', 'sub-3']);
      expect(result[0]).toMatchObject({ state: null, path: ['sub-1'] });

      vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
      await expect(sessionService.getSubagents('sess-1', 'user-2')).rejects.toThrow('Session not found');
    });

    it('T-SAGQ4: delete 级联删除 SubagentNode', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended' })),
      } as never);
      vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue(undefined as never);
      vi.mocked(SubagentNode.deleteMany).mockResolvedValue(undefined as never);

      await sessionService.delete('sess-1', 'user-1');
      expect(SubagentNode.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-1' });
    });
  });

  describe('addMessage', () => {
    it('should create message and publish to Redis', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockMessageDoc() as never);
      vi.mocked(AcpMessage.countDocuments).mockResolvedValue(1);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const result = await sessionService.addMessage('sess-1', {
        direction: 'input',
        type: 'text',
        content: '{"msg":"Hello"}',
      });

      expect(AcpMessage.create).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'sess-1',
        direction: 'input',
        type: 'text',
        content: { msg: 'Hello' },
      }));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:message', expect.any(String));
      expect(result.content).toBe('Hello');
    });
  });

  describe('getAcpCapabilities', () => {
    it('should return cached capabilities from Redis', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'ctrl' }),
      } as never);
      vi.mocked(mockRedis.get).mockResolvedValue(JSON.stringify({
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
        checkedAt: new Date().toISOString(),
      }));

      const result = await sessionService.getAcpCapabilities('ctrl-1', 'user-1');

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(expect.objectContaining({ type: 'opencode', available: true }));
      expect(result[0].checkedAt).toBeDefined();
      expect(typeof result[0].checkedAt).toBe('string');
    });

    it('should return empty array when no cache', async () => {
      vi.useFakeTimers();
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'ctrl' }),
      } as never);
      vi.mocked(mockRedis.get).mockResolvedValue(null);
      vi.mocked(mockRedis.publish).mockResolvedValue(1);

      const promise = sessionService.getAcpCapabilities('ctrl-1', 'user-1');
      // Advance through all polling intervals
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(500);
      }
      const result = await promise;

      expect(result).toEqual([]);
      vi.useRealTimers();
    });

    it('should throw when controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(sessionService.getAcpCapabilities('ctrl-1', 'user-1')).rejects.toThrow('Controller not found');
    });
  });

  describe('refreshAcpCapabilities', () => {
    it('should throw when controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(
        sessionService.refreshAcpCapabilities('ctrl-1', 'user-1'),
      ).rejects.toThrow('Controller not found');
    });

    it('should delete cache and publish invalidate', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'ctrl' }),
      } as never);
      vi.mocked(mockRedis.get).mockResolvedValue(JSON.stringify({
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
        checkedAt: new Date().toISOString(),
      }));

      const result = await sessionService.refreshAcpCapabilities('ctrl-1', 'user-1');

      expect(mockRedis.del).toHaveBeenCalledWith('acp:capability:ctrl-1');
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"acp:cache:invalidate"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"controllerId":"ctrl-1"'),
      );
      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('opencode');
    });

    it('should return empty array when refresh produces no data', async () => {
      vi.useFakeTimers();
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'ctrl' }),
      } as never);
      vi.mocked(mockRedis.get).mockResolvedValue(null);
      vi.mocked(mockRedis.publish).mockResolvedValue(1);

      const promise = sessionService.refreshAcpCapabilities('ctrl-1', 'user-1');
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(500);
      }
      const result = await promise;

      expect(mockRedis.del).toHaveBeenCalledWith('acp:capability:ctrl-1');
      expect(result).toEqual([]);
      vi.useRealTimers();
    });
  });

  describe('acp server options cache', () => {
    const cachedOptions = {
      modes: [{ id: 'plan', name: 'Plan' }],
      models: [{ id: 'm1', name: 'M1' }],
      currentModeId: 'plan',
      currentModelId: 'm1',
      probedAt: '2026-10-23T06:00:00.000Z',
    };

    beforeEach(() => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'ctrl' }),
      } as never);
    });

    it('C-14: 命中缓存直接返回，不发布探测命令', async () => {
      vi.mocked(mockRedis.get).mockResolvedValue(JSON.stringify(cachedOptions));

      const result = await sessionService.getAcpServerOptions('ctrl-1', 'opencode', 'user-1');

      expect(result).toEqual(cachedOptions);
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('C-14: 刷新先删缓存再重探测', async () => {
      const fresh = { ...cachedOptions, probedAt: new Date().toISOString() };
      vi.mocked(mockRedis.del).mockResolvedValue(1);
      vi.mocked(mockRedis.get).mockResolvedValue(JSON.stringify(fresh));

      const result = await sessionService.refreshAcpServerOptions('ctrl-1', 'opencode', 'user-1');

      expect(mockRedis.del).toHaveBeenCalledWith('acp:options:ctrl-1:opencode');
      expect(result).toEqual(fresh);
    });

    it('C-9: 刷新时删除缓存失败显式报错，不回退旧缓存', async () => {
      vi.mocked(mockRedis.del).mockRejectedValue(new Error('redis down'));

      await expect(
        sessionService.refreshAcpServerOptions('ctrl-1', 'opencode', 'user-1'),
      ).rejects.toThrow('刷新失败，请重试');
    });

    it('C-9: 刷新只接受删除之后写入的探测结果', async () => {
      vi.useFakeTimers();
      const stale = { ...cachedOptions, probedAt: '2020-01-01T00:00:00.000Z' };
      const fresh = { ...cachedOptions, probedAt: new Date().toISOString() };
      vi.mocked(mockRedis.del).mockResolvedValue(1);
      vi.mocked(mockRedis.get)
        .mockResolvedValueOnce(JSON.stringify(stale))
        .mockResolvedValueOnce(JSON.stringify(stale))
        .mockResolvedValue(JSON.stringify(fresh));

      const promise = sessionService.refreshAcpServerOptions('ctrl-1', 'opencode', 'user-1');
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(500);
      }

      await expect(promise).resolves.toEqual(fresh);
      vi.useRealTimers();
    });

    it('C-14: Controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

      await expect(
        sessionService.refreshAcpServerOptions('ctrl-1', 'opencode', 'user-1'),
      ).rejects.toThrow('Controller not found');
    });
  });

  describe('resume', () => {
    // 会话管理优化：resume 收敛为统一只读判定（控制器缺失/工作区缺失/云电脑终态 → session is ended），
    // 成功路径需控制器存在且工作区匹配（旧数据 cwd 回退口径）才放行。
    beforeEach(() => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'local' }),
      } as never);
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        lean: vi.fn().mockResolvedValue([{ path: '/home/user/project' }]),
      } as never);
    });

    it('should return error when session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: false, status: 'ended', error: 'Session not found' });
    });

    it('should return error when session is not ended', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'running' })),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: false, status: 'running', error: 'Session is not ended' });
    });

    it('should return error when session is creating', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'creating' })),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: false, status: 'creating', error: 'Session is not ended' });
    });

    it('显式 resume 成功后清除受控关闭抑制（后续真实异常中断可正常识别）', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: 'ext-123' }),
        ),
      } as never);
      sessionService.markControlledStop('sess-1');
      expect(sessionService.isControlledStop('sess-1')).toBe(true);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: true, status: 'connecting' });
      expect(sessionService.isControlledStop('sess-1')).toBe(false);
    });

    it('should publish acp:resume and return connecting for disconnected session', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'disconnected', externalSessionId: 'ext-123' }),
        ),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: true, status: 'connecting' });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"type":"acp:resume"'));
    });

    it('should publish acp:resume and return connecting for ended session', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: 'ext-123' }),
        ),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: true, status: 'connecting' });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"type":"acp:resume"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"sessionId":"sess-1"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"externalSessionId":"ext-123"'));
    });

    it('should publish acp:resume even without externalSessionId', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: null }),
        ),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: true, status: 'connecting' });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"externalSessionId":""'));
    });

    it('should reissue MCP endpoint and include in acp:resume', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: 'ext-123' }),
        ),
      } as never);
      vi.mocked(mcpEndpointService.reissueEndpoint).mockResolvedValue({
        token: 'new-mcp-token',
        serverNames: ['fluentui-mcp'],
      });

      await sessionService.resume('sess-1', 'user-1');

      expect(mcpEndpointService.reissueEndpoint).toHaveBeenCalledWith('sess-1', 'user-1');
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"mcpEndpoint":{"token":"new-mcp-token","serverNames":["fluentui-mcp"]}'),
      );
    });

    it('should resume without mcpEndpoint when no endpoint to reissue', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: 'ext-123' }),
        ),
      } as never);
      vi.mocked(mcpEndpointService.reissueEndpoint).mockResolvedValue(null);

      await sessionService.resume('sess-1', 'user-1');

      expect(mcpEndpointService.reissueEndpoint).toHaveBeenCalledWith('sess-1', 'user-1');
      const resumeCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:resume"'));
      expect(String(resumeCall?.[1])).not.toContain('mcpEndpoint');
    });

    it('should include initial modeId/modelId in acp:resume when provided', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: 'ext-123' }),
        ),
      } as never);

      await sessionService.resume('sess-1', 'user-1', { modeId: 'code', modelId: 'gpt-5' });

      // 工作流节点 rework/兜底 resume：初始 mode/model 必须随 acp:resume 带内下发，
      // 由 bridge 在首条 prompt 前应用（setMode/setModel 的 idling 守卫在此阶段恒丢弃）
      const resumeCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:resume"'));
      expect(String(resumeCall?.[1])).toContain('"modeId":"code"');
      expect(String(resumeCall?.[1])).toContain('"modelId":"gpt-5"');
    });

    it('should omit modeId/modelId in acp:resume when not provided', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'ended', externalSessionId: 'ext-123' }),
        ),
      } as never);

      await sessionService.resume('sess-1', 'user-1');

      const resumeCall = mockRedis.publish.mock.calls.find((c) => String(c[1]).includes('"type":"acp:resume"'));
      expect(String(resumeCall?.[1])).not.toContain('modeId');
      expect(String(resumeCall?.[1])).not.toContain('modelId');
    });
  });

  describe('setMode', () => {
    it('should return false when session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await sessionService.setMode('sess-1', 'user-1', 'mode-1');

      expect(result).toBe(false);
    });

    it('should return false when session status is not idling', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'running' })),
      } as never);

      const result = await sessionService.setMode('sess-1', 'user-1', 'mode-1');

      expect(result).toBe(false);
    });

    it('should publish acp:set-mode when session is idling', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'idling' })),
      } as never);

      const result = await sessionService.setMode('sess-1', 'user-1', 'mode-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"type":"acp:set-mode"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"sessionId":"sess-1"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"modeId":"mode-1"'));
      expect(Session.updateOne).toHaveBeenCalledWith({ _id: 'sess-1', userId: 'user-1' }, { currentModeId: 'mode-1' });
    });

    it('should return false when connecting', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'connecting' })),
      } as never);

      const result = await sessionService.setMode('sess-1', 'user-1', 'mode-1');

      expect(result).toBe(false);
    });
  });

  describe('setModel', () => {
    it('should return false when session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await sessionService.setModel('sess-1', 'user-1', 'model-1');

      expect(result).toBe(false);
    });

    it('should return false when session status is not idling', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'running' })),
      } as never);

      const result = await sessionService.setModel('sess-1', 'user-1', 'model-1');

      expect(result).toBe(false);
    });

    it('should publish acp:set-model when session is idling', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'idling' })),
      } as never);

      const result = await sessionService.setModel('sess-1', 'user-1', 'model-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"type":"acp:set-model"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"sessionId":"sess-1"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"modelId":"model-1"'));
      expect(Session.updateOne).toHaveBeenCalledWith({ _id: 'sess-1', userId: 'user-1' }, { currentModelId: 'model-1' });
    });

    it('should return false when connecting', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'connecting' })),
      } as never);

      const result = await sessionService.setModel('sess-1', 'user-1', 'model-1');

      expect(result).toBe(false);
    });
  });

  describe('setConfigOption', () => {
    it('should return false when session not found', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await sessionService.setConfigOption('sess-1', 'user-1', 'model', 'model-1');

      expect(result).toBe(false);
    });

    it('should return false when session status is not idling', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'running', configOptions: [{ id: 'model' }] })),
      } as never);

      const result = await sessionService.setConfigOption('sess-1', 'user-1', 'model', 'model-1');

      expect(result).toBe(false);
    });

    it('should return false and not publish when session has empty configOptions', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'idling', configOptions: [] })),
      } as never);

      const result = await sessionService.setConfigOption('sess-1', 'user-1', 'model', 'model-1');

      expect(result).toBe(false);
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('should return false and not publish when session has no configOptions field', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'idling' })),
      } as never);

      const result = await sessionService.setConfigOption('sess-1', 'user-1', 'model', 'model-1');

      expect(result).toBe(false);
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('should publish acp:set-config-option when session is idling with configOptions', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'idling', configOptions: [{ id: 'model' }] })),
      } as never);

      const result = await sessionService.setConfigOption('sess-1', 'user-1', 'model', 'model-1');

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"type":"acp:set-config-option"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"sessionId":"sess-1"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"configId":"model"'));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"value":"model-1"'));
    });

    it('T-CFG5 boolean 归一：大小写 true/false 转布尔下发，非法值抛 BAD_USER_INPUT 且不下发', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({
          status: 'idling',
          configOptions: [{ id: 'flag', type: 'boolean', currentValue: 'false' }],
        })),
      } as never);

      const ok = await sessionService.setConfigOption('sess-1', 'user-1', 'flag', 'TRUE');
      expect(ok).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"value":true'),
      );

      mockRedis.publish.mockClear();
      await expect(
        sessionService.setConfigOption('sess-1', 'user-1', 'flag', 'yes'),
      ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('T-CFG5 非 boolean 配置项零回归：字符串原样下发', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({
          status: 'idling',
          configOptions: [{ id: 'level', type: 'select', currentValue: 'low' }],
        })),
      } as never);

      await sessionService.setConfigOption('sess-1', 'user-1', 'level', 'high');

      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"value":"high"'),
      );
    });
  });

  describe('workflow tagging', () => {
    it('create should persist workflowInstanceId/workflowNodeId when provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(
        mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'node-1' }) as never,
      );

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        workflowInstanceId: 'inst-1',
        workflowNodeId: 'node-1',
      });

      expect(Session.create).toHaveBeenCalledWith(
        expect.objectContaining({ workflowInstanceId: 'inst-1', workflowNodeId: 'node-1' }),
      );
      expect(result.workflowInstanceId).toBe('inst-1');
      expect(result.workflowNodeId).toBe('node-1');
    });

    it('create should not persist workflow fields when not provided', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      const result = await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
      });

      const createArg = vi.mocked(Session.create).mock.calls[0][0] as Record<string, unknown>;
      expect(createArg).not.toHaveProperty('workflowInstanceId');
      expect(createArg).not.toHaveProperty('workflowNodeId');
      expect(result.workflowInstanceId).toBeNull();
      expect(result.workflowNodeId).toBeNull();
    });

    it('create with mcpServerIds and workflow tags should pass workflow scope to createEndpoint', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: 'my-server' }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
        token: 'mcp-token',
        serverNames: ['agent-workflow-tools'],
      });

      await sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        mcpServerIds: ['server-1'],
        workflowInstanceId: 'inst-1',
        workflowNodeId: 'node-1',
      });

      expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
        'sess-1',
        'user-1',
        ['server-1', 'mcp-preview-tools', 'mcp-valut-tools', 'mcp-custom-tools', 'mcp-kb-tools', 'mcp-gateway-tools', 'mcp-workgroup-tools'],
        {
          instanceId: 'inst-1',
          nodeId: 'node-1',
        },
        [],
        undefined,
      );
    });

    it('findAllByUser should exclude workflow sessions by default', async () => {
      vi.mocked(Session.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
      } as never);

      await sessionService.findAllByUser('user-1');
      expect(Session.find).toHaveBeenCalledWith({
        userId: 'user-1',
        workflowInstanceId: null,
        workgroupInstanceId: null,
        archivedAt: null,
        $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
      });
    });

    it('findAllByUser should include workflow sessions when includeWorkflowSessions=true', async () => {
      vi.mocked(Session.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
      } as never);

      await sessionService.findAllByUser('user-1', { includeWorkflowSessions: true });
      expect(Session.find).toHaveBeenCalledWith({
        userId: 'user-1',
        archivedAt: null,
        $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
      });
    });
  });

  describe('onSessionEnded callback', () => {
    it('updateStatus to ended should invoke registered callback', async () => {
      const callback = vi.fn();
      sessionService.onSessionEnded(callback);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);

      await sessionService.updateStatus('sess-1', 'user-1', 'ended');

      expect(callback).toHaveBeenCalledWith('sess-1');
    });

    it('updateStatus to non-ended should not invoke callback', async () => {
      const callback = vi.fn();
      sessionService.onSessionEnded(callback);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'running' }) as never);

      await sessionService.updateStatus('sess-1', 'user-1', 'running');

      expect(callback).not.toHaveBeenCalled();
    });

    it('close should invoke registered callback', async () => {
      const callback = vi.fn();
      sessionService.onSessionEnded(callback);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);

      await sessionService.close('sess-1', 'user-1');

      expect(callback).toHaveBeenCalledWith('sess-1');
    });

    it('close 回调在 sessionCommandMutex 释放后执行：nodeSessionGate 持有时并发 close/retry 可收敛，回调内同会话命令不重入', async () => {
      const { nodeSessionGate } = await import('./workflow/node-session-gate.js');
      const INSTANCE_ID = 'deadlock-instance';
      const NODE_ID = 'deadlock-node';
      const withTimeout = async <T,>(promise: Promise<T>, label: string, ms = 2000): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(
          mockSessionDoc({ status: 'running', workflowInstanceId: oid('inst-deadlock') }),
        ),
      } as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(
        mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-deadlock') }) as never,
      );

      let holderEnteredResolve!: () => void;
      const holderEntered = new Promise<void>((resolve) => {
        holderEnteredResolve = resolve;
      });
      let callbackReachedNodeGateResolve!: () => void;
      const callbackReachedNodeGate = new Promise<void>((resolve) => {
        callbackReachedNodeGateResolve = resolve;
      });
      let innerCloseResolve!: () => void;
      const innerCloseDone = new Promise<void>((resolve) => {
        innerCloseResolve = resolve;
      });
      let retryCloseResolve!: () => void;
      const retryCloseDone = new Promise<void>((resolve) => {
        retryCloseResolve = resolve;
      });
      let callbackStarted = false;
      let callbackDone = false;
      let nodeGateAcquiredInCallback = false;
      let innerCloseResult: boolean | undefined;
      let retryCloseResult: boolean | undefined;

      const callback = async (id: string): Promise<void> => {
        callbackStarted = true;
        // 同会话命令：若回调仍在 sessionCommandMutex 内会触发 KeyedMutex re-entrant/自锁
        innerCloseResult = await sessionService.close(id, 'user-1', { suppressFallback: true });
        innerCloseResolve();
        callbackReachedNodeGateResolve();
        await nodeSessionGate.runExclusive(INSTANCE_ID, NODE_ID, async () => {
          nodeGateAcquiredInCallback = true;
        });
        callbackDone = true;
      };
      sessionService.onSessionEnded(callback);

      // 可控任务持有目标节点 nodeSessionGate（模拟自动重试 pre-resume/addMessage 临界区）
      const holderPromise = nodeSessionGate.runExclusive(INSTANCE_ID, NODE_ID, async () => {
        holderEnteredResolve();
        // 等回调真正抵达 nodeSessionGate 等待后再发起同会话 close（旧锁序会在此形成环）
        await withTimeout(callbackReachedNodeGate, 'callback reached node gate');
        retryCloseResult = await sessionService.close('sess-1', 'user-1', { suppressFallback: true });
        retryCloseResolve();
      });

      try {
        await withTimeout(holderEntered, 'holder entered node gate');
        expect(nodeSessionGate.isHeld(INSTANCE_ID, NODE_ID)).toBe(true);
        const outerClosePromise = sessionService.close('sess-1', 'user-1');
        await withTimeout(innerCloseDone, 'same-session Command inside callback');
        expect(callbackStarted).toBe(true);
        expect(innerCloseResult).toBe(true);
        // 回调虽阻塞等待 nodeSessionGate，但 sessionCommandMutex 已释放，持闸门的重试 close 可完成
        await withTimeout(retryCloseDone, 'retry close while holding node gate');
        expect(retryCloseResult).toBe(true);
        await withTimeout(holderPromise, 'holder released node gate');
        await expect(withTimeout(outerClosePromise, 'outer close converged')).resolves.toBe(true);
        expect(nodeGateAcquiredInCallback).toBe(true);
        expect(callbackDone).toBe(true);
        expect(nodeSessionGate.isHeld(INSTANCE_ID, NODE_ID)).toBe(false);
      } finally {
        callbackReachedNodeGateResolve();
        sessionService.onSessionEnded(vi.fn());
      }
    });
  });

  describe('onSessionRemoved callback', () => {
    it('notifySessionRemoved should invoke registered callback', async () => {
      const callback = vi.fn();
      sessionService.onSessionRemoved(callback);

      await sessionService.notifySessionRemoved('sess-1');

      expect(callback).toHaveBeenCalledWith('sess-1');
    });
  });

  describe('onSessionIdled callback', () => {
    it('notifySessionIdled should invoke registered callback', async () => {
      const callback = vi.fn();
      sessionService.onSessionIdled(callback);

      await sessionService.notifySessionIdled('sess-1');

      expect(callback).toHaveBeenCalledWith('sess-1');
    });
  });

  describe('cloud host guards', () => {
    // 会话管理优化：本地会话写路径新增「项目工作区缺失」判定（旧数据 cwd 回退匹配），
    // 运行环境完好的用例需存在匹配工作区才放行。
    beforeEach(() => {
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        lean: vi.fn().mockResolvedValue([{ path: '/home/user/project' }]),
      } as never);
      // A-11 门按「创建期快照 ∪ 容器读模型」判定；缺省无容器记录时退化为创建期快照。
      vi.mocked(CloudContainer.findOne).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue(null),
          }),
        }),
      } as never);
    });

    it('rejects createSession on a non-RUNNING cloud host', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud', name: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: 'STARTING' }),
      } as never);

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow('cloud host is not running');
    });

    it('T-SS-TEAM: 工作区上下文内按工作区查询云电脑（成员可在他人的云电脑上建会话）', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud', name: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: 'STARTING' }),
      } as never);

      await expect(
        runWithWorkspace(
          {
            id: 'ws-team',
            tenantId: 'tenant-team',
            type: 'normal',
            role: 'developer',
            readOnly: false,
            globalWorkspaceId: 'ws-global',
          },
          () =>
            sessionService.create('user-1', {
              controllerId: 'ctrl-1',
              acpServerType: 'opencode',
              workspaceId: 'ws-1',
            }),
        ),
      ).rejects.toThrow('cloud host is not running');

      expect(CloudHost.findOne).toHaveBeenCalledWith({
        controllerId: 'ctrl-1',
        deletedAt: null,
      });
    });

    it('rejects createSession for an ACP type outside the cloud host harnessTypes', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud', name: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: 'RUNNING', harnessTypes: ['OPENCODE'] }),
      } as never);

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'claude_code',
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow('unsupported harness type: claude_code');
      expect(Session.create).not.toHaveBeenCalled();
    });

    it('T-MAP2: A-11 会话工具 ∈ 创建时所选 harnessTypes（deepseek_harness 生效）', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud', name: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: 'RUNNING', harnessTypes: ['DEEPSEEK_HARNESS'] }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'deepseek_harness',
          workspaceId: 'ws-1',
        }),
      ).resolves.toBeDefined();

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'kimi_code',
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow('unsupported harness type: kimi_code');
    });

    it('T-MAP2b (#498): A-11 会话工具 ∈ 创建期快照 ∪ 运行期安装的容器读模型', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud', name: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'host-1',
          status: 'RUNNING',
          // 创建云电脑时只勾选 OPENCODE
          harnessTypes: ['OPENCODE'],
        }),
      } as never);
      // 运行期补装 Kimi Code：cloud-controller 追加到 cloudcontainers 读模型
      vi.mocked(CloudContainer.findOne).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue({ harnessTypes: ['opencode', 'kimi_code'] }),
          }),
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ path: '/home/user/project' }),
      } as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);

      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'kimi_code',
          workspaceId: 'ws-1',
        }),
      ).resolves.toBeDefined();
      expect(CloudContainer.findOne).toHaveBeenCalledWith({ hostId: 'host-1' });

      // 两个来源都不包含的类型仍被拒（A-11 门未被放宽）
      await expect(
        sessionService.create('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'deepseek_harness',
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow('unsupported harness type: deepseek_harness');
    });

    it('A-2 rejects send/cancel writes to a stopped cloud host session', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended' })),
      } as never);
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: 'STOPPED' }),
      } as never);

      await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
        'session is ended',
      );
      await expect(sessionService.cancelGeneration('sess-1', 'user-1')).rejects.toThrow(
        'session is ended',
      );
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('keeps normal ended sessions writable', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended' })),
      } as never);
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'local' }),
      } as never);

      await expect(
        sessionService.assertSessionWritable('sess-1', 'user-1'),
      ).resolves.toBeUndefined();
      expect(CloudHost.findOne).not.toHaveBeenCalled();
    });

    it('rejects resume when cloud host is stopped', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended' })),
      } as never);
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'cloud' }),
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: 'STOPPED' }),
      } as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result).toEqual({ success: false, status: 'ended', error: 'session is ended' });
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('keeps normal ended sessions resumable', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended' })),
      } as never);
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'local' }),
      } as never);
      vi.mocked(mcpEndpointService.reissueEndpoint).mockResolvedValue(undefined as never);

      const result = await sessionService.resume('sess-1', 'user-1');

      expect(result.success).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalled();
      expect(CloudHost.findOne).not.toHaveBeenCalled();
    });
  });
});

describe('SessionService - capability snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  });

  it('T-SS1: mapSession 含快照时原样返回，无快照返回 null', async () => {
    const snapshot = {
      protocolVersion: 1,
      agentInfo: { name: 'OpenCode', version: '2.0.31' },
      features: [{ id: 'session.load', status: 'supported', detail: null }],
      raw: { agentCapabilities: {}, authMethods: [], clientCapabilities: {} },
    };
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue(mockSessionDoc({ agentCapabilities: snapshot })),
    } as never);

    const withSnapshot = await sessionService.findById('sess-1', 'user-1');
    expect(withSnapshot!.agentCapabilities).toEqual(snapshot);

    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue(mockSessionDoc()),
    } as never);
    const withoutSnapshot = await sessionService.findById('sess-1', 'user-1');
    expect(withoutSnapshot!.agentCapabilities).toBeNull();
  });
});

describe('resolveInitialMcpServerIds', () => {
  const enabled = ['srv-a', 'srv-b'];

  it('returns explicit ids as-is (including an explicit empty array)', () => {
    expect(resolveInitialMcpServerIds({ useAllEnabled: true }, ['srv-x'], enabled)).toEqual([
      'srv-x',
    ]);
    expect(resolveInitialMcpServerIds({ useAllEnabled: true }, [], enabled)).toEqual([]);
  });

  it('injects every enabled server when useAllEnabled is missing or true', () => {
    expect(resolveInitialMcpServerIds(undefined, undefined, enabled)).toEqual(enabled);
    expect(resolveInitialMcpServerIds({ useAllEnabled: true }, undefined, enabled)).toEqual(enabled);
  });

  it('keeps only the still-enabled subset when useAllEnabled=false', () => {
    expect(
      resolveInitialMcpServerIds(
        { useAllEnabled: false, serverIds: ['srv-a', 'srv-disabled', 'srv-deleted'] },
        undefined,
        enabled,
      ),
    ).toEqual(['srv-a']);
  });

  it('accepts ObjectId-like serverIds from Mongo lean (regression: 真实 DB 子集不再被清空)', () => {
    expect(
      resolveInitialMcpServerIds(
        {
          useAllEnabled: false,
          serverIds: [
            { toString: () => 'srv-a' },
            { toString: () => 'srv-disabled' },
            null,
          ],
        },
        undefined,
        enabled,
      ),
    ).toEqual(['srv-a']);
  });

  it('returns an empty list when the configured subset is fully disabled', () => {
    expect(
      resolveInitialMcpServerIds(
        { useAllEnabled: false, serverIds: ['srv-disabled'] },
        undefined,
        enabled,
      ),
    ).toEqual([]);
  });
});

describe('resolveInitialCustomMcpServerIds', () => {
  const visible = ['cmcp-a', 'cmcp-b'];

  it('returns explicit ids as-is (including an explicit empty array)', () => {
    expect(
      resolveInitialCustomMcpServerIds(
        { customMcpServerIds: ['cmcp-a'] },
        ['cmcp-x'],
        visible,
      ),
    ).toEqual(['cmcp-x']);
    expect(
      resolveInitialCustomMcpServerIds({ customMcpServerIds: ['cmcp-a'] }, [], visible),
    ).toEqual([]);
  });

  it('injects configured defaults filtered by still-visible custom servers', () => {
    expect(
      resolveInitialCustomMcpServerIds(
        { customMcpServerIds: ['cmcp-a', 'cmcp-deleted', 'cmcp-b'] },
        undefined,
        visible,
      ),
    ).toEqual(['cmcp-a', 'cmcp-b']);
  });

  it('returns an empty list when no defaults are configured', () => {
    expect(resolveInitialCustomMcpServerIds(undefined, undefined, visible)).toEqual([]);
    expect(resolveInitialCustomMcpServerIds({ customMcpServerIds: [] }, undefined, visible)).toEqual(
      [],
    );
  });
});

describe('SessionService.create default MCP injection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.updateOne).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['agent-session-preview-tools'],
    } as never);
    vi.mocked(McpServer.find).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    } as never);
  });

  const controller = {
    _id: oid('ctrl-1'),
    userId: oid('user-1'),
    name: 'Local',
    type: 'local',
    defaultMcp: { useAllEnabled: true },
  };

  function setupCreateMocks() {
    vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(controller) } as never);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: oid('ws-1'), path: '/workspace' }),
    } as never);
    vi.mocked(Session.create).mockResolvedValue({ _id: oid('sess-1'), toObject: () => ({
      _id: oid('sess-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      controllerName: 'Local',
      acpServerType: 'opencode',
      status: 'creating',
      title: null,
      cwd: '/workspace',
      createdAt: new Date(),
      updatedAt: new Date(),
    }) } as never);
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  }

  it('creates an endpoint with all enabled MCP servers when mcpServerIds is omitted', async () => {
    setupCreateMocks();
    vi.mocked(McpServer.find).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([{ _id: 'srv-a' }, { _id: 'srv-b' }]),
    } as never);
    vi.mocked(McpServer.countDocuments).mockResolvedValue(2 as never);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['a', 'b'],
    } as never);

    await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
    });

    expect(McpServer.find).toHaveBeenCalledWith({
      userId: 'user-1',
      enabled: true,
      name: {
        $nin: [
          'agent-cloud-host-tools',
          'agent-session-preview-tools',
          'agent-valut-tools',
          'agent-custom-tools',
          'agent-knowledge-base-tools',
          'agent-gateway-tools',
          'agent-workgroup-tools',
          'agent-workgroup-member-tools',
          'agent-workgroup-orchestrator-tools',
        ],
      },
    });
    expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      [
        'srv-a',
        'srv-b',
        'mcp-preview-tools',
        'mcp-valut-tools',
        'mcp-custom-tools',
        'mcp-kb-tools',
        'mcp-gateway-tools',
        'mcp-workgroup-tools',
      ],
      undefined,
      [],
      undefined,
    );
  });

  it('explicit empty array skips default resolution but still assembles preview tools（T-SPT6）', async () => {
    setupCreateMocks();
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['agent-session-preview-tools'],
    } as never);

    await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      mcpServerIds: [],
    });

    expect(McpServer.find).not.toHaveBeenCalled();
    expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      [
        'mcp-preview-tools',
        'mcp-valut-tools',
        'mcp-custom-tools',
        'mcp-kb-tools',
        'mcp-gateway-tools',
        'mcp-workgroup-tools',
      ],
      undefined,
      [],
      undefined,
    );
  });

  it('skips disabled servers listed in the controller default subset', async () => {
    setupCreateMocks();
    vi.mocked(Controller.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        ...controller,
        defaultMcp: { useAllEnabled: false, serverIds: ['srv-a', 'srv-disabled'] },
      }),
    } as never);
    vi.mocked(McpServer.find).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([{ _id: 'srv-a' }]),
    } as never);
    vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['a'],
    } as never);

    await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
    });

    expect(McpServer.countDocuments).toHaveBeenCalledWith({
      _id: { $in: ['srv-a'] },
      userId: 'user-1',
      enabled: true,
    });
  });

  // #669 回归：控制器默认 MCP 需包含自定义 MCP，新建会话（未显式指定）自动注入。
  it('#669: injects controller default custom MCP when customMcpServerIds is omitted', async () => {
    setupCreateMocks();
    const customId = '64b0000000000000000000c1';
    vi.mocked(Controller.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        ...controller,
        defaultMcp: { useAllEnabled: true, serverIds: [], customMcpServerIds: [customId] },
      }),
    } as never);
    vi.mocked(McpServer.find).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    } as never);
    vi.mocked(CustomMcpServer.find).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([{ _id: customId, name: 'custom-a' }]),
    } as never);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['custom-a'],
    } as never);

    await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      mcpServerIds: [],
    });

    expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      expect.any(Array),
      undefined,
      [{ id: customId, name: 'custom-a' }],
      undefined,
    );
  });

  it('#669: explicit empty customMcpServerIds opts out of controller defaults', async () => {
    setupCreateMocks();
    const customId = '64b0000000000000000000c1';
    vi.mocked(Controller.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        ...controller,
        defaultMcp: { useAllEnabled: true, serverIds: [], customMcpServerIds: [customId] },
      }),
    } as never);

    await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      mcpServerIds: [],
      customMcpServerIds: [],
    });

    expect(CustomMcpServer.find).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 会话状态通用通道（T-SES1）：onSessionStatus / notifySessionStatus / getSessionStatusRaw
// ---------------------------------------------------------------------------

describe('SessionService.onSessionStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-SES1: 注册与分发；未注册时静默；注销后不再触发', async () => {
    const listener = vi.fn();
    const event = { sessionId: 'sess-1', status: 'idling' };

    // 未注册时静默
    await expect(sessionService.notifySessionStatus(event)).resolves.toBeUndefined();

    const unsubscribe = sessionService.onSessionStatus(listener);
    await sessionService.notifySessionStatus({ ...event, promptCompleted: true, error: 'BOOM' });
    expect(listener).toHaveBeenCalledWith({ sessionId: 'sess-1', status: 'idling', promptCompleted: true, error: 'BOOM' });

    unsubscribe();
    await sessionService.notifySessionStatus(event);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('T-SES1b: 监听器抛错只告警，不影响其他监听器', async () => {
    const bad = vi.fn().mockRejectedValue(new Error('boom'));
    const good = vi.fn();
    const offBad = sessionService.onSessionStatus(bad);
    const offGood = sessionService.onSessionStatus(good);
    try {
      await expect(sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'idling' })).resolves.toBeUndefined();
      expect(good).toHaveBeenCalled();
    } finally {
      offBad();
      offGood();
    }
  });

  it('T-SES1c: getSessionStatusRaw 直读会话状态，缺失返回 null', async () => {
    vi.mocked(Session.findById).mockReturnValue({
      select: vi.fn(() => ({ lean: vi.fn(async () => ({ status: 'idling' })) })),
    } as never);
    await expect(sessionService.getSessionStatusRaw('sess-1')).resolves.toBe('idling');
    expect(Session.findById).toHaveBeenCalledWith('sess-1');

    vi.mocked(Session.findById).mockReturnValue({
      select: vi.fn(() => ({ lean: vi.fn(async () => null) })),
    } as never);
    await expect(sessionService.getSessionStatusRaw('sess-x')).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 会话管理优化（T-ARCH / T-RO / T-WSARC）：归档、统一只读判定、工作区删除连带归档
// ---------------------------------------------------------------------------

/** `find/findOne(...).lean()` 链式 mock */
function leanQuery(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

const workspaceTarget = {
  _id: 'ws-1',
  controllerId: 'ctrl-1',
  path: '/home/user/project',
  name: 'project',
};

/** 精确匹配与旧数据回退两次 `Session.find` 的返回序列 */
function mockMatchResults(exact: unknown[], legacy: unknown[]) {
  vi.mocked(Session.find)
    .mockReturnValueOnce(leanQuery(exact))
    .mockReturnValueOnce(leanQuery(legacy));
}

describe('SessionService 归档（T-ARCH1~4）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.updateOne).mockResolvedValue({ acknowledged: true } as never);
  });

  it('T-ARCH1: 归档/取消归档往返（archivedAt 置位/置空），重复操作幂等', async () => {
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(mockSessionDoc()));

    await expect(sessionService.setArchived('user-1', 'sess-1', true)).resolves.toBe(true);
    expect(Session.updateOne).toHaveBeenCalledWith(
      { _id: 'sess-1', userId: 'user-1' },
      { $set: { archivedAt: expect.any(Date) } },
    );

    await expect(sessionService.setArchived('user-1', 'sess-1', false)).resolves.toBe(true);
    expect(Session.updateOne).toHaveBeenLastCalledWith(
      { _id: 'sess-1', userId: 'user-1' },
      { $set: { archivedAt: null } },
    );

    // 幂等：重复归档结果一致、不报错
    await expect(sessionService.setArchived('user-1', 'sess-1', true)).resolves.toBe(true);
    expect(Session.updateOne).toHaveBeenCalledTimes(3);
  });

  it('T-ARCH2: 他人会话 Session not found；节点会话 ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED 且不写库', async () => {
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(null));
    await expect(sessionService.setArchived('user-2', 'sess-1', true)).rejects.toThrow(
      'Session not found',
    );
    expect(Session.updateOne).not.toHaveBeenCalled();

    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1' })),
    );
    await expect(sessionService.setArchived('user-1', 'sess-1', true)).rejects.toThrow(
      'ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED',
    );
    expect(Session.updateOne).not.toHaveBeenCalled();
  });

  it('T-ARCH3: mapSession 输出 archived 映射正确，不透出 archivedAt 原文', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ archivedAt: new Date('2026-11-05T00:00:00Z') })),
    );
    const archived = await sessionService.findById('sess-1', 'user-1');
    expect(archived!.archived).toBe(true);
    expect(archived).not.toHaveProperty('archivedAt');

    vi.mocked(Session.findOne).mockReturnValue(leanQuery(mockSessionDoc({ archivedAt: null })));
    const active = await sessionService.findById('sess-1', 'user-1');
    expect(active!.archived).toBe(false);
    expect(active).not.toHaveProperty('archivedAt');
  });

  it('T-ARCH4: findAllByUser(archived) 三档口径（默认活跃 / 仅已归档 / 与 includeWorkflowSessions 正交）', async () => {
    vi.mocked(Session.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
    } as never);

    await sessionService.findAllByUser('user-1');
    expect(Session.find).toHaveBeenLastCalledWith({
      userId: 'user-1',
      workflowInstanceId: null,
      workgroupInstanceId: null,
      archivedAt: null,
      $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
    });

    await sessionService.findAllByUser('user-1', { archived: true });
    expect(Session.find).toHaveBeenLastCalledWith({
      userId: 'user-1',
      workflowInstanceId: null,
      workgroupInstanceId: null,
      archivedAt: { $ne: null },
      $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
    });

    await sessionService.findAllByUser('user-1', { archived: true, includeWorkflowSessions: true });
    expect(Session.find).toHaveBeenLastCalledWith({
      userId: 'user-1',
      archivedAt: { $ne: null },
      $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
    });

    await sessionService.findAllByUser('user-1', { archived: false, controllerId: 'ctrl-1' });
    expect(Session.find).toHaveBeenLastCalledWith({
      userId: 'user-1',
      workflowInstanceId: null,
      workgroupInstanceId: null,
      archivedAt: null,
      controllerId: 'ctrl-1',
      $and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId: 'user-1' }] }],
    });
  });
});

describe('SessionService 统一只读判定（T-RO1~7）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    // 清理上一用例遗留的 resume 在途门槛（生产由 session:status 事件自动释放）
    void sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'connecting' });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(mockSessionDoc({ status: 'ended' })));
    vi.mocked(WorkingDirectory.find).mockReturnValue(leanQuery([]));
  });

  it('T-RO1: 控制器缺失（unbind 删除）→ 写路径拒绝 session is ended', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery(null));

    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    await expect(sessionService.cancelGeneration('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('T-RO2: 云电脑三终态 + host 缺失/软删（回归）拒绝，RUNNING 放行', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({ _id: 'ctrl-1', type: 'cloud' }),
    );

    for (const status of ['STOPPING', 'STOPPED', 'FAILED']) {
      vi.mocked(CloudHost.findOne).mockReturnValue(leanQuery({ status }));
      await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
        'session is ended',
      );
    }

    // 软删除：查询带 deletedAt:null 过滤后为空
    vi.mocked(CloudHost.findOne).mockReturnValue(leanQuery(null));
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );

    vi.mocked(CloudHost.findOne).mockReturnValue(leanQuery({ status: 'RUNNING' }));
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();
    expect(WorkingDirectory.find).not.toHaveBeenCalled();
  });

  it('T-RO3: 工作区缺失拒绝（controllerWorkspaceId 精确判定），存在则放行', async () => {
    const workspaceRef = oid('ws-1');
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ status: 'ended', controllerWorkspaceId: workspaceRef })),
    );

    vi.mocked(WorkingDirectory.exists).mockResolvedValue(null);
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    expect(WorkingDirectory.exists).toHaveBeenCalledWith({
      _id: workspaceRef,
      userId: 'user-1',
    });
    // 精确口径命中时不走 cwd 回退
    expect(WorkingDirectory.find).not.toHaveBeenCalled();

    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();
  });

  it('T-RO4: 旧数据 cwd 等值/前缀回退——无匹配拒绝、等值与子目录放行、异路径拒绝', async () => {
    const sessionDoc = mockSessionDoc({ status: 'ended', cwd: '/home/user/project' });
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(sessionDoc));

    vi.mocked(WorkingDirectory.find).mockReturnValue(leanQuery([]));
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    expect(WorkingDirectory.find).toHaveBeenCalledWith({
      controllerId: sessionDoc.controllerId,
      userId: 'user-1',
    });

    vi.mocked(WorkingDirectory.find).mockReturnValue(
      leanQuery([{ path: '/home/user/project' }]),
    );
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();

    vi.mocked(WorkingDirectory.find).mockReturnValue(leanQuery([{ path: '/home/user' }]));
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();

    // 前缀必须带路径分隔符：/home/user/project2 不得误判为父目录
    vi.mocked(WorkingDirectory.find).mockReturnValue(
      leanQuery([{ path: '/home/user/project2' }]),
    );
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
  });

  it('T-RO5: 工作区存在放行；worktree 旧数据（worktreePath != null）无法判定放行不误伤', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));

    // 工作区存在（旧数据 cwd 匹配）
    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ status: 'ended', cwd: '/home/user/project' })),
    );
    vi.mocked(WorkingDirectory.find).mockReturnValue(
      leanQuery([{ path: '/home/user/project' }]),
    );
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();

    // worktree 旧数据：无法可靠判定 → 放行，且不发起工作区查询
    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(
        mockSessionDoc({
          status: 'ended',
          cwd: '/worktrees/project/feat-abc',
          worktreePath: '/worktrees/project/feat-abc',
        }),
      ),
    );
    vi.mocked(WorkingDirectory.find).mockClear();
    vi.mocked(WorkingDirectory.exists).mockClear();
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();
    expect(WorkingDirectory.find).not.toHaveBeenCalled();
    expect(WorkingDirectory.exists).not.toHaveBeenCalled();
  });

  it('T-RO6: resolveSessionReadOnlyReason 四态映射（null / 三枚举）', async () => {
    const session = {
      controllerId: 'ctrl-1',
      controllerWorkspaceId: 'ws-1',
      cwd: '/home/user/project',
      worktreePath: null,
    };

    vi.mocked(Controller.findOne).mockReturnValue(leanQuery(null));
    await expect(sessionService.resolveSessionReadOnlyReason(session, 'user-1')).resolves.toBe(
      'CONTROLLER_MISSING',
    );

    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'cloud' }));
    vi.mocked(CloudHost.findOne).mockReturnValue(leanQuery({ status: 'STOPPED' }));
    await expect(sessionService.resolveSessionReadOnlyReason(session, 'user-1')).resolves.toBe(
      'CLOUD_HOST_DESTROYED',
    );

    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'github' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue(null);
    await expect(sessionService.resolveSessionReadOnlyReason(session, 'user-1')).resolves.toBe(
      'WORKSPACE_MISSING',
    );

    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);
    await expect(sessionService.resolveSessionReadOnlyReason(session, 'user-1')).resolves.toBeNull();
  });

  it('T-RO8: 工作组成员 DESTROYED / 工作组 ARCHIVED → 会话只读且 resume 拒绝', async () => {
    const workgroupSession = mockSessionDoc({
      status: 'ended',
      controllerWorkspaceId: oid('ws-1'),
      workgroupInstanceId: oid('wg-1'),
      workgroupMemberId: oid('member-1'),
    });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(workgroupSession));
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);

    const groupQuery = (doc: Record<string, unknown> | null) =>
      ({
        select: vi.fn(() => ({ lean: vi.fn().mockResolvedValue(doc) })),
        lean: vi.fn().mockResolvedValue(doc),
      }) as never;

    // 成员 DESTROYED → 只读 + 写路径/resume 拒绝
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ACTIVE', deletedAt: null }),
    );
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(groupQuery({ state: 'DESTROYED' }));

    expect(
      await sessionService.resolveSessionReadOnlyReason(
        {
          _id: oid('sess-1'),
          controllerId: oid('ctrl-1'),
          controllerWorkspaceId: oid('ws-1'),
          workgroupInstanceId: oid('wg-1'),
          workgroupMemberId: oid('member-1'),
        },
        'user-1',
      ),
    ).toBe('WORKGROUP_MEMBER_DESTROYED');
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: false,
      status: 'ended',
      error: 'session is ended',
    });
    expect(mcpEndpointService.reissueEndpoint).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();

    // 成员 ACTIVE 且工作组 ACTIVE → 可写
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(groupQuery({ state: 'ACTIVE' }));
    await expect(sessionService.assertSessionWritable('sess-1', 'user-1')).resolves.toBeUndefined();

    // 工作组 ARCHIVED（成员仍 ACTIVE）→ 全部成员会话只读
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ARCHIVED', deletedAt: null }),
    );
    expect(
      await sessionService.resolveSessionReadOnlyReason(
        {
          _id: oid('sess-1'),
          controllerId: oid('ctrl-1'),
          controllerWorkspaceId: oid('ws-1'),
          workgroupInstanceId: oid('wg-1'),
          workgroupMemberId: oid('member-1'),
        },
        'user-1',
      ),
    ).toBe('WORKGROUP_ARCHIVED');
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: false,
      status: 'ended',
      error: 'session is ended',
    });

    // 工作组软删同样只读
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ACTIVE', deletedAt: new Date() }),
    );
    expect(
      await sessionService.resolveSessionReadOnlyReason(
        {
          _id: oid('sess-1'),
          controllerId: oid('ctrl-1'),
          controllerWorkspaceId: oid('ws-1'),
          workgroupInstanceId: oid('wg-1'),
          workgroupMemberId: oid('member-1'),
        },
        'user-1',
      ),
    ).toBe('WORKGROUP_ARCHIVED');
  });

  it('T-WGR-RO: 只读判定拆分——FAILED(有 sessionId)=WORKGROUP_MEMBER_FAILED，DESTROYED/缺失仍为 DESTROYED', async () => {
    const groupQuery = (doc: Record<string, unknown> | null) =>
      ({
        select: vi.fn(() => ({ lean: vi.fn().mockResolvedValue(doc) })),
        lean: vi.fn().mockResolvedValue(doc),
      }) as never;
    const memberSession = mockSessionDoc({
      status: 'ended',
      controllerWorkspaceId: oid('ws-1'),
      workgroupInstanceId: oid('wg-1'),
      workgroupMemberId: oid('member-1'),
    });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(memberSession));
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ACTIVE', deletedAt: null }),
    );
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);

    const readOnly = () =>
      sessionService.resolveSessionReadOnlyReason(
        {
          _id: oid('sess-1'),
          controllerId: oid('ctrl-1'),
          controllerWorkspaceId: oid('ws-1'),
          workgroupInstanceId: oid('wg-1'),
          workgroupMemberId: oid('member-1'),
        },
        'user-1',
      );

    // FAILED 且成员行保留 sessionId → 可自救的只读原因
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(
      groupQuery({ state: 'FAILED', sessionId: oid('sess-1') }),
    );
    await expect(readOnly()).resolves.toBe('WORKGROUP_MEMBER_FAILED');

    // FAILED 但无 sessionId（拉起即失败）→ 仍按 DESTROYED 拒绝（不提供「继续」语义）
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(
      groupQuery({ state: 'FAILED', sessionId: null }),
    );
    await expect(readOnly()).resolves.toBe('WORKGROUP_MEMBER_DESTROYED');

    // DESTROYED / 成员行缺失 → DESTROYED
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(
      groupQuery({ state: 'DESTROYED', sessionId: oid('sess-1') }),
    );
    await expect(readOnly()).resolves.toBe('WORKGROUP_MEMBER_DESTROYED');
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(groupQuery(null));
    await expect(readOnly()).resolves.toBe('WORKGROUP_MEMBER_DESTROYED');

    // 组归档优先于成员态
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ARCHIVED', deletedAt: null }),
    );
    await expect(readOnly()).resolves.toBe('WORKGROUP_ARCHIVED');
  });

  it('T-WGR1: resume 仅对 WORKGROUP_MEMBER_FAILED 例外放行；send/cancel 仍拒', async () => {
    const groupQuery = (doc: Record<string, unknown> | null) =>
      ({
        select: vi.fn(() => ({ lean: vi.fn().mockResolvedValue(doc) })),
        lean: vi.fn().mockResolvedValue(doc),
      }) as never;
    const memberSession = mockSessionDoc({
      status: 'ended',
      controllerWorkspaceId: oid('ws-1'),
      workgroupInstanceId: oid('wg-1'),
      workgroupMemberId: oid('member-1'),
    });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(memberSession));
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ACTIVE', deletedAt: null }),
    );
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(
      groupQuery({ state: 'FAILED', sessionId: oid('sess-1') }),
    );
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);
    vi.mocked(mcpEndpointService.reissueEndpoint).mockResolvedValue(undefined as never);

    // 失效期间：send/cancel 仍被只读权威拒绝
    await expect(sessionService.cancelGeneration('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    expect(mockRedis.publish).not.toHaveBeenCalled();

    // resume 例外放行并下发 acp:resume
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: true,
      status: 'connecting',
    });
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('"type":"acp:resume"'),
    );
  });

  it('T-WGR2a: 并发/重复 resume 在途幂等——acp:resume 仅下发一次', async () => {
    const groupQuery = (doc: Record<string, unknown> | null) =>
      ({
        select: vi.fn(() => ({ lean: vi.fn().mockResolvedValue(doc) })),
        lean: vi.fn().mockResolvedValue(doc),
      }) as never;
    const memberSession = mockSessionDoc({
      status: 'ended',
      controllerWorkspaceId: oid('ws-1'),
      workgroupInstanceId: oid('wg-1'),
      workgroupMemberId: oid('member-1'),
    });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(memberSession));
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ACTIVE', deletedAt: null }),
    );
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(
      groupQuery({ state: 'FAILED', sessionId: oid('sess-1') }),
    );
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);
    vi.mocked(mcpEndpointService.reissueEndpoint).mockResolvedValue(undefined as never);
    mockRedis.publish.mockClear();

    const [first, second] = await Promise.all([
      sessionService.resume('sess-1', 'user-1'),
      sessionService.resume('sess-1', 'user-1'),
    ]);
    expect(first).toEqual({ success: true, status: 'connecting' });
    expect(second).toEqual({ success: true, status: 'connecting' });
    expect(
      mockRedis.publish.mock.calls.filter((call) => String(call[1]).includes('"type":"acp:resume"')),
    ).toHaveLength(1);
    expect(mcpEndpointService.reissueEndpoint).toHaveBeenCalledTimes(1);

    // 状态事件到达即释放门槛，下一次失败后重试仍会重新下发
    await sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'ended' });
    mockRedis.publish.mockClear();
    await sessionService.resume('sess-1', 'user-1');
    expect(
      mockRedis.publish.mock.calls.filter((call) => String(call[1]).includes('"type":"acp:resume"')),
    ).toHaveLength(1);
  });

  it('T-WGR-RO2: FAILED 但成员 sessionId 指向同成员旧会话 → 不得按 FAILED 放行', async () => {
    const groupQuery = (doc: Record<string, unknown> | null) =>
      ({
        select: vi.fn(() => ({ lean: vi.fn().mockResolvedValue(doc) })),
        lean: vi.fn().mockResolvedValue(doc),
      }) as never;
    const oldSession = mockSessionDoc({
      _id: oid('sess-old'),
      status: 'ended',
      controllerWorkspaceId: oid('ws-1'),
      workgroupInstanceId: oid('wg-1'),
      workgroupMemberId: oid('member-1'),
    });
    vi.mocked(Workgroup.findOne).mockReturnValue(
      groupQuery({ status: 'ACTIVE', deletedAt: null }),
    );
    // 成员行 sessionId 已指向新会话（role_create 同 slug 重试后）
    vi.mocked(WorkgroupMember.findOne).mockReturnValue(
      groupQuery({ state: 'FAILED', sessionId: oid('sess-new') }),
    );
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(oldSession));
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);

    await expect(
      sessionService.resolveSessionReadOnlyReason(
        {
          _id: oid('sess-old'),
          controllerId: oid('ctrl-1'),
          controllerWorkspaceId: oid('ws-1'),
          workgroupInstanceId: oid('wg-1'),
          workgroupMemberId: oid('member-1'),
        },
        'user-1',
      ),
    ).resolves.toBe('WORKGROUP_MEMBER_DESTROYED');

    // 旧会话 resume 必须拒绝，且不得下发 acp:resume
    mockRedis.publish.mockClear();
    await expect(sessionService.resume('sess-old', 'user-1')).resolves.toEqual({
      success: false,
      status: 'ended',
      error: 'session is ended',
    });
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('T-RO7: resume 收敛统一判定——门禁文案不变，控制器缺失/工作区缺失返回 session is ended', async () => {
    // 门禁：非 ended/disconnected 依旧拒绝
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(mockSessionDoc({ status: 'running' })));
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: false,
      status: 'running',
      error: 'Session is not ended',
    });

    vi.mocked(Session.findOne).mockReturnValue(leanQuery(mockSessionDoc({ status: 'ended' })));

    // 控制器缺失
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery(null));
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: false,
      status: 'ended',
      error: 'session is ended',
    });
    expect(mockRedis.publish).not.toHaveBeenCalled();

    // 工作区缺失（旧数据回退无匹配）
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.find).mockReturnValue(leanQuery([]));
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: false,
      status: 'ended',
      error: 'session is ended',
    });
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });
});

describe('SessionService 工作区删除连带归档（T-WSARC1~3、T-WSARC5）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.updateOne).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc() as never);
  });

  it('T-WSARC1: 精确匹配 + cwd 前缀/worktree scope 回退，查询层排除节点会话', async () => {
    const exact = {
      _id: oid('s-exact'),
      controllerWorkspaceId: oid('ws-1'),
      status: 'ended',
    };
    const root = {
      _id: oid('s-root'),
      controllerWorkspaceId: null,
      cwd: '/home/user/project/sub',
      worktreePath: null,
      status: 'ended',
    };
    const wt = {
      _id: oid('s-wt'),
      controllerWorkspaceId: null,
      cwd: '/worktrees/project/feat-abc',
      worktreePath: '/worktrees/project/feat-abc',
      status: 'ended',
    };
    const foreign = {
      _id: oid('s-foreign'),
      controllerWorkspaceId: null,
      cwd: '/home/other',
      worktreePath: '/worktrees/other/feat-x',
      status: 'ended',
    };
    mockMatchResults([exact], [root, wt, foreign]);
    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({
        _id: 'ctrl-1',
        type: 'local',
        worktreeDir: '/worktrees',
        homeDir: '/home/user',
        platform: 'linux',
      }),
    );

    const matched = await sessionService.matchWorkspaceSessions(workspaceTarget, 'user-1');

    expect(matched.map((doc) => String(doc._id))).toEqual(['s-exact', 's-root', 's-wt']);
    // 两类匹配都在查询层排除工作流节点会话（D2）
    expect(Session.find).toHaveBeenNthCalledWith(1, {
      controllerId: 'ctrl-1',
      workflowInstanceId: null,
      workgroupInstanceId: null,
      userId: 'user-1',
      $or: [
        { workingDirectoryId: 'ws-1' },
        {
          $and: [
            { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
            { controllerWorkspaceId: 'ws-1' },
          ],
        },
      ],
    });
    expect(Session.find).toHaveBeenNthCalledWith(2, {
      controllerId: 'ctrl-1',
      workflowInstanceId: null,
      workgroupInstanceId: null,
      userId: 'user-1',
      $and: [
        { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
        { $or: [{ controllerWorkspaceId: { $exists: false } }, { controllerWorkspaceId: null }] },
      ],
    });
  });

  it('T-WSARC1b: homeDir 缺失时 worktree scope 退化（不按 scope 归组），worktree 旧数据不误伤', async () => {
    const wt = {
      _id: oid('s-wt'),
      controllerWorkspaceId: null,
      cwd: '~/.zag/worktrees/project/feat-abc',
      worktreePath: '~/.zag/worktrees/project/feat-abc',
      status: 'ended',
    };
    mockMatchResults([], [wt]);
    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({ _id: 'ctrl-1', type: 'local', worktreeDir: '~/.zag/worktrees', homeDir: null }),
    );

    const matched = await sessionService.matchWorkspaceSessions(workspaceTarget, 'user-1');
    expect(matched).toEqual([]);
  });

  it('T-WSARC2: 非 ended 会话先 close（acp:stop + ended）后归档；已 ended 直接归档', async () => {
    const activeDoc = {
      _id: oid('sess-active'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      status: 'idling',
      cwd: '/home/user/project',
      archivedAt: null,
    };
    const endedDoc = { ...activeDoc, _id: oid('sess-ended'), status: 'ended' };
    mockMatchResults([activeDoc, endedDoc], []);
    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ _id: oid('sess-active'), status: 'idling' })),
    );
    vi.mocked(Session.updateMany).mockResolvedValue({ modifiedCount: 2 } as never);

    const count = await sessionService.archiveByWorkingDirectory('user-1', workspaceTarget);

    // 先结束：仅非 ended 会话 close
    expect(Session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'sess-active', userId: 'user-1' },
      { status: 'ended', endedAt: expect.any(Date) },
    );
    expect(mockRedis.publish).toHaveBeenCalledTimes(1);
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('"type":"acp:stop"'),
    );
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('"reason":"workspace_deleted"'),
    );
    // 后归档：archivedAt:null 条件幂等
    expect(Session.updateMany).toHaveBeenCalledWith(
      {
        _id: { $in: [activeDoc._id, endedDoc._id] },
        archivedAt: null,
        userId: 'user-1',
      },
      { $set: { archivedAt: expect.any(Date) } },
    );
    expect(count).toBe(2);
  });

  it('T-WSARC3: 幂等——归档以 archivedAt:null 为条件，第二次执行零增量', async () => {
    const doc = {
      _id: oid('sess-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      status: 'ended',
      cwd: '/home/user/project',
      archivedAt: null,
    };
    vi.mocked(Session.updateMany)
      .mockResolvedValueOnce({ modifiedCount: 1 } as never)
      .mockResolvedValueOnce({ modifiedCount: 0 } as never);

    mockMatchResults([doc], []);
    await expect(sessionService.archiveByWorkingDirectory('user-1', workspaceTarget)).resolves.toBe(1);

    mockMatchResults([doc], []);
    await expect(sessionService.archiveByWorkingDirectory('user-1', workspaceTarget)).resolves.toBe(0);

    expect(Session.updateMany).toHaveBeenCalledTimes(2);
    expect(Session.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ archivedAt: null }),
      expect.anything(),
    );
    expect(Session.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ archivedAt: null }),
      expect.anything(),
    );
    // 已 ended 会话不重复 close
    expect(Session.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('T-WSARC5: close 单会话失败仅记录日志不阻断归档', async () => {
    const activeDoc = {
      _id: oid('sess-active'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      status: 'idling',
      cwd: '/home/user/project',
      archivedAt: null,
    };
    mockMatchResults([activeDoc], []);
    vi.mocked(Session.findOne).mockRejectedValue(new Error('db down') as never);
    vi.mocked(Session.updateMany).mockResolvedValue({ modifiedCount: 1 } as never);
    testLog.reset();

    await expect(sessionService.archiveByWorkingDirectory('user-1', workspaceTarget)).resolves.toBe(1);

    expect(Session.updateMany).toHaveBeenCalled();
    const record = testLog.records.find(
      (r) => r.level === 'error' && r.event === 'close-session-before-archive-failed',
    );
    expect(record).toBeDefined();
    expect(String(record?.sessionId)).toBe('sess-active');
  });
});

describe('SessionService.addMessage 托管会话标题窄写边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(AcpMessage.create).mockResolvedValue(mockMessageDoc() as never);
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(1 as never);
  });

  /** 模拟真实 Mongoose 惰性 Query：`.then` 触发时读取当前 ALS 上下文（而非创建 Query 时）。 */
  function lazyQuery(onThen: () => void) {
    return {
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        onThen();
        return Promise.resolve({}).then(onfulfilled, onrejected);
      },
    };
  }

  function readOnlyWorkspaceContext() {
    return {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
  }

  function systemWorkspaceContext() {
    return {
      ...readOnlyWorkspaceContext(),
      role: 'admin' as const,
      readOnly: false,
    };
  }

  it('T-BOT-MSG1: 全局只读 developer 的 HOSTED 会话首条消息标题更新经由 SessionStoreContext（惰性 Query 在上下文内执行）', async () => {
    const spy = vi.spyOn(workspaceService, 'systemWorkspaceContext')
      .mockResolvedValue(systemWorkspaceContext());
    const readOnlyFlags: boolean[] = [];
    vi.mocked(Session.findOneAndUpdate).mockReturnValue(
      lazyQuery(() => readOnlyFlags.push(Boolean(getWorkspaceContext()?.readOnly))) as never,
    );

    await runWithWorkspace(readOnlyWorkspaceContext(), () =>
      sessionService.addMessage(
        'sess-1',
        { direction: 'input', type: 'text', content: '只读工作区对话' },
        { workspaceId: 'ws-global', runtimeKind: 'HOSTED_TOOL_LOOP' },
      ),
    );

    expect(spy).toHaveBeenCalledWith('ws-global');
    expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: 'sess-1',
        $or: [
          { title: { $exists: false } },
          { title: null },
          { title: '' },
          { title: 'New Session' },
        ],
      },
      { $set: { title: '只读工作区对话' } },
    );
    expect(readOnlyFlags).toEqual([false]);
    spy.mockRestore();
  });

  it('T-BOT-MSG2: 普通会话标题更新不进入 SessionStoreContext（保持既有无额外查询/写回到请求上下文）', async () => {
    const spy = vi.spyOn(workspaceService, 'systemWorkspaceContext');
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue({} as never);

    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: '普通会话',
    });

    expect(spy).not.toHaveBeenCalled();
    expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: 'sess-1',
        $or: [
          { title: { $exists: false } },
          { title: null },
          { title: '' },
          { title: 'New Session' },
        ],
      },
      { $set: { title: '普通会话' } },
    );
    spy.mockRestore();
  });

  it('T-BOT-MSG3: 全局只读 developer 归档 HOSTED 会话的惰性 updateOne Query 在 SessionStoreContext 内执行', async () => {
    const spy = vi.spyOn(workspaceService, 'systemWorkspaceContext')
      .mockResolvedValue(systemWorkspaceContext());
    const hostedSession = mockSessionDoc({
      runtimeKind: 'HOSTED_TOOL_LOOP',
      workspaceId: oid('ws-global'),
      botId: oid('bot-1'),
    });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(hostedSession));
    const readOnlyFlags: boolean[] = [];
    vi.mocked(Session.updateOne).mockReturnValue(
      lazyQuery(() => readOnlyFlags.push(Boolean(getWorkspaceContext()?.readOnly))) as never,
    );

    await runWithWorkspace(readOnlyWorkspaceContext(), () =>
      sessionService.setArchived('user-1', 'sess-1', true),
    );

    expect(Session.updateOne).toHaveBeenCalledWith(
      { _id: 'sess-1' },
      { $set: { archivedAt: expect.any(Date) } },
    );
    expect(readOnlyFlags).toEqual([false]);
    spy.mockRestore();
  });

  it('T-BOT-MSG4: 全局只读 developer 关闭 HOSTED 会话的惰性 findOneAndUpdate Query 在 SessionStoreContext 内执行', async () => {
    const spy = vi.spyOn(workspaceService, 'systemWorkspaceContext')
      .mockResolvedValue(systemWorkspaceContext());
    const hostedSession = mockSessionDoc({
      runtimeKind: 'HOSTED_TOOL_LOOP',
      workspaceId: oid('ws-global'),
      botId: oid('bot-1'),
      status: 'idling',
    });
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(hostedSession));
    const readOnlyFlags: boolean[] = [];
    vi.mocked(Session.findOneAndUpdate).mockReturnValue(
      lazyQuery(() => readOnlyFlags.push(Boolean(getWorkspaceContext()?.readOnly))) as never,
    );

    const closed = await runWithWorkspace(readOnlyWorkspaceContext(), () =>
      sessionService.close('sess-1', 'user-1'),
    );

    expect(closed).toBe(true);
    expect(readOnlyFlags).toEqual([false]);
    spy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// addMessage 多片段输入（T-PARTS1~5，裁决 6/8）
// ---------------------------------------------------------------------------

describe('SessionService.addMessage parts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(AcpMessage.create).mockImplementation(async (doc: unknown) => ({
      toObject: () => ({ _id: 'msg-1', createdAt: new Date(), ...(doc as Record<string, unknown>) }),
    }) as never);
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(0 as never);
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue({} as never);
  });

  it('T-PARTS1 parts 过滤：trim 空文本片段被滤；全空抛 BAD_USER_INPUT(empty prompt)', async () => {
    await expect(
      sessionService.addMessage('sess-1', {
        direction: 'input',
        type: 'text',
        content: '',
        parts: [{ type: 'text', text: '   ' }, { type: 'text', text: '' }],
      }),
    ).rejects.toThrow('empty prompt');

    await expect(
      sessionService.addMessage('sess-1', {
        direction: 'input',
        type: 'text',
        content: '',
        parts: [],
      }),
    ).rejects.toThrow('empty prompt');

    expect(AcpMessage.create).not.toHaveBeenCalled();
  });

  it('T-PARTS2 持久化：content=合并文本(\\n\\n)、metadata.parts 全量含图片、标题取自合并文本', async () => {
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(1 as never);

    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: 'ignored',
      parts: [
        { type: 'text', text: 'a' },
        { type: 'image', data: 'BASE64', mimeType: 'image/png', name: 'shot.png' },
        { type: 'text', text: '   ' },
        { type: 'text', text: 'b' },
      ],
    });

    const doc = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(doc.content).toEqual({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'a\n\nb' },
    });
    expect(JSON.parse(doc.metadata as string)).toEqual({
      parts: [
        { type: 'text', text: 'a' },
        { type: 'image', data: 'BASE64', mimeType: 'image/png', name: 'shot.png' },
        { type: 'text', text: 'b' },
      ],
    });
    expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: 'sess-1',
        $or: [
          { title: { $exists: false } },
          { title: null },
          { title: '' },
          { title: 'New Session' },
        ],
      },
      { $set: { title: 'a\n\nb' } },
    );
  });

  it('T-PARTS3 发布：Redis session:message 载荷带 parts', async () => {
    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: '',
      parts: [
        { type: 'text', text: 'hello' },
        { type: 'image', data: 'IMG', mimeType: 'image/png' },
      ],
    });

    const publishCall = mockRedis.publish.mock.calls.find((c) => c[0] === 'session:message');
    expect(publishCall).toBeTruthy();
    const payload = JSON.parse(String(publishCall![1])) as { message: { parts?: unknown[] } };
    expect(payload.message.parts).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'image', data: 'IMG', mimeType: 'image/png' },
    ]);
  });

  it('T-PARTS4 体积：parts JSON >12MB 拒绝', async () => {
    const huge = 'x'.repeat(13 * 1024 * 1024);
    await expect(
      sessionService.addMessage('sess-1', {
        direction: 'input',
        type: 'text',
        content: '',
        parts: [{ type: 'text', text: huge }],
      }),
    ).rejects.toThrow('prompt parts too large');
    expect(AcpMessage.create).not.toHaveBeenCalled();
  });

  it('T-PARTS5 兼容：无 parts 旧调用逐字不变（metadata 原样、发布不带 parts）', async () => {
    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: 'plain text',
      metadata: '{"k":1}',
    });

    const doc = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(doc.content).toEqual({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'plain text' },
    });
    expect(doc.metadata).toBe('{"k":1}');

    const publishCall = mockRedis.publish.mock.calls.find((c) => c[0] === 'session:message');
    const payload = JSON.parse(String(publishCall![1])) as { message: { parts?: unknown[] } };
    expect(payload.message.parts).toBeUndefined();
  });

  it('T-ATT2 attachments 归一：audio/resource/resource_link 映射进 parts，parts 在前、attachments 追加', async () => {
    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: 'hello',
      parts: [{ type: 'text', text: 'hello' }, { type: 'image', data: 'IMG', mimeType: 'image/png' }],
      attachments: [
        { type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' },
        { type: 'resource', uri: 'file:///tmp/a.txt', text: 'body', mimeType: 'text/plain' },
        { type: 'resource_link', uri: 'https://example.com/b.txt', name: 'b.txt', size: 12 },
      ],
    });

    const doc = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(JSON.parse(doc.metadata as string)).toEqual({
      parts: [
        { type: 'text', text: 'hello' },
        { type: 'image', data: 'IMG', mimeType: 'image/png' },
        { type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' },
        { type: 'resource', uri: 'file:///tmp/a.txt', text: 'body', mimeType: 'text/plain' },
        { type: 'resource_link', uri: 'https://example.com/b.txt', name: 'b.txt', size: 12 },
      ],
    });

    const publishCall = mockRedis.publish.mock.calls.find((c) => c[0] === 'session:message');
    const payload = JSON.parse(String(publishCall![1])) as { message: { parts?: unknown[] } };
    expect(payload.message.parts).toHaveLength(5);
  });

  it('T-ATT3 非法 attachment type 拒绝且不落库', async () => {
    await expect(
      sessionService.addMessage('sess-1', {
        direction: 'input',
        type: 'text',
        content: '',
        attachments: [{ type: 'video', data: 'X' }],
      }),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });

    expect(AcpMessage.create).not.toHaveBeenCalled();
  });

  it('T-ATT3 仅 attachments（无文本片段）也可发送：content 为空字符串、metadata 携带全部片段', async () => {
    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: '',
      attachments: [{ type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' }],
    });

    const doc = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(doc.content).toEqual({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: '' },
    });
    expect(JSON.parse(doc.metadata as string)).toEqual({
      parts: [{ type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' }],
    });
  });
});


describe('SessionService 只读终端流（T-TSG1~3）', () => {
  const terminalDoc = (overrides: Record<string, unknown> = {}) => ({
    _id: oid('term-1'),
    sessionId: oid('sess-1'),
    terminalId: 'term-1',
    toolCallId: null,
    command: 'cargo test',
    cwd: '/home/user/project',
    size: {},
    status: 'running',
    exitCode: null,
    signal: null,
    cancelState: 'none',
    cancelable: true,
    outputSnapshot: Buffer.from('hello').toString('base64'),
    outputTruncated: false,
    outputBytes: 5,
    seq: 2,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(mockSessionDoc({
      status: 'ended',
      controllerWorkspaceId: oid('ws-1'),
    })));
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: 'ctrl-1', type: 'local' }));
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: 'ws-1' } as never);
    vi.mocked(SessionTerminal.find).mockReturnValue({
      sort: vi.fn(() => ({ lean: vi.fn(async () => [terminalDoc()]) })),
    } as never);
  });

  it('T-TSG1 归属校验：非本人会话查询/取消拒绝', async () => {
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(null));

    await expect(sessionService.getSessionTerminals('sess-1', 'other-user')).rejects.toThrow(
      'Session not found',
    );
    await expect(
      sessionService.cancelSessionTerminal('sess-1', 'term-1', 'other-user'),
    ).rejects.toThrow('Session not found');
    expect(SessionTerminal.findOne).not.toHaveBeenCalled();
  });

  it('T-TSG1b Bot 会话同工作区非本人拒绝；托管会话终端不可用', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ botId: oid('bot-1'), userId: oid('other-user') })),
    );
    await expect(sessionService.getSessionTerminals('sess-1', 'user-1')).rejects.toThrow(
      'Session not found',
    );
    await expect(
      sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1'),
    ).rejects.toThrow('Session not found');

    vi.mocked(Session.findOne).mockReturnValue(
      leanQuery(mockSessionDoc({ runtimeKind: 'HOSTED_TOOL_LOOP' })),
    );
    await expect(sessionService.getSessionTerminals('sess-1', 'user-1')).resolves.toEqual([]);
    await expect(
      sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1'),
    ).resolves.toMatchObject({ success: false, errorCode: 'TERMINAL_NOT_FOUND' });
  });

  it('T-TSG2 取消预检：不存在 / 已退出 / 不可取消均不发布命令', async () => {
    vi.mocked(SessionTerminal.findOne).mockReturnValue(leanQuery(null));
    await expect(
      sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1'),
    ).resolves.toMatchObject({ success: false, errorCode: 'TERMINAL_NOT_FOUND' });

    vi.mocked(SessionTerminal.findOne).mockReturnValue(leanQuery(terminalDoc({
      status: 'exited',
      cancelable: false,
    })));
    await expect(
      sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1'),
    ).resolves.toMatchObject({ success: false, errorCode: 'TERMINAL_ALREADY_EXITED' });

    vi.mocked(SessionTerminal.findOne).mockReturnValue(leanQuery(terminalDoc({
      cancelable: false,
    })));
    await expect(
      sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1'),
    ).resolves.toMatchObject({ success: false, errorCode: 'TERMINAL_NOT_CANCELLABLE' });

    expect(mockRedis.publish).not.toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('acp:terminal:cancel'),
    );
  });

  it('T-TSG3 取消回执超时返回 CANCEL_TIMEOUT（10s）', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionTerminal.findOne).mockReturnValue(leanQuery(terminalDoc()));
    vi.mocked(mockRedis.get).mockResolvedValue(null);

    const promise = sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1');
    await vi.advanceTimersByTimeAsync(11000);
    const result = await promise;

    expect(result).toMatchObject({ success: false, errorCode: 'CANCEL_TIMEOUT' });
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('acp:terminal:cancel'),
    );
    expect(mockRedis.get).toHaveBeenCalledWith(
      expect.stringMatching(/^session:terminal:cancel:result:terminalcancel_/),
    );
    vi.useRealTimers();
  });

  it('T-TSG4 快照查询透出大写枚举且 size 空对象归一化为 null', async () => {
    const terminals = await sessionService.getSessionTerminals('sess-1', 'user-1');
    expect(terminals[0]).toMatchObject({
      terminalId: 'term-1',
      status: 'RUNNING',
      cancelState: 'NONE',
      cols: null,
      rows: null,
      output: Buffer.from('hello').toString('base64'),
      outputBytes: 5,
      seq: 2,
    });
  });

  it('T-TSG5 取消成功读取结果键并返回 ACCEPTED 终态', async () => {
    const accepted = terminalDoc({ cancelState: 'accepted' });
    vi.mocked(SessionTerminal.findOne)
      .mockReturnValueOnce(leanQuery(terminalDoc()))
      .mockReturnValueOnce(leanQuery(accepted));
    vi.mocked(mockRedis.get).mockResolvedValue(JSON.stringify({
      success: true,
      sessionId: 'sess-1',
      terminalId: 'term-1',
    }));

    const result = await sessionService.cancelSessionTerminal('sess-1', 'term-1', 'user-1');
    expect(result).toMatchObject({ success: true, errorCode: null, message: null });
    expect(result.terminal).toMatchObject({ cancelState: 'ACCEPTED' });
  });
});

describe('SessionService - 会话体验增强（T-SXPSESS1~9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'tok',
      serverNames: ['agent-session-preview-tools'],
    } as never);
    vi.mocked(Controller.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ name: 'dev-machine', defaultMcp: null }),
    } as never);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'ws-1', path: '/home/user/project' }),
    } as never);
  });

  it('T-SXPSESS1: systemPrompt trim 后落快照并随 acp:start 下发 canonical（append/纯文本单块）', async () => {
    vi.mocked(Session.create).mockResolvedValue(mockSessionDoc({ systemPrompt: '角色设定' }) as never);

    const result = await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      systemPrompt: '  角色设定  ',
    });

    expect(Session.create).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: '角色设定' }));
    const startCall = mockRedis.publish.mock.calls
      .map((call) => String(call[1]))
      .find((payload) => payload.includes('"acp:start"'));
    expect(startCall).toBeDefined();
    expect(JSON.parse(startCall!)).toMatchObject({
      systemPrompt: { mode: 'append', content: [{ type: 'text', text: '角色设定' }] },
    });
    expect(result.systemPrompt).toBe('角色设定');
  });

  it('T-SXPSESS2: 空串视为未填；超长抛 BAD_USER_INPUT（≤32,000）', async () => {
    vi.mocked(Session.create).mockResolvedValue(mockSessionDoc() as never);
    await sessionService.create('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      systemPrompt: '   ',
    });
    expect(Session.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ systemPrompt: expect.anything() }),
    );
    const startCall = mockRedis.publish.mock.calls
      .map((call) => String(call[1]))
      .find((payload) => payload.includes('"acp:start"'));
    expect(startCall).not.toContain('systemPrompt');

    await expect(
      sessionService.create('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workspaceId: 'ws-1',
        systemPrompt: 'x'.repeat(32001),
      }),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
  });

  it('T-SXPSESS4: fork 建档（标题/来源/继承 cwd 与工作区）并下发 acp:fork', async () => {
    vi.spyOn(sessionService, 'resolveSessionReadOnlyReason').mockResolvedValue(null);
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: oid('sess-source'),
        userId: oid('user-1'),
        controllerId: oid('ctrl-1'),
        controllerName: 'dev-machine',
        acpServerType: 'opencode',
        status: 'idling',
        title: '源会话',
        externalSessionId: 'ext-source',
        cwd: '/home/user/project',
        controllerWorkspaceId: oid('cws-1'),
        workspaceId: oid('ws-1'),
        tenantId: oid('tenant-1'),
        currentModeId: 'code',
        currentModelId: 'gpt-5',
        agentCapabilities: {
          features: [{ id: 'session.fork', status: 'supported', detail: null }],
        },
      }),
    } as never);
    vi.mocked(McpSessionEndpoint.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          mcpServerIds: ['mcp-personal'],
          customMcpServers: [{ id: 'cm-1', name: 'custom-mcp' }],
        }),
      }),
    } as never);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({
      token: 'fork-token',
      serverNames: ['personal-mcp', 'custom-mcp'],
    } as never);
    vi.mocked(Session.create).mockResolvedValue(
      mockSessionDoc({
        _id: oid('sess-fork'),
        title: '分叉自 源会话',
        forkedFromSessionId: oid('sess-source'),
      }) as never,
    );

    const result = await sessionService.fork('sess-source', 'user-1');

    expect(Session.create).toHaveBeenCalledWith(expect.objectContaining({
      title: '分叉自 源会话',
      forkedFromSessionId: expect.anything(),
      cwd: '/home/user/project',
      controllerWorkspaceId: expect.anything(),
      status: 'creating',
    }));
    const forkCall = mockRedis.publish.mock.calls
      .map((call) => String(call[1]))
      .find((payload) => payload.includes('"acp:fork"'));
    expect(forkCall).toBeDefined();
    expect(mcpEndpointService.createEndpoint).toHaveBeenCalledWith(
      'sess-fork',
      'user-1',
      ['mcp-personal'],
      undefined,
      [{ id: 'cm-1', name: 'custom-mcp' }],
    );
    expect(JSON.parse(forkCall!)).toMatchObject({
      sessionId: 'sess-fork',
      sourceSessionId: 'sess-source',
      controllerId: 'ctrl-1',
      modeId: 'code',
      modelId: 'gpt-5',
      mcpEndpoint: { token: 'fork-token', serverNames: ['personal-mcp', 'custom-mcp'] },
    });
    expect(result.forkedFromSessionId).toBe('sess-source');
  });

  it('T-SXPSESS5: fork 能力不支持 / 源会话不可用 / 他人会话错误码逐字', async () => {
    vi.spyOn(sessionService, 'resolveSessionReadOnlyReason').mockResolvedValue(null);
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: oid('sess-source'),
        controllerId: oid('ctrl-1'),
        controllerName: 'dev',
        acpServerType: 'opencode',
        title: '源',
        externalSessionId: 'ext-source',
        cwd: '/tmp',
        agentCapabilities: {
          features: [{ id: 'session.fork', status: 'unsupported', detail: '未声明' }],
        },
      }),
    } as never);
    await expect(sessionService.fork('sess-source', 'user-1')).rejects.toMatchObject({
      message: 'FORK_UNSUPPORTED',
      extensions: { code: 'FORK_UNSUPPORTED' },
    });

    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: oid('sess-source'),
        controllerId: oid('ctrl-1'),
        controllerName: 'dev',
        acpServerType: 'opencode',
        title: '源',
        externalSessionId: null,
        cwd: '/tmp',
        agentCapabilities: { features: [] },
      }),
    } as never);
    await expect(sessionService.fork('sess-source', 'user-1')).rejects.toMatchObject({
      message: 'FORK_SOURCE_UNAVAILABLE',
    });

    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
    await expect(sessionService.fork('other-session', 'user-1')).rejects.toMatchObject({
      message: 'Session not found',
    });
  });

  it('T-SXPSESS5b: fork 拒绝同工作区非本人 Bot 会话与 HOSTED_TOOL_LOOP 源', async () => {
    vi.spyOn(sessionService, 'resolveSessionReadOnlyReason').mockResolvedValue(null);
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: oid('sess-source'),
        botId: oid('bot-1'),
        userId: oid('other-user'),
        controllerId: oid('ctrl-1'),
        acpServerType: 'opencode',
        status: 'idling',
        externalSessionId: 'ext-source',
        cwd: '/tmp',
      }),
    } as never);
    await expect(sessionService.fork('sess-source', 'user-1')).rejects.toMatchObject({
      message: 'Session not found',
    });

    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: oid('sess-source'),
        botId: oid('bot-1'),
        userId: oid('user-1'),
        runtimeKind: 'HOSTED_TOOL_LOOP',
        status: 'idling',
      }),
    } as never);
    await expect(sessionService.fork('sess-source', 'user-1')).rejects.toMatchObject({
      message: 'FORK_SOURCE_UNAVAILABLE',
      extensions: { code: 'FORK_SOURCE_UNAVAILABLE' },
    });
  });

  it('T-SXPSESS7: updateSessionTitle 校验文案逐字 + syncedToAgent 两态（能力门控）', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    vi.mocked(Session.findOne).mockResolvedValue({
      ...mockSessionDoc({
        title: '旧标题',
        status: 'idling',
        agentCapabilities: { features: [{ id: 'session.setTitle', status: 'supported' }] },
        save,
      }),
    } as never);

    const synced = await sessionService.updateSessionTitle('sess-1', 'user-1', '  新标题  ');
    expect(save).toHaveBeenCalled();
    expect(synced.syncedToAgent).toBe(true);
    expect(String(mockRedis.publish.mock.calls.at(-1)?.[1])).toContain('"acp:set-title"');

    // 能力不支持：仅平台改名，syncedToAgent=false 且不下发 RPC
    const saveUnsupported = vi.fn().mockResolvedValue(undefined);
    vi.mocked(Session.findOne).mockResolvedValue({
      ...mockSessionDoc({
        _id: oid('sess-2'),
        title: '旧',
        status: 'idling',
        agentCapabilities: { features: [] },
        save: saveUnsupported,
      }),
    } as never);
    mockRedis.publish.mockClear();
    const unsupported = await sessionService.updateSessionTitle('sess-2', 'user-1', '新');
    expect(unsupported.syncedToAgent).toBe(false);
    expect(mockRedis.publish).not.toHaveBeenCalled();

    await expect(
      sessionService.updateSessionTitle('sess-1', 'user-1', '   '),
    ).rejects.toMatchObject({ message: 'title must be 1-200 characters' });
    await expect(
      sessionService.updateSessionTitle('sess-1', 'user-1', 'x'.repeat(201)),
    ).rejects.toMatchObject({ message: 'title must be 1-200 characters' });
  });

  it('T-SXPSESS9: delete 级联清理 SessionPlan', async () => {
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ ...mockSessionDoc(), status: 'ended' }),
    } as never);
    vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
    vi.mocked(AcpMessage.deleteMany).mockResolvedValue({} as never);
    vi.mocked(SessionPlan.deleteMany).mockResolvedValue({} as never);
    vi.spyOn(mcpEndpointService, 'revokeEndpoint').mockResolvedValue(undefined as never);

    await sessionService.delete('sess-1', 'user-1');

    expect(SessionPlan.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-1' });

  });
});

// ---------------------------------------------------------------------------
// 待发队列接线（T-PQM8 / T-PQM7）：addMessage 幂等键 + 会话删除级联
// ---------------------------------------------------------------------------

describe('SessionService 待发队列接线（T-PQM8）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(AcpMessage.create).mockImplementation(async (doc: unknown) => ({
      toObject: () => ({ _id: 'msg-1', createdAt: new Date(), ...(doc as Record<string, unknown>) }),
    }) as never);
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(0 as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
  });

  it('T-PQM8: parts 派发 metadata 携带 queuedPromptId 幂等键', async () => {
    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: 'ignored',
      parts: [{ type: 'text', text: 'hi' }],
      queuedPromptId: 'qp-1',
    });
    const doc = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(JSON.parse(doc.metadata as string)).toEqual({
      parts: [{ type: 'text', text: 'hi' }],
      queuedPromptId: 'qp-1',
    });
  });

  it('T-PQM8b: 纯文本派发 metadata 仅携带幂等键', async () => {
    await sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: 'plain',
      queuedPromptId: 'qp-2',
    });
    const doc = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(JSON.parse(doc.metadata as string)).toEqual({ queuedPromptId: 'qp-2' });
  });

  it('T-PQM7: delete 级联清理 SessionQueuedPrompt', async () => {
    const { SessionQueuedPrompt } = await import('../models/session-queued-prompt.js');
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ ...mockSessionDoc(), status: 'ended' }),
    } as never);
    vi.mocked(Session.findOneAndDelete).mockResolvedValue(mockSessionDoc() as never);
    vi.mocked(SessionQueuedPrompt.deleteMany).mockResolvedValue({} as never);
    vi.spyOn(mcpEndpointService, 'revokeEndpoint').mockResolvedValue(undefined as never);

    await sessionService.delete('sess-1', 'user-1');

    expect(SessionQueuedPrompt.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-1' });
  });
});

describe('SessionService 轮次快照接线（T-CKM3 / T-CKS4）', () => {
  it('addMessage(input) 的 session:message 载荷携带 checkpointTurnId（= 新消息 id）', async () => {
    const { sessionService } = await import('./session.js');
    const { AcpMessage } = await import('../models/acp-message.js');
    const { getRedisClient } = await import('../middleware/redis.js');
    const redis = { publish: vi.fn().mockResolvedValue(1), get: vi.fn(), set: vi.fn(), del: vi.fn() };
    vi.mocked(getRedisClient).mockReturnValue(redis as never);

    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(2 as never);
    vi.mocked(AcpMessage.create).mockResolvedValue({
      _id: { toString: () => 'msg-1' },
      sessionId: { toString: () => 'sess-1' },
      direction: 'input',
      type: 'text',
      content: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } },
      metadata: null,
      createdAt: new Date('2026-12-08T00:00:00Z'),
      toObject(): Record<string, unknown> { return this as unknown as Record<string, unknown>; },
    } as never);

    await sessionService.addMessage('sess-1', { direction: 'input', type: 'text', content: 'hello' });

    const messageCall = redis.publish.mock.calls.find((call: unknown[]) => call[0] === 'session:message');
    expect(messageCall).toBeTruthy();
    const payload = JSON.parse(messageCall![1] as string) as { message: Record<string, unknown> };
    expect(payload.message.checkpointTurnId).toBe('msg-1');
  });

  it('mapMessage（getMessages）输出 checkpointId / reverted 字段', async () => {
    const { sessionService } = await import('./session.js');
    const { Session } = await import('../models/session.js');
    const { AcpMessage } = await import('../models/acp-message.js');

    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn(async () => ({ _id: 'sess-1' })) } as never);
    const rows = [
      {
        _id: { toString: () => 'msg-1' },
        sessionId: { toString: () => 'sess-1' },
        direction: 'input',
        type: 'text',
        content: {},
        metadata: null,
        checkpointId: { toString: () => 'cp-1' },
        reverted: true,
        subagentId: null,
        subagentPath: [],
        createdAt: new Date('2026-12-08T00:00:00Z'),
      },
    ];
    vi.mocked(AcpMessage.find).mockReturnValue({
      sort: () => ({ limit: () => ({ lean: async () => rows }) }),
    } as never);

    const messages = await sessionService.getMessages('sess-1', 'user-1');
    expect(messages).toEqual([
      expect.objectContaining({ checkpointId: 'cp-1', reverted: true }),
    ]);
  });
});


describe('SessionService 快照清理（T-CKP1）', () => {
  it('close 触发 git:checkpoint:prune（keep=50，preserveTurnSeqs 保留撤销窗口 pre-revert）', async () => {
    const { sessionService } = await import('./session.js');
    const { Session } = await import('../models/session.js');
    const { SessionCheckpoint } = await import('../models/session-checkpoint.js');
    const { getRedisClient } = await import('../middleware/redis.js');
    const redis = { publish: vi.fn().mockResolvedValue(1), del: vi.fn().mockResolvedValue(1), get: vi.fn() };
    vi.mocked(getRedisClient).mockReturnValue(redis as never);

    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn(async () => ({
        _id: 'sess-1',
        controllerId: 'ctrl-1',
        cwd: '/repo',
        worktreePath: null,
        status: 'idling',
      })),
    } as never);
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);
    vi.mocked(SessionCheckpoint.find).mockReturnValue({
      sort: () => ({ limit: () => ({ lean: async () => [{ turnSeq: 7 }] }) }),
    } as never);

    await sessionService.close('sess-1', 'user-1');

    const pruneCall = redis.publish.mock.calls.find((call: unknown[]) => {
      if (call[0] !== 'session:command') return false;
      const payload = JSON.parse(String(call[1])) as Record<string, unknown>;
      return payload.type === 'git:checkpoint:prune';
    });
    expect(pruneCall).toBeTruthy();
    const payload = JSON.parse(String(pruneCall![1])) as Record<string, unknown>;
    expect(payload).toMatchObject({ sessionId: 'sess-1', path: '/repo', keep: 50, preserveTurnSeqs: [7] });
  });

  it('archive 触发 git:checkpoint:prune；取消归档不触发', async () => {
    const { sessionService } = await import('./session.js');
    const { Session } = await import('../models/session.js');
    const { SessionCheckpoint } = await import('../models/session-checkpoint.js');
    const { getRedisClient } = await import('../middleware/redis.js');
    const redis = { publish: vi.fn().mockResolvedValue(1), del: vi.fn(), get: vi.fn() };
    vi.mocked(getRedisClient).mockReturnValue(redis as never);

    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn(async () => ({
        _id: 'sess-1',
        controllerId: 'ctrl-1',
        cwd: '/repo',
        worktreePath: null,
      })),
    } as never);
    vi.mocked(Session.updateOne).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(SessionCheckpoint.find).mockReturnValue({
      sort: () => ({ limit: () => ({ lean: async () => [] }) }),
    } as never);

    await sessionService.setArchived('user-1', 'sess-1', true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    let pruneCalls = redis.publish.mock.calls.filter((call: unknown[]) => {
      if (call[0] !== 'session:command') return false;
      return (JSON.parse(String(call[1])) as Record<string, unknown>).type === 'git:checkpoint:prune';
    });
    expect(pruneCalls).toHaveLength(1);

    redis.publish.mockClear();
    await sessionService.setArchived('user-1', 'sess-1', false);
    pruneCalls = redis.publish.mock.calls.filter((call: unknown[]) => {
      if (call[0] !== 'session:command') return false;
      return (JSON.parse(String(call[1])) as Record<string, unknown>).type === 'git:checkpoint:prune';
    });
    expect(pruneCalls).toHaveLength(0);
  });
});

describe('sessionService.createHandoff（T-HOFS2 拉起形态，Issue #726）', () => {
  const controllerDoc = {
    _id: oid('ctrl-1'),
    name: 'dev-machine',
    type: 'local',
    workspaceId: oid('ws-tenant'),
    tenantId: oid('tenant-1'),
    worktreeDir: '/repo/worktrees',
    homeDir: '/home/user',
    platform: 'linux',
  };
  const workspaceDoc = { path: '/repo', name: 'proj' };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis.publish.mockResolvedValue(1);
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(controllerDoc) } as never);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(workspaceDoc) } as never);
    vi.mocked(mcpEndpointService.createEndpoint).mockResolvedValue({ token: 'tok-new', serverNames: ['mcp'] });
    vi.mocked(mcpEndpointService.revokeEndpoint).mockResolvedValue(undefined);
    // create 共用链路：用户 MCP 有效性校验 + 自定义 MCP 可见性
    vi.mocked(McpServer.countDocuments).mockResolvedValue(1);
    vi.mocked(CustomMcpServer.find).mockReturnValue({
      select: () => ({ lean: async () => [{ _id: '64b000000000000000000001', name: 'custom-mcp' }] }),
    } as never);
  });

  it('Worktree 源：复用既有 worktreePath 且不写 worktreeBranch；acp:start 携带 requestId + handoffPack', async () => {
    vi.mocked(Session.create).mockImplementation(async (doc: unknown) => mockSessionDoc(doc as Record<string, unknown>) as never);

    const result = await sessionService.createHandoff('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'claude_code',
      workspaceId: 'ws-1',
      cwd: '/repo/worktrees/proj/wt1',
      existingWorktreePath: '/repo/worktrees/proj/wt1',
      title: '接力自 源会话',
      handedOffFromSessionId: 'sess-source',
      acpStartRequestId: 'hof-1',
      handoffPack: '## 1. 交接说明与任务目标\n包',
      modeId: 'mode-a',
      modelId: 'model-a',
    });

    expect(result.requestId).toBe('hof-1');
    const created = vi.mocked(Session.create).mock.calls[0][0] as Record<string, unknown>;
    expect(created).toMatchObject({
      cwd: '/repo/worktrees/proj/wt1',
      worktreePath: '/repo/worktrees/proj/wt1',
      handedOffFromSessionId: 'sess-source',
      controllerWorkspaceId: 'ws-1',
      title: '接力自 源会话',
    });
    expect(created.worktreeBranch).toBeUndefined();
    expect(created).not.toHaveProperty('workflowInstanceId');
    expect(created).not.toHaveProperty('workgroupInstanceId');
    expect(created).not.toHaveProperty('systemPrompt');

    const startCall = mockRedis.publish.mock.calls.find(
      (call: unknown[]) => String(call[1]).includes('"type":"acp:start"'),
    );
    expect(startCall).toBeDefined();
    const payload = JSON.parse(String(startCall![1])) as Record<string, unknown>;
    expect(payload).toMatchObject({
      requestId: 'hof-1',
      sessionId: 'sess-1',
      serverType: 'claude_code',
      cwd: '/repo/worktrees/proj/wt1',
      modeId: 'mode-a',
      modelId: 'model-a',
      context: { handoffPack: '## 1. 交接说明与任务目标\n包' },
    });
    expect(payload).not.toHaveProperty('systemPrompt');
  });

  it('非 Worktree 源：仅 cwd 覆盖、worktreePath 缺省（严禁把 cwd 填进 existingWorktreePath）', async () => {
    vi.mocked(Session.create).mockImplementation(async (doc: unknown) => mockSessionDoc(doc as Record<string, unknown>) as never);

    await sessionService.createHandoff('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      cwd: '/repo/sub',
      title: '接力自 源会话',
      handedOffFromSessionId: 'sess-source',
      acpStartRequestId: 'hof-2',
      handoffPack: '包',
    });

    const created = vi.mocked(Session.create).mock.calls[0][0] as Record<string, unknown>;
    expect(created.cwd).toBe('/repo/sub');
    expect(created.worktreePath).toBeUndefined();
    expect(created.worktreeBranch).toBeUndefined();
  });

  it('MCP 按源快照为新 sessionId 重新签发（不复用源 token）', async () => {
    vi.mocked(Session.create).mockImplementation(async (doc: unknown) => mockSessionDoc(doc as Record<string, unknown>) as never);

    await sessionService.createHandoff('user-1', {
      controllerId: 'ctrl-1',
      acpServerType: 'opencode',
      workspaceId: 'ws-1',
      title: '接力自 源会话',
      handedOffFromSessionId: 'sess-source',
      acpStartRequestId: 'hof-3',
      handoffPack: '包',
      mcpServerIds: ['mcp-1'],
      customMcpServers: [{ id: '64b000000000000000000001', name: 'custom-mcp' }],
    });

    const [sessionId, userId, serverIds, scope, custom] = vi.mocked(mcpEndpointService.createEndpoint).mock
      .calls[0] as unknown as [string, string, string[], unknown, Array<{ id: string; name: string }>];
    expect(sessionId).toBe('sess-1');
    expect(userId).toBe('user-1');
    // create 共用链路：源快照 + 平台内置工具集（preview/valut/custom/kb/gateway/workgroup）
    expect(serverIds).toEqual(expect.arrayContaining(['mcp-1']));
    expect(scope).toBeUndefined();
    expect(custom).toEqual([{ id: '64b000000000000000000001', name: 'custom-mcp' }]);
    const startCall = mockRedis.publish.mock.calls.find(
      (call: unknown[]) => String(call[1]).includes('"type":"acp:start"'),
    );
    const payload = JSON.parse(String(startCall![1])) as Record<string, unknown>;
    expect(payload.mcpEndpoint).toEqual({ token: 'tok-new', serverNames: ['mcp'] });
  });

  it('acp:start publish 失败 → 吊销 MCP endpoint + 删除刚建会话（无脏文档）', async () => {
    vi.mocked(Session.create).mockImplementation(async (doc: unknown) => mockSessionDoc(doc as Record<string, unknown>) as never);
    mockRedis.publish.mockRejectedValueOnce(new Error('redis down'));

    await expect(
      sessionService.createHandoff('user-1', {
        controllerId: 'ctrl-1',
        acpServerType: 'claude_code',
        workspaceId: 'ws-1',
        title: '接力自 源会话',
        handedOffFromSessionId: 'sess-source',
        acpStartRequestId: 'hof-fail',
        handoffPack: '包',
      }),
    ).rejects.toThrow('redis down');

    expect(mcpEndpointService.revokeEndpoint).toHaveBeenCalledWith('sess-1');
    expect(Session.deleteOne).toHaveBeenCalledWith({ _id: expect.anything() });
  });
});

// ---------------------------------------------------------------------------
// awaitSessionIdle（T-WGSIDLE1~6，#762）：停止后等待会话真正空闲
// ---------------------------------------------------------------------------

describe('SessionService.awaitSessionIdle（T-WGSIDLE1~6）', () => {
  function mockStatus(getStatus: () => string | null) {
    vi.mocked(Session.findById).mockImplementation(
      () =>
        ({
          select: vi.fn(() => ({ lean: vi.fn(async () => {
            const status = getStatus();
            return status === null ? null : { status };
          }) })),
        }) as never,
    );
  }

  it('T-WGSIDLE1: 初读即 idling 立即返回，且 finally 注销监听', async () => {
    mockStatus(() => 'idling');
    const unsubscribe = vi.fn();
    const spy = vi.spyOn(sessionService, 'onSessionStatus').mockReturnValue(unsubscribe);

    await expect(sessionService.awaitSessionIdle('sess-1')).resolves.toBe('idling');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('T-WGSIDLE2: 事件收敛（DB 二次核读为 idling 才返回）', async () => {
    let status: string | null = 'running';
    mockStatus(() => status);
    setTimeout(() => {
      status = 'idling';
      void sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'idling' });
    }, 10);

    await expect(sessionService.awaitSessionIdle('sess-1', 2_000)).resolves.toBe('idling');
  });

  it('T-WGSIDLE3: 无事件时 500ms 轮询兜底收敛', async () => {
    let reads = 0;
    vi.mocked(Session.findById).mockImplementation(
      () =>
        ({
          select: vi.fn(() => ({ lean: vi.fn(async () => {
            reads += 1;
            return { status: reads >= 2 ? 'idling' : 'running' };
          }) })),
        }) as never,
    );

    await expect(sessionService.awaitSessionIdle('sess-1', 3_000)).resolves.toBe('idling');
  });

  it('T-WGSIDLE4: ended / disconnected / 会话行缺失提前返回（不空等）', async () => {
    mockStatus(() => 'ended');
    await expect(sessionService.awaitSessionIdle('sess-1', 5_000)).resolves.toBe('ended');
    mockStatus(() => 'disconnected');
    await expect(sessionService.awaitSessionIdle('sess-1', 5_000)).resolves.toBe('disconnected');
    mockStatus(() => null);
    await expect(sessionService.awaitSessionIdle('sess-1', 5_000)).resolves.toBe('ended');
  });

  it('T-WGSIDLE5: 超时返回 timeout（不抛错，映射交调用方）', async () => {
    mockStatus(() => 'running');
    const started = Date.now();
    await expect(sessionService.awaitSessionIdle('sess-1', 40)).resolves.toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('T-WGSIDLE6: 无关会话/其他状态事件不提前结束等待；结束后无残留监听', async () => {
    mockStatus(() => 'running');
    const noisy = setInterval(() => {
      void sessionService.notifySessionStatus({ sessionId: 'other', status: 'idling' });
    }, 10);

    try {
      await expect(sessionService.awaitSessionIdle('sess-1', 60)).resolves.toBe('timeout');
    } finally {
      clearInterval(noisy);
    }

    // 结束后已注销：后续 idling 事件不会让已结束的等待继续（再次等待仍按 DB 超时）
    await expect(sessionService.awaitSessionIdle('sess-1', 20)).resolves.toBe('timeout');
  });
});

describe('SessionService.cancelGeneration 评审联动（T-RLH29）', () => {
  function writableSession() {
    return mockSessionDoc({
      status: 'running',
      controllerWorkspaceId: oid('ws-1'),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(writableSession()));
    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({ _id: oid('ctrl-1'), type: 'local', platform: null }),
    );
    vi.mocked(WorkingDirectory.exists).mockResolvedValue({ _id: oid('ws-1') } as never);
  });

  it('先下发 acp:cancel，再收敛本会话 generation_cancelled', async () => {
    const order: string[] = [];
    mockRedis.publish.mockImplementation(async () => {
      order.push('publish');
      return 1;
    });
    vi.mocked(sessionReviewService.cancelBySession).mockImplementation(async () => {
      order.push('cancelBySession');
      return 2;
    });

    await expect(sessionService.cancelGeneration('sess-1', 'user-1')).resolves.toBe(true);

    expect(order).toEqual(['publish', 'cancelBySession']);
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('"type":"acp:cancel"'),
    );
    expect(sessionReviewService.cancelBySession).toHaveBeenCalledWith(
      'sess-1',
      'generation_cancelled',
    );
  });

  it('评审收敛失败仍返回 true（best-effort，命令已下发）', async () => {
    mockRedis.publish.mockResolvedValue(1 as never);
    vi.mocked(sessionReviewService.cancelBySession).mockRejectedValueOnce(
      new Error('mongo blip'),
    );

    await expect(sessionService.cancelGeneration('sess-1', 'user-1')).resolves.toBe(true);
    expect(mockRedis.publish).toHaveBeenCalled();
  });

  it('归属失败 / 只读守卫失败不触发评审收敛与命令', async () => {
    vi.mocked(Session.findOne).mockReturnValue(leanQuery(null));
    await expect(sessionService.cancelGeneration('sess-1', 'user-1')).resolves.toBe(false);
    expect(sessionReviewService.cancelBySession).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();

    vi.mocked(Session.findOne).mockReturnValue(leanQuery(writableSession()));
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery(null));
    await expect(sessionService.cancelGeneration('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
    expect(sessionReviewService.cancelBySession).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });
});

describe('SessionService 全局只读工作区入口保护（#482）', () => {
  const readOnlyContext = {
    id: 'ws-global',
    tenantId: 'tenant-1',
    type: 'global' as const,
    role: 'developer' as const,
    readOnly: true,
    globalWorkspaceId: 'ws-global',
  };

  it('create 在任何控制器/工作目录查询与 Worktree 命令前拒绝', async () => {
    vi.clearAllMocks();
    const inputs = [
      {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workingDirectoryId: 'ws-1',
        enableWorktree: true,
        worktreeBranchSuffix: 'branch-x',
      },
      {
        controllerId: 'ctrl-1',
        acpServerType: 'opencode',
        workingDirectoryId: 'ws-1',
        existingWorktreePath: '/home/fake/wt/a',
      },
    ];
    for (const input of inputs) {
      await expect(
        runWithWorkspace(readOnlyContext, () => sessionService.create('user-1', input)),
      ).rejects.toThrow('global workspace is read-only');
    }
    expect(Controller.findOne).not.toHaveBeenCalled();
    expect(WorkingDirectory.findOne).not.toHaveBeenCalled();
    expect(Session.create).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('fork / createHandoff 复用入口同样拒绝且零副作用', async () => {
    vi.clearAllMocks();
    await expect(
      runWithWorkspace(readOnlyContext, () => sessionService.fork('sess-1', 'user-1')),
    ).rejects.toThrow('global workspace is read-only');
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        sessionService.createHandoff('user-1', {
          controllerId: 'ctrl-1',
          acpServerType: 'opencode',
          workspaceId: 'ws-1',
          title: 'handoff',
          handedOffFromSessionId: 'sess-src',
          acpStartRequestId: 'req-1',
          handoffPack: 'pack',
        }),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(Session.findOne).not.toHaveBeenCalled();
    expect(Session.create).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });
});


describe('SessionService 执行围栏与命令准入', () => {
  function stubSession(doc: Record<string, unknown> | null) {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(doc) } as never);
  }
  function stubSessionById(doc: Record<string, unknown> | null) {
    vi.mocked(Session.findById).mockReturnValue({
      select: () => ({ lean: async () => doc }),
      lean: async () => doc,
    } as never);
  }
  function stubWorkflowInstance(nodes: Array<Record<string, unknown>>, deletedAt: unknown = null) {
    vi.mocked(WorkflowInstance.findById).mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'inst-1', nodes, deletedAt }) }),
      lean: async () => ({ _id: 'inst-1', nodes, deletedAt }),
    } as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllSessionIdleWaiters();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    sessionService.clearControlledStop('sess-1');
    sessionService.clearControlledStop('sess-2');
    vi.mocked(Session.findById).mockReset();
    vi.mocked(WorkflowInstance.findById).mockReset();
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);
    vi.mocked(AcpMessage.create).mockResolvedValue(mockMessageDoc() as never);
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(1 as never);
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue({} as never);
    vi.mocked(Controller.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'local' }),
    } as never);
    vi.mocked(WorkingDirectory.find).mockReturnValue({
      lean: vi.fn().mockResolvedValue([{ path: '/home/user/project' }]),
    } as never);
  });

  it('T-SF1: 受控退场 close 清理 resuming 门槛、标记 controlled stop 并立即取消 idle waiter', async () => {
    stubSession(mockSessionDoc({ status: 'running' }));
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);
    const waiter = armSessionIdleWaiter({ sessionId: 'sess-1', executionEpoch: 2, timeoutMs: 60_000 });
    const result = await sessionService.close('sess-1', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_restart',
    });
    expect(result).toBe(true);
    expect(sessionService.isControlledStop('sess-1')).toBe(true);
    await expect(waiter.promise).resolves.toBe('cancelled');
  });

  it('T-SF2: workflow_interruption_retry 的 close 不标记 controlled stop、不取消其等待器', async () => {
    stubSession(mockSessionDoc({ status: 'running' }));
    const waiter = armSessionIdleWaiter({ sessionId: 'sess-1', executionEpoch: 2, timeoutMs: 60_000 });
    let settled = false;
    void waiter.promise.then(() => { settled = true; });
    const result = await sessionService.close('sess-1', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_interruption_retry',
    });
    expect(result).toBe(true);
    expect(sessionService.isControlledStop('sess-1')).toBe(false);
    await Promise.resolve();
    expect(settled).toBe(false);
    clearAllSessionIdleWaiters();
    await expect(waiter.promise).resolves.toBe('cancelled');
  });

  it('T-SF3: active-retry fenced resume 拒绝时零 publish 且不清除 controlled stop', async () => {
    stubSession(mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1' }));
    stubWorkflowInstance([{ nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-1', executionEpoch: 2, retryPhase: 'RECONNECTING' }]);
    sessionService.markControlledStop('sess-1');
    const result = await sessionService.resume('sess-1', 'user-1', undefined, undefined, {
      fence: {
        mode: 'active-retry',
        instanceId: 'inst-1',
        nodeId: 'n1',
        sessionId: 'sess-1',
        executionEpoch: 1,
        requireRetryPhase: 'RECONNECTING',
      },
    });
    expect(result).toMatchObject({ success: false, status: 'ended', error: 'session is ended', fenced: true });
    expect(sessionService.isControlledStop('sess-1')).toBe(true);
    expect(mockRedis.publish).not.toHaveBeenCalledWith('session:command', expect.stringContaining('acp:resume'));
    // 准入通过路径正常清除并下发（先解除受控停止，模拟正常活动会话）
    sessionService.clearControlledStop('sess-1');
    stubWorkflowInstance([{ nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-1', executionEpoch: 1, retryPhase: 'RECONNECTING' }]);
    // 保留同一 FENCE epoch1 与 DB epoch1 匹配
    const ok = await sessionService.resume('sess-1', 'user-1', undefined, undefined, {
      fence: {
        mode: 'active-retry',
        instanceId: 'inst-1',
        nodeId: 'n1',
        sessionId: 'sess-1',
        executionEpoch: 1,
        requireRetryPhase: 'RECONNECTING',
      },
    });
    expect(ok).toEqual({ success: true, status: 'connecting' });
    expect(sessionService.isControlledStop('sess-1')).toBe(false);
    expect(mockRedis.publish).toHaveBeenCalledWith('session:command', expect.stringContaining('"type":"acp:resume"'));
  });

  it('T-SF4: active-retry fenced addMessage 拒绝抛 SessionCommandFencedError，零 AcpMessage 零 publish', async () => {
    stubSessionById(mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }));
    stubWorkflowInstance([{ nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-1', executionEpoch: 5, retryPhase: 'RECONNECTING' }]);
    await expect(
      sessionService.addMessage(
        'sess-1',
        { direction: 'input', type: 'text', content: 'hi' },
        undefined,
        {
          fence: {
            mode: 'active-retry',
            instanceId: 'inst-1',
            nodeId: 'n1',
            sessionId: 'sess-1',
            executionEpoch: 2,
            requireRetryPhase: 'RECONNECTING',
          },
        },
      ),
    ).rejects.toBeInstanceOf(SessionCommandFencedError);
    expect(AcpMessage.create).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('T-SF5: workflow-bound 普通 resume 拒绝已退场旧会话，放行当前绑定 FAILED/RETRY_FAILED/DONE/REJECT 会话', async () => {
    stubSession(mockSessionDoc({
      status: 'ended',
      workflowInstanceId: oid('inst-1'),
      workflowNodeId: 'n1',
    }));
    stubWorkflowInstance([{ nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-new', executionEpoch: 1 }]);
    const denied = await sessionService.resume('sess-1', 'user-1');
    expect(denied).toEqual({ success: false, status: 'ended', error: 'session is ended' });
    expect(mockRedis.publish).not.toHaveBeenCalled();

    for (const status of ['FAILED', 'RETRY_FAILED', 'DONE', 'REJECT']) {
      vi.clearAllMocks();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      stubSession(mockSessionDoc({
        status: 'ended',
        workflowInstanceId: oid('inst-1'),
        workflowNodeId: 'n1',
      }));
      stubWorkflowInstance([{ nodeId: 'n1', status, sessionId: 'sess-1', executionEpoch: 3 }]);
      const ok = await sessionService.resume('sess-1', 'user-1');
      expect(ok).toEqual({ success: true, status: 'connecting' });
    }
  });

  it('T-SF6: workflow-bound addMessage 拒绝旧会话（普通 Error session is ended），trustedWorkflowHook 仅跳过 workflow-bound', async () => {
    stubSessionById(mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }));
    stubWorkflowInstance([{ nodeId: 'n1', status: 'DONE', sessionId: 'sess-1', executionEpoch: 3 }]);
    await expect(
      sessionService.addMessage('sess-1', { direction: 'input', type: 'text', content: 'ok on bound done' }),
    ).resolves.toBeTruthy();
    expect(AcpMessage.create).toHaveBeenCalled();

    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    stubSessionById(mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }));
    stubWorkflowInstance([{ nodeId: 'n1', status: 'DONE', sessionId: 'sess-old', executionEpoch: 3 }]);
    await expect(
      sessionService.addMessage('sess-1', { direction: 'input', type: 'text', content: 'stale' }),
    ).rejects.toThrow('session is ended');
    expect(AcpMessage.create).not.toHaveBeenCalled();

    // 新会话尚未落库绑定：trustedWorkflowHook 允许首条 prompt
    vi.mocked(AcpMessage.create).mockResolvedValue(mockMessageDoc() as never);
    await expect(
      sessionService.addMessage(
        'sess-1',
        { direction: 'input', type: 'text', content: 'first prompt' },
        undefined,
        { trustedWorkflowHook: true },
      ),
    ).resolves.toBeTruthy();
  });

  it('T-SF7: close 永不被 workflow-bound 拒绝，允许旧会话幂等收尾', async () => {
    stubSession(mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1' }));
    stubWorkflowInstance([{ nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-new', executionEpoch: 4 }]);
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);
    await expect(sessionService.close('sess-1', 'user-1', { suppressFallback: true })).resolves.toBe(true);
  });
});


describe('SessionService controlledStop 围栏', () => {
  it('T-SF9: active-retry fenced resume/addMessage 在 clearControlledStop/写库/publish 前校验 isControlledStop', async () => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'local' }) } as never);
    vi.mocked(WorkingDirectory.find).mockReturnValue({ lean: vi.fn().mockResolvedValue([{ path: '/home/user/project' }]) } as never);
    const node = { nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-1', executionEpoch: 2, retryPhase: 'RECONNECTING' };
    vi.mocked(WorkflowInstance.findById).mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'inst-1', nodes: [node], deletedAt: null }) }),
      lean: async () => ({ _id: 'inst-1', nodes: [node], deletedAt: null }),
    } as never);
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue(mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1' })),
    } as never);
    vi.mocked(Session.findById).mockReturnValue({
      select: () => ({ lean: async () => mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }) }),
      lean: async () => mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }),
    } as never);
    sessionService.markControlledStop('sess-1');
    const fence = {
      mode: 'active-retry' as const,
      instanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 2,
      requireRetryPhase: 'RECONNECTING' as const,
    };
    const resumed = await sessionService.resume('sess-1', 'user-1', undefined, undefined, { fence });
    expect(resumed).toMatchObject({ success: false, error: 'session is ended', fenced: true });
    expect(sessionService.isControlledStop('sess-1')).toBe(true);
    expect(mockRedis.publish).not.toHaveBeenCalledWith('session:command', expect.stringContaining('acp:resume'));
    await expect(
      sessionService.addMessage('sess-1', { direction: 'input', type: 'text', content: 'x' }, undefined, { fence }),
    ).rejects.toBeInstanceOf(SessionCommandFencedError);
    expect(AcpMessage.create).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
    // 普通显式 resume 仍按既有语义清除受控停止
    const normal = await sessionService.resume('sess-1', 'user-1');
    expect(normal).toEqual({ success: true, status: 'connecting' });
    expect(sessionService.isControlledStop('sess-1')).toBe(false);
  });
});

describe('SessionService 围栏击穿告警日志', () => {
  it('T-SF8: 准入通过后到下发前代次变化 → 拒绝下发并记录 error stale-session-command-rejected-fence-broken', async () => {
    vi.clearAllMocks();
    testLog.reset();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const allowedNode = { nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-1', executionEpoch: 2, retryPhase: 'RECONNECTING' };
    const staleNode = { ...allowedNode, executionEpoch: 3 };
    vi.mocked(WorkflowInstance.findById)
      .mockImplementationOnce((() => ({ lean: async () => ({ _id: 'inst-1', nodes: [allowedNode], deletedAt: null }) })) as never)
      .mockImplementationOnce((() => ({ lean: async () => ({ _id: 'inst-1', nodes: [staleNode], deletedAt: null }) })) as never);
    vi.mocked(Session.findById).mockReturnValue({
      select: () => ({ lean: async () => mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }) }),
      lean: async () => mockSessionDoc({ workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1', status: 'idling' }),
    } as never);
    vi.mocked(AcpMessage.create).mockResolvedValue(mockMessageDoc() as never);
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(1 as never);

    await expect(
      sessionService.addMessage(
        'sess-1',
        { direction: 'input', type: 'text', content: 'stale' },
        undefined,
        {
          fence: {
            mode: 'active-retry',
            instanceId: 'inst-1',
            nodeId: 'n1',
            sessionId: 'sess-1',
            executionEpoch: 2,
            requireRetryPhase: 'RECONNECTING',
          },
        },
      ),
    ).rejects.toThrow('session is ended');
    const breach = testLog.records.find((r) => r.event === 'stale-session-command-rejected-fence-broken');
    expect(breach).toBeTruthy();
    expect(breach).toMatchObject({
      event: 'stale-session-command-rejected-fence-broken',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 2,
      stage: 'addMessage',
      reason: 'epoch_mismatch',
      fenceMode: 'active-retry',
    });
    expect(breach?.err).toMatchObject({
      type: 'Error',
      message: 'session command rejected by execution fence after admission',
      reason: 'epoch_mismatch',
      fenceMode: 'active-retry',
      action: 'addMessage',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 2,
    });
    expect(JSON.stringify(breach)).not.toContain('SECRET_MSG_CONTENT');
    expect(Object.keys(breach ?? {})).not.toEqual(
      expect.arrayContaining(['content', 'prompt', 'token', 'authorization']),
    );
    expect(Object.keys(breach ?? {}).sort()).toEqual(
      expect.arrayContaining([
        'event',
        'action',
        'stage',
        'workflowInstanceId',
        'nodeId',
        'sessionId',
        'executionEpoch',
        'fenceMode',
        'reason',
        'err',
      ]),
    );
    expect(mockRedis.publish).not.toHaveBeenCalledWith('session:message', expect.anything());
  });
});


describe('SessionService 同会话命令串行与退场', () => {
  function stubSession(doc: Record<string, unknown> | null) {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(doc) } as never);
  }
  function stubSessionById(doc: Record<string, unknown> | null) {
    vi.mocked(Session.findById).mockReturnValue({
      select: () => ({ lean: async () => doc }),
      lean: async () => doc,
    } as never);
  }
  function stubWorkflowInstance(nodes: Array<Record<string, unknown>>) {
    vi.mocked(WorkflowInstance.findById).mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'inst-1', nodes, deletedAt: null }) }),
      lean: async () => ({ _id: 'inst-1', nodes, deletedAt: null }),
    } as never);
  }
  function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllSessionIdleWaiters();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    sessionService.clearControlledStop('sess-1');
    void sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'connecting' });
    vi.mocked(Controller.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', type: 'local' }),
    } as never);
    vi.mocked(WorkingDirectory.find).mockReturnValue({
      lean: vi.fn().mockResolvedValue([{ path: '/home/user/project' }]),
    } as never);
    vi.mocked(Session.findOneAndUpdate).mockResolvedValue(mockSessionDoc({ status: 'ended' }) as never);
    vi.mocked(AcpMessage.create).mockResolvedValue(mockMessageDoc() as never);
    vi.mocked(AcpMessage.countDocuments).mockResolvedValue(1 as never);
    vi.mocked(mcpEndpointService.reissueEndpoint).mockResolvedValue(null);
  });

  it('T-CMP-SES1: isResumeInFlight 无记录 false；resume 在途 true；任意 session:status 后 false', async () => {
    expect(sessionService.isResumeInFlight('sess-none')).toBe(false);

    stubSession(mockSessionDoc({ status: 'ended', externalSessionId: 'ext-1' }));
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toMatchObject({
      success: true,
      status: 'connecting',
    });
    expect(sessionService.isResumeInFlight('sess-1')).toBe(true);

    await sessionService.notifySessionStatus({ sessionId: 'sess-1', status: 'connecting' });
    expect(sessionService.isResumeInFlight('sess-1')).toBe(false);
  });

  it('T-CMP-SES2: isResumeInFlight TTL 过期后惰性清理并返回 false', async () => {
    stubSession(mockSessionDoc({ status: 'ended', externalSessionId: 'ext-1' }));
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toMatchObject({
      success: true,
      status: 'connecting',
    });
    expect(sessionService.isResumeInFlight('sess-1')).toBe(true);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    try {
      expect(sessionService.isResumeInFlight('sess-1')).toBe(false);
      expect(sessionService.isResumeInFlight('sess-1')).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('T-SERIAL1: resume 在途时同会话 close 等待其完成，命令到达顺序 resume 先于 stop', async () => {
    stubSession(mockSessionDoc({ status: 'ended', externalSessionId: 'ext-1' }));
    const reissue = deferred<any>();
    vi.mocked(mcpEndpointService.reissueEndpoint).mockReturnValueOnce(reissue.promise as never);
    const pResume = sessionService.resume('sess-1', 'user-1');
    await vi.waitFor(() => {
      expect(mcpEndpointService.reissueEndpoint).toHaveBeenCalledTimes(1);
    });
    const pClose = sessionService.close('sess-1', 'user-1', { suppressFallback: true });
    await new Promise((r) => setTimeout(r, 20));
    // close 仍在同会话互斥外等待，尚未读/写会话
    expect(Session.findOneAndUpdate).not.toHaveBeenCalled();
    reissue.resolve(null);
    await expect(pResume).resolves.toMatchObject({ success: true, status: 'connecting' });
    await expect(pClose).resolves.toBe(true);
    const resumePublishIndex = mockRedis.publish.mock.calls.findIndex((c: any[]) => String(c[1]).includes('"type":"acp:resume"'));
    const stopPublishIndex = mockRedis.publish.mock.calls.findIndex((c: any[]) => String(c[1]).includes('"type":"acp:stop"'));
    expect(resumePublishIndex).toBeGreaterThanOrEqual(0);
    expect(stopPublishIndex).toBeGreaterThan(resumePublishIndex);
  });

  it('T-SERIAL2: close 成功路径清理 resumingSessions 在途门槛，后续显式 resume 不被误判 in-flight', async () => {
    stubSession(mockSessionDoc({ status: 'ended', externalSessionId: 'ext-1' }));
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toMatchObject({
      success: true,
      status: 'connecting',
    });
    const resumePublishesAfterFirst = mockRedis.publish.mock.calls.filter((c: any[]) =>
      String(c[1]).includes('"type":"acp:resume"'),
    ).length;
    expect(resumePublishesAfterFirst).toBe(1);
    // 未 close 前再次 resume 命中 45s 在途门槛，不再下发 acp:resume
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toEqual({
      success: true,
      status: 'connecting',
    });
    expect(
      mockRedis.publish.mock.calls.filter((c: any[]) => String(c[1]).includes('"type":"acp:resume"')).length,
    ).toBe(1);
    await expect(sessionService.close('sess-1', 'user-1', { suppressFallback: true })).resolves.toBe(true);
    // close 清理门槛后显式 resume 再次真正下发
    await expect(sessionService.resume('sess-1', 'user-1')).resolves.toMatchObject({
      success: true,
      status: 'connecting',
    });
    expect(
      mockRedis.publish.mock.calls.filter((c: any[]) => String(c[1]).includes('"type":"acp:resume"')).length,
    ).toBe(2);
  });

  it('T-SERIAL3: addMessage 写入在途时同会话 close 等待其完成后再发 stop', async () => {
    stubSessionById(mockSessionDoc({ status: 'idling', workflowInstanceId: null, workflowNodeId: null }));
    const createGate = deferred<any>();
    vi.mocked(AcpMessage.create).mockReturnValueOnce(createGate.promise as never);
    const pMsg = sessionService.addMessage('sess-1', {
      direction: 'input',
      type: 'text',
      content: 'hello',
    });
    await vi.waitFor(() => {
      expect(AcpMessage.create).toHaveBeenCalledTimes(1);
    });
    const pClose = sessionService.close('sess-1', 'user-1', { suppressFallback: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(Session.findOneAndUpdate).not.toHaveBeenCalled();
    createGate.resolve(mockMessageDoc());
    await expect(pMsg).resolves.toBeTruthy();
    await expect(pClose).resolves.toBe(true);
    const msgOrder = vi.mocked(AcpMessage.create).mock.invocationCallOrder[0];
    const stopOrder = vi.mocked(Session.findOneAndUpdate).mock.invocationCallOrder[0];
    expect(msgOrder).toBeLessThan(stopOrder);
  });

  it('T-SERIAL4: closeByResourceScope 与同会话 resume 串行，受控关闭先完成并取消旧等待器，fenced active-retry 不复活', async () => {
    const scopeId = oid('scope-1');
    const sessionDoc = mockSessionDoc({ status: 'running', resourceScopeId: scopeId, workflowInstanceId: oid('inst-1') });
    const closeGate = deferred<any>();
    const waiter = armSessionIdleWaiter({ sessionId: 'sess-1', executionEpoch: 2, timeoutMs: 60_000 });
    vi.mocked(Session.findOneAndUpdate).mockReturnValueOnce(closeGate.promise as never);
    const pCloseByScope = sessionService.closeByResourceScope(sessionDoc as never, {
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      reason: 'resource_scope_release',
    });
    await new Promise((r) => setTimeout(r, 10));
    stubSession(mockSessionDoc({ status: 'ended', workflowInstanceId: oid('inst-1'), workflowNodeId: 'n1' }));
    const pResume = sessionService.resume('sess-1', 'user-1');
    await new Promise((r) => setTimeout(r, 20));
    expect(
      mockRedis.publish.mock.calls.some((c: any[]) => String(c[1]).includes('"type":"acp:resume"')),
    ).toBe(false);
    closeGate.resolve(mockSessionDoc({ status: 'ended', resourceScopeId: scopeId }) as never);
    await expect(pCloseByScope).resolves.toBe(true);
    await expect(waiter.promise).resolves.toBe('cancelled');
    await expect(pResume).resolves.toMatchObject({ success: true, status: 'connecting' });
    // 受控关闭先完成（stop 先于 resume），显式 resume 成功后才清除 controlled stop
    const stopIdx = mockRedis.publish.mock.calls.findIndex((c: any[]) => String(c[1]).includes('"type":"acp:stop"'));
    const resumeIdx = mockRedis.publish.mock.calls.findIndex((c: any[]) => String(c[1]).includes('"type":"acp:resume"'));
    expect(stopIdx).toBeGreaterThanOrEqual(0);
    expect(resumeIdx).toBeGreaterThan(stopIdx);
    expect(sessionService.isControlledStop('sess-1')).toBe(false);

    // 受控关闭后 active-retry fenced resume 被拒绝不复活（保持 controlled stop）
    sessionService.markControlledStop('sess-1');
    stubWorkflowInstance([{ nodeId: 'n1', status: 'RUNNING', sessionId: 'sess-1', executionEpoch: 3, retryPhase: 'RECONNECTING' }]);
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    sessionService.markControlledStop('sess-1');
    const denied = await sessionService.resume('sess-1', 'user-1', undefined, undefined, {
      fence: {
        mode: 'active-retry',
        instanceId: 'inst-1',
        nodeId: 'n1',
        sessionId: 'sess-1',
        executionEpoch: 3,
        requireRetryPhase: 'RECONNECTING',
      },
    });
    expect(denied).toMatchObject({ success: false, error: 'session is ended', fenced: true });
    expect(sessionService.isControlledStop('sess-1')).toBe(true);
    expect(mockRedis.publish).not.toHaveBeenCalledWith('session:command', expect.stringContaining('acp:resume'));
  });
});
