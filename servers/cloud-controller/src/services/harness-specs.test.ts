import { describe, it, expect, vi } from 'vitest';
import { createTestLogger } from '../observability/testing.js';
import {
  assembleHarnessSpecs,
  buildHarnessSpec,
  validateHarnessSpecs,
} from './harness-specs.js';
import type { CloudWorkloadEntity, WorkloadRepository } from '../repositories/workload-repository.js';

function workload(overrides: Partial<CloudWorkloadEntity> = {}): CloudWorkloadEntity {
  return {
    id: 'w1',
    name: 'My Agent',
    displayName: 'My Agent',
    initScript: null,
    postScript: null,
    workloadKind: 'harness',
    harnessType: null,
    harnessKey: 'my_agent',
    acpCommand: 'my-agent',
    acpArgs: ['--acp'],
    probeCommand: 'my-agent --version',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('harness-specs (T-CC-HS)', () => {
  it('validateHarnessSpecs: 集合一致通过；不一致/非法字段拒绝', () => {
    const specs = [
      {
        key: 'my_agent',
        displayName: 'My Agent',
        protocolMode: 'ACP',
        command: 'my-agent',
        args: ['--acp'],
        probeCommand: null,
        tuiAttachCommand: [],
        ptyCliCommand: [],
        hookEnvName: null,
      },
    ];
    expect(validateHarnessSpecs(['my_agent'], specs)).toEqual({ ok: true, specs });
    expect(validateHarnessSpecs(['a', 'b'], specs)).toMatchObject({ ok: false });
    expect(validateHarnessSpecs(['my_agent'], [{ ...specs[0], command: '' }])).toMatchObject({
      ok: false,
    });
    expect(
      validateHarnessSpecs(['my_agent'], [{ ...specs[0], args: Array(21).fill('x') }]),
    ).toMatchObject({ ok: false });
  });

  it('buildHarnessSpec: key 优先 harnessKey，回退 harnessType；缺命令返回 null', () => {
    expect(buildHarnessSpec(workload())).toMatchObject({
      key: 'my_agent',
      command: 'my-agent',
      args: ['--acp'],
      probeCommand: 'my-agent --version',
    });
    expect(buildHarnessSpec(workload({ harnessKey: null, harnessType: 'opencode', acpArgs: [] }))).toMatchObject({
      key: 'opencode',
    });
    expect(buildHarnessSpec(workload({ acpCommand: '' }))).toBeNull();
  });

  it('assembleHarnessSpecs: 缺失/非法 key 跳过并 warn，不阻断其他 key', async () => {
    const repository: WorkloadRepository = {
      findByIds: vi.fn(),
      findById: vi.fn(),
      findByHarnessKeys: vi.fn().mockResolvedValue([workload()]),
    };
    const logger = createTestLogger();
    const specs = await assembleHarnessSpecs(['my_agent', 'missing'], repository, logger.logger);
    expect(specs).toHaveLength(1);
    expect(specs[0].key).toBe('my_agent');
    expect(logger.records.some((record) => record.msg === 'skip harness spec assembly')).toBe(true);
  });
});
