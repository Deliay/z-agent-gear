import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));
vi.mock('../models/cloud-container.js', () => ({
  CloudContainer: { findOne: vi.fn() },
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
vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));
vi.mock('./cloud-host-service.js', () => ({
  cloudHostService: { findOwnedRawHostByController: vi.fn() },
}));
vi.mock('./acp-options-cache.js', () => ({ invalidateAcpHarnessInstall: vi.fn() }));

import { Controller } from '../models/controller.js';
import { CloudContainer } from '../models/cloud-container.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudHostSetupOperation } from '../models/cloud-host-setup-operation.js';
import { cloudHostService } from './cloud-host-service.js';
import { invalidateAcpHarnessInstall } from './acp-options-cache.js';
import {
  CloudControllerRequestError,
  CloudControllerUnavailableError,
} from './cloud-controller-client.js';
import {
  CloudHostWorkloadService,
  mapOperation,
  sanitizeOperationError,
} from './cloud-host-workload-service.js';

const USER_ID = '507f1f77bcf86cd799439012';
const CONTROLLER_ID = '507f1f77bcf86cd799439013';
const HOST_ID = '507f1f77bcf86cd799439014';
const CONTAINER_ID = '507f1f77bcf86cd799439015';
const W1 = '507f1f77bcf86cd799439016';

function lean<T>(value: T) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

describe('CloudHostWorkloadService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Controller.findOne).mockReturnValue(lean({ type: 'cloud' }));
    vi.mocked(cloudHostService.findOwnedRawHostByController).mockResolvedValue({
      _id: HOST_ID,
      controllerId: CONTROLLER_ID,
      status: 'RUNNING',
      containerId: CONTAINER_ID,
    } as never);
  });

  it('T-CHW1: list 只返回 standard 并附安装标记', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [
            { workloadId: 'w1', name: 'Github', installedAt: new Date(), source: 'user' },
          ],
        }),
      }),
    } as never);
    const service = new CloudHostWorkloadService({
      catalog: {
        listAll: vi.fn().mockResolvedValue([
          {
            id: 'w1',
            name: 'Github',
            paramSchema: [],
            dependsOnWorkloadIds: ['w2'],
            isPreset: true,
            workloadKind: 'standard',
            initScript: 'x',
          },
          {
            id: 'w2',
            name: 'Node',
            paramSchema: [],
            dependsOnWorkloadIds: [],
            isPreset: false,
            workloadKind: 'standard',
            initScript: 'x',
          },
        ]),
        listAllUnfiltered: vi.fn().mockResolvedValue([]),
      } as never,
    });

    const items = await service.list(USER_ID, CONTROLLER_ID);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ workloadId: 'w1', installed: true, source: 'user' });
    // C-27：dependsOnWorkloadIds 作为契约字段必须原样透出（不能只返回 installed/name）
    expect(items[0].dependsOnWorkloadIds).toEqual(['w2']);
    expect(items[0].dependsOnWorkloads).toEqual([
      { workloadId: 'w2', name: 'Node', displayName: 'Node', workloadKind: 'STANDARD' },
    ]);
    expect(items[1]).toMatchObject({
      workloadId: 'w2',
      installed: false,
      dependsOnWorkloadIds: [],
      dependsOnWorkloads: [],
    });
  });

  it('T-AH1: list 含 harness 且 workloadKind 映射真实值（不再硬编码 STANDARD）', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [
            { workloadId: 'w2', name: 'OpenCode（Harness）', installedAt: new Date(), source: 'user' },
          ],
        }),
      }),
    } as never);
    const listStandard = vi.fn();
    const service = new CloudHostWorkloadService({
      catalog: {
        listAll: vi.fn().mockResolvedValue([
          {
            id: 'w1',
            name: 'Docker',
            paramSchema: [],
            dependsOnWorkloadIds: [],
            isPreset: false,
            workloadKind: 'standard',
            initScript: 'x',
          },
          {
            id: 'w2',
            name: 'OpenCode（Harness）',
            paramSchema: [],
            dependsOnWorkloadIds: [],
            isPreset: true,
            workloadKind: 'harness',
            initScript: 'x',
          },
        ]),
        listAllUnfiltered: vi.fn().mockResolvedValue([]),
        listStandard,
      } as never,
    });

    const items = await service.list(USER_ID, CONTROLLER_ID);
    expect(items.map((item) => [item.workloadId, item.workloadKind, item.installed])).toEqual([
      ['w1', 'STANDARD', false],
      ['w2', 'HARNESS', true],
    ]);
    // 创建期目录仍仅 standard（决策 10）
    expect(listStandard).not.toHaveBeenCalled();
  });

  it('T-AH2: createInstallOperation 放行 harness、拒绝未知 kind', async () => {
    vi.mocked(CloudHostSetupOperation.create).mockResolvedValue({
      _id: 'op-h1',
      toObject: () => ({
        _id: 'op-h1',
        kind: 'installWorkload',
        status: 'RUNNING',
        steps: [{ key: 'workload', status: 'PENDING' }],
      }),
    } as never);
    const findById = vi.fn().mockResolvedValue({
      id: W1,
      name: 'OpenCode（Harness）',
      workloadKind: 'harness',
    });
    const service = new CloudHostWorkloadService({
      catalog: { findById, listAllUnfiltered: vi.fn().mockResolvedValue([]) } as never,
    });
    vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    const operation = await service.createInstallOperation({
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      workloadId: W1,
    });
    expect(operation).toMatchObject({ id: 'op-h1', status: 'RUNNING' });
    expect(CloudHostSetupOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({ workloadId: W1, kind: 'installWorkload' }),
    );

    findById.mockResolvedValueOnce({ id: W1, name: 'X', workloadKind: 'system' });
    await expect(
      service.createInstallOperation({ userId: USER_ID, controllerId: CONTROLLER_ID, workloadId: W1 }),
    ).rejects.toThrow('Workload not found');
  });

  it('T-CHW1b: 定义已删除但 installedWorkloads 仍保留 → 合成 installed=true 展示项', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [
            { workloadId: 'deleted-1', name: 'Deleted Harness', installedAt: new Date(), source: 'user' },
          ],
        }),
      }),
    } as never);
    const listAll = vi.fn().mockResolvedValue([]);
    const findByIds = vi.fn().mockResolvedValue([]);
    const service = new CloudHostWorkloadService({
      catalog: { listAll, findByIds, listAllUnfiltered: vi.fn().mockResolvedValue([]) } as never,
    });

    const items = await service.list(USER_ID, CONTROLLER_ID);
    expect(items).toEqual([
      expect.objectContaining({
        workloadId: 'deleted-1',
        name: 'Deleted Harness',
        displayName: 'Deleted Harness',
        installed: true,
        harnessKey: null,
        presetKey: null,
      }),
    ]);
  });

  it('T-CHW2: listCatalog 按租户可见性返回 standard 且 installed=false', async () => {
    const listAll = vi.fn().mockResolvedValue([
      {
        id: 'w1',
        name: 'Aspire',
        displayName: 'Aspire',
        harnessKey: null,
        paramSchema: [{ key: 'x', label: 'X', type: 'text', options: [], defaultValue: '' }],
        dependsOnWorkloadIds: ['w0'],
        isPreset: false,
        workloadKind: 'standard',
        initScript: 'x',
      },
      {
        id: 'h1',
        name: 'OpenCode',
        displayName: 'OpenCode',
        harnessKey: 'opencode',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: true,
        workloadKind: 'harness',
        initScript: 'x',
      },
    ]);
    const listAllUnfiltered = vi.fn().mockResolvedValue([]);
    const service = new CloudHostWorkloadService({
      catalog: { listAll, listAllUnfiltered } as never,
    });

    const items = await service.listCatalog('tenant-1');

    expect(listAll).toHaveBeenCalledWith('tenant-1');
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(listAllUnfiltered).toHaveBeenCalledTimes(1);
    expect(items).toEqual([
      {
        workloadId: 'w1',
        name: 'Aspire',
        displayName: 'Aspire',
        workloadKind: 'STANDARD',
        paramSchema: [{ key: 'x', label: 'X', type: 'text', options: [], defaultValue: '' }],
        dependsOnWorkloadIds: ['w0'],
        dependsOnWorkloads: [],
        isPreset: false,
        installed: false,
        installedAt: null,
        source: null,
        harnessKey: null,
        containerKey: null,
        presetKey: null,
      },
    ]);
    expect(CloudContainer.findOne).not.toHaveBeenCalled();
  });

  it('T-CHW2/T-CHW5: 已安装项走 SKIPPED，不调用 runtime 接口', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [{ workloadId: W1, name: 'Github' }],
        }),
      }),
    } as never);
    vi.mocked(CloudHostSetupOperation.create).mockResolvedValue({
      _id: 'op1',
      toObject: () => ({
        _id: 'op1',
        kind: 'installWorkload',
        status: 'RUNNING',
        steps: [{ key: 'workload', status: 'PENDING' }],
      }),
    } as never);
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({
        _id: 'op1',
        hostId: HOST_ID,
        containerId: CONTAINER_ID,
        workloadId: W1,
        status: 'RUNNING',
      }),
    );
    const controllerClient = { startRuntimeWorkload: vi.fn() };
    const updateStep = vi.fn();
    const service = new CloudHostWorkloadService({
      controllerClient: controllerClient as never,
      catalog: {
        findById: vi.fn().mockResolvedValue({
          id: W1,
          name: 'Github',
          workloadKind: 'standard',
        }),
        listAllUnfiltered: vi.fn().mockResolvedValue([]),
      } as never,
    });
    vi.spyOn(service, 'updateStep').mockImplementation(updateStep);
    vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    await service.createInstallOperation({
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      workloadId: W1,
    });
    await (service as any).runInstall('op1');

    expect(controllerClient.startRuntimeWorkload).not.toHaveBeenCalled();
    expect(updateStep).toHaveBeenCalledWith('op1', 'workload', {
      status: 'SKIPPED',
      detail: 'Github（已安装）',
    });
  });

  it('T-CHW3: 安装成功 → startRuntimeWorkload + poll → SUCCEEDED', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ installedWorkloads: [] }),
      }),
    } as never);
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({
        _id: 'op2',
        hostId: HOST_ID,
        containerId: CONTAINER_ID,
        workloadId: W1,
        status: 'RUNNING',
        installParams: { version: '20' },
      }),
    );
    const controllerClient = {
      startRuntimeWorkload: vi.fn().mockResolvedValue({
        batchId: 'b1',
        items: [{ logId: 'l1', workloadId: 'w1', workloadName: 'Github' }],
      }),
      getWorkloadLogs: vi.fn().mockResolvedValue([
        { id: 'l1', status: 'success', workloadName: 'Github', log: '' },
      ]),
    };
    const service = new CloudHostWorkloadService({
      controllerClient: controllerClient as never,
      catalog: {
        findById: vi.fn().mockResolvedValue({
          id: W1,
          name: 'Github',
          workloadKind: 'standard',
        }),
      } as never,
    });
    vi.spyOn(service, 'updateStep').mockResolvedValue();
    vi.spyOn(service, 'pollBatch').mockResolvedValue();

    await (service as any).runInstall('op2');

    expect(controllerClient.startRuntimeWorkload).toHaveBeenCalledWith({
      containerId: CONTAINER_ID,
      workloadId: W1,
      params: { version: '20' },
      source: 'user',
    });
    expect(CloudHostSetupOperation.updateOne).toHaveBeenLastCalledWith(
      { _id: 'op2' },
      { $set: { status: 'SUCCEEDED', error: null } },
    );
  });

  it('T-AH2/T-CC-R16: harness 安装成功失效 ACP 能力/选项缓存', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({
        _id: 'op-h2',
        hostId: HOST_ID,
        controllerId: CONTROLLER_ID,
        containerId: CONTAINER_ID,
        workloadId: W1,
        status: 'RUNNING',
      }),
    );
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ installedWorkloads: [] }) }),
    } as never);
    const controllerClient = {
      startRuntimeWorkload: vi.fn().mockResolvedValue({
        batchId: 'b-h2',
        items: [{ logId: 'l-h2', workloadId: W1, workloadName: 'Kimi Code（Harness）' }],
      }),
      getWorkloadLogs: vi.fn().mockResolvedValue([
        { id: 'l-h2', status: 'success', workloadName: 'Kimi Code（Harness）', log: '' },
      ]),
    };
    const service = new CloudHostWorkloadService({
      controllerClient: controllerClient as never,
      catalog: {
        findById: vi.fn().mockResolvedValue({
          id: W1,
          name: 'Kimi Code（Harness）',
          workloadKind: 'harness',
          harnessType: 'kimi_code',
        }),
      } as never,
    });
    vi.spyOn(service, 'updateStep').mockResolvedValue();
    vi.spyOn(service, 'pollBatch').mockResolvedValue();

    await (service as any).runInstall('op-h2');

    expect(invalidateAcpHarnessInstall).toHaveBeenCalledWith(CONTROLLER_ID, 'kimi_code');
  });

  it('T-CHW4: 执行失败 → operation FAILED，错误可读且脱敏', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({
        _id: 'op3',
        status: 'RUNNING',
        steps: [{ key: 'workload', status: 'RUNNING' }],
      }),
    );
    const service = new CloudHostWorkloadService();
    vi.spyOn(service, 'updateStep').mockResolvedValue();

    await service.fail('op3', new Error('token=ghp_secret Authorization: Bearer abc'));

    const patch = vi.mocked(CloudHostSetupOperation.updateOne).mock.calls.at(-1)?.[1] as any;
    expect(patch.$set.status).toBe('FAILED');
    expect(patch.$set.error).not.toContain('ghp_secret');
    expect(patch.$set.error).not.toContain('Bearer abc');
  });

  it('T-CHW4b: runInstall 执行失败 → step.workload 被置 FAILED（不再把 workloadId 当 stepKey）', async () => {
    vi.mocked(CloudHostSetupOperation.findById).mockReturnValue(
      lean({
        _id: 'op4',
        hostId: HOST_ID,
        containerId: CONTAINER_ID,
        workloadId: W1,
        status: 'RUNNING',
        steps: [{ key: 'workload', status: 'RUNNING', detail: 'Github' }],
      }),
    );
    const controllerClient = {
      startRuntimeWorkload: vi.fn().mockRejectedValue(new Error('control plane down')),
    };
    const service = new CloudHostWorkloadService({
      controllerClient: controllerClient as never,
      catalog: {
        findById: vi.fn().mockResolvedValue({
          id: W1,
          name: 'Github',
          workloadKind: 'standard',
        }),
      } as never,
    });
    vi.spyOn(service, 'updateStep').mockResolvedValue();

    await (service as any).runInstall('op4');

    const [, patch, options] = vi.mocked(CloudHostSetupOperation.updateOne).mock.calls.at(-1)! as any[];
    expect(patch.$set.status).toBe('FAILED');
    expect(patch.$set['steps.$[step].status']).toBe('FAILED');
    expect(patch.$set.steps).toBeUndefined();
    expect(options.arrayFilters[0]).toMatchObject({
      'step.key': 'workload',
      'step.status': { $nin: ['SUCCEEDED', 'SKIPPED'] },
    });
  });

  it('mapOperation/sanitizeOperationError 输出契约形态', () => {
    expect(
      mapOperation({
        _id: 'op1',
        kind: 'githubSetup',
        status: 'FAILED',
        steps: [{ key: 'workload', status: 'SUCCEEDED', detail: null }],
        createdAt: new Date('2026-10-22T00:00:00.000Z'),
        updatedAt: new Date('2026-10-22T00:01:00.000Z'),
      }),
    ).toMatchObject({ kind: 'GITHUB_SETUP', status: 'FAILED' });
    expect(sanitizeOperationError('ghp_abc123 token=xyz')).toBe('*** token=***');
  });
});

