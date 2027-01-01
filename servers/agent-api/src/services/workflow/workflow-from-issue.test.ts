import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));
vi.mock('../../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));
vi.mock('../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: { findOne: vi.fn() },
}));
vi.mock('../../models/working-directory.js', () => ({
  WorkingDirectory: { findOne: vi.fn() },
}));
vi.mock('../working-directory-compat.js', () => ({
  legacyFindOneWorkingDirectory: vi.fn(),
}));
vi.mock('./capability.js', () => ({
  getAvailableServerTypes: vi.fn(),
}));

import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const {
  workflowFromIssueService,
  buildIssuePrefillInput,
  resolveIssueWorkflowName,
  ISSUE_PREFILL_BODY_MAX_BYTES,
  ISSUE_PREFILL_BODY_TRUNCATED_MARKER,
} = await import('./workflow-from-issue.js');
childSpy.mockRestore();

import { Controller } from '../../models/controller.js';
import { CloudHost } from '../../models/cloud-host.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from '../working-directory-compat.js';
import { getAvailableServerTypes } from './capability.js';
import { githubTrackerService } from '../github-tracker-service.js';
import { workflowInstanceService } from './instance.js';
import { GitHubTrackerError, isGitHubTrackerError } from '../github-tracker-errors.js';
import { runWithWorkspace } from '../workspace-context.js';

const CONTROLLER_ID = '64b000000000000000000001';
const DIRECTORY_ID = '64b000000000000000000002';
const CONFIGURED_ID = '64b000000000000000000003';
const TEMPLATE_ID = '64b000000000000000000004';
const USER_ID = '64b000000000000000000099';

function leanQuery(result: unknown) {
  return { lean: vi.fn().mockResolvedValue(result) } as never;
}

const baseDetail = {
  repoFullName: 'owner/repo',
  source: 'GH_CLI' as const,
  fetchedAt: '2027-01-01T00:00:00.000Z',
  issue: {
    id: 'I_1',
    repoFullName: 'owner/repo',
    number: 123,
    title: 'Fix issue panel',
    state: 'OPEN' as const,
    authorLogin: 'octo-user',
    authorAvatarUrl: null,
    labels: [],
    commentCount: 0,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    url: 'https://github.com/owner/repo/issues/123',
  },
  body: 'Issue body markdown',
  comments: [],
  commentsTruncated: false,
};

const singleHumanNodes = [
  {
    nodeKey: 'input',
    type: 'HUMAN' as const,
    name: '需求输入',
    stage: '默认阶段',
    dependsOn: [],
    requiresWorktree: false,
  },
];

function input(overrides: Record<string, unknown> = {}) {
  return {
    repoFullName: 'owner/repo',
    issueNumber: 123,
    source: 'CONFIGURED' as const,
    configuredWorkflowId: CONFIGURED_ID,
    templateId: null,
    controllerId: CONTROLLER_ID,
    workingDirectoryId: DIRECTORY_ID,
    name: null,
    nodes: singleHumanNodes,
    createWorkflowWorktree: false,
    isolationMode: null,
    ...overrides,
  } as never;
}

function mockPreflightSuccess() {
  vi.mocked(Controller.findOne).mockReturnValue(
    leanQuery({ _id: CONTROLLER_ID, status: 'online', type: 'local' }),
  );
  vi.mocked(CloudHost.findOne).mockReturnValue(leanQuery(null));
  vi.mocked(WorkingDirectory.findOne).mockReturnValue(
    leanQuery({ _id: DIRECTORY_ID, controllerId: CONTROLLER_ID, isEnabled: true }),
  );
  vi.mocked(legacyFindOneWorkingDirectory).mockResolvedValue(null);
  vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(leanQuery({ _id: CONFIGURED_ID }));
}

