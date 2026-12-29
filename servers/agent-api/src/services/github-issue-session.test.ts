import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../models/controller.js', () => ({ Controller: { findOne: vi.fn() } }));
vi.mock('../models/cloud-host.js', () => ({ CloudHost: { findOne: vi.fn() } }));
vi.mock('../models/cloud-container.js', () => ({ CloudContainer: { findOne: vi.fn() } }));
vi.mock('../models/session.js', () => ({ Session: { findById: vi.fn() } }));
vi.mock('./session.js', () => ({
  sessionService: { create: vi.fn(), onSessionStatus: vi.fn(), getSessionStatusRaw: vi.fn() },
}));
vi.mock('./session-queue.js', () => ({ sessionQueueService: { enqueue: vi.fn() } }));
vi.mock('./session-queue-dispatcher.js', () => ({
  sessionQueueDispatcher: { tryDispatch: vi.fn() },
}));
vi.mock('./working-directory.js', () => ({
  workingDirectoryService: { findById: vi.fn() },
}));
vi.mock('./github-tracker-service.js', () => ({
  githubTrackerService: { repoIssueDetail: vi.fn() },
  validateRepoFullName: (raw: unknown) => {
    const value = String(raw ?? '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
      throw Object.assign(new Error('invalid repository name'), { code: 'GITHUB_VALIDATION_ERROR' });
    }
    return value;
  },
  validatePositiveNumber: (raw: unknown, label: string) => {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
      throw Object.assign(new Error(`invalid ${label}`), { code: 'GITHUB_VALIDATION_ERROR' });
    }
    return raw;
  },
}));
vi.mock('./session-workspace.js', () => ({
  resolveSessionWorkspaceByDoc: vi.fn().mockResolvedValue(undefined),
}));

import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudContainer } from '../models/cloud-container.js';
import { Session } from '../models/session.js';
import { sessionService } from './session.js';
import { sessionQueueService } from './session-queue.js';
import { sessionQueueDispatcher } from './session-queue-dispatcher.js';
import { workingDirectoryService } from './working-directory.js';
import { githubTrackerService } from './github-tracker-service.js';
import { resolveSessionWorkspaceByDoc } from './session-workspace.js';
import { GitHubIssueSessionService, ISSUE_READY_TIMEOUT_MS } from './github-issue-session.js';
import { runWithWorkspace } from './workspace-context.js';
import type { RepoIssueDetailResult } from './github-tracker-types.js';

function lean(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) };
}

const detail: RepoIssueDetailResult = {
  repoFullName: 'owner/repo',
  source: 'GITHUB_APP',
  fetchedAt: '2026-12-21T00:00:00.000Z',
  issue: {
    id: 'I_123',
    repoFullName: 'owner/repo',
    number: 123,
    title: 'Fix issue',
    state: 'OPEN',
    authorLogin: 'octo',
    authorAvatarUrl: null,
    labels: [{ name: 'bug', color: 'd73a4a', description: null }],
    commentCount: 1,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    url: 'https://github.com/owner/repo/issues/123',
  },
  body: 'Issue body content',
  comments: [
    {
      id: 'C_1',
      authorLogin: 'octo',
      authorAvatarUrl: null,
      body: 'comment one',
      createdAt: '2026-12-20T01:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      url: null,
    },
  ],
  commentsTruncated: false,
};

const baseInput = {
  repoFullName: 'owner/repo',
  issueNumber: 123,
  controllerId: 'ctrl-1',
  workingDirectoryId: 'wd-1',
  acpServerType: 'opencode',
};

function setupSuccessMocks() {
  vi.mocked(Controller.findOne).mockReturnValue(
    lean({ _id: 'ctrl-1', status: 'online', type: 'local', name: 'local' }) as never,
  );
  vi.mocked(workingDirectoryService.findById).mockResolvedValue({
    id: 'wd-1',
    controllerId: 'ctrl-1',
    name: 'project',
    path: '/home/fake/project',
  } as never);
  vi.mocked(githubTrackerService.repoIssueDetail).mockResolvedValue(detail);
  vi.mocked(sessionService.create).mockResolvedValue({
    id: 'sess-1',
    controllerId: 'ctrl-1',
    status: 'creating',
  });
  vi.mocked(sessionQueueService.enqueue).mockResolvedValue({
    id: 'qp-1',
    sessionId: 'sess-1',
    content: 'prompt',
    mode: 'QUEUE',
    status: 'PENDING',
  });
  vi.mocked(sessionQueueDispatcher.tryDispatch).mockResolvedValue({
    id: 'qp-1',
    status: 'DISPATCHING',
  });
  vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('creating');
  vi.mocked(sessionService.onSessionStatus).mockReturnValue(() => {});
  vi.mocked(Session.findById).mockReturnValue(lean({ _id: 'sess-1', status: 'idling' }) as never);
  vi.mocked(resolveSessionWorkspaceByDoc).mockResolvedValue(undefined);
}

