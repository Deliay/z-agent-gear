import { describe, it, expect, vi } from 'vitest';
import { createTestLogger } from '../observability/testing.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assembleHarnessSpecs, buildHarnessSpec, validateHarnessSpecs } from './harness-specs.js';
import { InMemoryWorkloadRepository, type CloudWorkloadEntity } from '../repositories/workload-repository.js';
import { InMemoryHarnessConfigRepository } from '../repositories/harness-config-repository.js';

function workload(overrides: Partial<CloudWorkloadEntity> = {}): CloudWorkloadEntity {
  return {
    id: 'w1', name: 'CLI', displayName: 'CLI', initScript: null, postScript: null,
    workloadKind: 'harness', harnessKey: 'qa_cli', acpCommand: null, acpArgs: [],
    protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'], hookEnvName: 'MY_HOOK',
    createdAt: new Date(), updatedAt: new Date(), ...overrides,
  };
}

describe('cloud-controller harness-specs 原生 TUI', () => {
  it('PTY_CLI spec 字段齐全且合并 harnessconfigs.tuiAttachCommand', async () => {
    const repo = new InMemoryWorkloadRepository([
      workload(),
      workload({ id: 'w2', harnessKey: 'qa_acp', protocolMode: 'ACP', acpCommand: 'cli-acp', ptyCliCommand: [], hookEnvName: null, displayName: 'ACP' }),
      workload({ id: 'w3', harnessKey: 'bad_cli', ptyCliCommand: ['fake', 'a|b'] }),
    ]);
    const configs = new InMemoryHarnessConfigRepository({ qa_acp: ['tui-cli', '--resume={{acpSessionId}}'] });
    const specs = await assembleHarnessSpecs(['qa_cli', 'qa_acp', 'bad_cli', 'missing'], repo, createTestLogger().logger, configs);
    expect(specs).toHaveLength(2);
    expect(specs.find((s) => s.key === 'qa_cli')).toEqual({
      key: 'qa_cli', displayName: 'CLI', protocolMode: 'PTY_CLI', command: '', args: [],
      probeCommand: null, tuiAttachCommand: [], ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'], hookEnvName: 'MY_HOOK',
    });
    expect(specs.find((s) => s.key === 'qa_acp')?.tuiAttachCommand).toEqual(['tui-cli', '--resume={{acpSessionId}}']);
  });

  it('共享 fixture ACP/PTY_CLI 合法向量与非法向量实际消费', () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
    for (const spec of [fixture.harnessSpecs.acpSpec, fixture.harnessSpecs.ptyCliSpec]) {
      expect(validateHarnessSpecs([spec.key], [spec])).toMatchObject({ ok: true });
    }
    expect(validateHarnessSpecs(['bad'], [{ ...fixture.harnessSpecs.ptyCliSpec, key: 'bad', ptyCliCommand: fixture.validation.ptyCli.metacharacter }])).toMatchObject({ ok: false });
    expect(validateHarnessSpecs(['bad'], [{ ...fixture.harnessSpecs.tuiAttachBad ? fixture.harnessSpecs.tuiAttachBad : { ...fixture.harnessSpecs.acpSpec, key: 'bad', tuiAttachCommand: fixture.validation.tuiAttach.interpreter } }])).toMatchObject({ ok: false });
    expect(fixture.harnessSpecs.result.applied).toBe(true);
  });

  it('validateHarnessSpecs 拒绝非法 PTC/模板元素', () => {
    expect(validateHarnessSpecs(['x'], [{ key: 'x', protocolMode: 'PTY_CLI', ptyCliCommand: ['a', 'b|c'] }]).ok).toBe(false);
    expect(validateHarnessSpecs(['x'], [{ key: 'x', protocolMode: 'PTY_CLI', protocolMode2: 'x', ptyCliCommand: ['a'] }]).ok).toBe(true);
    expect(buildHarnessSpec(workload({ ptyCliCommand: [] }))).toBeNull();
  });
});