function expectNoSideEffects() {
  expect(githubTrackerService.repoIssueDetail).not.toHaveBeenCalled();
  expect(workflowInstanceService.instantiate).not.toHaveBeenCalled();
  expect(getAvailableServerTypes).not.toHaveBeenCalled();
}

describe('WorkflowFromIssueService 编排与前置校验', () => {
  let repoIssueSpy: ReturnType<typeof vi.spyOn>;
  let instantiateSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    testLog.reset();
    repoIssueSpy = vi.spyOn(githubTrackerService, 'repoIssueDetail').mockResolvedValue(baseDetail as never);
    instantiateSpy = vi.spyOn(workflowInstanceService, 'instantiate').mockResolvedValue({
      _id: 'inst-1',
      name: 'Fix issue panel',
      nodes: [],
    } as never);
    mockPreflightSuccess();
  });

  afterEach(() => {
    repoIssueSpy.mockRestore();
    instantiateSpy.mockRestore();
  });

  it('写权限优先：只读全局工作区在任何模型/Tracker/实例化前拒绝且零副作用', async () => {
    const readOnlyCtx = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    await expect(
      runWithWorkspace(readOnlyCtx, () => workflowFromIssueService.createWorkflowFromIssue(USER_ID, input())),
    ).rejects.toThrow('global workspace is read-only');
    expect(Controller.findOne).not.toHaveBeenCalled();
    expect(WorkingDirectory.findOne).not.toHaveBeenCalled();
    expect(ConfiguredWorkflow.findOne).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it('显式 name 语义：空串/纯空白/超 64 在控制器预检前报 invalid workflow name', async () => {
    for (const badName of ['', '   ', 'x'.repeat(65)]) {
      await expect(
        workflowFromIssueService.createWorkflowFromIssue(USER_ID, input({ name: badName })),
      ).rejects.toThrow('invalid workflow name');
    }
    expect(Controller.findOne).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it('来源必填校验：CONFIGURED 缺 configuredWorkflowId / TEMPLATE 缺 templateId 在步骤 2 拒绝', async () => {
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(
        USER_ID,
        input({ source: 'CONFIGURED', configuredWorkflowId: null }),
      ),
    ).rejects.toThrow('来源为已配置工作流时必须提供 configuredWorkflowId');
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(
        USER_ID,
        input({ source: 'TEMPLATE', templateId: null, configuredWorkflowId: null }),
      ),
    ).rejects.toThrow('来源为模板时必须提供 templateId');
    expect(Controller.findOne).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it('输入归一：repoFullName / issueNumber 非法抛 GITHUB_VALIDATION_ERROR 且不读 Issue', async () => {
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input({ repoFullName: 'not-a-repo' })),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR', message: 'invalid repository name' });
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input({ issueNumber: 0 })),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR', message: 'invalid issueNumber' });
    expect(Controller.findOne).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it('控制器预检：非法 ObjectId / 不存在 / offline / 云容器非 RUNNING 或已删除统一 CONTROLLER_UNAVAILABLE', async () => {
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input({ controllerId: 'not-an-object-id' })),
    ).rejects.toMatchObject({ code: 'CONTROLLER_UNAVAILABLE', message: 'controller is offline' });

    vi.mocked(Controller.findOne).mockReturnValueOnce(leanQuery(null));
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toMatchObject({ code: 'CONTROLLER_UNAVAILABLE', message: 'controller is offline' });

    vi.mocked(Controller.findOne).mockReturnValueOnce(
      leanQuery({ _id: CONTROLLER_ID, status: 'offline', type: 'local' }),
    );
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toMatchObject({ code: 'CONTROLLER_UNAVAILABLE', message: 'controller is offline' });

    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({ _id: CONTROLLER_ID, status: 'online', type: 'cloud' }),
    );
    vi.mocked(CloudHost.findOne).mockReturnValueOnce(leanQuery({ _id: 'host-1', status: 'STOPPED' }));
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toMatchObject({ code: 'CONTROLLER_UNAVAILABLE', message: 'controller is offline' });

    vi.mocked(CloudHost.findOne).mockReturnValueOnce(leanQuery(null));
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toMatchObject({ code: 'CONTROLLER_UNAVAILABLE', message: 'controller is offline' });
    expectNoSideEffects();
  });

  it('云控制器 CloudHost RUNNING 时通过预检，且不调用能力探测/缓存', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({ _id: CONTROLLER_ID, status: 'online', type: 'cloud' }),
    );
    vi.mocked(CloudHost.findOne).mockReturnValue(leanQuery({ _id: 'host-1', status: 'RUNNING' }));
    await workflowFromIssueService.createWorkflowFromIssue(USER_ID, input());
    expect(CloudHost.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ controllerId: CONTROLLER_ID, deletedAt: null }),
    );
    expect(getAvailableServerTypes).not.toHaveBeenCalled();
    expect(instantiateSpy).toHaveBeenCalledTimes(1);
  });

  it('工作目录预检：非法 ObjectId / 不存在 / 禁用 / 归属不符统一错误且不读 Issue', async () => {
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input({ workingDirectoryId: 'bad-id' })),
    ).rejects.toThrow('工作目录不存在、无权限或不属于该控制器');

    vi.mocked(WorkingDirectory.findOne).mockReturnValueOnce(leanQuery(null));
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toThrow('工作目录不存在、无权限或不属于该控制器');

    vi.mocked(WorkingDirectory.findOne).mockReturnValueOnce(
      leanQuery({ _id: DIRECTORY_ID, controllerId: CONTROLLER_ID, isEnabled: false }),
    );
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toThrow('工作目录不存在、无权限或不属于该控制器');
    expect(WorkingDirectory.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: DIRECTORY_ID, controllerId: CONTROLLER_ID }),
    );
    expectNoSideEffects();
  });

  it('CONFIGURED 配置归属预检：非法 ObjectId / 不存在报已配置工作流不存在或无权限', async () => {
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(
        USER_ID,
        input({ configuredWorkflowId: 'bad-object-id' }),
      ),
    ).rejects.toThrow('已配置工作流不存在或无权限');

    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValueOnce(leanQuery(null));
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toThrow('已配置工作流不存在或无权限');
    expectNoSideEffects();
  });

  it('Tracker 读取失败透传 GitHubTrackerError，不调用 instantiate', async () => {
    const err = new GitHubTrackerError('GITHUB_RATE_LIMITED', 'github rate limited', {
      retryAfterSeconds: 30,
    });
    repoIssueSpy.mockRejectedValueOnce(err);
    const caught = await workflowFromIssueService
      .createWorkflowFromIssue(USER_ID, input())
      .catch((e) => e);
    expect(isGitHubTrackerError(caught)).toBe(true);
    expect(caught).toBe(err);
    expect(instantiateSpy).not.toHaveBeenCalled();
  });

  it('CONFIGURED 成功：派生名称、预填、参数透传与安全日志', async () => {
    expect(await resolveIssueWorkflowName('owner/repo', 123, 'Fix issue panel')).toBe('Fix issue panel');
    await workflowFromIssueService.createWorkflowFromIssue(USER_ID, input());

    expect(repoIssueSpy).toHaveBeenCalledWith(USER_ID, {
      repoFullName: 'owner/repo',
      number: 123,
      controllerId: CONTROLLER_ID,
      workingDirectoryId: DIRECTORY_ID,
    });
    expect(instantiateSpy).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        source: 'CONFIGURED',
        configuredWorkflowId: CONFIGURED_ID,
        templateId: null,
        controllerId: CONTROLLER_ID,
        workingDirectoryId: DIRECTORY_ID,
        name: 'Fix issue panel',
        creationOrigin: 'USER',
        callerSessionId: null,
        isolationMode: null,
        createWorkflowWorktree: false,
        nodes: singleHumanNodes,
        firstHumanPrefilledInput: buildIssuePrefillInput({
          repoFullName: 'owner/repo',
          issueNumber: 123,
          issueTitle: 'Fix issue panel',
          issueUrl: 'https://github.com/owner/repo/issues/123',
          issueAuthor: 'octo-user',
          issueBody: 'Issue body markdown',
        }),
      }),
    );
    const call = instantiateSpy.mock.calls[0][1] as Record<string, unknown>;
    expect('workspaceId' in call).toBe(false);
    expect('worktreeCommitter' in call).toBe(false);

    const created = testLog.records.find((r) => r.event === 'workflow.from_issue.created');
    expect(created).toBeDefined();
    expect(created).toMatchObject({
      level: 'info',
      component: 'workflow-from-issue',
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      workingDirectoryId: DIRECTORY_ID,
      repoFullName: 'owner/repo',
      issueNumber: 123,
      source: 'CONFIGURED',
    });
    const serialized = JSON.stringify(testLog.records);
    expect(serialized).not.toContain('Fix issue panel');
    expect(serialized).not.toContain('Issue body markdown');
  });

  it('显式合法 name 经 trim 覆盖派生名', async () => {
    await workflowFromIssueService.createWorkflowFromIssue(USER_ID, input({ name: '  显式名称  ' }));
    expect(instantiateSpy).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ name: '显式名称' }),
    );
  });

  it('TEMPLATE / BLANK 来源参数透传：configuredWorkflowId 落 null', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockClear();
    await workflowFromIssueService.createWorkflowFromIssue(
      USER_ID,
      input({ source: 'TEMPLATE', templateId: TEMPLATE_ID, configuredWorkflowId: null }),
    );
    expect(ConfiguredWorkflow.findOne).not.toHaveBeenCalled();
    expect(instantiateSpy).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        source: 'TEMPLATE',
        templateId: TEMPLATE_ID,
        configuredWorkflowId: null,
      }),
    );

    await workflowFromIssueService.createWorkflowFromIssue(
      USER_ID,
      input({ source: 'BLANK', templateId: null, configuredWorkflowId: null }),
    );
    expect(instantiateSpy).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        source: 'BLANK',
        templateId: null,
        configuredWorkflowId: null,
      }),
    );
  });

  it('instantiate 失败原样抛出且只调用一次（不返回实例、不二次写入）', async () => {
    instantiateSpy.mockRejectedValueOnce(new Error('工作流模板至少需要 1 个节点'));
    await expect(
      workflowFromIssueService.createWorkflowFromIssue(USER_ID, input()),
    ).rejects.toThrow('工作流模板至少需要 1 个节点');
    expect(instantiateSpy).toHaveBeenCalledTimes(1);
    expect(testLog.records.some((r) => r.event === 'workflow.from_issue.failed')).toBe(true);
  });
});

