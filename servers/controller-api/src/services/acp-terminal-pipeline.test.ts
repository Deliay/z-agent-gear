import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: {
    findByIdAndUpdate: vi.fn(),
    findOneAndUpdate: vi.fn(),
    findByIdAndDelete: vi.fn(),
    find: vi.fn(),
    findById: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
  },
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    create: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteMany: vi.fn(),
    find: vi.fn(() => ({ sort: vi.fn(() => ({ lean: vi.fn(async () => []) })) })),
  },
}));

vi.mock('../models/session-terminal.js', () => ({
  SessionTerminal: {
    updateOne: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    exists: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(() => ({
    set: vi.fn(async () => 'OK'),
  })),
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async () => 1),
}));

import { ACPSessionManager } from './acp-session-manager.js';
import { HarnessLoginRegistry } from './harness-login-registry.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { createTestLogger } from '../observability/testing.js';

interface StoreDoc {
  _id: string;
  sessionId: string;
  terminalId: string;
  status?: string;
  cancelState?: string;
  cancelable?: boolean;
  outputSnapshot?: string;
  outputTruncated?: boolean;
  outputBytes?: number;
  seq?: number;
  createdAt?: Date;
  updatedAt?: Date;
  [key: string]: unknown;
}

let store: StoreDoc;

function resetStore(terminalId: string): void {
  store = {
    _id: 't1',
    sessionId: 'sess-1',
    terminalId,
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
      store[key] = value;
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

function createManager(): ACPSessionManager {
  const manager = new ACPSessionManager(
    new HarnessLoginRegistry(),
    createTestLogger('acp-terminal-pipeline').logger,
  );
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set('sess-1', {
    sessionId: 'sess-1',
    controllerId: 'ctrl-owner',
    controllerSocket: { emit: vi.fn() },
  });
  return manager;
}

describe('终端 ingress → 持久化端到端（T-TSM2d）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installModelMock();
  });

  it.each([300 * 1024, 500 * 1024])(
    '%i 字节快照落库保留 256KiB 尾窗，outputBytes 为原始累计、outputTruncated=true',
    async (size) => {
      resetStore('term-1');
      const manager = createManager();
      const snapshot = Buffer.alloc(size, 0x61);
      snapshot[size - 1] = 0x7a;

      await expect(manager.handleControllerTerminalUpdate('sess-1', 'ctrl-owner', {
        terminalId: 'term-1',
        output: { data: snapshot.toString('base64') },
      })).resolves.toBe(true);

      expect(store.outputBytes).toBe(size);
      expect(store.outputTruncated).toBe(true);
      const persisted = Buffer.from(store.outputSnapshot ?? '', 'base64');
      expect(persisted).toHaveLength(256 * 1024);
      expect(persisted[persisted.length - 1]).toBe(0x7a);
    },
  );
});
