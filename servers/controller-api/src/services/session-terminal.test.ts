import { describe, it, expect } from 'vitest';
import { toTerminalEventSnapshot } from './acp-persistence.js';

describe('SessionTerminal 事件投影（T-TSP0）', () => {
  it('size 空对象归一化为 null（Mongoose nested 陷阱）', () => {
    const snapshot = toTerminalEventSnapshot({
      _id: 't1',
      sessionId: 's1',
      terminalId: 'term-1',
      size: {},
      status: 'running',
      cancelState: 'none',
      outputBytes: 3,
      seq: 1,
    });
    expect(snapshot.cols).toBeNull();
    expect(snapshot.rows).toBeNull();
  });

  it('状态与取消态投影为 GraphQL 枚举大写', () => {
    const snapshot = toTerminalEventSnapshot({
      _id: 't1',
      sessionId: 's1',
      terminalId: 'term-1',
      size: { cols: 120, rows: 40 },
      status: 'exited',
      cancelState: 'accepted',
      exitCode: 0,
      signal: 'SIGTERM',
      cancelable: false,
      outputSnapshot: 'YQ==',
      outputTruncated: true,
      outputBytes: 100,
      seq: 3,
    });
    expect(snapshot).toMatchObject({
      status: 'EXITED',
      cancelState: 'ACCEPTED',
      cols: 120,
      rows: 40,
      exitCode: 0,
      signal: 'SIGTERM',
      output: 'YQ==',
      outputTruncated: true,
      outputBytes: 100,
      seq: 3,
    });
  });
});