describe('Issue 名称与预填纯函数', () => {
  it('resolveIssueWorkflowName：trim、64 截断无省略号、空白标题兜底与兜底超长', () => {
    expect(resolveIssueWorkflowName('owner/repo', 43, '  修复 登录 #47: [API] & 边界  ')).toBe(
      '修复 登录 #47: [API] & 边界',
    );
    expect(resolveIssueWorkflowName('owner/repo', 45, 'a'.repeat(60) + '1234')).toBe(
      'a'.repeat(60) + '1234',
    );
    expect(resolveIssueWorkflowName('owner/repo', 46, 'b'.repeat(65))).toBe('b'.repeat(64));
    expect(resolveIssueWorkflowName('owner/repo', 47, '  ' + '长'.repeat(100) + '  ')).toBe('长'.repeat(64));
    expect(resolveIssueWorkflowName('owner/repo', 123, '   \t\n  ')).toBe('owner/repo#123');
    const fallback = `${'a'.repeat(31)}/${'b'.repeat(32)}#123456`;
    expect(resolveIssueWorkflowName(`${'a'.repeat(31)}/${'b'.repeat(32)}`, 123456, '  ')).toBe(
      fallback.slice(0, 64),
    );
    expect(resolveIssueWorkflowName('owner/repo', 44, '修复 🚀 登录（边界）')).toBe('修复 🚀 登录（边界）');
  });

  it('buildIssuePrefillInput：逐字格式、空正文/作者 null、空白正文保留', () => {
    expect(
      buildIssuePrefillInput({
        repoFullName: 'owner/repo',
        issueNumber: 201,
        issueTitle: '预填格式检查',
        issueUrl: 'https://github.com/owner/repo/issues/201',
        issueAuthor: 'alice',
        issueBody: '第一段\n第二段',
      }),
    ).toBe(
      '来源：GitHub Issue owner/repo#201\n标题：预填格式检查\n链接：https://github.com/owner/repo/issues/201\n提交人：alice\n\n第一段\n第二段',
    );
    expect(
      buildIssuePrefillInput({
        repoFullName: 'owner/repo',
        issueNumber: 202,
        issueTitle: '无正文 Issue',
        issueUrl: 'https://github.com/owner/repo/issues/202',
        issueAuthor: null,
        issueBody: '',
      }),
    ).toBe(
      '来源：GitHub Issue owner/repo#202\n标题：无正文 Issue\n链接：https://github.com/owner/repo/issues/202\n提交人：未知\n\n',
    );
    expect(
      buildIssuePrefillInput({
        repoFullName: 'owner/repo',
        issueNumber: 203,
        issueTitle: '空白正文',
        issueUrl: 'https://github.com/owner/repo/issues/203',
        issueAuthor: '  bob  ',
        issueBody: '   \n  ',
      }),
    ).toBe(
      '来源：GitHub Issue owner/repo#203\n标题：空白正文\n链接：https://github.com/owner/repo/issues/203\n提交人：bob\n\n   \n  ',
    );
  });

  it('buildIssuePrefillInput：正文按 UTF-8 字节 64,000 截断并追加 marker，多字节/emoji 不切裂', () => {
    const longBody = '中'.repeat(22000);
    const prefill = buildIssuePrefillInput({
      repoFullName: 'owner/repo',
      issueNumber: 204,
      issueTitle: '长正文',
      issueUrl: 'https://github.com/owner/repo/issues/204',
      issueAuthor: 'alice',
      issueBody: longBody,
    });
    const bodyPart = prefill.split('\n\n')[1];
    expect(bodyPart.endsWith(ISSUE_PREFILL_BODY_TRUNCATED_MARKER)).toBe(true);
    expect(Buffer.byteLength(bodyPart, 'utf8')).toBeLessThanOrEqual(ISSUE_PREFILL_BODY_MAX_BYTES);
    expect(bodyPart).not.toContain('\uFFFD');
    expect(Buffer.from(bodyPart, 'utf8').toString('utf8')).toBe(bodyPart);
    expect(bodyPart.slice(0, -ISSUE_PREFILL_BODY_TRUNCATED_MARKER.length)).toBe(
      longBody.slice(0, bodyPart.length - ISSUE_PREFILL_BODY_TRUNCATED_MARKER.length),
    );

    const boundaryBody = '中'.repeat(21000) + '🚀';
    const unchanged = buildIssuePrefillInput({
      repoFullName: 'owner/repo',
      issueNumber: 205,
      issueTitle: '边界内正文',
      issueUrl: 'https://github.com/owner/repo/issues/205',
      issueAuthor: 'alice',
      issueBody: boundaryBody,
    });
    const unchangedBody = unchanged.split('\n\n')[1];
    expect(unchangedBody).toBe(boundaryBody);
    expect(Buffer.byteLength(unchangedBody, 'utf8')).toBe(63004);
    expect(unchangedBody).not.toContain(ISSUE_PREFILL_BODY_TRUNCATED_MARKER);
  });
});