describe('Issue #845 workload service: CAS retry, single-step updates, polling resilience', () => {
  function makeLogger() {
    return {
      warn: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn(),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-845-RETRY1: retryInstall atomically CAS FAILED -> RUNNING, preserves SUCCEEDED/SKIPPED, enqueues once', async () => {
    const logger = makeLogger();
    const operation = {
      _id: 'op1',
      hostId: HOST_ID,
      status: 'FAILED',
      steps: [
        { key: 'workload', status: 'SUCCEEDED', detail: 'Done' },
        { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
        { key: 'session', status: 'SKIPPED', detail: 'multi harness' },
      ],
    };
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(lean(operation) as never);
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ _id: HOST_ID })),
    } as never);
    const updated = {
      ...operation,
      status: 'RUNNING',
      error: null,
      steps: [
        { key: 'workload', status: 'PENDING', detail: null },
        { key: 'gitSetup', status: 'PENDING', detail: null },
        { key: 'session', status: 'SKIPPED', detail: 'multi harness' },
      ],
    };
    vi.mocked(CloudHostSetupOperation.findOneAndUpdate).mockReturnValue(lean(updated) as never);
    const service = new CloudHostWorkloadService({ logger: logger as never });
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    const result = await service.retryInstall('op1', USER_ID);

    expect(CloudHostSetupOperation.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'op1', status: 'FAILED', userId: USER_ID }),
      {
        $set: {
          status: 'RUNNING',
          error: null,
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: 'Done' },
            { key: 'gitSetup', status: 'PENDING', detail: null },
            { key: 'session', status: 'SKIPPED', detail: 'multi harness' },
          ],
        },
      },
      { returnDocument: 'after' },
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith('op1');
    expect(result).toMatchObject({ id: 'op1', status: 'RUNNING' });
    expect(CloudHostSetupOperation.updateOne).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.findById).not.toHaveBeenCalled();
  });

  it('T-845-RETRY2: retryInstall CAS loser returns only-failed message, logs conflict and never enqueues', async () => {
    const logger = makeLogger();
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValue(
      lean({ _id: 'op1', hostId: HOST_ID, status: 'FAILED', steps: [] }) as never,
    );
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ _id: HOST_ID })),
    } as never);
    vi.mocked(CloudHostSetupOperation.findOneAndUpdate).mockReturnValue(lean(null) as never);
    const service = new CloudHostWorkloadService({ logger: logger as never });
    const enqueue = vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    await expect(service.retryInstall('op1', USER_ID)).rejects.toThrow('仅失败的操作可以重试');
    expect(enqueue).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'setup-operation-retry-conflict',
        opId: 'op1',
        kind: 'installWorkload',
        reason: 'concurrent_cas',
      }),
      expect.any(String),
    );
    expect(CloudHostSetupOperation.updateOne).not.toHaveBeenCalled();
  });

  it('T-845-RETRY3: retryInstall rejects non-FAILED / missing host / missing operation without CAS', async () => {
    const service = new CloudHostWorkloadService();
    vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue(lean({ _id: HOST_ID })),
    } as never);

    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValueOnce(
      lean({ _id: 'op1', hostId: HOST_ID, status: 'SUCCEEDED', steps: [] }) as never,
    );
    await expect(service.retryInstall('op1', USER_ID)).rejects.toThrow('仅失败的操作可以重试');

    vi.mocked(CloudHost.findOne).mockReturnValueOnce({
      select: vi.fn().mockReturnValue(lean(null)),
    } as never);
    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValueOnce(
      lean({ _id: 'op1', hostId: HOST_ID, status: 'FAILED', steps: [] }) as never,
    );
    await expect(service.retryInstall('op1', USER_ID)).rejects.toThrow('Operation not found');

    vi.mocked(CloudHostSetupOperation.findOne).mockReturnValueOnce(lean(null) as never);
    await expect(service.retryInstall('op1', USER_ID)).rejects.toThrow('Operation not found');
    expect(CloudHostSetupOperation.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('T-845-STEP1: updateStep uses a single positioned single-step update without reading whole array', async () => {
    const service = new CloudHostWorkloadService();
    vi.mocked(CloudHostSetupOperation.updateOne).mockResolvedValue({} as never);

    await service.updateStep('op1', 'gitSetup', { status: 'RUNNING', detail: 'cloning' });
    expect(CloudHostSetupOperation.findById).not.toHaveBeenCalled();
    expect(CloudHostSetupOperation.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'op1', 'steps.key': 'gitSetup' }),
      {
        $set: {
          'steps.$.status': 'RUNNING',
          'steps.$.detail': 'cloning',
        },
      },
    );

    vi.mocked(CloudHostSetupOperation.updateOne).mockClear();
    await service.updateStep('op1', 'workload', { detail: 'Only detail' });
    expect(CloudHostSetupOperation.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'op1', 'steps.key': 'workload' }),
      { $set: { 'steps.$.detail': 'Only detail' } },
    );
  });

  it('T-845-STEP2: fail atomically marks only the target step FAILED and preserves SUCCEEDED/SKIPPED', async () => {
    const service = new CloudHostWorkloadService();
    vi.mocked(CloudHostSetupOperation.updateOne).mockResolvedValue({} as never);
    const secret = 'Authorization: Bearer abc token=ghp_secret ' + 'x'.repeat(700);

    await service.fail('op1', new Error(secret), 'gitSetup');

    expect(CloudHostSetupOperation.findById).not.toHaveBeenCalled();
    const [filter, update, options] = vi.mocked(CloudHostSetupOperation.updateOne).mock.calls.at(-1)! as any[];
    expect(filter).toEqual({ _id: 'op1' });
    expect(update.$set.status).toBe('FAILED');
    expect(update.$set.steps).toBeUndefined();
    expect(update.$set['steps.$[step].status']).toBe('FAILED');
    expect(update.$set['steps.$[step].detail']).toBe(update.$set.error);
    expect(update.$set.error.length).toBeLessThanOrEqual(512);
    expect(update.$set.error).not.toContain('ghp_secret');
    expect(update.$set.error).not.toContain('Bearer abc');
    expect(options.arrayFilters[0]).toEqual({
      'step.key': 'gitSetup',
      'step.status': { $nin: ['SUCCEEDED', 'SKIPPED'] },
    });
  });

  it('T-845-POLL1: transient 502 recovers with 1s backoff and keeps installation running', async () => {
    const client = {
      getWorkloadLogs: vi
        .fn()
        .mockRejectedValueOnce(new CloudControllerRequestError(502, 'INTERNAL_ERROR'))
        .mockResolvedValueOnce([
          { id: 'l1', status: 'success', workloadName: 'W', log: '', exitCode: 0 },
        ]),
    };
    const sleep = vi.fn().mockResolvedValue(undefined);
    const logger = makeLogger();
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 600_000,
      now: () => 0,
      sleep,
      logger: logger as never,
    });
    const updateStep = vi.spyOn(service, 'updateStep').mockResolvedValue();

    await expect(service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload')).resolves.toBeUndefined();
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(updateStep).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'poll-batch-transient-retry',
        opId: 'op1',
        containerId: CONTAINER_ID,
        stepKey: 'workload',
        attempt: 1,
        maxAttempts: 4,
        delayMs: 1000,
      }),
      expect.any(String),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('T-845-POLL2: up to 4 consecutive transient failures (network/timeout/503/429) recover with 1/2/4/8s backoff', async () => {
    const client = {
      getWorkloadLogs: vi
        .fn()
        .mockRejectedValueOnce(
          new CloudControllerUnavailableError(undefined, { failureKind: 'network' }),
        )
        .mockRejectedValueOnce(
          new CloudControllerUnavailableError(undefined, { failureKind: 'timeout' }),
        )
        .mockRejectedValueOnce(new CloudControllerRequestError(503, 'INTERNAL_ERROR'))
        .mockRejectedValueOnce(new CloudControllerRequestError(429, 'RATE_LIMITED'))
        .mockResolvedValueOnce([
          { id: 'l1', status: 'success', workloadName: 'W', log: '', exitCode: 0 },
        ]),
    };
    const sleep = vi.fn().mockResolvedValue(undefined);
    const logger = makeLogger();
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 600_000,
      now: () => 0,
      sleep,
      logger: logger as never,
    });
    vi.spyOn(service, 'updateStep').mockResolvedValue();

    await expect(service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload')).resolves.toBeUndefined();
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 4000, 8000]);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('T-845-POLL3: 5th consecutive transient failure fails with unavailable semantics and leak-free warn', async () => {
    const err = new CloudControllerRequestError(502, 'INTERNAL_ERROR');
    const client = {
      getWorkloadLogs: vi.fn().mockRejectedValue(err),
    };
    const sleep = vi.fn().mockResolvedValue(undefined);
    const logger = makeLogger();
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 600_000,
      now: () => 0,
      sleep,
      logger: logger as never,
    });

    await expect(service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload')).rejects.toBeInstanceOf(
      CloudControllerUnavailableError,
    );
    expect(client.getWorkloadLogs).toHaveBeenCalledTimes(5);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 4000, 8000]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'poll-batch-transient-retry',
        opId: 'op1',
        stepKey: 'workload',
        maxAttempts: 4,
        err,
      }),
      expect.any(String),
    );
  });

  it('T-845-POLL4: config failure and non-transient 4xx fail immediately without retry', async () => {
    for (const err of [
      new CloudControllerUnavailableError(undefined, { failureKind: 'config' }),
      new CloudControllerRequestError(404, 'NOT_FOUND'),
    ]) {
      const client = { getWorkloadLogs: vi.fn().mockRejectedValue(err) };
      const sleep = vi.fn().mockResolvedValue(undefined);
      const logger = makeLogger();
      const service = new CloudHostWorkloadService({
        controllerClient: client as never,
        pollIntervalMs: 1000,
        stepTimeoutMs: 600_000,
        now: () => 0,
        sleep,
        logger: logger as never,
      });
      await expect(
        service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload'),
      ).rejects.toBe(err);
      expect(client.getWorkloadLogs).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.debug).not.toHaveBeenCalled();
    }
  });

  it('T-845-POLL5: retry backoff is truncated by stepTimeoutMs and total budget throws timeout', async () => {
    let clock = 0;
    const client = {
      getWorkloadLogs: vi
        .fn()
        .mockRejectedValue(
          new CloudControllerUnavailableError(undefined, { failureKind: 'network' }),
        ),
    };
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 1500,
      now: () => clock,
      sleep,
      logger: makeLogger() as never,
    });

    await expect(service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload')).rejects.toThrow(
      '等待工作负载执行超时',
    );
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 500]);
    expect(client.getWorkloadLogs).toHaveBeenCalledTimes(2);
  });

  it('T-845-POLL6: updates step detail only when running workloadName changes', async () => {
    const client = {
      getWorkloadLogs: vi
        .fn()
        .mockResolvedValueOnce([
          { id: 'l1', status: 'running', workloadName: 'A', log: '', exitCode: null },
        ])
        .mockResolvedValueOnce([
          { id: 'l1', status: 'running', workloadName: 'A', log: '', exitCode: null },
        ])
        .mockResolvedValueOnce([
          { id: 'l1', status: 'running', workloadName: 'B', log: '', exitCode: null },
        ])
        .mockResolvedValueOnce([
          { id: 'l1', status: 'success', workloadName: 'B', log: '', exitCode: 0 },
        ]),
    };
    const sleep = vi.fn().mockResolvedValue(undefined);
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 600_000,
      now: () => 0,
      sleep,
      logger: makeLogger() as never,
    });
    const updateStep = vi.spyOn(service, 'updateStep').mockResolvedValue();

    await service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload');
    expect(updateStep.mock.calls).toEqual([
      ['op1', 'workload', { detail: 'A' }],
      ['op1', 'workload', { detail: 'B' }],
    ]);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 1000, 1000]);
  });

  it('T-845-POLL7: transient counter resets after a successful response', async () => {
    const client = {
      getWorkloadLogs: vi
        .fn()
        .mockRejectedValueOnce(
          new CloudControllerUnavailableError(undefined, { failureKind: 'network' }),
        )
        .mockRejectedValueOnce(
          new CloudControllerUnavailableError(undefined, { failureKind: 'network' }),
        )
        .mockResolvedValueOnce([{ id: 'l1', status: 'running', workloadName: 'A', log: '', exitCode: null }])
        .mockRejectedValueOnce(new CloudControllerRequestError(502, 'INTERNAL_ERROR'))
        .mockResolvedValueOnce([{ id: 'l1', status: 'success', workloadName: 'A', log: '', exitCode: 0 }]),
    };
    const sleep = vi.fn().mockResolvedValue(undefined);
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 600_000,
      now: () => 0,
      sleep,
      logger: makeLogger() as never,
    });
    vi.spyOn(service, 'updateStep').mockResolvedValue();

    await expect(service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload')).resolves.toBeUndefined();
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 1000, 1000]);
  });

  it('T-845-POLL8: terminal failed log keeps readable failure and never writes step', async () => {
    const client = {
      getWorkloadLogs: vi.fn().mockResolvedValue([
        { id: 'l1', status: 'failed', workloadName: 'W', log: 'boom', exitCode: 1 },
      ]),
    };
    const service = new CloudHostWorkloadService({
      controllerClient: client as never,
      pollIntervalMs: 1000,
      stepTimeoutMs: 600_000,
      now: () => 0,
      sleep: vi.fn(),
      logger: makeLogger() as never,
    });
    const updateStep = vi.spyOn(service, 'updateStep').mockResolvedValue();
    await expect(service.pollBatch('op1', CONTAINER_ID, ['l1'], 'workload')).rejects.toThrow(
      '工作负载执行失败（W，状态 failed）：boom',
    );
    expect(updateStep).not.toHaveBeenCalled();
  });
});


