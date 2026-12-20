import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: {
    create: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../../models/controller.js', () => ({
  Controller: {
    findOne: vi.fn(),
  },
}));

vi.mock('../working-directory.js', () => ({
  workingDirectoryService: {
    findById: vi.fn(),
  },
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { configuredWorkflowService } from './configured.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { Controller } from '../../models/controller.js';
import { workingDirectoryService } from '../working-directory.js';
import { getRedisClient } from '../../middleware/redis.js';
import { runWithWorkspace } from '../workspace-context.js';

const mockRedis = { get: vi.fn() };

function lean(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

function makeNodes(overrides: Record<string, unknown> = {}) {
  return [
    {
      nodeKey: 'requirement',
      type: 'HUMAN',
      name: '产品需求',
      stage: '需求',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'design',
      type: 'AI',
      name: '技术方案',
      stage: '设计',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      dependsOn: ['requirement'],
      requiresWorktree: true,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: true },
      ...overrides,
    },
  ];
}

function makeInput(overrides: Record<string, unknown> = {}) {
  return {
    workingDirectoryId: 'ws-1',
    fileName: 'dev-flow.json',
    name: '仓库开发流程',
    nodes: makeNodes(),
    ...overrides,
  };
}

function mockCloudController(type = 'cloud') {
  vi.mocked(Controller.findOne).mockReturnValue(
    lean({ _id: 'ctrl-1', type, status: 'online', version: '2.18.0' }),
  );
}

function mockCapabilities(types: string[]) {
  mockRedis.get.mockResolvedValue(
    JSON.stringify({ servers: types.map((t) => ({ type: t, available: true })), checkedAt: new Date().toISOString() }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  vi.mocked(workingDirectoryService.findById).mockResolvedValue({
    id: 'ws-1',
    controllerId: 'ctrl-1',
    path: '/home/worker/workspace/project',
  } as never);
  mockCloudController();
  mockCapabilities(['opencode', 'claude_code']);
  vi.mocked(ConfiguredWorkflow.create).mockResolvedValue({ _id: 'cfg-1' } as never);
});

describe('ConfiguredWorkflowService.configureFromRepo', () => {
  it('T-CFR1 合法输入落库：sourceKind=REPO、来源路径/工作区、租户归属齐备', async () => {
    await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: 'tenant-team',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'ws-global',
      },
      () => configuredWorkflowService.configureFromRepo('user-1', makeInput() as never),
    );

    expect(ConfiguredWorkflow.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        controllerId: 'ctrl-1',
        name: '仓库开发流程',
        sourceKind: 'REPO',
        sourceRepoPath: '.zag/workflow/templates/dev-flow.json',
        sourceWorkingDirectoryId: 'ws-1',
        sourceWorkspaceId: 'ws-1',
        resourceWorkspaceId: 'ws-team',
        tenantId: 'tenant-team',
        createdBy: 'HUMAN',
      }),
    );
  });

  it('T-WCIP-CFG1-REPO: 创建缺省/null 偏好写默认 SUB_WORKER_PREFERRED，显式 SHARED 覆盖', async () => {
    await configuredWorkflowService.configureFromRepo('user-1', makeInput() as never);
    expect(ConfiguredWorkflow.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceKind: 'REPO',
        preferredIsolationMode: 'SUB_WORKER_PREFERRED',
      }),
    );

    await configuredWorkflowService.configureFromRepo(
      'user-1',
      makeInput({ preferredIsolationMode: null }) as never,
    );
    expect(ConfiguredWorkflow.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ preferredIsolationMode: 'SUB_WORKER_PREFERRED' }),
    );

    await configuredWorkflowService.configureFromRepo(
      'user-1',
      makeInput({ preferredIsolationMode: 'SHARED' }) as never,
    );
    expect(ConfiguredWorkflow.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ preferredIsolationMode: 'SHARED', sourceKind: 'REPO' }),
    );
  });

  it('T-CFR2/ T-LRW1 校验矩阵：github 拒绝 / 本地允许 / fileName 非法 / name 非法 → 白名单文案', async () => {
    mockCloudController('github');
    await expect(
      configuredWorkflowService.configureFromRepo('user-1', makeInput() as never),
    ).rejects.toThrow('repo workflow only supports cloud host or local controller');

    mockCloudController('local');
    await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: 'tenant-team',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'ws-global',
      },
      async () => {
        await configuredWorkflowService.configureFromRepo('user-1', makeInput() as never);
      },
    );
    expect(ConfiguredWorkflow.create).toHaveBeenCalledWith(
      expect.objectContaining({ controllerId: 'ctrl-1', sourceKind: 'REPO' }),
    );
    vi.mocked(ConfiguredWorkflow.create).mockClear();

    mockCloudController('cloud');
    for (const fileName of ['../x.json', 'a/b.json', 'a\\b.json', 'x.txt', '  ', 'x..json']) {
      await expect(
        configuredWorkflowService.configureFromRepo('user-1', makeInput({ fileName }) as never),
      ).rejects.toThrow('invalid template file name');
    }

    await expect(
      configuredWorkflowService.configureFromRepo('user-1', makeInput({ name: '  ' }) as never),
    ).rejects.toThrow('invalid workflow name');
    await expect(
      configuredWorkflowService.configureFromRepo('user-1', makeInput({ name: 'a'.repeat(65) }) as never),
    ).rejects.toThrow('invalid workflow name');

    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });

  it('T-CFR3 复用图校验与 agentConfig 校验（既有中文文案）', async () => {
    const noConfig = makeInput({
      nodes: [
        {
          nodeKey: 'requirement',
          type: 'HUMAN',
          name: '产品需求',
          stage: '需求',
          dependsOn: [],
          requiresWorktree: false,
        },
        {
          nodeKey: 'design',
          type: 'AI',
          name: '技术方案',
          stage: '设计',
          prompts: ['x'],
          dependsOn: ['requirement'],
          requiresWorktree: false,
        },
      ],
    });
    await expect(
      configuredWorkflowService.configureFromRepo('user-1', noConfig as never),
    ).rejects.toThrow('缺少 Agent 配置');

    const unavailable = makeInput({ nodes: makeNodes({ agentConfig: { acpServerType: 'unknown', initNewWorktree: false } }) });
    await expect(
      configuredWorkflowService.configureFromRepo('user-1', unavailable as never),
    ).rejects.toThrow('不在该控制器可用列表内');
  });

  it('T-CFR4 工作区不可见 → Working directory not found', async () => {
    vi.mocked(workingDirectoryService.findById).mockResolvedValue(null);

    await expect(
      configuredWorkflowService.configureFromRepo('user-1', makeInput() as never),
    ).rejects.toThrow('Working directory not found');
  });
});

describe('ConfiguredWorkflowService.deleteRepoScopedByController', () => {
  it('T-DEL1 仅删 REPO 来源并返回删除数', async () => {
    vi.mocked(ConfiguredWorkflow.deleteMany).mockResolvedValue({ deletedCount: 3 } as never);

    const count = await configuredWorkflowService.deleteRepoScopedByController('ctrl-1');

    expect(ConfiguredWorkflow.deleteMany).toHaveBeenCalledWith({
      controllerId: 'ctrl-1',
      sourceKind: 'REPO',
    });
    expect(count).toBe(3);
  });
});

describe('configureFromRepo 全局只读工作区入口保护（#482）', () => {
  it('控制器/工作目录查询与能力探测前拒绝且不落库', async () => {
    vi.clearAllMocks();
    const readOnlyContext = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        configuredWorkflowService.configureFromRepo('user-1', makeInput() as never),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(workingDirectoryService.findById).not.toHaveBeenCalled();
    expect(Controller.findOne).not.toHaveBeenCalled();
    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });
});
