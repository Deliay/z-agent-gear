import { describe, it, expect } from 'vitest';
import { NATIVE_TUI_INDEXES, name } from './053-native-tui-dual-track-indexes.js';

describe('migration 053 native tui indexes', () => {
  it('索引名称/键/部分过滤表达式符合方案', () => {
    expect(name).toBe('053-native-tui-dual-track-indexes');
    expect(NATIVE_TUI_INDEXES.map((i) => i.options.name)).toEqual([
      'session_takeover_sweep',
      'session_protocol_mode',
      'uniq_todo_cli_attention',
      'todo_cli_attention_session',
    ]);
    expect(NATIVE_TUI_INDEXES[2]!.options.unique).toBe(true);
    expect(NATIVE_TUI_INDEXES[2]!.options.partialFilterExpression).toEqual({ type: 'cli_attention_request' });
  });
});
