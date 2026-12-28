import { describe, expect, it } from 'vitest';
import {
  HANDOFF_NOTE_MAX_LENGTH,
  defaultHandoffModeModel,
  selectHandoffTargets,
  validateHandoffNote,
} from '../handoff-defaults';

describe('handoff-defaults（T-HOFW5）', () => {
  const capabilities = [
    { type: 'opencode', available: true },
    { type: 'claude_code', available: true },
    { type: 'gemini_cli', available: false },
    { type: 'codex', available: true },
  ];

  it('仅保留 available=true 的目标，默认选第一个非源 Harness', () => {
    const result = selectHandoffTargets(capabilities, 'opencode');

    expect(result.targets.map((item) => item.type)).toEqual(['opencode', 'claude_code', 'codex']);
    expect(result.defaultTarget).toBe('claude_code');
  });

  it('过滤 PTY_CLI 条目（仅支持 ACP 目标），缺省 protocolMode 按 ACP 兼容', () => {
    const result = selectHandoffTargets([
      { type: 'opencode', available: true },
      { type: 'aider_cli', available: true, protocolMode: 'PTY_CLI' },
      { type: 'codex', available: true, protocolMode: 'ACP' },
    ], 'opencode');
    expect(result.targets.map((item) => item.type)).toEqual(['opencode', 'codex']);
    expect(result.defaultTarget).toBe('codex');
  });

  it('没有其它 Harness 可用时回退源 Harness', () => {
    const result = selectHandoffTargets([{ type: 'opencode', available: true }], 'opencode');

    expect(result.defaultTarget).toBe('opencode');
  });

  it('无可用目标时返回 null', () => {
    const result = selectHandoffTargets([{ type: 'opencode', available: false }], 'opencode');

    expect(result.targets).toEqual([]);
    expect(result.defaultTarget).toBeNull();
  });

  it('同 Harness 缺省继承源 Mode/Model', () => {
    expect(defaultHandoffModeModel('opencode', 'opencode', 'build', 'gpt-5')).toEqual({
      modeId: 'build',
      modelId: 'gpt-5',
    });
  });

  it('跨 Harness 缺省使用目标默认（空值）', () => {
    expect(defaultHandoffModeModel('codex', 'opencode', 'build', 'gpt-5')).toEqual({
      modeId: '',
      modelId: '',
    });
  });

  it('备注长度边界：2,000 合法，超过则给出提示', () => {
    expect(validateHandoffNote('x'.repeat(HANDOFF_NOTE_MAX_LENGTH))).toBeNull();
    expect(validateHandoffNote('x'.repeat(HANDOFF_NOTE_MAX_LENGTH + 1))).toContain('2,000');
  });
});
