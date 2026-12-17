import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/controller.js', () => ({ Controller: { findOne: vi.fn() } }));
vi.mock('../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: { findOne: vi.fn() },
}));
vi.mock('./github.js', () => ({
  githubService: {
    resolveRepoAccount: vi.fn(),
    ensureIssueLabel: vi.fn(),
    deleteIssueLabel: vi.fn(),
  },
}));
vi.mock('./working-directory.js', () => ({
  workingDirectoryService: {
    findById: vi.fn(),
  },
}));
vi.mock('../models/cloud-host-issues-linkage.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/cloud-host-issues-linkage.js')>();
  return {
    ...actual,
    CloudHostIssuesLinkage: {
      find: vi.fn(),
      findOne: vi.fn(),
      create: vi.fn(),
      updateOne: vi.fn(),
      deleteOne: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
});

import { cloudHostIssuesLinkageService } from './cloud-host-issues-linkage.js';
import { Controller } from '../models/controller.js';
import { ConfiguredWorkflow } from '../models/configured-workflow.js';
import { CloudHostIssuesLinkage } from '../models/cloud-host-issues-linkage.js';
import { githubService } from './github.js';
import { workingDirectoryService } from './working-directory.js';
import { runWithWorkspace } from './workspace-context.js';

const userId = 'user-1';
const controllerId = '507f1f77bcf86cd799439011';
const workflowId = '507f1f77bcf86cd799439012';
const linkageId = '507f1f77bcf86cd799439013';

const lean = (result: unknown) => ({ lean: vi.fn().mockResolvedValue(result) });

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    controllerId,
    configuredWorkflowId: workflowId,
    labelName: 'start-开发',
    repoFullNames: ['Deliay/z-agent-gear'],
    ...overrides,
  };
}

function mockCloudController() {
  vi.mocked(Controller.findOne).mockReturnValue(
    lean({ _id: controllerId, type: 'cloud' }) as never,
  );
}

function mockWorkflow(nodes = [{ type: 'HUMAN' }]) {
  vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
    lean({ _id: workflowId, name: '开发流程', nodes }) as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCloudController();
  mockWorkflow();
  vi.mocked(githubService.resolveRepoAccount).mockResolvedValue('account-1');
  vi.mocked(githubService.ensureIssueLabel).mockResolvedValue(undefined);
});

describe('cloudHostIssuesLinkageService.create 校验', () => {
  it('控制器不存在 → cloud host not found', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(lean(null) as never);
    await expect(cloudHostIssuesLinkageService.create(userId, baseInput())).rejects.toThrow(
      'cloud host not found',
    );
  });

  it.each([['', 'invalid label name'], ['x'.repeat(51), 'invalid label name'], ['a,b', 'invalid label name']])(
    '标签非法 %s',
    async (labelName, message) => {
      await expect(
        cloudHostIssuesLinkageService.create(userId, baseInput({ labelName })),
      ).rejects.toThrow(message);
    },
  );

  it('仓库为空 → at least one repo is required', async () => {
    await expect(
      cloudHostIssuesLinkageService.create(userId, baseInput({ repoFullNames: ['  '] })),
    ).rejects.toThrow('at least one repo is required');
  });

  it('工作流无 HUMAN → workflow must contain a human node', async () => {
    mockWorkflow([{ type: 'AI' }]);
    await expect(cloudHostIssuesLinkageService.create(userId, baseInput())).rejects.toThrow(
      'workflow must contain a human node',
    );
  });
});