describe('CloudHostWorkloadService 读模型 presetKey 与共享兼容判定（T-AG-NPF-WL1/WL2）', () => {
  function setupHost(host: Record<string, unknown>) {
    vi.clearAllMocks();
    vi.mocked(Controller.findOne).mockReturnValue(lean({ type: 'cloud' }) as never);
    vi.mocked(cloudHostService.findOwnedRawHostByController).mockResolvedValue({
      _id: HOST_ID,
      controllerId: CONTROLLER_ID,
      status: 'RUNNING',
      containerId: CONTAINER_ID,
      tenantId: 'tenant-1',
      ...host,
    } as never);
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ installedWorkloads: [] }) }),
    } as never);
  }

  it('T-AG-NPF-WL1: list/listCatalog/合成已删除项输出 presetKey（preset 值/null）', async () => {
    setupHost({ containerKey: 'nixos-container' });
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          installedWorkloads: [
            { workloadId: 'deleted-1', name: 'Deleted Harness', installedAt: new Date(), source: 'user' },
          ],
        }),
      }),
    } as never);
    const catalogItems = [
      {
        id: 'w1',
        name: 'Github (NixOS)',
        displayName: 'Github (NixOS)',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: true,
        workloadKind: 'standard',
        presetKey: 'github-nixos',
        initScript: 'x',
      },
      {
        id: 'w2',
        name: 'Custom Tool',
        displayName: 'Custom Tool',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: false,
        workloadKind: 'standard',
        presetKey: null,
        initScript: 'x',
      },
    ];
    const listAll = vi.fn().mockResolvedValue(catalogItems);
    const service = new CloudHostWorkloadService({
      catalog: {
        listAll,
        listAllUnfiltered: vi.fn().mockResolvedValue(catalogItems),
        findByIds: vi.fn().mockResolvedValue([]),
      } as never,
    });

    const list = await service.list(USER_ID, CONTROLLER_ID);
    expect(list.find((item) => item.workloadId === 'w1')?.presetKey).toBe('github-nixos');
    expect(list.find((item) => item.workloadId === 'w2')?.presetKey).toBeNull();
    expect(list.find((item) => item.workloadId === 'w1')?.dependsOnWorkloads).toEqual([]);
    expect(list.find((item) => item.workloadId === 'w2')?.dependsOnWorkloads).toEqual([]);
    const synthetic = list.find((item) => item.workloadId === 'deleted-1');
    expect(synthetic).toMatchObject({ installed: true, presetKey: null, dependsOnWorkloads: [] });

    const catalog = await service.listCatalog('tenant-1', 'nixos-container');
    expect(catalog.find((item) => item.workloadId === 'w1')?.presetKey).toBe('github-nixos');
    expect(catalog.find((item) => item.workloadId === 'w2')?.presetKey).toBeNull();
    expect(catalog.find((item) => item.workloadId === 'w1')?.dependsOnWorkloads).toEqual([]);
    expect(catalog.find((item) => item.workloadId === 'w2')?.dependsOnWorkloads).toEqual([]);
  });

  it('T-AG-NPF-WL2: createInstallOperation 通过共享 helper 拒绝不兼容并保持逐字文案', async () => {
    setupHost({ containerKey: 'nixos-container' });
    const findById = vi.fn().mockResolvedValue({
      id: W1,
      name: 'Ubuntu Tool',
      workloadKind: 'standard',
      dependsOnWorkloadIds: ['c-ubuntu'],
    });
    const service = new CloudHostWorkloadService({
      catalog: {
        findById,
        listAllUnfiltered: vi.fn().mockResolvedValue([
          { id: 'c-ubuntu', name: 'Ubuntu', workloadKind: 'container', containerKey: 'ubuntu-container', dependsOnWorkloadIds: [] },
          { id: W1, name: 'Ubuntu Tool', workloadKind: 'standard', dependsOnWorkloadIds: ['c-ubuntu'] },
        ]),
      } as never,
    });
    vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    await expect(
      service.createInstallOperation({ userId: USER_ID, controllerId: CONTROLLER_ID, workloadId: W1 }),
    ).rejects.toThrow('workload is incompatible with selected container: Ubuntu Tool');
    expect(CloudHostSetupOperation.create).not.toHaveBeenCalled();
  });

  it('T-AG-NPF-WL2b: host 缺省 containerKey 回退 ubuntu-container，通用负载通过', async () => {
    setupHost({});
    vi.mocked(CloudHostSetupOperation.create).mockResolvedValue({
      _id: 'op-generic',
      toObject: () => ({
        _id: 'op-generic',
        kind: 'installWorkload',
        status: 'RUNNING',
        steps: [{ key: 'workload', status: 'PENDING' }],
      }),
    } as never);
    const service = new CloudHostWorkloadService({
      catalog: {
        findById: vi.fn().mockResolvedValue({
          id: W1,
          name: 'Generic Tool',
          workloadKind: 'standard',
          dependsOnWorkloadIds: [],
        }),
        listAllUnfiltered: vi.fn().mockResolvedValue([
          { id: W1, name: 'Generic Tool', workloadKind: 'standard', dependsOnWorkloadIds: [] },
        ]),
      } as never,
    });
    vi.spyOn(service, 'enqueue').mockImplementation(() => undefined);

    const op = await service.createInstallOperation({
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      workloadId: W1,
    });
    expect(op).toMatchObject({ id: 'op-generic', status: 'RUNNING' });
  });
});

