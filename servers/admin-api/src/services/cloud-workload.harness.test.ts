import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  workload: {
    find: vi.fn(),
    findOne: vi.fn(),
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    create: vi.fn(),
    deleteOne: vi.fn(),
  },
  tenant: {
    find: vi.fn(),
  },
  harnessConfig: {
    upsertConfig: vi.fn(),
    deleteConfig: vi.fn(),
    getCompactCommand: vi.fn(),
  },
}));

vi.mock('../models/cloud-workload.js', () => ({ CloudWorkload: h.workload }));
vi.mock('../models/cloud-workload-log.js', () => ({ findStoredWorkloadLogs: vi.fn() }));
vi.mock('../models/tenant.js', () => ({ Tenant: h.tenant }));
vi.mock('./harness-config.js', () => ({
  validateCompactCommand: (raw: unknown) => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value || value.length > 64 || !value.startsWith('/')) {
      throw new Error('invalid compact command');
    }
    return value;
  },
  harnessConfigService: h.harnessConfig,
}));

import { CloudWorkloadService } from './cloud-workload.js';

const service = new CloudWorkloadService();

function lean(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value), select: vi.fn().mockReturnThis() };
}

function doc(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'w1' },
    name: 'wl',
    initScript: 'echo ok',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'standard',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function baseHarness(overrides: Record<string, unknown> = {}) {
  return {
    name: 'agent',
    initScript: 'echo ok',
    workloadKind: 'HARNESS',
    harnessKey: 'my_agent',
    acpCommand: 'my-agent',
    ...overrides,
  };
}

