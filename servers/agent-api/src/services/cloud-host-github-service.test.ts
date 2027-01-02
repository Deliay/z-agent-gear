import { describe, it, expect, vi, beforeEach } from 'vitest';

const githubLogMock = vi.hoisted(() => {
  const mock: Record<string, any> = {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  mock.child = vi.fn(() => mock);
  return mock;
});
vi.mock('../observability/logger.js', () => ({ logger: githubLogMock }));

vi.mock('../models/cloud-container.js', () => ({
  CloudContainer: { findOne: vi.fn() },
}));
vi.mock('../models/cloud-host-github-binding.js', () => ({
  CloudHostGithubBinding: { findOneAndUpdate: vi.fn() },
}));
vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { updateOne: vi.fn(), findById: vi.fn(), findOne: vi.fn() },
}));
vi.mock('../models/cloud-host-setup-operation.js', () => ({
  CloudHostSetupOperation: {
    create: vi.fn(),
    findById: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
  },
}));
vi.mock('../models/github-account.js', () => ({
  GitHubAccount: { findOne: vi.fn() },
}));
vi.mock('../models/github-installation.js', () => ({
  GitHubInstallation: { find: vi.fn() },
}));

import { CloudContainer } from '../models/cloud-container.js';
import { CloudHostGithubBinding } from '../models/cloud-host-github-binding.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudHostSetupOperation } from '../models/cloud-host-setup-operation.js';
import { GitHubAccount } from '../models/github-account.js';
import { GitHubInstallation } from '../models/github-installation.js';
import {
  CloudHostGithubService,
  GITHUB_SETUP_SCRIPT,
} from './cloud-host-github-service.js';

const USER_ID = '507f1f77bcf86cd799439012';
const CONTROLLER_ID = '507f1f77bcf86cd799439013';
const HOST_ID = '507f1f77bcf86cd799439014';
const CONTAINER_ID = '507f1f77bcf86cd799439015';
const ACCOUNT_ID = '507f1f77bcf86cd799439016';
const WORKLOAD_ID = '507f1f77bcf86cd799439017';

function lean<T>(value: T) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

function makeService(overrides: Record<string, unknown> = {}) {
  const workloadService = {
    requireCloudHost: vi.fn().mockResolvedValue({
      _id: HOST_ID,
      controllerId: CONTROLLER_ID,
      status: 'RUNNING',
      containerId: CONTAINER_ID,
    }),
    updateStep: vi.fn().mockResolvedValue(undefined),
    pollBatch: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined),
  };
  const controllerClient = {
    startRuntimeWorkload: vi.fn().mockResolvedValue({
      batchId: 'b1',
      items: [{ logId: 'l1', workloadId: WORKLOAD_ID, workloadName: 'Github' }],
    }),
    startRuntimeScript: vi.fn().mockResolvedValue({ batchId: 'b2', logId: 'l2' }),
  };
  const createSession = vi.fn().mockResolvedValue({ id: 'session-1' });
  const ensureWorkspace = vi.fn().mockResolvedValue({ id: 'ws-1' });
  const service = new CloudHostGithubService({
    workloadService: workloadService as never,
    controllerClient: controllerClient as never,
    catalog: {
      findGithubPreset: vi.fn().mockResolvedValue({
        id: WORKLOAD_ID,
        name: 'Github',
        workloadKind: 'standard',
      }),
    } as never,
    createSession,
    ensureWorkspace,
    ...overrides,
  });
  return { service, workloadService, controllerClient, createSession, ensureWorkspace };
}

const TENANT_ID = '507f1f77bcf86cd7994390aa';
const operation = {
  _id: 'op1',
  userId: USER_ID,
  tenantId: TENANT_ID,
  controllerId: CONTROLLER_ID,
  hostId: HOST_ID,
  containerId: CONTAINER_ID,
  accountId: ACCOUNT_ID,
  repoFullName: 'owner/repo',
  targetPath: '/home/worker/workspace/repo',
  status: 'RUNNING',
  steps: [
    { key: 'workload', status: 'PENDING', detail: null },
    { key: 'gitSetup', status: 'PENDING', detail: null },
    { key: 'session', status: 'PENDING', detail: null },
  ],
};

