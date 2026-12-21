import { beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  getSummariesByIds: vi.fn(),
  findByIdsForLoader: vi.fn(),
  countActiveSessionsByControllerIds: vi.fn(),
  cloudContainerFind: vi.fn(),
  cloudHostFind: vi.fn(),
}));

vi.mock('../../services/cloud-storage-service.js', () => ({
  cloudStorageService: { getSummariesByIds: mocks.getSummariesByIds },
}));
vi.mock('../../services/working-directory.js', () => ({
  workingDirectoryService: { findByIdsForLoader: mocks.findByIdsForLoader },
}));
vi.mock('../../services/cloud-host-service.js', () => ({
  cloudHostService: {
    countActiveSessionsByControllerIds: mocks.countActiveSessionsByControllerIds,
  },
}));
vi.mock('../../models/cloud-container.js', () => ({
  CloudContainer: { find: mocks.cloudContainerFind },
}));
vi.mock('../../models/cloud-host.js', () => ({
  CloudHost: { find: mocks.cloudHostFind },
}));

import {
  createCloudHostLoaders,
  getCloudHostLoaders,
  type CloudHostLoaders,
} from './cloud-host-loaders.js';
import { runWithWorkspace, type WorkspaceContext } from '../../services/workspace-context.js';

function queryChain(value: unknown) {
  const query: Record<string, unknown> = {
    lean: vi.fn().mockResolvedValue(value),
  };
  query.select = vi.fn(() => query);
  query.sort = vi.fn(() => query);
  return query;
}

const ID1 = '507f1f77bcf86cd799439011';
const ID2 = '507f1f77bcf86cd799439012';
const ID3 = '507f1f77bcf86cd799439013';
const CTRL1 = '507f1f77bcf86cd799439021';
const CTRL2 = '507f1f77bcf86cd799439022';
const USER = '507f1f77bcf86cd799439031';
const USER2 = '507f1f77bcf86cd799439032';
const TENANT = '507f1f77bcf86cd799439041';
const WS = '507f1f77bcf86cd799439051';

const workspaceContext: WorkspaceContext = {
  id: WS,
  tenantId: TENANT,
  type: 'normal',
  role: 'developer',
  readOnly: false,
  globalWorkspaceId: WS,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSummariesByIds.mockResolvedValue(new Map());
  mocks.findByIdsForLoader.mockResolvedValue(new Map());
  mocks.countActiveSessionsByControllerIds.mockResolvedValue(new Map());
  mocks.cloudContainerFind.mockReturnValue(queryChain([]) as never);
  mocks.cloudHostFind.mockReturnValue(queryChain([]) as never);
});