describe('CloudWorkloadService harness/visibility (T-ADMIN-WL / T-ADMIN-VIS)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.workload.findOne.mockReturnValue(lean(null));
    h.tenant.find.mockReturnValue(lean([]));
    h.workload.create.mockImplementation(async (payload: Record<string, unknown>) => ({
      toObject: () => doc(payload),
    }));
    h.harnessConfig.upsertConfig.mockResolvedValue({});
    h.harnessConfig.deleteConfig.mockResolvedValue(undefined);
    h.harnessConfig.getCompactCommand.mockResolvedValue(null);
  });

  it('T-ADMIN-WL-HK1/2/3: key 格式、保留字（大小写不敏感）、重复', async () => {
    for (const key of ['My_Agent', '1agent', 'agent!']) {
      await expect(service.create(baseHarness({ harnessKey: key }))).rejects.toThrow(
        /^invalid harness key$/,
      );
    }
    for (const key of ['opencode', 'OPENCODE', 'github_copilot', 'Claude_Code']) {
      await expect(service.create(baseHarness({ harnessKey: key, name: `n-${key}` }))).rejects.toThrow(
        /^harness key is reserved$/,
      );
    }
    h.workload.findOne.mockReturnValue(lean({ _id: 'existing' }));
    await expect(service.create(baseHarness())).rejects.toThrow(/^harness key already exists$/);
    expect(h.workload.create).not.toHaveBeenCalled();
  });

  it('T-ADMIN-WL-HK4/5: acpCommand 必填、args/probe 越界', async () => {
    await expect(service.create(baseHarness({ acpCommand: '  ' }))).rejects.toThrow(
      /^acp command is required$/,
    );
    await expect(
      service.create(baseHarness({ acpArgs: Array.from({ length: 21 }, () => 'a') })),
    ).rejects.toThrow(/^invalid acp args$/);
    await expect(service.create(baseHarness({ acpArgs: ['a'.repeat(129)] }))).rejects.toThrow(
      /^invalid acp args$/,
    );
    await expect(service.create(baseHarness({ probeCommand: 'x'.repeat(513) }))).rejects.toThrow(
      /^invalid probe command$/,
    );
    expect(h.workload.create).not.toHaveBeenCalled();
  });

  it('T-ADMIN-WL-HK7: 标准负载携带 Harness 配置被拒绝', async () => {
    await expect(
      service.create({ name: 'std', initScript: 'echo ok', harnessKey: 'my_agent' }),
    ).rejects.toThrow(/^harness config is only allowed for harness workload$/);
  });

  it('T-ADMIN-VIS1/2/3: 缺省 public、hidden 空名单、hidden 名单去重保序', async () => {
    const tenantId = '507f1f77bcf86cd799439011';
    const tenantId2 = '507f1f77bcf86cd799439012';
    h.tenant.find.mockReturnValue(lean([{ _id: tenantId }, { _id: tenantId2 }]));

    await service.create({ name: 'public', initScript: 'echo ok' });
    expect(h.workload.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ visibility: 'public', visibleTenantIds: [] }),
    );

    await service.create({
      name: 'hidden-empty',
      initScript: 'echo ok',
      visibility: 'HIDDEN',
    });
    expect(h.workload.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ visibility: 'hidden', visibleTenantIds: [] }),
    );

    await service.create({
      name: 'hidden-list',
      initScript: 'echo ok',
      visibility: 'HIDDEN',
      visibleTenantIds: [tenantId, tenantId2, tenantId],
    });
    expect(h.workload.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ visibility: 'hidden', visibleTenantIds: [tenantId, tenantId2] }),
    );
  });

  it('T-ADMIN-VIS4/5/7: public 清空、不存在租户、上限 200', async () => {
    h.tenant.find.mockReturnValue(lean([]));
    await expect(
      service.create({
        name: 'missing',
        initScript: 'echo ok',
        visibility: 'HIDDEN',
        visibleTenantIds: ['507f1f77bcf86cd799439011'],
      }),
    ).rejects.toThrow(/^invalid tenant in visible tenants$/);

    const many = Array.from({ length: 201 }, (_, index) =>
      `507f1f77bcf86cd79943${String(index).padStart(4, '0')}`,
    );
    await expect(
      service.create({
        name: 'many',
        initScript: 'echo ok',
        visibility: 'HIDDEN',
        visibleTenantIds: many,
      }),
    ).rejects.toThrow(/^too many visible tenants$/);

    h.workload.findById.mockReturnValue(
      lean(doc({ visibility: 'hidden', visibleTenantIds: ['507f1f77bcf86cd799439011'] })),
    );
    h.workload.findByIdAndUpdate.mockReturnValue(
      Promise.resolve(doc({ visibility: 'public', visibleTenantIds: [] })),
    );
    await service.update('w1', { visibility: 'PUBLIC', visibleTenantIds: ['507f1f77bcf86cd799439011'] });
    expect(h.workload.findByIdAndUpdate).toHaveBeenCalledWith(
      'w1',
      expect.objectContaining({ visibility: 'public', visibleTenantIds: [] }),
      expect.anything(),
    );
  });

  it('T-ADMIN-WL9: 内置 Harness 命令不可变、不可删除', async () => {
    h.workload.findById.mockReturnValue(
      lean(
        doc({
          workloadKind: 'harness',
          isPreset: true,
          harnessKey: 'opencode',
          acpCommand: 'opencode',
          acpArgs: ['acp'],
          probeCommand: 'opencode -v',
        }),
      ),
    );
    await expect(service.update('w1', { acpCommand: 'other' })).rejects.toThrow(
      /^preset harness command is immutable$/,
    );
    await expect(service.delete('w1')).rejects.toThrow(/^preset workload cannot be deleted$/);
    expect(h.workload.deleteOne).not.toHaveBeenCalled();
  });

  it('T-ADMIN-WL9b: 编辑 Harness 可维护 compactCommand（写 harnessconfigs）', async () => {
    h.workload.findById.mockReturnValue(
      lean(
        doc({
          workloadKind: 'harness',
          harnessKey: 'opencode',
          acpCommand: 'opencode',
          acpArgs: ['acp'],
          probeCommand: 'opencode -v',
        }),
      ),
    );
    h.workload.findByIdAndUpdate.mockResolvedValue(
      doc({ workloadKind: 'harness', harnessKey: 'opencode', acpCommand: 'opencode' }),
    );

    await service.update('w1', { compactCommand: '  /sum  ' });

    expect(h.harnessConfig.upsertConfig).toHaveBeenCalledWith('opencode', '/sum');
  });

  it('T-ADMIN-WL9c: compactCommand 写失败时不产生工作负载半更新', async () => {
    h.workload.findById.mockReturnValue(
      lean(
        doc({
          workloadKind: 'harness',
          harnessKey: 'opencode',
          acpCommand: 'opencode',
        }),
      ),
    );
    h.harnessConfig.upsertConfig.mockRejectedValueOnce(new Error('harness config down'));

    await expect(service.update('w1', { compactCommand: '/sum' })).rejects.toThrow(
      /^harness config down$/,
    );
    expect(h.workload.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('T-ADMIN-WL10: 删除自定义 Harness 先清理配置行', async () => {
    h.workload.findById.mockReturnValue(
      lean(doc({ workloadKind: 'harness', harnessKey: 'my_agent', acpCommand: 'my-agent' })),
    );
    h.workload.deleteOne.mockResolvedValue({ deletedCount: 1 });
    await expect(service.delete('w1')).resolves.toBe(true);
    expect(h.harnessConfig.deleteConfig).toHaveBeenCalledWith('my_agent');
    expect(h.workload.deleteOne).toHaveBeenCalledWith({ _id: 'w1' });
  });
});
