import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: {
    findById: vi.fn(),
    findByIdAndDelete: vi.fn(),
    findByIdAndUpdate: vi.fn(),
  },
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    create: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/subagent-node.js', () => ({
  SubagentNode: {
    findOne: vi.fn(),
    countDocuments: vi.fn(),
    create: vi.fn(),
    updateOne: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/session-plan.js', () => ({
  SessionPlan: {
    findOneAndDelete: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { ACPSessionManager } from './acp-session-manager.js';
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { SubagentNode } from '../models/subagent-node.js';
import { getRedisClient } from '../middleware/redis.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

const mockRedis = {
  publish: vi.fn(),
  set: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
};

type Doc = Record<string, unknown> & {
  _id: string;
  createdAt: Date;
  updatedAt: Date;
};

let nodes: Doc[] = [];

function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, value]) => doc[key] === value);
}

function applyUpdate(doc: Doc, op: Record<string, unknown>): void {
  const set = op.$set as Record<string, unknown> | undefined;
  const unset = op.$unset as Record<string, unknown> | undefined;
  if (set) Object.assign(doc, set);
  if (unset) {
    for (const key of Object.keys(unset)) delete doc[key];
  }
  const push = op.$push as { history?: { $each?: unknown[]; $slice?: number } } | undefined;
  if (push?.history?.$each) {
    const current = Array.isArray(doc.history) ? (doc.history as unknown[]) : [];
    const next = [...current, ...push.history.$each];
    const slice = push.history.$slice;
    doc.history = typeof slice === 'number' && slice < 0 ? next.slice(slice) : next;
  }
  doc.updatedAt = new Date();
}

