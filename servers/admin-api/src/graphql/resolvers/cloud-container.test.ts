import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';
import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

vi.mock('../../services/cloud-controller-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/cloud-controller-client.js')>();
  return {
    ...actual,
    cloudControllerClient: { list: vi.fn(), start: vi.fn(), destroy: vi.fn() },
  };
});

vi.mock('../../models/cloud-container.js', () => ({
  findStoredCloudContainers: vi.fn(),
}));

vi.mock('../../services/cloud-workload.js', () => ({
  cloudWorkloadService: { getByIds: vi.fn(), list: vi.fn(), findContainerByKey: vi.fn() },
}));

// 费用中心：默认账户由 account-service 提供（测试固定为 acct-1）
vi.mock('../../services/billing/account-service.js', () => ({
  accountService: {
    getOrCreate: vi.fn(async () => ({ id: 'acct-1' })),
    getById: vi.fn(async () => ({ id: 'acct-1' })),
  },
}));

import {
  cloudControllerClient,
  ControlPlaneUnavailableError,
} from '../../services/cloud-controller-client.js';
import { findStoredCloudContainers } from '../../models/cloud-container.js';
import { cloudWorkloadService } from '../../services/cloud-workload.js';
import { accountService } from '../../services/billing/account-service.js';
import type { AdminAuthContext } from './auth.js';

/**
 * 注入 createTestLogger：在被测模块加载前拦截 `rootLogger.child(...)`，把降级告警写入
 * 内存 sink，断言 `records` 的结构化字段（`msg`/`component` 等，见 contracts/observability.md）。
 */
const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const { cloudContainerResolvers } = await import('./cloud-container.js');
childSpy.mockRestore();

// 每次调用返回全新 context：loadContainers 在 context 上做请求级 memo，
// 复用同一对象会使缓存跨用例泄漏（也正因如此，列表与 controlPlane 必须同 context 断言）。
function good(): AdminAuthContext {
  return { currentAdmin: { id: 'a1', username: 'admin', mustChangePassword: false } };
}
function locked(): AdminAuthContext {
  return { currentAdmin: { id: 'a1', username: 'admin', mustChangePassword: true } };
}
function anon(): AdminAuthContext {
  return { currentAdmin: null };
}

const Query = cloudContainerResolvers.Query as any;
const Mutation = cloudContainerResolvers.Mutation as any;
const CloudContainer = cloudContainerResolvers.CloudContainer as any;

const container = {
  id: 'c1',
  name: 'zag-worker-abc123',
  status: 'ONLINE',
  purpose: 'IDLE',
  refId: null,
  createdAt: '2026-10-14T00:00:00.000Z',
  connectedAt: '2026-10-14T00:01:00.000Z',
  exitedAt: null,
  exitReason: null,
  workloadIds: [],
  currentWorkloadName: null,
};

const storedDoc = {
  _id: { toString: () => 'c9' },
  name: 'zag-worker-old',
  status: 'online',
  purpose: 'idle',
  refId: null,
  createdAt: new Date('2026-10-13T00:00:00.000Z'),
  connectedAt: null,
  exitedAt: null,
  exitReason: null,
};

