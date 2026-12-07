import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../models/session-terminal.js', () => ({
  SessionTerminal: {
    updateOne: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
  },
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    find: vi.fn(() => ({ sort: vi.fn(() => ({ lean: vi.fn(async () => []) })) })),
  },
}));

vi.mock('../models/session.js', () => ({ Session: {} }));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async () => 1),
}));

import { AcpPersistenceService, toTerminalEventSnapshot } from './acp-persistence.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { publish } from '../middleware/publish.js';

interface StoreDoc {
  _id: string;
  sessionId: string;
  terminalId: string;
  status?: string;
  cancelState?: string;
  cancelable?: boolean;
  command?: string | null;
  cwd?: string | null;
  signal?: string | null;
  exitCode?: number | null;
  outputSnapshot?: string;
  outputTruncated?: boolean;
  outputBytes?: number;
  seq?: number;
  createdAt?: Date;
  updatedAt?: Date;
  [key: string]: unknown;
}

let store: StoreDoc;

function resetStore(): void {
  store = {
    _id: 't1',
    sessionId: 'sess-1',
    terminalId: 'term-1',
    status: 'running',
    cancelState: 'none',
    cancelable: false,
    outputSnapshot: '',
    outputTruncated: false,
    outputBytes: 0,
    seq: 0,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function applyUpdate(update: Record<string, unknown>): void {
  const set = update.$set as Record<string, unknown> | undefined;
  if (set) {
    for (const [key, value] of Object.entries(set)) {
      if (key === 'size' && value && typeof value === 'object') {
        const size = value as { cols?: number; rows?: number };
        if (size.cols != null) store.cols = size.cols;
        if (size.rows != null) store.rows = size.rows;
      } else {
        store[key] = value;
      }
    }
  }
  const setOnInsert = update.$setOnInsert as Record<string, unknown> | undefined;
  if (setOnInsert) {
    for (const [key, value] of Object.entries(setOnInsert)) {
      if (store[key] === undefined) store[key] = value;
    }
  }
  const inc = update.$inc as Record<string, number> | undefined;
  if (inc) {
    for (const [key, value] of Object.entries(inc)) {
      store[key] = Number(store[key] ?? 0) + value;
    }
  }
  const max = update.$max as Record<string, number> | undefined;
  if (max) {
    for (const [key, value] of Object.entries(max)) {
      store[key] = Math.max(Number(store[key] ?? 0), value);
    }
  }
}

function installModelMock(): void {
  vi.mocked(SessionTerminal.updateOne).mockImplementation((async (
    _filter: unknown,
    update: Record<string, unknown>,
  ) => {
    applyUpdate(update);
    return { acknowledged: true };
  }) as never);
  vi.mocked(SessionTerminal.findOne).mockImplementation((() => ({
    lean: async () => ({ ...store }),
  })) as never);
  vi.mocked(SessionTerminal.findOneAndUpdate).mockImplementation(((
    _filter: unknown,
    update: Record<string, unknown>,
  ) => ({
    lean: async () => {
      applyUpdate(update);
      return { ...store };
    },
  })) as never);
}

describe('AcpPersistenceService 终端持久化（T-TSP1~4）', () => {
  let service: AcpPersistenceService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    resetStore();
    installModelMock();
    service = new AcpPersistenceService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('T-TSP1 patch 三态：省略不变 / null 清除 / 值替换', async () => {
    await service.upsertTerminalPatch('sess-1', { terminalId: 'term-1', command: 'ls', cwd: '/tmp' });
    expect(store.command).toBe('ls');
    expect(store.cwd).toBe('/tmp');

    await service.upsertTerminalPatch('sess-1', { terminalId: 'term-1', cwd: null });
    expect(store.cwd).toBeNull();
    expect(store.command).toBe('ls');

    await service.upsertTerminalPatch('sess-1', { terminalId: 'term-1', command: 'pwd' });
    expect(store.command).toBe('pwd');
  });

  it('T-TSP2 输出快照全量替换并保留 256KiB 尾部，outputBytes 为原始总字节', async () => {
    const oversize = Buffer.alloc(300 * 1024, 0x61);
    await service.upsertTerminalPatch('sess-1', {
      terminalId: 'term-1',
      output: { data: oversize.toString('base64') },
    });

    expect(store.outputBytes).toBe(300 * 1024);
    expect(store.outputTruncated).toBe(true);
    const snapshot = Buffer.from(store.outputSnapshot ?? '', 'base64');
    expect(snapshot).toHaveLength(256 * 1024);
    expect(snapshot[0]).toBe(0x61);
  });

  it('T-TSP2b ingress 已截尾时仍按原始字节写 outputBytes/outputTruncated', async () => {
    const tail = Buffer.alloc(256 * 1024, 0x61);
    await service.upsertTerminalPatch('sess-1', {
      terminalId: 'term-1',
      output: { data: tail.toString('base64'), bytes: 300 * 1024, truncated: true },
    });

    expect(store.outputBytes).toBe(300 * 1024);
    expect(store.outputTruncated).toBe(true);
    expect(Buffer.from(store.outputSnapshot ?? '', 'base64')).toHaveLength(256 * 1024);
  });

  it('T-TSP3 增量缓冲 ≥64KiB 立即刷写且快照追加', async () => {
    await service.appendTerminalOutput('sess-1', {
      terminalId: 'term-1',
      seq: 1,
      chunks: [Buffer.alloc(64 * 1024, 0x62).toString('base64')],
    });

    expect(store.seq).toBe(1);
    expect(store.outputBytes).toBe(64 * 1024);
    expect(Buffer.from(store.outputSnapshot ?? '', 'base64')).toHaveLength(64 * 1024);
    expect(publish).toHaveBeenCalledWith('session:terminal', expect.objectContaining({ type: 'output' }));
  });

  it('T-TSP4 定时刷写与 output 快照替换串行：定时器不得回退权威快照', async () => {
    // 小于刷写阈值：仅挂定时器。
    await service.appendTerminalOutput('sess-1', {
      terminalId: 'term-1',
      seq: 1,
      chunks: [Buffer.from('old').toString('base64')],
    });
    // 定时器刷写与快照替换并发触发：写链保证先后不交错。
    const timerTick = vi.advanceTimersByTimeAsync(2100);
    const patch = service.upsertTerminalPatch('sess-1', {
      terminalId: 'term-1',
      output: { data: Buffer.from('new-authoritative').toString('base64') },
    });
    await Promise.all([timerTick, patch]);

    expect(Buffer.from(store.outputSnapshot ?? '', 'base64').toString()).toBe('new-authoritative');
  });

  it('T-TSP4b per-key 写链串行，不交错读改写', async () => {
    const order: string[] = [];
    const lock = (service as unknown as {
      withTerminalLock: <T>(sessionId: string, terminalId: string, task: () => Promise<T>) => Promise<T>;
    }).withTerminalLock.bind(service);

    const first = lock('sess-1', 'term-1', async () => {
      order.push('a1');
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push('a2');
    });
    const second = lock('sess-1', 'term-1', async () => {
      order.push('b1');
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push('b2');
    });
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all([first, second]);

    expect(order).toEqual(['a1', 'a2', 'b1', 'b2']);
  });

  it('T-TSP0b 快照投影保持枚举大写与 size 归一化', () => {
    expect(toTerminalEventSnapshot({
      _id: 't1',
      sessionId: 'sess-1',
      terminalId: 'term-1',
      size: {},
      status: 'exited',
      cancelState: 'failed',
    })).toMatchObject({
      status: 'EXITED',
      cancelState: 'FAILED',
      cols: null,
      rows: null,
    });
  });
});