let service: GitHubIssueSessionService;
let statusCallback: ((event: { sessionId: string; status: string }) => void | Promise<void>) | null;

beforeEach(() => {
  vi.clearAllMocks();
  setupSuccessMocks();
  statusCallback = null;
  vi.mocked(sessionService.onSessionStatus).mockImplementation((cb) => {
    statusCallback = cb as never;
    return () => {
      statusCallback = null;
    };
  });
  service = new GitHubIssueSessionService();
});

afterEach(() => {
  service.resetReadyTriggers();
  vi.useRealTimers();
});

describe('GitHubIssueSessionService.createSessionFromIssue 预检查', () => {
  it('全局只读工作区拒绝且零副作用', async () => {
    const readonly = {
      id: 'global',
      tenantId: 'tenant',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'global',
    };
    await expect(
      runWithWorkspace(readonly, () => service.createSessionFromIssue('user-1', baseInput)),
    ).rejects.toThrow('global workspace is read-only');
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(sessionQueueService.enqueue).not.toHaveBeenCalled();
  });

  it('非法参数/控制器不可用/工作目录不可见/Harness 不可用均不建会话、不入队', async () => {
    await expect(
      service.createSessionFromIssue('user-1', { ...baseInput, repoFullName: 'bad' }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.createSessionFromIssue('user-1', { ...baseInput, issueNumber: 0 }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.createSessionFromIssue('user-1', { ...baseInput, acpServerType: 'unknown-harness' }),
    ).rejects.toThrow('unsupported harness type: unknown-harness');

    vi.mocked(Controller.findOne).mockReturnValue(lean(null) as never);
    await expect(service.createSessionFromIssue('user-1', baseInput)).rejects.toThrow(
      'Controller not found',
    );

    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'offline', type: 'local' }) as never,
    );
    await expect(service.createSessionFromIssue('user-1', baseInput)).rejects.toMatchObject({
      code: 'CONTROLLER_UNAVAILABLE',
    });

    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'online', type: 'local' }) as never,
    );
    vi.mocked(workingDirectoryService.findById).mockResolvedValue({
      id: 'wd-1',
      controllerId: 'ctrl-other',
      path: '/x',
    } as never);
    await expect(service.createSessionFromIssue('user-1', baseInput)).rejects.toThrow(
      'Working directory not found',
    );

    vi.mocked(workingDirectoryService.findById).mockResolvedValue({
      id: 'wd-1',
      controllerId: 'ctrl-1',
      path: '/x',
    } as never);
    vi.mocked(githubTrackerService.repoIssueDetail).mockRejectedValue(
      Object.assign(new Error('issue not found'), { code: 'GITHUB_ISSUE_NOT_FOUND' }),
    );
    await expect(service.createSessionFromIssue('user-1', baseInput)).rejects.toMatchObject({
      code: 'GITHUB_ISSUE_NOT_FOUND',
    });

    expect(sessionService.create).not.toHaveBeenCalled();
    expect(sessionQueueService.enqueue).not.toHaveBeenCalled();
  });

  it('云容器要求 RUNNING 且校验 harnessTypes 白名单', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'online', type: 'cloud' }) as never,
    );
    vi.mocked(CloudHost.findOne).mockReturnValue(
      lean({ _id: 'host-1', status: 'STOPPED', harnessKeys: ['opencode'] }) as never,
    );
    await expect(service.createSessionFromIssue('user-1', baseInput)).rejects.toMatchObject({
      code: 'CONTROLLER_UNAVAILABLE',
    });

    vi.mocked(CloudHost.findOne).mockReturnValue(
      lean({ _id: 'host-1', status: 'RUNNING', harnessKeys: ['opencode'] }) as never,
    );
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: () => ({ select: () => lean({ harnessTypes: [] }) }),
    } as never);
    await expect(
      service.createSessionFromIssue('user-1', { ...baseInput, acpServerType: 'kimi_code' }),
    ).rejects.toThrow('unsupported harness type: kimi_code');
    expect(sessionService.create).not.toHaveBeenCalled();
  });
});