describe('CloudHostGithubService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ installedWorkloads: [] }) }),
    } as never);
    vi.mocked(CloudHostGithubBinding.findOneAndUpdate).mockResolvedValue({} as never);
    vi.mocked(CloudHostSetupOperation.updateOne).mockResolvedValue({} as never);
    vi.mocked(CloudHost.updateOne).mockResolvedValue({} as never);
    vi.mocked(CloudHost.findById).mockReturnValue({
      select: vi.fn().mockReturnValue(lean(null)),
    } as never);
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ _id: HOST_ID })),
    } as never);
    githubLogMock.info.mockReset();
    githubLogMock.warn.mockReset();
  });

  it('T-CHG1: 三步成功，sessionId 回填', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, controllerClient, createSession, ensureWorkspace } = makeService();

    await (service as any).run('op1');

    expect(controllerClient.startRuntimeWorkload).toHaveBeenCalledWith(
      expect.objectContaining({ workloadId: WORKLOAD_ID, source: 'user' }),
    );
    expect(controllerClient.startRuntimeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        workloadId: WORKLOAD_ID,
        workloadName: 'Git 项目设置',
        githubAuth: true,
        githubRepoFullName: 'owner/repo',
        source: 'system',
        params: { repoFullName: 'owner/repo', targetPath: '/home/worker/workspace/repo' },
      }),
    );
    expect(CloudHostGithubBinding.findOneAndUpdate).toHaveBeenCalledWith(
      { controllerId: CONTROLLER_ID, tenantId: TENANT_ID, repoFullName: 'owner/repo' },
      {
        $set: {
          userId: USER_ID,
          tenantId: TENANT_ID,
          accountId: ACCOUNT_ID,
          repoFullName: 'owner/repo',
          targetPath: '/home/worker/workspace/repo',
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    expect(ensureWorkspace).toHaveBeenCalledWith(
      CONTROLLER_ID,
      USER_ID,
      '/home/worker/workspace/repo',
    );
    expect(createSession).toHaveBeenCalledWith(USER_ID, {
      controllerId: CONTROLLER_ID,
      workingDirectoryId: 'ws-1',
      acpServerType: 'opencode',
    });
    expect(CloudHostSetupOperation.updateOne).toHaveBeenLastCalledWith(
      { _id: 'op1' },
      { $set: { status: 'SUCCEEDED', sessionId: 'session-1', error: null } },
    );
    // R-7：Git 项目设置创建默认工作区后回写 workspaceId（仅空时），hasDefaultWorkspace 随之翻转
    expect(CloudHost.updateOne).toHaveBeenCalledWith(
      {
        _id: HOST_ID,
        $and: [
          { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
          { $or: [{ workspaceId: { $exists: false } }, { workspaceId: null }] },
        ],
      },
      { $set: { workingDirectoryId: 'ws-1', workspaceId: 'ws-1' } },
    );
    // D2：项目会话成功后 CAS 回填 defaultSessionId（仅空时）
    expect(CloudHost.updateOne).toHaveBeenCalledWith(
      { _id: HOST_ID, defaultSessionId: null },
      { $set: { defaultSessionId: 'session-1' } },
    );
  });

  it('U-1: createSession 失败仍回写 workspaceId（hasDefaultWorkspace 可区分「会话创建失败」）', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, createSession } = makeService();
    createSession.mockRejectedValue(new Error('create session failed'));

    await (service as any).run('op1');

    expect(CloudHost.updateOne).toHaveBeenCalledWith(
      {
        _id: HOST_ID,
        $and: [
          { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
          { $or: [{ workspaceId: { $exists: false } }, { workspaceId: null }] },
        ],
      },
      { $set: { workingDirectoryId: 'ws-1', workspaceId: 'ws-1' } },
    );
    // 会话未成功，不得回填 defaultSessionId
    expect(CloudHost.updateOne).not.toHaveBeenCalledWith(
      { _id: HOST_ID, defaultSessionId: null },
      expect.anything(),
    );
  });

  it('T-CHG2: workload 已安装 → SKIPPED，仍执行 gitSetup', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [{ workloadId: WORKLOAD_ID }],
        }),
      }),
    } as never);
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, controllerClient, workloadService } = makeService();

    await (service as any).run('op1');

    expect(workloadService.updateStep).toHaveBeenCalledWith('op1', 'workload', {
      status: 'SKIPPED',
      detail: 'Github 工作负载已安装',
    });
    expect(controllerClient.startRuntimeWorkload).not.toHaveBeenCalled();
    expect(controllerClient.startRuntimeScript).toHaveBeenCalled();
  });

  it('T-CHG2b: Github 已安装时仍安装弹窗额外勾选的工作负载', async () => {
    const EXTRA_ID = '507f1f77bcf86cd799439018';
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [{ workloadId: WORKLOAD_ID }],
        }),
      }),
    } as never);
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({ ...operation, setupWorkloadIds: [WORKLOAD_ID, EXTRA_ID] }),
    );
    const catalog = {
      findGithubPreset: vi.fn().mockResolvedValue({
        id: WORKLOAD_ID,
        name: 'Github',
        workloadKind: 'standard',
      }),
      findById: vi.fn().mockResolvedValue({
        id: EXTRA_ID,
        name: 'Node.js',
        workloadKind: 'standard',
      }),
      listAllUnfiltered: vi.fn().mockResolvedValue([]),
    };
    const { service, controllerClient, workloadService } = makeService({ catalog: catalog as never });

    await (service as any).run('op1');

    expect(controllerClient.startRuntimeWorkload).toHaveBeenCalledTimes(1);
    expect(controllerClient.startRuntimeWorkload).toHaveBeenCalledWith(
      expect.objectContaining({ workloadId: EXTRA_ID }),
    );
    expect(workloadService.updateStep).toHaveBeenCalledWith('op1', 'workload', {
      status: 'SUCCEEDED',
      detail: 'Github（已安装）、Node.js',
    });
  });

  it('T-CHG9: createSession=false（多 Harness）在 gitSetup 收尾初始化工作区并 CAS 回写', async () => {
    const skippedOperation = {
      ...operation,
      steps: [
        { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
        { key: 'gitSetup', status: 'PENDING', detail: null },
        { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
      ],
    };
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(skippedOperation));
    const { service, workloadService, ensureWorkspace, createSession } = makeService();

    await (service as any).run('op1');

    // 工作区初始化不再依赖 session 步骤
    expect(ensureWorkspace).toHaveBeenCalledTimes(1);
    expect(ensureWorkspace).toHaveBeenCalledWith(
      CONTROLLER_ID,
      USER_ID,
      '/home/worker/workspace/repo',
    );
    expect(CloudHost.updateOne).toHaveBeenCalledWith(
      {
        _id: HOST_ID,
        $and: [
          { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
          { $or: [{ workspaceId: { $exists: false } }, { workspaceId: null }] },
        ],
      },
      { $set: { workingDirectoryId: 'ws-1', workspaceId: 'ws-1' } },
    );
    expect(workloadService.updateStep).toHaveBeenCalledWith('op1', 'gitSetup', {
      status: 'SUCCEEDED',
      detail: 'owner/repo',
    });
    expect(workloadService.updateStep).not.toHaveBeenCalledWith(
      'op1',
      'session',
      expect.anything(),
    );
    expect(createSession).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.updateOne).toHaveBeenLastCalledWith(
      { _id: 'op1' },
      { $set: { status: 'SUCCEEDED', error: null } },
    );
  });

  it('T-CHG10: ensureWorkspace 抛错 → gitSetup FAILED、operation FAILED，session 不执行', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, workloadService, ensureWorkspace, createSession } = makeService();
    ensureWorkspace.mockRejectedValue(new Error('ensure workspace failed'));

    await (service as any).run('op1');

    expect(workloadService.fail).toHaveBeenCalledWith(
      'op1',
      'ensure workspace failed',
      'gitSetup',
    );
    expect(workloadService.updateStep).not.toHaveBeenCalledWith(
      'op1',
      'gitSetup',
      expect.objectContaining({ status: 'SUCCEEDED' }),
    );
    expect(createSession).not.toHaveBeenCalled();
  });

  it('T-CHG10b: 初始化失败后重试幂等收敛（不重复创建 operation）', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, ensureWorkspace, workloadService, createSession } = makeService();
    ensureWorkspace.mockRejectedValueOnce(new Error('ensure workspace failed'));

    await (service as any).run('op1');
    expect(workloadService.fail).toHaveBeenCalledTimes(1);

    // 重试重跑同一 operation：clone 脚本幂等（同仓库直接复用、空目录清理后克隆），工作区 upsert 幂等
    await (service as any).run('op1');
    // 首轮仅 gitSetup 收尾 1 次（session 未执行）；次轮 gitSetup 收尾 + session 兜底 2 次
    expect(ensureWorkspace).toHaveBeenCalledTimes(3);
    expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('T-CHG11: createSession=true 时收尾与 session 兜底两次幂等初始化，defaultSessionId 回写不变', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, ensureWorkspace, createSession } = makeService();

    await (service as any).run('op1');

    expect(ensureWorkspace).toHaveBeenCalledTimes(2);
    expect(ensureWorkspace).toHaveBeenNthCalledWith(
      1,
      CONTROLLER_ID,
      USER_ID,
      '/home/worker/workspace/repo',
    );
    expect(ensureWorkspace).toHaveBeenNthCalledWith(
      2,
      CONTROLLER_ID,
      USER_ID,
      '/home/worker/workspace/repo',
    );
    const workspaceCasCalls = vi
      .mocked(CloudHost.updateOne)
      .mock.calls.filter(
        ([filter]) => Boolean((filter as unknown as Record<string, unknown>).$and),
      );
    expect(workspaceCasCalls).toHaveLength(2);
    for (const [filter] of workspaceCasCalls) {
      const and = (filter as unknown as { $and: unknown[] }).$and;
      expect(and).toHaveLength(2);
      expect(JSON.stringify(and[0])).toContain('workingDirectoryId');
      expect(JSON.stringify(and[1])).toContain('workspaceId');
    }
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(CloudHost.updateOne).toHaveBeenCalledWith(
      { _id: HOST_ID, defaultSessionId: null },
      { $set: { defaultSessionId: 'session-1' } },
    );
  });

  it('T-CHG3: gitSetup 失败 → operation FAILED，session 保持 PENDING', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, controllerClient, workloadService, createSession } = makeService();
    controllerClient.startRuntimeScript.mockRejectedValue(new Error('clone failed'));

    await (service as any).run('op1');

    expect(createSession).not.toHaveBeenCalled();
    expect(workloadService.fail).toHaveBeenCalledWith('op1', 'clone failed', 'gitSetup');
  });

  it('T-CHG4: session 失败 → operation SUCCEEDED + error 手动建会话提示', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, createSession } = makeService();
    createSession.mockRejectedValue(new Error('session create failed'));

    await (service as any).run('op1');

    expect(CloudHostSetupOperation.updateOne).toHaveBeenCalledWith(
      { _id: 'op1' },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'SUCCEEDED',
          error: expect.stringContaining('仓库已就绪，请手动创建会话'),
        }),
      }),
    );
  });

  it('T-CHG7: 错误脱敏：operation error 不含 token', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(lean(operation));
    const { service, controllerClient, workloadService } = makeService();
    controllerClient.startRuntimeScript.mockRejectedValue(
      new Error('failed token=ghp_secret Authorization: Bearer abc'),
    );

    await (service as any).run('op1');

    const message = workloadService.fail.mock.calls[0][1];
    expect(message).not.toContain('ghp_secret');
    expect(message).not.toContain('Bearer abc');
  });

  it('T-CHG8: 幂等脚本不含凭据明文且校验目标目录', () => {
    expect(GITHUB_SETUP_SCRIPT).not.toContain('GITHUB_TOKEN=');
    expect(GITHUB_SETUP_SCRIPT).not.toContain('ghp_');
    // clone 前置批次必须绕过 gh wrapper（cwd 不是目标项目）
    expect(GITHUB_SETUP_SCRIPT).toContain('export ZAG_GH_WRAPPER_SKIP_TOKEN=1');
    expect(GITHUB_SETUP_SCRIPT).toContain('gh repo clone "$REPO" "$TARGET"');
    expect(GITHUB_SETUP_SCRIPT).toContain('目标目录已存在其他项目');
    expect(GITHUB_SETUP_SCRIPT).toContain('rmdir "$TARGET"');
    expect(GITHUB_SETUP_SCRIPT).toContain('command -v gh');
    // 同仓库场景直接复用，不得回退为拉取
    expect(GITHUB_SETUP_SCRIPT).not.toContain('pull --ff-only');
  });

  describe('createOperation 前缀拼接（T-CHG-P1..P6）', () => {
    const created: Array<Record<string, unknown>> = [];

    beforeEach(() => {
      created.length = 0;
      vi.mocked(GitHubAccount.findOne).mockReturnValue(lean({ _id: ACCOUNT_ID }) as never);
      vi.mocked(GitHubInstallation.find).mockReturnValue(
        lean([{ repos: [{ fullName: 'User/Repo' }] }]) as never,
      );
      vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(lean(null) as never);
      vi.mocked(CloudHostSetupOperation.create).mockImplementation((async (doc: unknown) => {
        const value = doc as Record<string, unknown>;
        created.push(value);
        return { _id: 'op1', toObject: () => ({ _id: 'op1', ...value }) };
      }) as never);
    });

    it('T-CHG-P1: 前缀末尾斜杠 + User/Repo → 最终路径为前缀/仓库', async () => {
      const { service } = makeService();

      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: ' User/Repo ',
        targetPath: '/home/worker/workspace/',
      });

      expect(created[0]).toMatchObject({
        repoFullName: 'User/Repo',
        targetPath: '/home/worker/workspace/User/Repo',
      });
    });

    it('T-CHG-P1b: createSession=false 时 session 步骤初始化为 SKIPPED（多 Harness）', async () => {
      const { service } = makeService();

      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'User/Repo',
        targetPath: '/home/worker/workspace',
        createSession: false,
      });

      expect(created[0].steps).toEqual([
        { key: 'workload', status: 'PENDING', detail: null },
        { key: 'gitSetup', status: 'PENDING', detail: null },
        { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
      ]);
    });

    it('T-CHG-P1c: 缺省 createSession 保持 PENDING（单 Harness 旧行为）', async () => {
      const { service } = makeService();

      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'User/Repo',
        targetPath: '/home/worker/workspace',
      });

      expect(created[0].steps).toEqual([
        { key: 'workload', status: 'PENDING', detail: null },
        { key: 'gitSetup', status: 'PENDING', detail: null },
        { key: 'session', status: 'PENDING', detail: null },
      ]);
    });

    it('T-CHG-P1d: 默认前缀（迁移 008 后）拼出单层目录', async () => {
      const { service } = makeService();
      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'User/Repo',
        targetPath: '/home/worker/workspace',
      });
      expect(created[0].targetPath).toBe('/home/worker/workspace/User/Repo');
    });

    it('T-CHG-P7: ~ 前缀展开后落库为绝对路径', async () => {
      const { service } = makeService();
      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'User/Repo',
        targetPath: '~/workspace',
      });
      expect(created[0].targetPath).toBe('/home/worker/workspace/User/Repo');
    });

    it('T-CHG-P2/P3/P4: binding / 脚本 / 会话均使用 finalPath', async () => {
      vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
        lean({
          _id: 'op1',
          userId: USER_ID,
          tenantId: TENANT_ID,
          controllerId: CONTROLLER_ID,
          hostId: HOST_ID,
          containerId: CONTAINER_ID,
          accountId: ACCOUNT_ID,
          repoFullName: 'User/Repo',
          targetPath: '/home/worker/workspace/User/Repo',
          status: 'RUNNING',
          steps: [
            { key: 'workload', status: 'PENDING', detail: null },
            { key: 'gitSetup', status: 'PENDING', detail: null },
            { key: 'session', status: 'PENDING', detail: null },
          ],
        }) as never,
      );
      const { service, controllerClient, ensureWorkspace } = makeService();

      await (service as any).run('op1');

      expect(CloudHostGithubBinding.findOneAndUpdate).toHaveBeenCalledWith(
        { controllerId: CONTROLLER_ID, tenantId: TENANT_ID, repoFullName: 'User/Repo' },
        expect.objectContaining({
          $set: expect.objectContaining({
            tenantId: TENANT_ID,
            targetPath: '/home/worker/workspace/User/Repo',
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
      expect(controllerClient.startRuntimeScript).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { repoFullName: 'User/Repo', targetPath: '/home/worker/workspace/User/Repo' },
        }),
      );
      expect(ensureWorkspace).toHaveBeenCalledWith(
        CONTROLLER_ID,
        USER_ID,
        '/home/worker/workspace/User/Repo',
      );
    });

    it('T-CHG-P6: 非法前缀在创建前报错，不产生 operation', async () => {
      const { service } = makeService();

      await expect(
        service.createOperation({
          userId: USER_ID,
          controllerId: CONTROLLER_ID,
          accountId: ACCOUNT_ID,
          repoFullName: 'User/Repo',
          targetPath: 'root/workspace',
        }),
      ).rejects.toThrow('前缀地址必须以 / 或 ~ 开头');

      await expect(
        service.createOperation({
          userId: USER_ID,
          controllerId: CONTROLLER_ID,
          accountId: ACCOUNT_ID,
          repoFullName: 'User/Repo',
          targetPath: '/home/worker/../etc',
        }),
      ).rejects.toThrow('前缀地址不能包含 ..');

      await expect(
        service.createOperation({
          userId: USER_ID,
          controllerId: CONTROLLER_ID,
          accountId: ACCOUNT_ID,
          repoFullName: 'owner/..',
          targetPath: '/home/worker/workspace',
        }),
      ).rejects.toThrow('仓库格式应为 owner/repo');

      expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
    });
  });

  describe('Github 帐号锁定（T-CHG12..T-CHG14）', () => {
    const baseWorkload = {
      updateStep: vi.fn().mockResolvedValue(undefined),
      pollBatch: vi.fn().mockResolvedValue(undefined),
      fail: vi.fn().mockResolvedValue(undefined),
    };

    beforeEach(() => {
      vi.mocked(GitHubAccount.findOne).mockReturnValue(lean({ _id: ACCOUNT_ID }) as never);
      vi.mocked(GitHubInstallation.find).mockReturnValue(
        lean([{ repos: [{ fullName: 'owner/repo' }] }]) as never,
      );
      vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(lean(null) as never);
      vi.mocked(CloudHostSetupOperation.create).mockReturnValue({
        _id: 'op1',
        toObject: () => ({ _id: 'op1' }),
      } as never);
    });

    it('T-CHG12: 未锁定首绑 CAS 后创建 operation', async () => {
      vi.mocked(CloudHost.updateOne).mockResolvedValue({ matchedCount: 1 } as never);
      const host = {
        _id: HOST_ID,
        controllerId: CONTROLLER_ID,
        status: 'RUNNING',
        containerId: CONTAINER_ID,
      };
      const { service } = makeService({
        workloadService: { ...baseWorkload, requireCloudHost: vi.fn().mockResolvedValue(host) },
      });
      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      });
      expect(CloudHost.updateOne).toHaveBeenCalledWith(
        { _id: HOST_ID, githubAccountId: null },
        { $set: { githubAccountId: ACCOUNT_ID } },
      );
      expect(CloudHostSetupOperation.create).toHaveBeenCalled();
    });

    it('T-CHG13: 已锁定同帐号照常执行', async () => {
      const host = {
        _id: HOST_ID,
        controllerId: CONTROLLER_ID,
        status: 'RUNNING',
        containerId: CONTAINER_ID,
        githubAccountId: ACCOUNT_ID,
      };
      const { service } = makeService({
        workloadService: { ...baseWorkload, requireCloudHost: vi.fn().mockResolvedValue(host) },
      });
      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      });
      expect(CloudHostSetupOperation.create).toHaveBeenCalled();
    });

    it('T-CHG14: 已锁定异帐号拒绝且不创建 operation', async () => {
      vi.mocked(GitHubAccount.findOne).mockReturnValue(
        lean({ _id: '507f1f77bcf86cd799439099' }) as never,
      );
      const host = {
        _id: HOST_ID,
        controllerId: CONTROLLER_ID,
        status: 'RUNNING',
        containerId: CONTAINER_ID,
        githubAccountId: ACCOUNT_ID,
      };
      const { service } = makeService({
        workloadService: { ...baseWorkload, requireCloudHost: vi.fn().mockResolvedValue(host) },
      });
      await expect(
        service.createOperation({
          userId: USER_ID,
          controllerId: CONTROLLER_ID,
          accountId: '507f1f77bcf86cd799439099',
          repoFullName: 'owner/repo',
          targetPath: '/home/worker/workspace',
        }),
      ).rejects.toThrow('github account is locked');
      expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
    });

    it('T-CHG15: CAS 未命中时重读并按已锁定重判（并发首绑）', async () => {
      vi.mocked(CloudHost.updateOne).mockResolvedValue({ matchedCount: 0 } as never);
      vi.mocked(CloudHost.findById).mockReturnValue(
        lean({ githubAccountId: ACCOUNT_ID }) as never,
      );
      const host = {
        _id: HOST_ID,
        controllerId: CONTROLLER_ID,
        status: 'RUNNING',
        containerId: CONTAINER_ID,
      };
      const { service } = makeService({
        workloadService: { ...baseWorkload, requireCloudHost: vi.fn().mockResolvedValue(host) },
      });
      await service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      });
      expect(CloudHost.findById).toHaveBeenCalledWith(HOST_ID);
      expect(CloudHostSetupOperation.create).toHaveBeenCalled();
    });

    it('T-CHG16: 锁定帐号被删除时报归属错误且不解除锁定', async () => {
      vi.mocked(GitHubAccount.findOne).mockReturnValue(lean(null) as never);
      const host = {
        _id: HOST_ID,
        controllerId: CONTROLLER_ID,
        status: 'RUNNING',
        containerId: CONTAINER_ID,
        githubAccountId: ACCOUNT_ID,
      };
      const { service } = makeService({
        workloadService: { ...baseWorkload, requireCloudHost: vi.fn().mockResolvedValue(host) },
      });
      await expect(
        service.createOperation({
          userId: USER_ID,
          controllerId: CONTROLLER_ID,
          accountId: ACCOUNT_ID,
          repoFullName: 'owner/repo',
          targetPath: '/home/worker/workspace',
        }),
      ).rejects.toThrow('Github 账号不存在或不可用');
      expect(CloudHost.updateOne).not.toHaveBeenCalled();
      expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
    });
  });
});