describe('cloudHostIssuesLinkageService.create 标签同步', () => {
  it('创建成功并逐仓库同步标签', async () => {
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(CloudHostIssuesLinkage.create).mockResolvedValue({
      _id: linkageId,
      controllerId,
      configuredWorkflowId: workflowId,
      configuredWorkflowName: '开发流程',
      labelName: 'start-开发',
      repoFullNames: ['Deliay/z-agent-gear'],
      createdAt: new Date('2026-10-25T00:00:00Z'),
      updatedAt: new Date('2026-10-25T00:00:00Z'),
    } as never);

    const result = await cloudHostIssuesLinkageService.create(userId, baseInput());

    expect(githubService.ensureIssueLabel).toHaveBeenCalledWith(
      userId,
      'Deliay/z-agent-gear',
      'start-开发',
    );
    expect(result).toMatchObject({
      id: linkageId,
      configuredWorkflowName: '开发流程',
      labelName: 'start-开发',
      createdAt: '2026-10-25T00:00:00.000Z',
    });
  });

  it('部分仓库同步失败汇总报错（配置已保存）', async () => {
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(CloudHostIssuesLinkage.create).mockResolvedValue({
      _id: linkageId,
      labelName: 'start-开发',
      repoFullNames: ['a/b', 'c/d'],
    } as never);
    vi.mocked(githubService.ensureIssueLabel).mockImplementation(async (_u, repo) => {
      if (repo === 'c/d') throw new Error('boom');
    });

    await expect(
      cloudHostIssuesLinkageService.create(userId, baseInput({ repoFullNames: ['a/b', 'c/d'] })),
    ).rejects.toThrow('label sync failed: c/d');
    expect(CloudHostIssuesLinkage.create).toHaveBeenCalled();
  });

  it('同标签同工作流同仓库重发视为幂等重试（不重复建行）', async () => {
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(
      lean({
        _id: linkageId,
        configuredWorkflowId: workflowId,
        labelName: 'start-开发',
        repoFullNames: ['Deliay/z-agent-gear'],
        createdAt: new Date('2026-10-25T00:00:00Z'),
        updatedAt: new Date('2026-10-25T00:00:00Z'),
      }) as never,
    );

    await cloudHostIssuesLinkageService.create(userId, baseInput());
    expect(CloudHostIssuesLinkage.create).not.toHaveBeenCalled();
    expect(githubService.ensureIssueLabel).toHaveBeenCalled();
  });

  it('同标签不同工作流 → label name already exists', async () => {
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(
      lean({ _id: linkageId, configuredWorkflowId: 'other', repoFullNames: ['a/b'] }) as never,
    );
    await expect(cloudHostIssuesLinkageService.create(userId, baseInput())).rejects.toThrow(
      'label name already exists: start-开发',
    );
  });
});

describe('cloudHostIssuesLinkageService.update / remove / cleanup', () => {
  it('update 以 id 定位并忽略入参 controllerId；重复校验排除自身', async () => {
    vi.mocked(CloudHostIssuesLinkage.findOne)
      .mockReturnValueOnce(lean({ _id: linkageId, controllerId }) as never)
      .mockReturnValueOnce(lean(null) as never)
      .mockReturnValueOnce(
        lean({
          _id: linkageId,
          controllerId,
          configuredWorkflowId: workflowId,
          configuredWorkflowName: '开发流程',
          labelName: 'start-新',
          repoFullNames: ['Deliay/z-agent-gear'],
          createdAt: new Date('2026-10-25T00:00:00Z'),
          updatedAt: new Date('2026-10-25T00:00:00Z'),
        }) as never,
      );
    vi.mocked(CloudHostIssuesLinkage.updateOne).mockResolvedValue({} as never);

    const result = await cloudHostIssuesLinkageService.update(
      userId,
      linkageId,
      baseInput({ controllerId: 'ignored', labelName: 'start-新' }),
    );

    expect(CloudHostIssuesLinkage.updateOne).toHaveBeenCalledWith(
      { _id: linkageId, userId },
      expect.objectContaining({ $set: expect.objectContaining({ labelName: 'start-新' }) }),
    );
    // 改名只同步新标签，不删除旧标签
    expect(githubService.ensureIssueLabel).toHaveBeenCalledWith(
      userId,
      'Deliay/z-agent-gear',
      'start-新',
    );
    expect(githubService.deleteIssueLabel).not.toHaveBeenCalled();
    expect(result.labelName).toBe('start-新');
  });

  it('remove 按 userId 过滤', async () => {
    vi.mocked(CloudHostIssuesLinkage.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);
    await expect(cloudHostIssuesLinkageService.remove(userId, linkageId)).resolves.toBe(true);
    expect(CloudHostIssuesLinkage.deleteOne).toHaveBeenCalledWith({ _id: linkageId, userId });
  });

  it('cleanup 逐项收集 deleted/failed 并删除配置行（404 视为成功）', async () => {
    vi.mocked(CloudHostIssuesLinkage.find).mockReturnValue(
      lean([
        { labelName: 'start-开发', repoFullNames: ['a/b', 'c/d'] },
        { labelName: 'bug', repoFullNames: ['a/b'] },
      ]) as never,
    );
    vi.mocked(githubService.deleteIssueLabel).mockImplementation(async (_u, repo, label) => {
      if (repo === 'c/d' && label === 'start-开发') throw new Error('boom');
    });
    vi.mocked(CloudHostIssuesLinkage.deleteMany).mockResolvedValue({ deletedCount: 2 } as never);

    const result = await cloudHostIssuesLinkageService.cleanup(userId, controllerId);

    expect(result.deleted).toEqual(['a/b#start-开发', 'a/b#bug']);
    expect(result.failed).toEqual(['c/d#start-开发']);
    expect(CloudHostIssuesLinkage.deleteMany).toHaveBeenCalledWith({ userId, controllerId });
  });

  it('deleteByController 级联删除该控制器全部配置行', async () => {
    vi.mocked(CloudHostIssuesLinkage.deleteMany).mockResolvedValue({ deletedCount: 3 } as never);
    await expect(cloudHostIssuesLinkageService.deleteByController(controllerId)).resolves.toBe(3);
    expect(CloudHostIssuesLinkage.deleteMany).toHaveBeenCalledWith({ controllerId });
  });
});

