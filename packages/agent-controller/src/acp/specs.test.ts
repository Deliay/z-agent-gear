import { describe, it, expect } from 'vitest';
import {
  DynamicHarnessRegistry,
  normalizeHarnessSpecs,
  parseHarnessSpecsEnv,
  runProbeCommand,
} from './specs.js';

const SPEC = {
  key: 'my_agent',
  displayName: 'My Agent',
  command: 'my-agent',
  args: ['--acp'],
  probeCommand: 'my-agent --version',
};

describe('agent-gear dynamic harness specs (T-WORKER)', () => {
  it('parseHarnessSpecsEnv: 合法 JSON 数组解析；非法整体回退 []', () => {
    expect(parseHarnessSpecsEnv(JSON.stringify([SPEC]))).toEqual([SPEC]);
    expect(parseHarnessSpecsEnv('not-json')).toEqual([]);
    expect(parseHarnessSpecsEnv(JSON.stringify({ key: 'x' }))).toEqual([]);
    expect(parseHarnessSpecsEnv(JSON.stringify([{ ...SPEC, key: 'Bad_Key' }]))).toEqual([]);
    expect(parseHarnessSpecsEnv(undefined)).toEqual([]);
  });

  it('normalizeHarnessSpecs: 去重/字段校验（事件 payload）', () => {
    expect(normalizeHarnessSpecs([SPEC])).toEqual([SPEC]);
    expect(normalizeHarnessSpecs([SPEC, { ...SPEC }])).toBeNull();
    expect(normalizeHarnessSpecs([{ ...SPEC, command: '' }])).toBeNull();
  });

  it('DynamicHarnessRegistry: 全量原子替换 + list/get', () => {
    const registry = new DynamicHarnessRegistry();
    registry.replace([SPEC]);
    expect(registry.size).toBe(1);
    expect(registry.get('my_agent')).toEqual(SPEC);
    registry.replace([{ ...SPEC, key: 'other', command: 'other' }]);
    expect(registry.get('my_agent')).toBeUndefined();
    expect(registry.list()).toHaveLength(1);
  });

  it('runProbeCommand: 成功返回 stdout，非法命令/超时返回 null', async () => {
    await expect(runProbeCommand('echo 1.2.3', 1000)).resolves.toContain('1.2.3');
    await expect(runProbeCommand('definitely-not-a-command-xyz', 500)).resolves.toBeNull();
  });
});