describe('cloudContainerResolvers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testLog.reset();
    (cloudWorkloadService.list as any).mockResolvedValue([]);
    (cloudWorkloadService.findContainerByKey as any).mockResolvedValue(null);
  });

  describe('guard (T-IA5)', () => {
    it('rejects anonymous list access', async () => {
      await expect(Query.adminCloudContainers({}, {}, anon())).rejects.toThrow('Not authenticated');
    });

    it('rejects list access before password change', async () => {
      await expect(Query.adminCloudContainers({}, {}, locked())).rejects.toThrow('MUST_CHANGE_PASSWORD');
    });

    it('rejects anonymous start access', async () => {
      await expect(Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, anon())).rejects.toThrow(
        'Not authenticated',
      );
    });

    it('rejects destroy access before password change', async () => {
      await expect(Mutation.adminDestroyCloudContainer({}, { id: 'c1' }, locked())).rejects.toThrow(
        'MUST_CHANGE_PASSWORD',
      );
    });
  });

  describe('adminCloudContainers (T-IA1/T-IA2)', () => {
    it('T-IA1: proxies the internal API and returns contract-shaped containers', async () => {
      (cloudControllerClient.list as any).mockResolvedValue([container]);

      await expect(Query.adminCloudContainers({}, {}, good())).resolves.toEqual([container]);
      expect(cloudControllerClient.list).toHaveBeenCalledTimes(1);
      expect(findStoredCloudContainers).not.toHaveBeenCalled();
    });

    it('T-IA2: degrades to stored Mongo state when the control plane is unreachable', async () => {
      (cloudControllerClient.list as any).mockRejectedValue(new ControlPlaneUnavailableError('down'));
      (findStoredCloudContainers as any).mockResolvedValue([storedDoc]);

      const result = await Query.adminCloudContainers({}, {}, good());

      expect(findStoredCloudContainers).toHaveBeenCalledTimes(1);
      expect(result).toEqual([
        {
          id: 'c9',
          name: 'zag-worker-old',
          status: 'ONLINE',
          purpose: 'IDLE',
          refId: null,
          createdAt: '2026-10-13T00:00:00.000Z',
          connectedAt: null,
          exitedAt: null,
          exitReason: null,
          workloadIds: [],
          currentWorkloadName: null,
          billingAccountId: null,
          billingStartedAt: null,
          specId: null,
          specName: null,
          specCpu: null,
          specMemoryGi: null,
          specEphemeralStorageGi: null,
          installedWorkloads: [],
          containerKey: null,
          image: null,
        },
      ]);
      // 断言型日志迁移：降级告警落 records（结构化字段而非拼接字符串）
      const warnRecords = testLog.records.filter((record) => record.level === 'warn');
      expect(warnRecords).toHaveLength(1);
      expect(warnRecords[0]!.component).toBe('cloud-container');
      expect(warnRecords[0]!.msg).toContain('降级读取 Mongo 落库状态');
    });

    it('does not degrade on non control-plane errors', async () => {
      (cloudControllerClient.list as any).mockRejectedValue(new Error('bad gateway'));
      await expect(Query.adminCloudContainers({}, {}, good())).rejects.toThrow('bad gateway');
      expect(findStoredCloudContainers).not.toHaveBeenCalled();
    });
  });

  describe('adminCloudContainerControlPlane 与降级事件硬耦合 (P1)', () => {
    it('online=true when the list is served by the control plane', async () => {
      (cloudControllerClient.list as any).mockResolvedValue([container]);
      const context = good();

      await expect(Query.adminCloudContainers({}, {}, context)).resolves.toEqual([container]);
      await expect(Query.adminCloudContainerControlPlane({}, {}, context)).resolves.toEqual({
        online: true,
        message: null,
      });
      // 同一次查询共享一次加载
      expect(cloudControllerClient.list).toHaveBeenCalledTimes(1);
    });

    it('online=false with the offline hint whenever THIS list degraded (same context)', async () => {
      // 模拟控制面「可达但变慢」：list 触发超时降级
      (cloudControllerClient.list as any).mockRejectedValue(new ControlPlaneUnavailableError('timeout'));
      (findStoredCloudContainers as any).mockResolvedValue([storedDoc]);

      const context = good();
      const containers = await Query.adminCloudContainers({}, {}, context);
      const controlPlane = await Query.adminCloudContainerControlPlane({}, {}, context);

      expect(containers).toHaveLength(1);
      expect(controlPlane).toEqual({ online: false, message: '控制面离线' });
      // 共享同一次加载：list 与降级读各只发生一次，不存在两套状态
      expect(cloudControllerClient.list).toHaveBeenCalledTimes(1);
      expect(findStoredCloudContainers).toHaveBeenCalledTimes(1);
    });

    it('online=false even if controlPlane is resolved before the list field', async () => {
      (cloudControllerClient.list as any).mockRejectedValue(new ControlPlaneUnavailableError('timeout'));
      (findStoredCloudContainers as any).mockResolvedValue([storedDoc]);

      const context = good();
      // 字段执行顺序不保证：controlPlane 先执行也应得到 online=false
      await expect(Query.adminCloudContainerControlPlane({}, {}, context)).resolves.toEqual({
        online: false,
        message: '控制面离线',
      });
      await expect(Query.adminCloudContainers({}, {}, context)).resolves.toHaveLength(1);
    });

    it('rejects anonymous control-plane access', async () => {
      await expect(Query.adminCloudContainerControlPlane({}, {}, anon())).rejects.toThrow('Not authenticated');
    });
  });

  describe('adminStartCloudContainer (T-IA3/T-IA6)', () => {
    it('T-IA3: proxies IDLE to the internal API with default Ubuntu fallback options and warn', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);

      await expect(Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, good())).resolves.toEqual(container);
      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        [],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
      expect(cloudWorkloadService.findContainerByKey).toHaveBeenCalledWith('ubuntu-container');
      const warn = testLog.records.find(
        (record) => record.event === 'admin-default-container-image-fallback',
      );
      expect(warn).toMatchObject({
        level: 'warn',
        component: 'cloud-container',
        containerKey: 'ubuntu-container',
        reason: 'container_missing',
      });
    });

    it('T-W7: passes the selected workloadIds through to the internal API (no plan)', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue([
        { id: 'w1', name: 'w1', workloadKind: 'STANDARD', containerKey: null, paramSchema: [], dependsOnWorkloadIds: [] },
        { id: 'w2', name: 'w2', workloadKind: 'STANDARD', containerKey: null, paramSchema: [], dependsOnWorkloadIds: [] },
      ]);

      await Mutation.adminStartCloudContainer({}, { purpose: 'IDLE', workloadIds: ['w2', 'w1'] }, good());

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        ['w2', 'w1'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('PRD §3.5: 冻结账户拒绝启动容器并给出明确提示', async () => {
      (accountService.getOrCreate as any).mockResolvedValueOnce({
        id: 'acct-1',
        status: 'frozen',
      });
      await expect(
        Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, good()),
      ).rejects.toThrow(/账户已冻结/);
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('degrades stored harness document to purpose HARNESS (same mapper as online path)', async () => {
      (cloudControllerClient.list as any).mockRejectedValue(new ControlPlaneUnavailableError('down'));
      (findStoredCloudContainers as any).mockResolvedValue([
        { ...storedDoc, purpose: 'harness' },
      ]);

      const result = await Query.adminCloudContainers({}, {}, good());

      expect(result[0]).toMatchObject({ id: 'c9', purpose: 'HARNESS' });
    });

    it('rejects non-IDLE purposes with a clear message and never calls the control plane', async () => {
      await expect(Mutation.adminStartCloudContainer({}, { purpose: 'HARNESS' }, good())).rejects.toThrow(
        '该任务类型暂未开放',
      );
      await expect(Mutation.adminStartCloudContainer({}, { purpose: 'WORKFLOW' }, good())).rejects.toThrow(
        '该任务类型暂未开放',
      );
      await expect(Mutation.adminStartCloudContainer({}, { purpose: 'SESSION' }, good())).rejects.toThrow(
        '该任务类型暂未开放',
      );
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('T-IA6: maps CONTROL_PLANE_UNAVAILABLE on start', async () => {
      (cloudControllerClient.start as any).mockRejectedValue(new ControlPlaneUnavailableError('down'));

      let captured: GraphQLError | undefined;
      try {
        await Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, good());
      } catch (err) {
        captured = err as GraphQLError;
      }
      expect(captured).toBeInstanceOf(GraphQLError);
      expect(captured?.extensions.code).toBe('CONTROL_PLANE_UNAVAILABLE');
    });

    it('propagates other start errors verbatim', async () => {
      (cloudControllerClient.start as any).mockRejectedValue(new Error('创建 Job 失败'));
      await expect(Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, good())).rejects.toThrow('创建 Job 失败');
    });

    it('T-W11: resolves workloads into a plan + derived workloadIds', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue([
        {
          id: 'w2',
          paramSchema: [
            { key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '22' },
          ],
          dependsOnWorkloadIds: [],
        },
      ]);

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloads: [{ workloadId: 'w2', params: { version: '20' } }] },
        good(),
      );

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        [{ workloadId: 'w2', params: { version: '20' }, implicit: false, required: false }],
        ['w2'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('T-W11: expands implicit dependencies (Aspire → Docker → .NET) in topological order', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue([
        { id: 'docker', paramSchema: [], dependsOnWorkloadIds: [] },
        { id: 'dotnet', paramSchema: [], dependsOnWorkloadIds: [] },
        { id: 'aspire', paramSchema: [], dependsOnWorkloadIds: ['docker', 'dotnet'] },
      ]);

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloads: [{ workloadId: 'aspire' }] },
        good(),
      );

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        [
          { workloadId: 'docker', params: {}, implicit: true, required: false },
          { workloadId: 'dotnet', params: {}, implicit: true, required: false },
          { workloadId: 'aspire', params: {}, implicit: false, required: false },
        ],
        ['docker', 'dotnet', 'aspire'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('T-CCL1: passes explicit required through and defaults others to false', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue([
        { id: 'docker', paramSchema: [], dependsOnWorkloadIds: [] },
        { id: 'dotnet', paramSchema: [], dependsOnWorkloadIds: [] },
        { id: 'aspire', paramSchema: [], dependsOnWorkloadIds: ['docker', 'dotnet'] },
      ]);

      await Mutation.adminStartCloudContainer(
        {},
        {
          purpose: 'IDLE',
          workloads: [{ workloadId: 'aspire', required: true }, { workloadId: 'dotnet' }],
        },
        good(),
      );

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        [
          { workloadId: 'docker', params: {}, implicit: true, required: false },
          { workloadId: 'dotnet', params: {}, implicit: false, required: false },
          { workloadId: 'aspire', params: {}, implicit: false, required: true },
        ],
        ['docker', 'dotnet', 'aspire'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('T-CCL1: treats a non-boolean required as false (only === true wins)', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue([
        { id: 'w1', paramSchema: [], dependsOnWorkloadIds: [] },
      ]);

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloads: [{ workloadId: 'w1', required: 'yes' as unknown as boolean }] },
        good(),
      );

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        [{ workloadId: 'w1', params: {}, implicit: false, required: false }],
        ['w1'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('T-W12: rejects providing both workloadIds and workloads', async () => {
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloadIds: ['w1'], workloads: [{ workloadId: 'w2' }] },
          good(),
        ),
      ).rejects.toThrow('workloadIds and workloads cannot both be provided');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('rejects duplicate workload selections', async () => {
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloads: [{ workloadId: 'w2' }, { workloadId: 'w2' }] },
          good(),
        ),
      ).rejects.toThrow('duplicate workload selection');
      expect(cloudWorkloadService.list).not.toHaveBeenCalled();
    });

    it('maps missing workload definitions to a clear error', async () => {
      (cloudWorkloadService.list as any).mockResolvedValue([]);
      await expect(
        Mutation.adminStartCloudContainer({}, { purpose: 'IDLE', workloads: [{ workloadId: 'ghost' }] }, good()),
      ).rejects.toThrow('workload not found');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });
  });

  describe('adminStartCloudContainer image resolution & compatibility', () => {
    const ubuntuContainer = {
      id: 'ubuntu',
      name: 'Ubuntu',
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
      containerImage: 'registry.example.test/ubuntu:v2',
      paramSchema: [],
      dependsOnWorkloadIds: [],
    };
    const nixosContainer = {
      id: 'nixos',
      name: 'NixOS',
      workloadKind: 'CONTAINER',
      containerKey: 'nixos-container',
      containerImage: 'registry.example.test/nixos:v1',
      paramSchema: [],
      dependsOnWorkloadIds: [],
    };
    const ubuntuTool = {
      id: 'ubuntu-tool',
      name: 'Ubuntu Tool',
      workloadKind: 'STANDARD',
      containerKey: null,
      paramSchema: [],
      dependsOnWorkloadIds: ['ubuntu'],
    };
    const nixosTool = {
      id: 'nixos-tool',
      name: 'NixOS Tool',
      workloadKind: 'STANDARD',
      containerKey: null,
      paramSchema: [],
      dependsOnWorkloadIds: ['nixos'],
    };
    const generic = {
      id: 'generic',
      name: 'Generic',
      workloadKind: 'STANDARD',
      containerKey: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
    };
    const definitions = [
      ubuntuContainer,
      nixosContainer,
      ubuntuTool,
      nixosTool,
      generic,
    ];

    it('resolves the default ubuntu-container image dynamically and persists containerKey', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.findContainerByKey as any).mockResolvedValue(ubuntuContainer);

      await Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, good());

      expect(cloudWorkloadService.findContainerByKey).toHaveBeenCalledWith('ubuntu-container');
      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        [],
        'acct-1',
        { image: 'registry.example.test/ubuntu:v2', containerKey: 'ubuntu-container' },
      );
      expect(testLog.records.some((r) => r.event === 'admin-default-container-image-fallback')).toBe(false);
    });

    it('falls back to containerKey-only options with structured warn when ubuntu-container has no image', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.findContainerByKey as any).mockResolvedValue({
        ...ubuntuContainer,
        containerImage: null,
      });

      await Mutation.adminStartCloudContainer({}, { purpose: 'IDLE' }, good());

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        [],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
      const warn = testLog.records.find(
        (record) => record.event === 'admin-default-container-image-fallback',
      );
      expect(warn).toMatchObject({
        level: 'warn',
        component: 'cloud-container',
        containerKey: 'ubuntu-container',
        reason: 'image_missing',
      });
      expect(JSON.stringify(warn)).not.toContain('script');
    });

    it('uses explicit containerKey image and treats blank key as default', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.findContainerByKey as any).mockImplementation(async (key: string) =>
        key === 'nixos-container' ? nixosContainer : ubuntuContainer,
      );

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', containerKey: ' nixos-container ' },
        good(),
      );
      expect(cloudControllerClient.start).toHaveBeenLastCalledWith(
        'IDLE',
        undefined,
        [],
        'acct-1',
        { image: 'registry.example.test/nixos:v1', containerKey: 'nixos-container' },
      );

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', containerKey: '   ' },
        good(),
      );
      expect(cloudControllerClient.start).toHaveBeenLastCalledWith(
        'IDLE',
        undefined,
        [],
        'acct-1',
        { image: 'registry.example.test/ubuntu:v2', containerKey: 'ubuntu-container' },
      );
    });

    it('rejects explicit containerKey when missing or without an image', async () => {
      (cloudWorkloadService.findContainerByKey as any).mockResolvedValueOnce(null);
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', containerKey: 'ghost' },
          good(),
        ),
      ).rejects.toThrow('container image is not available: ghost');

      (cloudWorkloadService.findContainerByKey as any).mockResolvedValueOnce({
        ...nixosContainer,
        containerImage: null,
      });
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', containerKey: 'nixos-container' },
          good(),
        ),
      ).rejects.toThrow('container image is not available: nixos-container');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('rejects incompatible direct/transitive workloads naming the explicit workload', async () => {
      (cloudWorkloadService.list as any).mockResolvedValue(definitions);

      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloads: [{ workloadId: 'nixos-tool' }] },
          good(),
        ),
      ).rejects.toThrow('workload is incompatible with selected container: NixOS Tool');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('allows generic workloads with any container and rejects incompatible explicit container node', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue(definitions);
      (cloudWorkloadService.findContainerByKey as any).mockResolvedValue(nixosContainer);

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', containerKey: 'nixos-container', workloads: [{ workloadId: 'generic' }] },
        good(),
      );
      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        [{ workloadId: 'generic', params: {}, implicit: false, required: false }],
        ['generic'],
        'acct-1',
        { image: 'registry.example.test/nixos:v1', containerKey: 'nixos-container' },
      );

      (cloudControllerClient.start as any).mockClear();
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloads: [{ workloadId: 'nixos' }] },
          good(),
        ),
      ).rejects.toThrow('workload is incompatible with selected container: NixOS');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('skips compatible explicit container nodes and yields an empty plan when only containers are selected', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      (cloudWorkloadService.list as any).mockResolvedValue(definitions);

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloads: [{ workloadId: 'ubuntu' }] },
        good(),
      );

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        [],
        [],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('rejects multi-container dirty definitions before incompatible errors', async () => {
      const dirty = {
        id: 'dirty',
        name: 'Dirty',
        workloadKind: 'STANDARD',
        containerKey: null,
        paramSchema: [],
        dependsOnWorkloadIds: ['ubuntu', 'nixos'],
      };
      (cloudWorkloadService.list as any).mockResolvedValue([...definitions, dirty]);

      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloads: [{ workloadId: 'dirty' }] },
          good(),
        ),
      ).rejects.toThrow('workload cannot depend on multiple containers');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('allows 10 executable workloads plus an explicit compatible container and rejects 11 executables', async () => {
      const executables = Array.from({ length: 11 }, (_, i) => ({
        id: `w${i}`,
        name: `Workload ${i}`,
        workloadKind: 'STANDARD',
        containerKey: null,
        paramSchema: [],
        dependsOnWorkloadIds: ['ubuntu'],
      }));
      (cloudWorkloadService.list as any).mockResolvedValue([...definitions, ...executables]);
      (cloudControllerClient.start as any).mockResolvedValue(container);

      await Mutation.adminStartCloudContainer(
        {},
        {
          purpose: 'IDLE',
          workloads: [
            ...executables.slice(0, 10).map((item) => ({ workloadId: item.id })),
            { workloadId: 'ubuntu' },
          ],
        },
        good(),
      );
      const call = (cloudControllerClient.start as any).mock.calls[0];
      expect(call[1]).toHaveLength(10);
      expect(call[1].some((item: { workloadId: string }) => item.workloadId === 'ubuntu')).toBe(false);
      expect(call[2]).toHaveLength(10);

      (cloudControllerClient.start as any).mockClear();
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          {
            purpose: 'IDLE',
            workloads: [
              ...executables.map((item) => ({ workloadId: item.id })),
              { workloadId: 'ubuntu' },
            ],
          },
          good(),
        ),
      ).rejects.toThrow('expanded workloads exceed 10');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('validates workloadIds raw shape/length before querying definitions and preserves the legacy error surface', async () => {
      const expected =
        'INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）';
      const cases: unknown[] = [
        'not-an-array',
        [''],
        [123],
        Array.from({ length: 11 }, () => 'w1'),
      ];
      for (const workloadIds of cases) {
        await expect(
          Mutation.adminStartCloudContainer(
            {},
            { purpose: 'IDLE', workloadIds: workloadIds as string[] },
            good(),
          ),
        ).rejects.toThrow(expected);
      }
      expect(cloudWorkloadService.list).not.toHaveBeenCalled();
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('rejects unknown workloadIds with workload not found and dedupes valid ids preserving order', async () => {
      (cloudWorkloadService.list as any).mockResolvedValue([ubuntuContainer, generic, ubuntuTool]);
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloadIds: ['ghost'] },
          good(),
        ),
      ).rejects.toThrow('workload not found');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();

      (cloudControllerClient.start as any).mockResolvedValue(container);
      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloadIds: ['ubuntu-tool', 'generic', 'ubuntu-tool'] },
        good(),
      );
      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        ['ubuntu-tool', 'generic'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('rejects workloadIds with incompatible container or multi-container conflict without calling control plane', async () => {
      const dirty = {
        id: 'dirty',
        name: 'Dirty',
        workloadKind: 'STANDARD',
        containerKey: null,
        paramSchema: [],
        dependsOnWorkloadIds: ['ubuntu', 'nixos'],
      };
      (cloudWorkloadService.list as any).mockResolvedValue([...definitions, dirty]);

      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloadIds: ['nixos-tool'] },
          good(),
        ),
      ).rejects.toThrow('workload is incompatible with selected container: NixOS Tool');
      await expect(
        Mutation.adminStartCloudContainer(
          {},
          { purpose: 'IDLE', workloadIds: ['dirty'] },
          good(),
        ),
      ).rejects.toThrow('workload cannot depend on multiple containers');
      expect(cloudControllerClient.start).not.toHaveBeenCalled();
    });

    it('allows compatible container-only workloadIds and forwards only workloadIds (no plan)', async () => {
      (cloudWorkloadService.list as any).mockResolvedValue(definitions);
      (cloudControllerClient.start as any).mockResolvedValue(container);

      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloadIds: ['ubuntu'] },
        good(),
      );

      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        ['ubuntu'],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });

    it('does not query definitions for an empty workloadIds array', async () => {
      (cloudControllerClient.start as any).mockResolvedValue(container);
      await Mutation.adminStartCloudContainer(
        {},
        { purpose: 'IDLE', workloadIds: [] },
        good(),
      );
      expect(cloudWorkloadService.list).not.toHaveBeenCalled();
      expect(cloudControllerClient.start).toHaveBeenCalledWith(
        'IDLE',
        undefined,
        [],
        'acct-1',
        { containerKey: 'ubuntu-container' },
      );
    });
  });

  describe('adminDestroyCloudContainer (T-IA4/T-IA6)', () => {
    it('T-IA4: proxies the destroy call and returns true', async () => {
      (cloudControllerClient.destroy as any).mockResolvedValue(true);

      await expect(Mutation.adminDestroyCloudContainer({}, { id: 'c1' }, good())).resolves.toBe(true);
      expect(cloudControllerClient.destroy).toHaveBeenCalledWith('c1');
    });

    it('T-IA6: maps CONTROL_PLANE_UNAVAILABLE on destroy', async () => {
      (cloudControllerClient.destroy as any).mockRejectedValue(new ControlPlaneUnavailableError('down'));
      await expect(Mutation.adminDestroyCloudContainer({}, { id: 'c1' }, good())).rejects.toMatchObject({
        extensions: { code: 'CONTROL_PLANE_UNAVAILABLE' },
      });
    });
  });

  describe('CloudContainer.workloads (T-W6)', () => {
    it('resolves mounted workloads in workloadIds order, omits deleted ones and queries the DB once per request', async () => {
      const c1 = { ...container, id: 'c1', workloadIds: ['w2', 'w1'] };
      const c2 = { ...container, id: 'c2', workloadIds: ['w3', 'w1'] };
      (cloudControllerClient.list as any).mockResolvedValue([c1, c2]);
      // w3 已被删除（不在返回结果中）
      (cloudWorkloadService.getByIds as any).mockResolvedValue([
        { id: 'w1', name: 'one' },
        { id: 'w2', name: 'two' },
      ]);

      const context = good();
      await Query.adminCloudContainers({}, {}, context);
      const r1 = await CloudContainer.workloads(c1, {}, context);
      const r2 = await CloudContainer.workloads(c2, {}, context);

      expect(r1.map((w: { id: string }) => w.id)).toEqual(['w2', 'w1']);
      expect(r2.map((w: { id: string }) => w.id)).toEqual(['w1']);
      // 跨容器批量：整条请求只查一次库（无 N+1）
      expect(cloudWorkloadService.getByIds).toHaveBeenCalledTimes(1);
    });

    it('returns an empty list without querying when no workloads are mounted', async () => {
      const context = good();
      await expect(CloudContainer.workloads({ ...container, workloadIds: [] }, {}, context)).resolves.toEqual([]);
      expect(cloudWorkloadService.getByIds).not.toHaveBeenCalled();
    });

    it('tolerates a legacy container without workloadIds', async () => {
      const context = good();
      await expect(CloudContainer.workloads({ ...container, workloadIds: undefined }, {}, context)).resolves.toEqual(
        [],
      );
    });
  });
});