describe('CloudHostWorkloadService 依赖读模型派生（T-AG-DEP1 / T-AG-DEP2）', () => {
  type Item = Record<string, unknown>;

  function makeItem(overrides: Item & { id: string; name: string }): Item {
    return {
      displayName: overrides.displayName ?? overrides.name,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      isPreset: false,
      workloadKind: 'standard',
      initScript: 'x',
      ...overrides,
    };
  }

  function setupListHost(installedWorkloads: Item[] = [], containerKey = 'nixos-container') {
    vi.clearAllMocks();
    vi.mocked(Controller.findOne).mockReturnValue(lean({ type: 'cloud' }) as never);
    vi.mocked(cloudHostService.findOwnedRawHostByController).mockResolvedValue({
      _id: HOST_ID,
      controllerId: CONTROLLER_ID,
      status: 'RUNNING',
      containerId: CONTAINER_ID,
      tenantId: 'tenant-1',
      containerKey,
    } as never);
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ installedWorkloads }),
      }),
    } as never);
  }

  it('T-AG-DEP1/DEP2: listCatalog 按 dependsOnWorkloadIds 顺序派生可读依赖，剔除容器/隐藏/缺失并保留原始 ID', async () => {
    const depA = makeItem({
      id: 'dep-a',
      name: 'cs-dep-a',
      displayName: 'Dep A Display',
      workloadKind: 'standard',
    });
    const depB = makeItem({
      id: 'dep-b',
      name: 'cs-dep-b-name',
      displayName: 'Readable Dep B',
      workloadKind: 'harness',
    });
    const shared = makeItem({
      id: 'dep-shared',
      name: 'cs-shared',
      displayName: '',
      workloadKind: 'standard',
    });
    const ubuntu = makeItem({
      id: 'ubuntu-id',
      name: 'Ubuntu',
      displayName: 'Ubuntu',
      workloadKind: 'container',
      containerKey: 'ubuntu-container',
    });
    const hidden = makeItem({
      id: 'hidden-id',
      name: 'cs-hidden-dep',
      displayName: 'Hidden Dep',
      visibility: 'HIDDEN',
    });
    const parent = makeItem({
      id: 'parent-id',
      name: 'cs-parent',
      displayName: 'Parent',
      dependsOnWorkloadIds: [depA.id, ubuntu.id, depB.id, hidden.id, shared.id],
    });
    // listAll 实际不返回 container；此处显式放入 container 以防 helper 依赖上游过滤
    const visible = [depA, ubuntu, depB, hidden, shared, parent].filter(
      (item) => item.id !== hidden.id,
    );
    const allUnfiltered = [depA, ubuntu, depB, hidden, shared, parent];
    const listAll = vi.fn().mockResolvedValue(visible);
    const listAllUnfiltered = vi.fn().mockResolvedValue(allUnfiltered);
    const findByIds = vi.fn().mockResolvedValue([]);
    const service = new CloudHostWorkloadService({
      catalog: { listAll, listAllUnfiltered, findByIds } as never,
    });

    const catalog = await service.listCatalog('tenant-1');
    const parentItem = catalog.find((item) => item.workloadId === 'parent-id');
    expect(parentItem).toBeTruthy();
    expect(parentItem?.dependsOnWorkloadIds).toEqual([
      'dep-a',
      'ubuntu-id',
      'dep-b',
      'hidden-id',
      'dep-shared',
    ]);
    expect(parentItem?.dependsOnWorkloads).toEqual([
      {
        workloadId: 'dep-a',
        name: 'cs-dep-a',
        displayName: 'Dep A Display',
        workloadKind: 'STANDARD',
      },
      {
        workloadId: 'dep-b',
        name: 'cs-dep-b-name',
        displayName: 'Readable Dep B',
        workloadKind: 'HARNESS',
      },
      {
        workloadId: 'dep-shared',
        name: 'cs-shared',
        displayName: 'cs-shared',
        workloadKind: 'STANDARD',
      },
    ]);
    expect(catalog.find((item) => item.workloadId === 'dep-a')?.dependsOnWorkloads).toEqual([]);
    expect(catalog.every((item) => item.workloadKind !== 'CONTAINER')).toBe(true);
    const serialized = JSON.stringify(parentItem?.dependsOnWorkloads);
    expect(serialized).not.toContain('ubuntu-id');
    expect(serialized).not.toContain('hidden-id');
    expect(serialized).not.toContain('cs-hidden-dep');
    expect(serialized).not.toContain('Hidden Dep');
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(listAllUnfiltered).toHaveBeenCalledTimes(1);
    expect(findByIds).not.toHaveBeenCalled();
  });

  it('T-AG-DEP1/DEP2: list 使用 visible ∪ installedOnly 映射，隐藏已安装可解析，已删除/容器省略，合成项依赖为空', async () => {
    setupListHost(
      [
        { workloadId: 'hidden-installed', name: 'Hidden Installed', installedAt: new Date(), source: 'user' },
        { workloadId: 'deleted-synthetic', name: 'Deleted Synthetic', installedAt: new Date(), source: 'user' },
      ],
      'ubuntu-container',
    );
    const visibleDep = makeItem({
      id: 'visible-dep',
      name: 'cs-visible-dep',
      displayName: 'Visible Dep',
    });
    const hiddenInstalled = makeItem({
      id: 'hidden-installed',
      name: 'cs-hidden-installed',
      displayName: 'Hidden Installed Display',
      visibility: 'HIDDEN',
    });
    const hiddenOnly = makeItem({
      id: 'hidden-only',
      name: 'cs-hidden-only',
      displayName: 'Hidden Only',
      visibility: 'HIDDEN',
    });
    const parent = makeItem({
      id: 'parent-id',
      name: 'cs-parent',
      dependsOnWorkloadIds: ['visible-dep', 'hidden-installed', 'ubuntu-id', 'deleted-synthetic'],
    });
    const parentHiddenOnly = makeItem({
      id: 'parent-hidden-only',
      name: 'cs-parent-hidden-only',
      dependsOnWorkloadIds: ['hidden-only'],
    });
    const ubuntu = makeItem({
      id: 'ubuntu-id',
      name: 'Ubuntu',
      workloadKind: 'container',
      containerKey: 'ubuntu-container',
    });
    const listAll = vi.fn().mockResolvedValue([visibleDep, parent, parentHiddenOnly]);
    const listAllUnfiltered = vi.fn().mockResolvedValue([
      visibleDep,
      hiddenInstalled,
      hiddenOnly,
      parent,
      parentHiddenOnly,
      ubuntu,
    ]);
    const findByIds = vi.fn().mockResolvedValue([hiddenInstalled]);
    const service = new CloudHostWorkloadService({
      catalog: { listAll, listAllUnfiltered, findByIds } as never,
    });

    const items = await service.list(USER_ID, CONTROLLER_ID);

    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(findByIds).toHaveBeenCalledWith(['hidden-installed', 'deleted-synthetic']);
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(listAllUnfiltered).toHaveBeenCalledTimes(1);

    const parentItem = items.find((item) => item.workloadId === 'parent-id');
    expect(parentItem?.dependsOnWorkloadIds).toEqual([
      'visible-dep',
      'hidden-installed',
      'ubuntu-id',
      'deleted-synthetic',
    ]);
    expect(parentItem?.dependsOnWorkloads).toEqual([
      {
        workloadId: 'visible-dep',
        name: 'cs-visible-dep',
        displayName: 'Visible Dep',
        workloadKind: 'STANDARD',
      },
      {
        workloadId: 'hidden-installed',
        name: 'cs-hidden-installed',
        displayName: 'Hidden Installed Display',
        workloadKind: 'STANDARD',
      },
    ]);
    expect(
      items.find((item) => item.workloadId === 'parent-hidden-only')?.dependsOnWorkloads,
    ).toEqual([]);
    const hiddenInstalledItem = items.find((item) => item.workloadId === 'hidden-installed');
    expect(hiddenInstalledItem).toMatchObject({ installed: true, workloadKind: 'STANDARD' });
    const synthetic = items.find((item) => item.workloadId === 'deleted-synthetic');
    expect(synthetic).toMatchObject({
      name: 'Deleted Synthetic',
      workloadKind: 'HARNESS',
      dependsOnWorkloadIds: [],
      dependsOnWorkloads: [],
      installed: true,
    });
    expect(items.every((item) => item.workloadKind !== 'CONTAINER')).toBe(true);
    const serialized = JSON.stringify(parentItem?.dependsOnWorkloads);
    expect(serialized).not.toContain('ubuntu-id');
    expect(serialized).not.toContain('deleted-synthetic');
    expect(serialized).not.toContain('hidden-only');
  });

  it('T-AG-DEP2: listCatalog 名称映射基于按 containerKey 过滤前的可见全集，输出仍仅 standard', async () => {
    const ubuntu = makeItem({
      id: 'ubuntu-id',
      name: 'Ubuntu',
      workloadKind: 'container',
      containerKey: 'ubuntu-container',
    });
    const nixos = makeItem({
      id: 'nixos-id',
      name: 'NixOS',
      workloadKind: 'container',
      containerKey: 'nixos-container',
    });
    const harnessUbuntu = makeItem({
      id: 'harness-ubuntu',
      name: 'cs-harness-ubuntu',
      displayName: 'Harness Ubuntu',
      workloadKind: 'harness',
      dependsOnWorkloadIds: ['ubuntu-id'],
    });
    const parentUbuntu = makeItem({
      id: 'parent-ubuntu',
      name: 'cs-parent-ubuntu',
      dependsOnWorkloadIds: ['harness-ubuntu'],
    });
    const genericStd = makeItem({
      id: 'generic-std',
      name: 'cs-generic',
      dependsOnWorkloadIds: [],
    });
    const nixosStd = makeItem({
      id: 'nixos-std',
      name: 'cs-nixos-std',
      dependsOnWorkloadIds: ['nixos-id'],
    });
    const visible = [ubuntu, nixos, harnessUbuntu, parentUbuntu, genericStd, nixosStd];
    const listAll = vi.fn().mockResolvedValue(visible);
    const listAllUnfiltered = vi.fn().mockResolvedValue([ubuntu, nixos, harnessUbuntu, parentUbuntu, genericStd, nixosStd]);
    const listStandard = vi.fn();
    const service = new CloudHostWorkloadService({
      catalog: { listAll, listAllUnfiltered, listStandard } as never,
    });

    const catalog = await service.listCatalog('tenant-1', 'ubuntu-container');

    expect(listAll).toHaveBeenCalledTimes(1);
    expect(listAllUnfiltered).toHaveBeenCalledTimes(1);
    expect(listStandard).not.toHaveBeenCalled();
    expect(catalog.map((item) => item.workloadId).sort()).toEqual([
      'generic-std',
      'parent-ubuntu',
    ]);
    expect(catalog.every((item) => item.workloadKind === 'STANDARD')).toBe(true);
    const parent = catalog.find((item) => item.workloadId === 'parent-ubuntu');
    expect(parent?.containerKey).toBe('ubuntu-container');
    expect(parent?.dependsOnWorkloads).toEqual([
      {
        workloadId: 'harness-ubuntu',
        name: 'cs-harness-ubuntu',
        displayName: 'Harness Ubuntu',
        workloadKind: 'HARNESS',
      },
    ]);
    expect(catalog.find((item) => item.workloadId === 'generic-std')?.dependsOnWorkloads).toEqual([]);
  });
});
