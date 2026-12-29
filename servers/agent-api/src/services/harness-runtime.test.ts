import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';

const h = vi.hoisted(() => ({
  workload: { findOne: vi.fn(), find: vi.fn() },
  config: { findOne: vi.fn(), find: vi.fn() },
}));
vi.mock('../models/cloud-workload.js', () => ({ CloudWorkload: h.workload }));
vi.mock('../models/harness-config.js', () => ({ HarnessConfig: h.config }));

import {
  assembleHarnessSpecsForSync,
  getHarnessRuntimeDefinition,
  listHarnessRuntimeDefinitions,
} from './harness-runtime.js';

function lean(value: unknown) { return { lean: vi.fn(async () => value) }; }

describe('harness-runtime 聚合读模型', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  });

  it('保留 5 个内置 ACP key 恒可见且可覆盖 tuiAttachCommand', async () => {
    h.config.findOne.mockReturnValue(lean({ harnessKey: 'claude_code', tuiAttachCommand: ['claude-agent-acp', '--resume={{acpSessionId}}'] }));
    const def = await getHarnessRuntimeDefinition('claude_code');
    expect(def).toMatchObject({
      key: 'claude_code',
      protocolMode: 'ACP',
      tuiAttachCommand: ['claude-agent-acp', '--resume={{acpSessionId}}'],
    });
  });

  it('合并两表字段并按租户可见性过滤', async () => {
    h.workload.find.mockReturnValue(lean([
      { harnessKey: 'qa_cli', name: 'QA', protocolMode: 'PTY_CLI', ptyCliCommand: ['fake', '--cwd={{cwd}}'], hookEnvName: 'MY_HOOK', visibility: 'public' },
    ]));
    h.config.find.mockReturnValue(lean([]));
    const defs = await listHarnessRuntimeDefinitions('tenant-1');
    expect(defs[0]).toMatchObject({ key: 'qa_cli', protocolMode: 'PTY_CLI', ptyCliCommand: ['fake', '--cwd={{cwd}}'], hookEnvName: 'MY_HOOK' });
  });

  it('assembleHarnessSpecsForSync 排除保留 key、跳过非法项并合并 tuiAttachCommand', async () => {
    h.workload.find.mockReturnValue(lean([
      { harnessKey: 'opencode', name: 'OpenCode', protocolMode: 'ACP', acpCommand: 'opencode', acpArgs: ['acp'] },
      { harnessKey: 'claude_code', name: 'Claude', protocolMode: 'ACP', acpCommand: 'claude' },
      { harnessKey: 'qa_cli', name: 'QA', protocolMode: 'PTY_CLI', ptyCliCommand: ['fake', '--cwd={{cwd}}'], hookEnvName: 'MY_HOOK' },
      { harnessKey: 'bad_cli', name: 'Bad', protocolMode: 'PTY_CLI', ptyCliCommand: ['fake', 'a|b'] },
    ]));
    h.config.find.mockReturnValue(lean([{ harnessKey: 'opencode', tuiAttachCommand: ['tui', '--resume={{acpSessionId}}'] }]));
    const { specs, skipped } = await assembleHarnessSpecsForSync();
    expect(specs.map((s) => s.key)).toEqual(['opencode', 'qa_cli']);
    expect(specs[0]!.tuiAttachCommand).toEqual(['tui', '--resume={{acpSessionId}}']);
    expect(skipped).toEqual([{ key: 'bad_cli', reason: 'command contains shell metacharacters' }]);
  });
});