describe('cloudHostIssuesLinkageService 本地控制器（T-LIL*）', () => {
  const workspaceId = '507f1f77bcf86cd799439014';

  function mockLocalController() {
    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: controllerId, type: 'local', status: 'online' }) as never,
    );
  }

  function mockLocalWorkspace(overrides: Record<string, unknown> = {}) {
    vi.mocked(workingDirectoryService.findById).mockResolvedValue({
      id: workspaceId,
      controllerId,
      name: '项目甲',
      path: '/w/a',
      isEnabled: true,
      ...overrides,
    } as never);
  }

  beforeEach(() => {
    mockLocalController();
    mockLocalWorkspace();
  });

  it('T-LIL1 本地：工作区必填 / 仅 1 仓库 / 越权工作区', async () => {
    await expect(
      cloudHostIssuesLinkageService.create(userId, baseInput()),
    ).rejects.toThrow('Working directory not found');

    await expect(
      cloudHostIssuesLinkageService.create(
        userId,
        baseInput({ controllerWorkspaceId: workspaceId, repoFullNames: ['a/b', 'c/d'] }),
      ),
    ).rejects.toThrow('local linkage requires exactly 1 repo');

    mockLocalWorkspace({ controllerId: '507f1f77bcf86cd799439099' });
    await expect(
      cloudHostIssuesLinkageService.create(
        userId,
        baseInput({ controllerWorkspaceId: workspaceId }),
      ),
    ).rejects.toThrow('Working directory not found');
  });

  it('T-LIL1b 非 cloud/local 控制器拒绝', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: controllerId, type: 'github' }) as never,
    );
    await expect(cloudHostIssuesLinkageService.create(userId, baseInput())).rejects.toThrow(
      'controller not supported: only cloud host or local controller',
    );
  });

  it('T-LIL2 本地创建成功：落 controllerWorkspaceId，标签唯一性按控制器 + 工作区划分', async () => {
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(CloudHostIssuesLinkage.create).mockResolvedValue({
      _id: linkageId,
      controllerId,
      controllerWorkspaceId: workspaceId,
      configuredWorkflowId: workflowId,
      configuredWorkflowName: '开发流程',
      labelName: 'start-开发',
      repoFullNames: ['Deliay/z-agent-gear'],
      createdAt: new Date('2026-11-29T00:00:00Z'),
      updatedAt: new Date('2026-11-29T00:00:00Z'),
    } as never);

    const result = await cloudHostIssuesLinkageService.create(
      userId,
      baseInput({ controllerWorkspaceId: workspaceId }),
    );

    expect(CloudHostIssuesLinkage.create).toHaveBeenCalledWith(
      expect.objectContaining({ workingDirectoryId: workspaceId, controllerWorkspaceId: workspaceId }),
    );
    expect(CloudHostIssuesLinkage.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        controllerId,
        $or: expect.any(Array),
        labelNameLower: expect.any(String),
      }),
    );
    expect(result).toMatchObject({ workingDirectoryId: workspaceId, controllerWorkspaceId: workspaceId });
  });

  it('T-LIL3 云电脑：controllerWorkspaceId 归一为 null（多选仓库零回归）', async () => {
    mockCloudController();
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(CloudHostIssuesLinkage.create).mockResolvedValue({ _id: linkageId } as never);

    await cloudHostIssuesLinkageService.create(
      userId,
      baseInput({
        controllerWorkspaceId: '507f1f77bcf86cd799439015',
        repoFullNames: ['a/b', 'c/d'],
      }),
    );

    expect(CloudHostIssuesLinkage.create).toHaveBeenCalledWith(
      expect.objectContaining({ workingDirectoryId: null, controllerWorkspaceId: null, repoFullNames: ['a/b', 'c/d'] }),
    );
    expect(workingDirectoryService.findById).not.toHaveBeenCalled();
  });

  it('T-LIL4 本地 cleanup：按配置标签 × 仓库删标签后删配置行', async () => {
    vi.mocked(CloudHostIssuesLinkage.find).mockReturnValue(
      lean([
        {
          controllerWorkspaceId: workspaceId,
          labelName: 'start-开发',
          repoFullNames: ['a/b'],
        },
      ]) as never,
    );
    vi.mocked(githubService.deleteIssueLabel).mockResolvedValue(undefined);
    vi.mocked(CloudHostIssuesLinkage.deleteMany).mockResolvedValue({ deletedCount: 1 } as never);

    const result = await cloudHostIssuesLinkageService.cleanup(userId, controllerId);

    expect(result.deleted).toEqual(['a/b#start-开发']);
    expect(CloudHostIssuesLinkage.deleteMany).toHaveBeenCalledWith({ userId, controllerId });
  });

  it('T-LIL4b 本地删除单条配置：先按标签 × 仓库删标签（失败不阻断）再删行；云电脑不删标签', async () => {
    const row = {
      _id: linkageId,
      controllerId,
      controllerWorkspaceId: workspaceId,
      labelName: 'start-开发',
      repoFullNames: ['a/b'],
    };
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(row) as never);
    vi.mocked(githubService.deleteIssueLabel).mockResolvedValue(undefined);
    vi.mocked(CloudHostIssuesLinkage.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);

    await expect(cloudHostIssuesLinkageService.remove(userId, linkageId)).resolves.toBe(true);
    expect(githubService.deleteIssueLabel).toHaveBeenCalledWith(userId, 'a/b', 'start-开发');
    expect(CloudHostIssuesLinkage.deleteOne).toHaveBeenCalledWith({
      _id: linkageId,
      userId,
    });

    // 标签删除失败仍删除配置行（best-effort）
    vi.clearAllMocks();
    mockLocalController();
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(row) as never);
    vi.mocked(githubService.deleteIssueLabel).mockRejectedValue(new Error('github down'));
    vi.mocked(CloudHostIssuesLinkage.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);
    await expect(cloudHostIssuesLinkageService.remove(userId, linkageId)).resolves.toBe(true);
    expect(CloudHostIssuesLinkage.deleteOne).toHaveBeenCalled();

    // 云电脑删除不调用标签删除（零回归）
    vi.clearAllMocks();
    mockCloudController();
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(row) as never);
    vi.mocked(CloudHostIssuesLinkage.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);
    await expect(cloudHostIssuesLinkageService.remove(userId, linkageId)).resolves.toBe(true);
    expect(githubService.deleteIssueLabel).not.toHaveBeenCalled();

    // 不存在 / 非法 id → false（不抛错）
    vi.mocked(CloudHostIssuesLinkage.findOne).mockReturnValue(lean(null) as never);
    await expect(cloudHostIssuesLinkageService.remove(userId, linkageId)).resolves.toBe(false);
    await expect(cloudHostIssuesLinkageService.remove(userId, 'bad-id')).resolves.toBe(false);
  });
});

