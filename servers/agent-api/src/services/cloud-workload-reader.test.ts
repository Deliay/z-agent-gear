import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ find: vi.fn() }));

vi.mock('../models/cloud-workload.js', () => ({ CloudWorkload: { find: h.find } }));

import { CloudWorkloadReader } from './cloud-workload-reader.js';

function lean(value: unknown[]) {
  return { lean: vi.fn().mockResolvedValue(value) };
}

describe('CloudWorkloadReader.listHarnessWorkloads 可见性语义 (T-VIS-READER)', () => {
  const reader = new CloudWorkloadReader();

  beforeEach(() => {
    h.find.mockReset();
    h.find.mockReturnValue(lean([]));
  });

  it('undefined = 系统视角不过滤；null/空 = 无租户返回空集合', async () => {
    await reader.listHarnessWorkloads(undefined);
    expect(h.find).toHaveBeenLastCalledWith({ workloadKind: 'harness' });

    await reader.listHarnessWorkloads(null);
    expect(h.find).toHaveBeenLastCalledWith({
      workloadKind: 'harness',
      _id: { $in: [] },
    });

    await reader.listHarnessWorkloads('tenant-a');
    expect(h.find).toHaveBeenLastCalledWith({
      workloadKind: 'harness',
      $or: [{ visibility: { $ne: 'hidden' } }, { visibleTenantIds: 'tenant-a' }],
    });
  });
});