describe('GitHubIssueSessionService.createSessionFromIssue 成功路径与就绪派发', () => {
  it('创建独立 Worktree issue-<编号> 会话、结构化提示词 QUEUE 入队并返回 contextAccepted=true', async () => {
    const result = await service.createSessionFromIssue('user-1', {
      ...baseInput,
      modeId: 'build',
      modelId: 'gpt',
    });
    expect(result.contextAccepted).toBe(true);
    expect(result.code).toBeNull();
    expect(result.error).toBeNull();
    expect(result.session).toMatchObject({ id: 'sess-1' });
    expect(result.queuedPrompt).toMatchObject({ id: 'qp-1', mode: 'QUEUE' });
    expect(sessionService.create).toHaveBeenCalledWith('user-1', {
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      acpServerType: 'opencode',
      modeId: 'build',
      modelId: 'gpt',
      enableWorktree: true,
      worktreeBranchSuffix: 'issue-123',
    });
    const enqueueArgs = vi.mocked(sessionQueueService.enqueue).mock.calls[0];
    expect(enqueueArgs[0]).toBe('sess-1');
    expect(enqueueArgs[1]).toBe('user-1');
    expect(enqueueArgs[2]).toMatchObject({ mode: 'QUEUE' });
    const prompt = enqueueArgs[2].content as string;
    expect(Buffer.byteLength(prompt, 'utf8')).toBeLessThanOrEqual(24576);
    expect(prompt).toContain('[GitHub Issue 任务]');
    expect(prompt).toContain('#123 Fix issue');
    expect(prompt).toContain('Issue body content');
    expect(prompt).toContain('https://github.com/owner/repo/issues/123');
    expect(githubTrackerService.repoIssueDetail).toHaveBeenCalledWith('user-1', {
      repoFullName: 'owner/repo',
      number: 123,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    });
  });

  it('就绪触发：立即检查已 idling 直接调用 tryDispatch（不嵌套 runExclusive）', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    await service.createSessionFromIssue('user-1', baseInput);
    await vi.waitFor(() => {
      expect(sessionQueueDispatcher.tryDispatch).toHaveBeenCalledWith('sess-1', 'enqueue');
    });
    expect((sessionQueueService as unknown as { runExclusive?: unknown }).runExclusive).toBeUndefined();
  });

  it('就绪触发：订阅到后续 idling 状态事件时触发；会话 ended 不派发', async () => {
    await service.createSessionFromIssue('user-1', baseInput);
    expect(statusCallback).toBeTypeOf('function');
    await statusCallback!({ sessionId: 'sess-1', status: 'idling' });
    await vi.waitFor(() => {
      expect(sessionQueueDispatcher.tryDispatch).toHaveBeenCalledWith('sess-1', 'enqueue');
    });

    vi.mocked(sessionQueueDispatcher.tryDispatch).mockClear();
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('creating');
    vi.mocked(Session.findById).mockReturnValue(lean({ _id: 'sess-1', status: 'ended' }) as never);
    await service.createSessionFromIssue('user-1', baseInput);
    await statusCallback!({ sessionId: 'sess-1', status: 'idling' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sessionQueueDispatcher.tryDispatch).not.toHaveBeenCalled();
  });

  it('入队失败保留会话并返回 contextAccepted=false / GITHUB_ISSUE_CONTEXT_QUEUE_FAILED，不注册就绪触发器', async () => {
    vi.mocked(sessionQueueService.enqueue).mockRejectedValue(new Error('queue is full'));
    const result = await service.createSessionFromIssue('user-1', baseInput);
    expect(result.session).toMatchObject({ id: 'sess-1' });
    expect(result.queuedPrompt).toBeNull();
    expect(result.contextAccepted).toBe(false);
    expect(result.code).toBe('GITHUB_ISSUE_CONTEXT_QUEUE_FAILED');
    expect(result.error).toContain('queue is full');
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();
  });

  it('就绪等待 60s 超时保留 PENDING（不派发）', async () => {
    vi.useFakeTimers();
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('creating');
    await service.createSessionFromIssue('user-1', baseInput);
    expect(ISSUE_READY_TIMEOUT_MS).toBe(60000);
    await vi.advanceTimersByTimeAsync(ISSUE_READY_TIMEOUT_MS + 10);
    expect(sessionQueueDispatcher.tryDispatch).not.toHaveBeenCalled();
  });
});