describe('CloudHostGithubService 旧字段兼容 CAS', () => {
  it('initializeWorkspace 回填仅在 workingDirectoryId 与 workspaceId 均缺失时生效（旧行不覆盖）', async () => {
    vi.clearAllMocks();
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ installedWorkloads: [] }) }),
    } as never);
    vi.mocked(CloudHostSetupOperation.updateOne).mockResolvedValue({} as never);
    vi.mocked(CloudHost.updateOne).mockResolvedValue({} as never);
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({
      ...operation,
      steps: operation.steps.map((step) => ({ ...step })),
    }) } as never);
    const { service } = makeService();
    await (service as any).initializeWorkspace({ hostId: HOST_ID, controllerId: CONTROLLER_ID, userId: USER_ID }, '/home/worker/workspace/repo');
    const call = vi.mocked(CloudHost.updateOne).mock.calls.find(([filter]) => Boolean((filter as any).$and));
    expect(call).toBeTruthy();
    expect((call![0] as any).$and).toHaveLength(2);
    expect(JSON.stringify((call![0] as any).$and[1])).toContain('workspaceId');
  });
});

describe('Issue #845 github setup: unique conflicts, CAS retry and host visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    githubLogMock.info.mockReset();
    githubLogMock.warn.mockReset();
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ installedWorkloads: [] }) }),
    } as never);
    vi.mocked(CloudHost.updateOne).mockResolvedValue({ matchedCount: 1 } as never);
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ _id: HOST_ID })),
    } as never);
  });

  function setupCreateInputs() {
    vi.mocked(GitHubAccount.findOne).mockReturnValue(lean({ _id: ACCOUNT_ID }) as never);
    vi.mocked(GitHubInstallation.find).mockReturnValue(
      lean([{ repos: [{ fullName: 'owner/repo' }] }]) as never,
    );
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(lean(null) as never);
  }

  it('T-845-GH1: createOperation maps target 11000 to existing readable message without leaking E11000', async () => {
    setupCreateInputs();
    const duplicate = Object.assign(new Error('E11000 duplicate key error'), {
      code: 11000,
      keyPattern: { controllerId: 1, kind: 1 },
    });
    vi.mocked(CloudHostSetupOperation.create).mockRejectedValueOnce(duplicate);
    const { service } = makeService();

    const result = await service
      .createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      })
      .catch((err) => err);

    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe('该云容器正在执行 Github 项目设置');
    expect(result.message).not.toContain('E11000');
    expect(githubLogMock.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'setup-operation-retry-conflict',
        kind: 'githubSetup',
        reason: 'duplicate_running',
      }),
      expect.any(String),
    );
  });

  it('T-845-GH2: createOperation rethrows non-target duplicate key errors untouched', async () => {
    setupCreateInputs();
    const other = Object.assign(new Error('E11000 other unique index'), {
      code: 11000,
      keyPattern: { userId: 1 },
    });
    vi.mocked(CloudHostSetupOperation.create).mockRejectedValueOnce(other);
    const { service } = makeService();

    await expect(
      service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      }),
    ).rejects.toBe(other);
    expect(githubLogMock.info).not.toHaveBeenCalled();
  });

  it('T-845-GH3: createOperation maps index-name-only message and rethrows non-error', async () => {
    setupCreateInputs();
    vi.mocked(CloudHostSetupOperation.create).mockRejectedValueOnce(
      Object.assign(new Error('E11000 ... index: cloud_host_setup_github_running dup key'), {
        code: 11000,
      }),
    );
    const { service } = makeService();
    await expect(
      service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      }),
    ).rejects.toThrow('该云容器正在执行 Github 项目设置');

    setupCreateInputs();
    vi.mocked(CloudHostSetupOperation.create).mockRejectedValueOnce(new Error('plain failure'));
    await expect(
      service.createOperation({
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        accountId: ACCOUNT_ID,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
      }),
    ).rejects.toThrow('plain failure');
  });

  it('T-845-GH4: retry rejects non-FAILED, missing operation and invisible host with exact messages', async () => {
    const { service } = makeService();
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValueOnce(lean(null) as never);
    await expect(service.retry('op1', USER_ID)).rejects.toThrow('Operation not found');

    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValueOnce(
      lean({ ...operation, status: 'SUCCEEDED' }) as never,
    );
    await expect(service.retry('op1', USER_ID)).rejects.toThrow('仅失败的操作可以重试');

    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValueOnce(
      lean({ ...operation, status: 'FAILED' }) as never,
    );
    vi.mocked(CloudHost.findOne).mockReturnValueOnce({
      select: vi.fn().mockReturnValue(lean(null)),
    } as never);
    await expect(service.retry('op1', USER_ID)).rejects.toThrow('Operation not found');

    expect(CloudHostSetupOperation.findOneAndUpdate).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('T-845-GH5: retry atomically CAS FAILED -> RUNNING, preserves SUCCEEDED/SKIPPED and enqueues only winner', async () => {
    const failed = {
      ...operation,
      status: 'FAILED',
      error: 'old error',
      steps: [
        { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
        { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
        { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
      ],
    };
    const updated = {
      ...failed,
      status: 'RUNNING',
      error: null,
      steps: [
        { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
        { key: 'gitSetup', status: 'PENDING', detail: null },
        { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
      ],
    };
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(lean(failed) as never);
    vi.mocked(CloudHostSetupOperation.findOneAndUpdate).mockReturnValue(lean(updated) as never);
    const { service } = makeService();
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    const result = await service.retry('op1', USER_ID);

    expect(CloudHost.findOne).toHaveBeenCalledWith({ _id: HOST_ID, userId: USER_ID });
    expect(CloudHostSetupOperation.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'op1', status: 'FAILED', userId: USER_ID },
      {
        $set: {
          status: 'RUNNING',
          error: null,
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
            { key: 'gitSetup', status: 'PENDING', detail: null },
            { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
          ],
        },
      },
      { returnDocument: 'after' },
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith('op1');
    expect(result).toMatchObject({ id: 'op1', status: 'RUNNING' });
    expect(result.steps).toEqual(updated.steps);
    expect(CloudHostSetupOperation.updateOne).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.findById).not.toHaveBeenCalled();
  });

  it('T-845-GH6: retry CAS loser returns retry-only message, logs conflict and does not enqueue', async () => {
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(
      lean({ ...operation, status: 'FAILED' }) as never,
    );
    vi.mocked(CloudHostSetupOperation.findOneAndUpdate).mockReturnValue(lean(null) as never);
    const { service } = makeService();
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    await expect(service.retry('op1', USER_ID)).rejects.toThrow('仅失败的操作可以重试');
    expect(enqueue).not.toHaveBeenCalled();
    expect(githubLogMock.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'setup-operation-retry-conflict',
        opId: 'op1',
        kind: 'githubSetup',
        reason: 'concurrent_cas',
      }),
      expect.any(String),
    );
  });

  it('T-845-GH7: retry target 11000 maps to readable GitHub singleton message and keeps failed operation', async () => {
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(
      lean({ ...operation, status: 'FAILED' }) as never,
    );
    const duplicate = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
      keyPattern: { controllerId: 1, kind: 1 },
    });
    vi.mocked(CloudHostSetupOperation.findOneAndUpdate).mockReturnValueOnce({
      lean: vi.fn().mockRejectedValueOnce(duplicate),
    } as never);
    const { service } = makeService();
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    const err = await service.retry('op1', USER_ID).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('该云容器正在执行 Github 项目设置');
    expect(err.message).not.toContain('E11000');
    expect(enqueue).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.updateOne).not.toHaveBeenCalled();
    expect(githubLogMock.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'setup-operation-retry-conflict',
        opId: 'op1',
        kind: 'githubSetup',
        reason: 'duplicate_running',
      }),
      expect.any(String),
    );
  });

  it('T-845-GH8: retry rethrows non-target CAS errors untouched', async () => {
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(
      lean({ ...operation, status: 'FAILED' }) as never,
    );
    const other = Object.assign(new Error('E11000 non-target'), {
      code: 11000,
      keyPattern: { userId: 1 },
    });
    vi.mocked(CloudHostSetupOperation.findOneAndUpdate).mockReturnValueOnce({
      lean: vi.fn().mockRejectedValueOnce(other),
    } as never);
    const { service } = makeService();
    await expect(service.retry('op1', USER_ID)).rejects.toBe(other);
    expect(githubLogMock.info).not.toHaveBeenCalled();
  });
});