function seedNode(partial: Record<string, unknown> = {}): Doc {
  const now = new Date();
  const doc: Doc = {
    _id: `node-${nodes.length + 1}`,
    sessionId: 'sess-1',
    subagentId: 'sub-1',
    parentSubagentId: null,
    path: ['sub-1'],
    title: null,
    description: null,
    state: null,
    stopReason: null,
    cancelSupported: false,
    toolCallId: null,
    cwd: null,
    startedAt: now,
    endedAt: null,
    stateChangedAt: null,
    history: [],
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
  nodes.push(doc);
  return doc;
}

function createdDoc(input: Record<string, unknown>): Doc {
  const now = new Date();
  return {
    _id: `node-${nodes.length + 1}`,
    createdAt: now,
    updatedAt: now,
    ...input,
  };
}

describe('ACPSessionManager - SubagentNode tree', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    nodes = [];
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.findById).mockReturnValue({
      select: () => ({
        lean: async () => ({ externalSessionId: 'main-acp' }),
      }),
      lean: async () => ({ externalSessionId: 'main-acp' }),
    } as never);
    vi.mocked(SubagentNode.findOne).mockImplementation(((filter: Record<string, unknown>) => ({
      lean: async () => nodes.find((doc) => matches(doc, filter)) ?? null,
    })) as never);
    vi.mocked(SubagentNode.countDocuments).mockImplementation((async () => nodes.length) as never);
    vi.mocked(SubagentNode.create).mockImplementation((async (input: Record<string, unknown>) => {
      const doc = createdDoc(input);
      nodes.push(doc);
      return doc;
    }) as never);
    vi.mocked(SubagentNode.updateOne).mockImplementation((async (
      filter: Record<string, unknown>,
      op: Record<string, unknown>,
    ) => {
      const doc = nodes.find((entry) => matches(entry, filter));
      if (doc) applyUpdate(doc, op);
      return { acknowledged: true };
    }) as never);
    vi.mocked(SubagentNode.deleteMany).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue({
      select: () => ({ lean: async () => null }),
      lean: async () => null,
    } as never);
    vi.mocked(AcpMessage.updateMany).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(AcpMessage.create).mockImplementation((async (input: Record<string, unknown>) => {
      const doc = { _id: 'msg-1', createdAt: new Date(), ...input };
      return { toObject: () => doc };
    }) as never);
    vi.mocked(AcpMessage.findOneAndUpdate).mockImplementation((async (input: Record<string, unknown>) => {
      const doc = { _id: 'msg-1', createdAt: new Date(), ...input };
      return { toObject: () => doc };
    }) as never);

    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLog.logger);
  });

  it('T-SAGSM1: announce 根节点（scope=主会话）写 path/startedAt/capabilities/截断字段', async () => {
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: 'x'.repeat(260),
      description: 'desc',
      capabilities: { cancel: true },
      state: { state: 'running' },
      cwd: '/'.concat('c'.repeat(2000)),
      _meta: { toolCallId: 'tc-1' },
    } as never, 'main-acp');

    expect(nodes).toHaveLength(1);
    expect(nodes.some((entry) => entry.subagentId === 'main-acp')).toBe(false);
    const node = nodes[0];
    expect(node).toMatchObject({
      subagentId: 'sub-1',
      parentSubagentId: null,
      path: ['sub-1'],
      description: 'desc',
      state: 'running',
      cancelSupported: true,
      toolCallId: 'tc-1',
    });
    expect((node.title as string).length).toBe(200);
    expect((node.cwd as string).length).toBe(1024);
    expect(node.startedAt).toBeInstanceOf(Date);
    expect(node.history).toEqual([expect.objectContaining({ state: 'running' })]);
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:subagent',
      expect.stringContaining('"subagentId":"sub-1"'),
    );
    expect(
      testLog.records.some((record) => record.event === 'subagent.announce'),
    ).toBe(true);
  });

  it('T-SAGSM2: 嵌套 announce 以 scope 节点为父节点计算 path', async () => {
    seedNode({ subagentId: 'sub-1', path: ['sub-1'] });
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-2',
      title: 'sub 2',
      state: { state: 'running' },
    } as never, 'sub-1');

    expect(nodes.find((node) => node.subagentId === 'sub-2')).toMatchObject({
      parentSubagentId: 'sub-1',
      path: ['sub-1', 'sub-2'],
    });
  });

  it('T-SAGSM3: patch 三态（缺省不变 / null 清除 / 替换）与同态幂等', async () => {
    seedNode({
      subagentId: 'sub-1',
      title: 'old',
      description: 'keep',
      state: 'running',
      stateChangedAt: new Date('2026-01-01T00:00:00Z'),
      history: [{ state: 'running', at: new Date('2026-01-01T00:00:00Z') }],
    });

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: null,
      description: 'replaced',
      state: { state: 'running' },
    } as never, 'main-acp');

    const node = nodes[0];
    expect(node.title).toBeUndefined();
    expect(node.description).toBe('replaced');
    expect((node.history as unknown[]).length).toBe(1);
    expect((node.stateChangedAt as Date).toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('T-SAGSM4: idle 终态写 endedAt/stopReason 并滚动 history；复活清 endedAt', async () => {
    seedNode({ subagentId: 'sub-1', state: 'running' });
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'idle', stopReason: 'cancelled' },
    } as never, 'main-acp');
    expect(nodes[0]).toMatchObject({ state: 'idle', stopReason: 'cancelled' });
    expect(nodes[0].endedAt).toBeInstanceOf(Date);

    const endedAt = nodes[0].endedAt;
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'running' },
    } as never, 'main-acp');
    expect(nodes[0]).toMatchObject({ state: 'running', stopReason: null, endedAt: null });
    expect(nodes[0].endedAt).not.toBe(endedAt);
  });

  it('T-SAGSM5b: 主会话通知 scope 归一到主消息流，不创建幻影子会话节点', async () => {
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'agent_message',
      messageId: 'm-main-scope',
      content: [{ type: 'text', text: 'main' }],
    } as never, 'main-acp');

    expect(SubagentNode.create).not.toHaveBeenCalled();
    expect(nodes).toHaveLength(0);
    expect(AcpMessage.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        subagentId: null,
        messageId: 'm-main-scope',
        direction: 'output',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          subagentId: null,
          subagentPath: [],
        }),
      }),
      expect.anything(),
    );
  });

  it('T-SAGSM5: 乱序消息（scope 先于 announce）创建占位节点且不丢消息归属', async () => {
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'agent_message',
      messageId: 'm-early',
      content: [{ type: 'text', text: 'early' }],
    } as never, 'sub-1');

    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      subagentId: 'sub-1',
      state: null,
      title: null,
      path: ['sub-1'],
    });
    expect(AcpMessage.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        subagentId: 'sub-1',
        messageId: 'm-early',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          subagentId: 'sub-1',
          subagentPath: ['sub-1'],
        }),
      }),
      expect.anything(),
    );
    expect(
      testLog.records.some((record) => record.event === 'subagent.placeholder'),
    ).toBe(true);

    const startedAt = nodes[0].startedAt;
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: '迟到的 announce',
      state: { state: 'running' },
    } as never, 'main-acp');
    expect(nodes[0].startedAt).toBe(startedAt);
    expect(nodes[0].title).toBe('迟到的 announce');
  });

  it('T-SAGSM6: 单会话 500 节点上限拒建新节点 + warn，既有节点 patch 不受限', async () => {
    for (let i = 0; i < 500; i += 1) {
      seedNode({ subagentId: `sub-${i}`, path: [`sub-${i}`] });
    }
    const before = nodes.length;
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-overflow',
      title: 'overflow',
    } as never, 'main-acp');
    expect(nodes).toHaveLength(before);
    expect(
      testLog.records.some((record) => record.event === 'subagent.limit_exceeded'),
    ).toBe(true);

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-499',
      title: 'patched',
    } as never, 'main-acp');
    expect(nodes.find((node) => node.subagentId === 'sub-499')?.title).toBe('patched');
  });

  it('T-SAGSM7: 消息归属四级（scope > recipient > sender > 主会话流）', async () => {
    seedNode({ subagentId: 'sub-1', path: ['sub-1'] });
    seedNode({ subagentId: 'sub-2', path: ['sub-1', 'sub-2'] });

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'session_message',
      messageId: 'm-scope',
      senderSessionId: 'sub-1',
      recipientSessionId: 'sub-1',
      content: [],
    } as never, 'sub-2');
    expect(AcpMessage.findOneAndUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ subagentId: 'sub-2', messageId: 'm-scope' }),
      expect.anything(),
      expect.anything(),
    );

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'session_message',
      messageId: 'm-recipient',
      recipientSessionId: 'sub-1',
      senderSessionId: 'sub-2',
      content: [],
    } as never);
    expect(AcpMessage.findOneAndUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ subagentId: 'sub-1', direction: 'input' }),
      expect.anything(),
      expect.anything(),
    );

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'session_message',
      messageId: 'm-sender',
      senderSessionId: 'sub-2',
      content: [],
    } as never);
    expect(AcpMessage.findOneAndUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ subagentId: 'sub-2', direction: 'output' }),
      expect.anything(),
      expect.anything(),
    );

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'agent_message',
      messageId: 'm-main',
      content: [{ type: 'text', text: 'main' }],
    } as never);
    expect(AcpMessage.findOneAndUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ subagentId: null, direction: 'output' }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('T-SAGSM8: 归属不迁移（同 messageId 后续更新不改 subagentId 键）', async () => {
    seedNode({ subagentId: 'sub-1', path: ['sub-1'] });
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'session_message',
      messageId: 'm-1',
      senderSessionId: 'sub-1',
      content: [],
    } as never);
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'session_message',
      messageId: 'm-1',
      senderSessionId: 'sub-1',
      content: [{ type: 'text', text: 'updated' }],
    } as never);
    const keys = vi.mocked(AcpMessage.findOneAndUpdate).mock.calls.map((call) => call[0]);
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatchObject({ subagentId: 'sub-1', messageId: 'm-1' });
    }
  });

  it('T-SAGSM8b: 既有 messageId 归属不迁移（后到 scope/recipient 沿用首见归属）', async () => {
    vi.mocked(AcpMessage.findOne).mockReturnValue({
      select: () => ({
        lean: async () => ({
          subagentId: 'sub-1',
          subagentPath: ['sub-1'],
          direction: 'input',
        }),
      }),
      lean: async () => null,
    } as never);

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'session_message',
      messageId: 'm-owned',
      recipientSessionId: 'sub-2',
      senderSessionId: 'sub-2',
      content: [],
    } as never);

    expect(AcpMessage.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        subagentId: 'sub-1',
        messageId: 'm-owned',
        direction: 'input',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          subagentId: 'sub-1',
          subagentPath: ['sub-1'],
        }),
      }),
      expect.anything(),
    );
  });

  it('T-SAGSM9: 会话失败清理级联删除 SubagentNode', async () => {
    vi.mocked(AcpMessage.deleteMany).mockResolvedValue({} as never);
    vi.mocked(Session.findById).mockReturnValue({
      lean: async () => ({ status: 'creating' }),
    } as never);
    vi.mocked(Session.findByIdAndDelete).mockResolvedValue({} as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    // cleanupFailedSession 为私有方法，经由 startSession 失败路径覆盖成本较高；
    // 直接断言写方契约：deleteMany 在 cleanup 中与 AcpMessage 同点调用。
    await (manager as unknown as {
      cleanupFailedSession: (sessionId: string, previousStatus: string) => Promise<void>;
    }).cleanupFailedSession('sess-1', 'creating');

    expect(SubagentNode.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-1' });
  });
});
