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
  protocolMode: 'ACP' as const,
  command: 'my-agent',
  args: ['--acp'],
  probeCommand: 'my-agent --version',
  tuiAttachCommand: [],
  ptyCliCommand: [],
  hookEnvName: null,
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
    expect(normalizeHarnessSpecs([SPEC])).toEqual({ specs: [SPEC], skipped: [] });
    expect(normalizeHarnessSpecs([SPEC, { ...SPEC }])).toEqual({
      specs: [SPEC],
      skipped: [{ key: 'my_agent', reason: 'duplicate_key' }],
    });
    expect(normalizeHarnessSpecs([{ ...SPEC, command: '' }])).toEqual({
      specs: [],
      skipped: [{ key: 'my_agent', reason: 'invalid_spec' }],
    });
    expect(normalizeHarnessSpecs('bad')).toBeNull();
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

describe('AcpDetector dynamic registry (T-WORKER-DYN)', () => {
  it('动态注册表优先于内置 spawn 配置；无 probe 时检测 command 可执行', async () => {
    const { AcpDetector } = await import('./detector.js');
    const registry = new DynamicHarnessRegistry();
    registry.replace([
      {
        key: 'my_agent',
        displayName: 'My Agent',
        protocolMode: 'ACP' as const,
        command: 'echo',
        args: ['custom-arg'],
        probeCommand: null,
        tuiAttachCommand: [],
        ptyCliCommand: [],
        hookEnvName: null,
      },
      {
        key: 'probe_agent',
        displayName: 'Probe Agent',
        protocolMode: 'ACP' as const,
        command: 'echo',
        args: [],
        probeCommand: 'echo 9.9.9',
        tuiAttachCommand: [],
        ptyCliCommand: [],
        hookEnvName: null,
      },
    ]);
    const detector = new AcpDetector(registry);
    expect(detector.getSpawnerConfig('my_agent')).toEqual({
      command: 'echo',
      args: ['custom-arg'],
    });
    // 内置 key 不被动态表覆盖
    expect(detector.getSpawnerConfig('opencode')).toEqual({ command: 'opencode', args: ['acp'] });

    const detected = await detector.detect();
    const dynamic = detected.filter((item) => item.type === 'my_agent' || item.type === 'probe_agent');
    expect(dynamic).toHaveLength(2);
    expect(dynamic.find((item) => item.type === 'my_agent')?.available).toBe(true);
    expect(dynamic.find((item) => item.type === 'probe_agent')?.version).toBe('9.9.9');
  });
});