describe('cloud-host-loaders（T-CHLP-LOAD1~8）', () => {
  it('T-CHLP-LOAD1: hostStorage 同 tick 去重合并单次批量，隐藏 currentArchive；缺失为 null', async () => {
    mocks.getSummariesByIds.mockResolvedValue(
      new Map([
        [ID1, { summary: { id: ID1, name: 's1', sizeGi: 10, status: 'ARCHIVED', usageBytes: 100 }, hasCurrentArchive: true }],
        [ID2, { summary: { id: ID2, name: 's2', sizeGi: 20, status: 'IDLE', usageBytes: null }, hasCurrentArchive: false }],
      ]),
    );
    const loaders = createCloudHostLoaders({ userId: USER });
    const results = await Promise.all([
      loaders.hostStorage.load(ID1),
      loaders.hostStorage.load(ID2),
      loaders.hostStorage.load(ID1),
      loaders.hostStorage.load(ID3),
    ]);

    expect(mocks.getSummariesByIds).toHaveBeenCalledTimes(1);
    expect(mocks.getSummariesByIds).toHaveBeenCalledWith([ID1, ID2, ID3]);
    expect(results[0]).toEqual({
      summary: { id: ID1, name: 's1', sizeGi: 10, status: 'ARCHIVED', usageBytes: 100 },
      hasCurrentArchive: true,
    });
    expect(results[0]?.summary).not.toHaveProperty('currentArchive');
    expect(results[1]?.hasCurrentArchive).toBe(false);
    expect(results[3]).toBeNull();
  });

  it('T-CHLP-LOAD2: 单类加载器失败降级且不拖垮其他加载器', async () => {
    mocks.getSummariesByIds.mockRejectedValue(new Error('mongo down'));
    mocks.findByIdsForLoader.mockResolvedValue(
      new Map([[ID2, { id: ID2, path: '/work', userId: USER, controllerId: CTRL1 }]]),
    );
    mocks.countActiveSessionsByControllerIds.mockResolvedValue(new Map([[CTRL1, 4]]));
    const loaders = createCloudHostLoaders({ userId: USER });

    await expect(loaders.hostStorage.load(ID1)).resolves.toBeNull();
    await expect(loaders.workingDirectory.load(ID2)).resolves.toMatchObject({ path: '/work' });
    await expect(loaders.activeSessionCount.load(CTRL1)).resolves.toBe(4);
  });

  it('T-CHLP-LOAD3: containerAgentGearVersion 批量查询、去重、无效 id 直接 null', async () => {
    mocks.cloudContainerFind.mockReturnValue(
      queryChain([
        { _id: ID1, agentGearVersion: '2.19.0' },
        { _id: ID2, agentGearVersion: null },
      ]) as never,
    );
    const loaders = createCloudHostLoaders({ userId: USER });
    const results = await Promise.all([
      loaders.containerAgentGearVersion.load(ID1),
      loaders.containerAgentGearVersion.load(ID2),
      loaders.containerAgentGearVersion.load(ID3),
      loaders.containerAgentGearVersion.load('bad-id'),
    ]);

    expect(mocks.cloudContainerFind).toHaveBeenCalledTimes(1);
    expect(mocks.cloudContainerFind).toHaveBeenCalledWith({
      _id: { $in: [new mongoose.Types.ObjectId(ID1), new mongoose.Types.ObjectId(ID2), new mongoose.Types.ObjectId(ID3)] },
    });
    expect(results).toEqual(['2.19.0', null, null, null]);
  });

  it('T-CHLP-LOAD4: workloadInstalling 按 hostId 批量取 initializing 最新一条', async () => {
    mocks.cloudContainerFind.mockReturnValue(
      queryChain([
        { hostId: ID1, currentWorkloadName: 'w-new' },
        { hostId: ID1, currentWorkloadName: 'w-old' },
        { hostId: ID2, currentWorkloadName: 'w2' },
      ]) as never,
    );
    const loaders = createCloudHostLoaders({ userId: USER });
    const results = await Promise.all([
      loaders.workloadInstalling.load(ID1),
      loaders.workloadInstalling.load(ID2),
      loaders.workloadInstalling.load(ID3),
    ]);

    expect(mocks.cloudContainerFind).toHaveBeenCalledTimes(1);
    expect(mocks.cloudContainerFind).toHaveBeenCalledWith({
      hostId: { $in: [ID1, ID2, ID3] },
      status: 'initializing',
    });
    expect(results).toEqual(['w-new', 'w2', null]);
  });

  it('T-CHLP-LOAD5: workingDirectory 批量单次读取，缺失为 null', async () => {
    mocks.findByIdsForLoader.mockResolvedValue(
      new Map([[ID1, { id: ID1, path: '/work/a', controllerId: CTRL1, userId: USER }]]),
    );
    const loaders = createCloudHostLoaders({ userId: USER });
    const results = await Promise.all([
      loaders.workingDirectory.load(ID1),
      loaders.workingDirectory.load(ID2),
    ]);
    expect(mocks.findByIdsForLoader).toHaveBeenCalledTimes(1);
    expect(mocks.findByIdsForLoader).toHaveBeenCalledWith([ID1, ID2]);
    expect(results[0]).toMatchObject({ path: '/work/a' });
    expect(results[1]).toBeNull();
  });

  it('T-CHLP-LOAD6: controllerCloudHost 批量查询并应用工作区/用户可见性过滤', async () => {
    const hostDoc = { _id: ID1, controllerId: CTRL1, status: 'RUNNING', name: 'host' };
    mocks.cloudHostFind.mockReturnValue(queryChain([hostDoc]) as never);

    const loaders = createCloudHostLoaders({ userId: USER });
    const results = await runWithWorkspace(workspaceContext, () =>
      Promise.all([
        loaders.controllerCloudHost.load(CTRL1),
        loaders.controllerCloudHost.load(CTRL2),
      ]),
    );

    expect(mocks.cloudHostFind).toHaveBeenCalledTimes(1);
    const [filter] = mocks.cloudHostFind.mock.calls[0];
    expect(filter).toEqual({
      controllerId: { $in: [new mongoose.Types.ObjectId(CTRL1), new mongoose.Types.ObjectId(CTRL2)] },
      deletedAt: null,
    });
    expect(results).toEqual([hostDoc, null]);
  });

  it('T-CHLP-LOAD6b: 无工作区上下文时 controllerCloudHost 查询保留 userId 归属过滤', async () => {
    const loaders = createCloudHostLoaders({ userId: USER });
    await loaders.controllerCloudHost.load(CTRL1);
    expect(mocks.cloudHostFind).toHaveBeenCalledWith({
      controllerId: { $in: [new mongoose.Types.ObjectId(CTRL1)] },
      userId: USER,
      deletedAt: null,
    });
  });

  it('T-CHLP-LOAD7: activeSessionCount 批量聚合一次，映射缺失为 0，失败降级 0', async () => {
    mocks.countActiveSessionsByControllerIds.mockResolvedValue(new Map([[CTRL1, 3]]));
    const loaders = createCloudHostLoaders({ userId: USER });
    const results = await Promise.all([
      loaders.activeSessionCount.load(CTRL1),
      loaders.activeSessionCount.load(CTRL2),
    ]);
    expect(mocks.countActiveSessionsByControllerIds).toHaveBeenCalledTimes(1);
    expect(mocks.countActiveSessionsByControllerIds).toHaveBeenCalledWith(
      [CTRL1, CTRL2],
      USER,
    );
    expect(results).toEqual([3, 0]);

    mocks.countActiveSessionsByControllerIds.mockRejectedValueOnce(new Error('aggregate failed'));
    await expect(loaders.activeSessionCount.load(CTRL2)).resolves.toBe(0);
  });

  it('T-CHLP-LOAD8: 加载器按请求实例隔离，闭包绑定 userId；context 惰性挂载同请求复用', async () => {
    mocks.countActiveSessionsByControllerIds.mockResolvedValue(new Map());
    const first = createCloudHostLoaders({ userId: USER });
    const second = createCloudHostLoaders({ userId: USER2 });

    await first.activeSessionCount.load(CTRL1);
    await second.activeSessionCount.load(CTRL1);
    expect(mocks.countActiveSessionsByControllerIds).toHaveBeenCalledTimes(2);
    expect(mocks.countActiveSessionsByControllerIds).toHaveBeenNthCalledWith(1, [CTRL1], USER);
    expect(mocks.countActiveSessionsByControllerIds).toHaveBeenNthCalledWith(2, [CTRL1], USER2);

    const contextA: { currentUser: { id: string }; cloudHostLoaders?: CloudHostLoaders } = {
      currentUser: { id: USER },
    };
    const contextB: { currentUser: { id: string }; cloudHostLoaders?: CloudHostLoaders } = {
      currentUser: { id: USER2 },
    };
    const loadersA = getCloudHostLoaders(contextA as never, USER);
    expect(getCloudHostLoaders(contextA as never, USER)).toBe(loadersA);
    const loadersB = getCloudHostLoaders(contextB as never, USER2);
    expect(loadersB).not.toBe(loadersA);
    expect(contextA.cloudHostLoaders).toBe(loadersA);
    expect(contextB.cloudHostLoaders).toBe(loadersB);
  });
});