describe('CloudHostGithubService 额外工作负载校验（T-AG-NPF-GH0..GH4）', () => {
  const GITHUB_ID = '507f1f77bcf86cd7994390a1';
  const EXTRA_X = '507f1f77bcf86cd7994390a2';
  const EXTRA_Y = '507f1f77bcf86cd7994390a3';
  const UBUNTU_CONTAINER_ID = '507f1f77bcf86cd7994390a4';
  const NIXOS_CONTAINER_ID = '507f1f77bcf86cd7994390a5';
  const EXTRA_U = '507f1f77bcf86cd7994390a6';
  const EXTRA_H = '507f1f77bcf86cd7994390a7';
  const EXTRA_C = '507f1f77bcf86cd7994390a8';

  const allCatalogItems = [
    {
      id: UBUNTU_CONTAINER_ID,
      name: 'Ubuntu',
      displayName: 'Ubuntu',
      workloadKind: 'container',
      containerKey: 'ubuntu-container',
      dependsOnWorkloadIds: [],
      isPreset: true,
    },
    {
      id: NIXOS_CONTAINER_ID,
      name: 'NixOS',
      displayName: 'NixOS',
      workloadKind: 'container',
      containerKey: 'nixos-container',
      dependsOnWorkloadIds: [],
      isPreset: true,
    },
    {
      id: EXTRA_X,
      name: 'NixOS Tool',
      displayName: 'NixOS Tool',
      workloadKind: 'standard',
      dependsOnWorkloadIds: [NIXOS_CONTAINER_ID],
      presetKey: null,
    },
    {
      id: EXTRA_Y,
      name: 'Generic Tool',
      displayName: 'Generic Tool',
      workloadKind: 'standard',
      dependsOnWorkloadIds: [],
      presetKey: null,
    },
    {
      id: EXTRA_U,
      name: 'Ubuntu Tool',
      displayName: 'Ubuntu Tool',
      workloadKind: 'standard',
      dependsOnWorkloadIds: [UBUNTU_CONTAINER_ID],
      presetKey: null,
    },
    {
      id: EXTRA_H,
      name: 'Harness Tool',
      displayName: 'Harness Tool',
      workloadKind: 'harness',
      dependsOnWorkloadIds: [],
      presetKey: null,
    },
    {
      id: EXTRA_C,
      name: 'Container Visible',
      displayName: 'Container Visible',
      workloadKind: 'container',
      containerKey: 'custom-container',
      dependsOnWorkloadIds: [],
      presetKey: null,
    },
  ];
  const workloadById = new Map(
    allCatalogItems.map((item) => [item.id, item]),
  );

  const baseInput = {
    userId: USER_ID,
    controllerId: CONTROLLER_ID,
    accountId: ACCOUNT_ID,
    repoFullName: 'owner/repo',
    targetPath: '/home/worker/workspace',
  };

  function resetRepoMocks() {
    vi.clearAllMocks();
    vi.mocked(GitHubAccount.findOne).mockReturnValue(lean({ _id: ACCOUNT_ID }) as never);
    vi.mocked(GitHubInstallation.find).mockReturnValue(
      lean([{ repos: [{ fullName: 'owner/repo' }] }]) as never,
    );
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(CloudHostSetupOperation.create).mockImplementation((async (input: any) => ({
      _id: 'op-new',
      toObject: () => ({
        _id: 'op-new',
        ...input,
        steps: input.steps ?? [
          { key: 'workload', status: 'PENDING', detail: null },
          { key: 'gitSetup', status: 'PENDING', detail: null },
          { key: 'session', status: 'PENDING', detail: null },
        ],
      }),
    })) as never);
    vi.mocked(CloudHostSetupOperation.updateOne).mockResolvedValue({} as never);
    vi.mocked(CloudHost.updateOne).mockResolvedValue({ matchedCount: 1 } as never);
    vi.mocked(CloudHost.findById).mockReturnValue({
      select: vi.fn().mockReturnValue(lean(null)),
    } as never);
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ _id: HOST_ID })),
    } as never);
    vi.mocked(CloudHostGithubBinding.findOneAndUpdate).mockResolvedValue({} as never);
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue(lean({ installedWorkloads: [] })),
    } as never);
    githubLogMock.info.mockReset();
    githubLogMock.warn.mockReset();
  }

  function fixture(options: { containerKey?: string | null } = {}) {
    const host = {
      _id: HOST_ID,
      controllerId: CONTROLLER_ID,
      status: 'RUNNING',
      containerId: CONTAINER_ID,
      githubAccountId: null,
      tenantId: TENANT_ID,
      containerKey: options.containerKey === undefined ? 'nixos-container' : options.containerKey,
    };
    const workloadService = {
      requireCloudHost: vi.fn().mockResolvedValue(host),
      updateStep: vi.fn().mockResolvedValue(undefined),
      pollBatch: vi.fn().mockResolvedValue(undefined),
      fail: vi.fn().mockResolvedValue(undefined),
    };
    const controllerClient = {
      startRuntimeWorkload: vi.fn().mockResolvedValue({
        batchId: 'b1',
        items: [{ logId: 'l1', workloadId: GITHUB_ID, workloadName: 'Github (NixOS)' }],
      }),
      startRuntimeScript: vi.fn().mockResolvedValue({ batchId: 'b2', logId: 'l2' }),
    };
    const catalog = {
      findGithubPreset: vi.fn().mockResolvedValue({
        id: GITHUB_ID,
        name: 'Github (NixOS)',
        workloadKind: 'standard',
      }),
      findById: vi.fn(async (id: string) => workloadById.get(id) ?? null),
      listAllUnfiltered: vi.fn().mockResolvedValue(allCatalogItems),
    };
    const service = new CloudHostGithubService({
      workloadService: workloadService as never,
      controllerClient: controllerClient as never,
      catalog: catalog as never,
      createSession: vi.fn().mockResolvedValue({ id: 'session-1' }),
      ensureWorkspace: vi.fn().mockResolvedValue({ id: 'ws-1' }),
    });
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);
    return { service, workloadService, controllerClient, catalog, enqueue, host };
  }

  beforeEach(() => {
    resetRepoMocks();
  });

  it('T-AG-NPF-GH0: 未传/空 workloadIds 短路，不查 catalog 且 setupWorkloadIds=[]', async () => {
    for (const workloadIds of [undefined, []]) {
      resetRepoMocks();
      const { service, catalog, enqueue } = fixture();
      const op = await service.createOperation({
        ...baseInput,
        ...(workloadIds === undefined ? {} : { workloadIds }),
      });
      expect(op).toMatchObject({ id: 'op-new', kind: 'GITHUB_SETUP' });
      expect(CloudHostSetupOperation.create).toHaveBeenCalledWith(
        expect.objectContaining({ setupWorkloadIds: [] }),
      );
      expect(catalog.findGithubPreset).not.toHaveBeenCalled();
      expect(catalog.findById).not.toHaveBeenCalled();
      expect(catalog.listAllUnfiltered).not.toHaveBeenCalled();
      expect(enqueue).toHaveBeenCalledWith('op-new');
    }
  });

  it('T-AG-NPF-GH1: 非法/不存在/不可见/非 standard 统一拒绝且零副作用', async () => {
    const cases: Array<{ label: string; workloadIds: string[]; expectedFindById?: boolean }> = [
      { label: 'invalid object id', workloadIds: ['not-an-object-id'] },
      { label: 'missing', workloadIds: ['507f1f77bcf86cd7994390ff'], expectedFindById: true },
      { label: 'hidden/not visible', workloadIds: [EXTRA_U], expectedFindById: true },
      { label: 'harness', workloadIds: [EXTRA_H], expectedFindById: true },
      { label: 'container', workloadIds: [EXTRA_C], expectedFindById: true },
    ];
    for (const testCase of cases) {
      resetRepoMocks();
      const { service, controllerClient, catalog, enqueue } = fixture();
      if (testCase.label === 'hidden/not visible') {
        catalog.findById.mockImplementation(async (id: string) =>
          id === EXTRA_U ? null : (workloadById.get(id) ?? null),
        );
      }
      await expect(
        service.createOperation({ ...baseInput, workloadIds: testCase.workloadIds }),
        testCase.label,
      ).rejects.toThrow('工作负载不存在或不支持安装');
      expect(CloudHost.updateOne, testCase.label).not.toHaveBeenCalled();
      expect(CloudHostSetupOperation.create, testCase.label).not.toHaveBeenCalled();
      expect(enqueue, testCase.label).not.toHaveBeenCalled();
      expect(controllerClient.startRuntimeWorkload, testCase.label).not.toHaveBeenCalled();
      if (!testCase.expectedFindById) {
        expect(catalog.findById, testCase.label).not.toHaveBeenCalled();
        expect(catalog.listAllUnfiltered, testCase.label).not.toHaveBeenCalled();
      }
    }
  });

  it('T-AG-NPF-GH2: 跨镜像不兼容逐字拒绝且零副作用（NixOS↔Ubuntu 双向），通用/兼容通过', async () => {
    const nixos = fixture({ containerKey: 'nixos-container' });
    await expect(
      nixos.service.createOperation({ ...baseInput, workloadIds: [EXTRA_U] }),
    ).rejects.toThrow('workload is incompatible with selected container: Ubuntu Tool');
    expect(CloudHost.updateOne).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
    expect(nixos.enqueue).not.toHaveBeenCalled();
    expect(nixos.controllerClient.startRuntimeWorkload).not.toHaveBeenCalled();

    resetRepoMocks();
    const ubuntu = fixture({ containerKey: 'ubuntu-container' });
    await expect(
      ubuntu.service.createOperation({ ...baseInput, workloadIds: [EXTRA_X] }),
    ).rejects.toThrow('workload is incompatible with selected container: NixOS Tool');
    expect(CloudHost.updateOne).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
    expect(ubuntu.enqueue).not.toHaveBeenCalled();

    resetRepoMocks();
    const compatible = fixture({ containerKey: 'nixos-container' });
    await compatible.service.createOperation({
      ...baseInput,
      workloadIds: [EXTRA_X, EXTRA_Y],
    });
    expect(CloudHost.updateOne).toHaveBeenCalledWith(
      { _id: HOST_ID, githubAccountId: null },
      { $set: { githubAccountId: ACCOUNT_ID } },
    );
    expect(CloudHostSetupOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({ setupWorkloadIds: [EXTRA_X, EXTRA_Y] }),
    );
    expect(compatible.enqueue).toHaveBeenCalled();
  });

  it('T-AG-NPF-GH3: setupWorkloadIds 去重保序并排除固定 Github 预设 ID', async () => {
    const { service, catalog, enqueue } = fixture({ containerKey: 'nixos-container' });
    await service.createOperation({
      ...baseInput,
      workloadIds: [GITHUB_ID, EXTRA_X, EXTRA_Y, EXTRA_X, '', EXTRA_Y],
    });
    expect(CloudHostSetupOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({ setupWorkloadIds: [EXTRA_X, EXTRA_Y] }),
    );
    const queriedIds = catalog.findById.mock.calls.map((call) => call[0]);
    expect(queriedIds).toEqual([EXTRA_X, EXTRA_Y]);
    expect(queriedIds).not.toContain(GITHUB_ID);
    expect(enqueue).toHaveBeenCalledWith('op-new');
  });

  it('T-AG-NPF-GH4: runWorkloadStep 安装前再次全量校验，失败不产生部分安装', async () => {
    const { service, workloadService, controllerClient } = fixture({
      containerKey: 'nixos-container',
    });
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({ ...operation, setupWorkloadIds: [EXTRA_U] }) as never,
    );
    vi.mocked(CloudHost.findById).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ containerKey: 'nixos-container' })),
    } as never);

    await (service as any).run('op1');

    expect(controllerClient.startRuntimeWorkload).not.toHaveBeenCalled();
    expect(workloadService.updateStep).not.toHaveBeenCalled();
    expect(workloadService.fail).toHaveBeenCalledWith(
      'op1',
      'workload is incompatible with selected container: Ubuntu Tool',
      'workload',
    );
  });

  it('T-AG-NPF-GH4b: runWorkloadStep 对非 standard/不可见存量 extra 同样安装前失败', async () => {
    const { service, workloadService, controllerClient, catalog } = fixture({
      containerKey: 'nixos-container',
    });
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({ ...operation, setupWorkloadIds: [EXTRA_H] }) as never,
    );
    vi.mocked(CloudHost.findById).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ containerKey: 'nixos-container' })),
    } as never);

    await (service as any).run('op1');

    expect(catalog.findById).toHaveBeenCalledWith(EXTRA_H, TENANT_ID);
    expect(controllerClient.startRuntimeWorkload).not.toHaveBeenCalled();
    expect(workloadService.updateStep).not.toHaveBeenCalled();
    expect(workloadService.fail).toHaveBeenCalledWith(
      'op1',
      '工作负载不存在或不支持安装',
      'workload',
    );
  });
});