describe('CloudHostIssuesLinkage 全局只读工作区入口保护（#482）', () => {
  const readOnlyContext = {
    id: 'ws-global',
    tenantId: 'tenant-1',
    type: 'global' as const,
    role: 'developer' as const,
    readOnly: true,
    globalWorkspaceId: 'ws-global',
  };

  it('create/update/remove/cleanup 在任何 DB / GitHub 副作用前拒绝；deleteByController 后台级联不受影响', async () => {
    vi.clearAllMocks();
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        cloudHostIssuesLinkageService.create(userId, baseInput({ workingDirectoryId: 'ws-1' })),
      ),
    ).rejects.toThrow('global workspace is read-only');
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        cloudHostIssuesLinkageService.update(userId, linkageId, baseInput({ workingDirectoryId: 'ws-1' })),
      ),
    ).rejects.toThrow('global workspace is read-only');
    await expect(
      runWithWorkspace(readOnlyContext, () => cloudHostIssuesLinkageService.remove(userId, linkageId)),
    ).rejects.toThrow('global workspace is read-only');
    await expect(
      runWithWorkspace(readOnlyContext, () => cloudHostIssuesLinkageService.cleanup(userId, controllerId)),
    ).rejects.toThrow('global workspace is read-only');
    expect(Controller.findOne).not.toHaveBeenCalled();
    expect(CloudHostIssuesLinkage.findOne).not.toHaveBeenCalled();
    expect(CloudHostIssuesLinkage.create).not.toHaveBeenCalled();
    expect(CloudHostIssuesLinkage.updateOne).not.toHaveBeenCalled();
    expect(CloudHostIssuesLinkage.deleteOne).not.toHaveBeenCalled();
    expect(CloudHostIssuesLinkage.deleteMany).not.toHaveBeenCalled();
    expect(githubService.ensureIssueLabel).not.toHaveBeenCalled();
    expect(githubService.deleteIssueLabel).not.toHaveBeenCalled();

    vi.mocked(CloudHostIssuesLinkage.deleteMany).mockResolvedValue({ deletedCount: 2 } as never);
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        cloudHostIssuesLinkageService.deleteByController(controllerId),
      ),
    ).resolves.toBe(2);
  });
});
