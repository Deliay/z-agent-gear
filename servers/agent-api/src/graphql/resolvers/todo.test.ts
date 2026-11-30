import { describe, it, expect, vi, beforeEach } from 'vitest';
import { todoResolvers } from './todo.js';

vi.mock('../../services/todo-service.js', () => ({
  todoService: {
    getTodoList: vi.fn(),
    getUnreadTodoCount: vi.fn(),
    markTodoRead: vi.fn(),
    markAllTodoRead: vi.fn(),
    markTodoAsResponded: vi.fn(),
    markElicitationResolved: vi.fn(),
    markHarnessLoginResolved: vi.fn(),
    isRespondableTodo: vi.fn(),
    updatePermissionTimeout: vi.fn(),
    updateGlobalPermissionTimeout: vi.fn(),
  },
}));

vi.mock('../../services/session-interaction-service.js', () => ({
  sessionInteractionService: {
    respondElicitation: vi.fn(),
    respondPermission: vi.fn(),
  },
}));

vi.mock('../../services/session-sse.js', () => ({
  sessionSSEService: {
    pushToUser: vi.fn(),
  },
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../../services/harness-login-service.js', () => ({
  harnessLoginService: {
    cancelOwnedByUser: vi.fn(),
  },
}));

import { todoService } from '../../services/todo-service.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { sessionSSEService } from '../../services/session-sse.js';
import { getRedisClient } from '../../middleware/redis.js';
import { harnessLoginService } from '../../services/harness-login-service.js';

const mockRedis = {
  publish: vi.fn(),
};

const mockContext = {
  currentUser: { id: 'user1', username: 'testuser' },
} as never;

const emptyContext = {
  currentUser: null,
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  // 默认：交互待处理且属于当前用户（CAS 命中）
  vi.mocked(todoService.isRespondableTodo).mockResolvedValue(true);
  vi.mocked(sessionInteractionService.respondElicitation).mockResolvedValue({
    id: 'i-1',
    sessionId: 's-1',
    interactionId: 'elic-1',
    status: 'ACCEPTED',
  });
  vi.mocked(sessionInteractionService.respondPermission).mockResolvedValue({
    id: 'i-2',
    sessionId: 's-2',
    interactionId: 'perm-1',
    status: 'ACCEPTED',
  });
});

describe('Todo Resolvers', () => {
  describe('Mutation.respondPermission', () => {
    it('T-TR0b: 他人 requestId 拒绝代答（不 publish、不标已读）', async () => {
      vi.mocked(sessionInteractionService.respondPermission).mockResolvedValue(null);

      await expect(
        todoResolvers.Mutation.respondPermission(
          {},
          { requestId: 'perm-of-other-user', outcome: 'selected', optionId: 'opt-1' },
          mockContext,
        ),
      ).rejects.toThrow('Todo item not found or already handled');

      expect(sessionInteractionService.respondPermission).toHaveBeenCalledWith({
        userId: 'user1',
        interactionId: 'perm-of-other-user',
        outcome: 'selected',
        optionId: 'opt-1',
      });
      expect(mockRedis.publish).not.toHaveBeenCalled();
      expect(todoService.markTodoAsResponded).not.toHaveBeenCalled();
      expect(sessionSSEService.pushToUser).not.toHaveBeenCalled();
    });

    it('T-SIR3: 作答成功推送 session_interaction 终态（跨标签页/工作流实例页同批收敛）', async () => {
      await todoResolvers.Mutation.respondPermission(
        {},
        { requestId: 'perm-1', outcome: 'selected', optionId: 'opt-1' },
        mockContext,
      );

      expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user1', {
        type: 'session_interaction',
        data: {
          sessionId: 's-2',
          interactionId: 'perm-1',
          kind: 'PERMISSION',
          status: 'ACCEPTED',
        },
      });
    });
  });

  describe('Mutation.respondElicitation', () => {
    it('T-TR0a: 他人/已终结的 requestId 拒绝回传 Agent（不 publish、不写终态）', async () => {
      vi.mocked(sessionInteractionService.respondElicitation).mockResolvedValue(null);

      await expect(
        todoResolvers.Mutation.respondElicitation(
          {},
          { requestId: 'elic-of-other-user', action: 'accept', values: { a: 1 } },
          mockContext,
        ),
      ).rejects.toThrow('Todo item not found or already handled');

      expect(sessionInteractionService.respondElicitation).toHaveBeenCalledWith({
        userId: 'user1',
        interactionId: 'elic-of-other-user',
        action: 'accept',
        values: { a: 1 },
      });
      expect(mockRedis.publish).not.toHaveBeenCalled();
      expect(todoService.markTodoAsResponded).not.toHaveBeenCalled();
      expect(todoService.markElicitationResolved).not.toHaveBeenCalled();
      expect(sessionSSEService.pushToUser).not.toHaveBeenCalled();
    });

    it('should throw when not authenticated', async () => {
      await expect(
        todoResolvers.Mutation.respondElicitation(
          {},
          { requestId: 'elic-1', action: 'accept', values: { a: 1 } },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });

    it('should publish accept response with content and mark todo as responded', async () => {
      const result = await todoResolvers.Mutation.respondElicitation(
        {},
        { requestId: 'elic-1', action: 'accept', values: { strategy: 'balanced' } },
        mockContext,
      );

      expect(result).toBe(true);
      const { _meta, ...published } = JSON.parse(mockRedis.publish.mock.calls[0][1]);
      expect(mockRedis.publish).toHaveBeenCalledWith('elicitation:response', expect.any(String));
      expect(published).toEqual({
        requestId: 'elic-1',
        action: 'accept',
        content: { strategy: 'balanced' },
      });
      expect(todoService.markTodoAsResponded).toHaveBeenCalledWith('elic-1', 'user1');
      expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user1', {
        type: 'session_interaction',
        data: {
          sessionId: 's-1',
          interactionId: 'elic-1',
          kind: 'ELICITATION',
          status: 'ACCEPTED',
        },
      });
    });

    it('should publish decline without content', async () => {
      await todoResolvers.Mutation.respondElicitation(
        {},
        { requestId: 'elic-2', action: 'decline', values: { ignored: true } },
        mockContext,
      );

      const { _meta, ...published } = JSON.parse(mockRedis.publish.mock.calls[0][1]);
      expect(published).toEqual({ requestId: 'elic-2', action: 'decline' });
      expect(published.content).toBeUndefined();
    });

    it('should publish cancel without content', async () => {
      await todoResolvers.Mutation.respondElicitation(
        {},
        { requestId: 'elic-3', action: 'cancel' },
        mockContext,
      );

      const { _meta, ...published } = JSON.parse(mockRedis.publish.mock.calls[0][1]);
      expect(published).toEqual({ requestId: 'elic-3', action: 'cancel' });
    });
  });

  describe('field resolvers', () => {
    it('should return null data when Mongoose materialized an empty subdocument', () => {
      expect(todoResolvers.TodoItem.data({ data: {} })).toBeNull();
      expect(todoResolvers.TodoItem.data({})).toBeNull();
    });

    it('should pass through data when requestId exists', () => {
      const data = { requestId: 'req-1', toolCallId: 'tc-1' };
      expect(todoResolvers.TodoItem.data({ data })).toBe(data);
    });

    it('should return null elicitationData when Mongoose materialized an empty subdocument', () => {
      expect(todoResolvers.TodoItem.elicitationData({ elicitationData: {} })).toBeNull();
      expect(todoResolvers.TodoItem.elicitationData({ elicitationData: null })).toBeNull();
      expect(todoResolvers.TodoItem.elicitationData({})).toBeNull();
    });

    it('should pass through elicitationData when requestId exists', () => {
      const elicitationData = { requestId: 'elic-1', mode: 'form' };
      expect(todoResolvers.TodoItem.elicitationData({ elicitationData })).toBe(elicitationData);
    });

    it('should return null toolCall when Mongoose materialized an empty subdocument', () => {
      expect(todoResolvers.PermissionRequestData.toolCall({ toolCall: {} })).toBeNull();
      expect(todoResolvers.PermissionRequestData.toolCall({})).toBeNull();
    });

    it('should pass through toolCall when toolCallId exists', () => {
      const toolCall = { toolCallId: 'tc-1', title: 'Bash: ls' };
      expect(todoResolvers.PermissionRequestData.toolCall({ toolCall })).toBe(toolCall);
    });
  });
});

describe('Todo Resolvers - elicitation resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(todoService.isRespondableTodo).mockResolvedValue(true);
    vi.mocked(sessionInteractionService.respondElicitation).mockResolvedValue({
      id: 'i-1',
      sessionId: 's-1',
      interactionId: 'elic-1',
      status: 'ACCEPTED',
    });
    vi.mocked(sessionInteractionService.respondPermission).mockResolvedValue({
      id: 'i-2',
      sessionId: 's-2',
      interactionId: 'perm-1',
      status: 'ACCEPTED',
    });
  });

  it('T-SIR1: CAS 先行于 publish（并发下只有 CAS 命中才回传 Agent）', async () => {
    const order: string[] = [];
    vi.mocked(sessionInteractionService.respondElicitation).mockImplementation(async () => {
      order.push('cas');
      return { id: 'i-1' };
    });
    mockRedis.publish.mockImplementation(async (channel: string) => {
      order.push(`publish:${channel}`);
      return 1;
    });

    await todoResolvers.Mutation.respondElicitation(
      {},
      { requestId: 'elic-order', action: 'accept', values: { a: 1 } },
      mockContext,
    );

    expect(order).toEqual(['cas', 'publish:elicitation:response']);
  });

  it('T-SIR2: permission 同样 CAS 先行于 publish', async () => {
    const order: string[] = [];
    vi.mocked(sessionInteractionService.respondPermission).mockImplementation(async () => {
      order.push('cas');
      return { id: 'i-2' };
    });
    mockRedis.publish.mockImplementation(async (channel: string) => {
      order.push(`publish:${channel}`);
      return 1;
    });

    await todoResolvers.Mutation.respondPermission(
      {},
      { requestId: 'perm-order', outcome: 'selected', optionId: 'allow_once' },
      mockContext,
    );

    expect(order).toEqual(['cas', 'publish:permission:response']);
  });

  it('T-TR1: respondElicitation(accept) 写 accepted', async () => {
    await todoResolvers.Mutation.respondElicitation(
      {},
      { requestId: 'elic-1', action: 'accept', values: { a: 1 } },
      mockContext,
    );
    expect(todoService.markElicitationResolved).toHaveBeenCalledWith('elic-1', 'accepted', { userId: 'user1' });
  });

  it('T-TR2: decline/cancel 分别写 declined/cancelled', async () => {
    await todoResolvers.Mutation.respondElicitation(
      {},
      { requestId: 'elic-2', action: 'decline' },
      mockContext,
    );
    expect(todoService.markElicitationResolved).toHaveBeenCalledWith('elic-2', 'declined', { userId: 'user1' });

    await todoResolvers.Mutation.respondElicitation(
      {},
      { requestId: 'elic-3', action: 'cancel' },
      mockContext,
    );
    expect(todoService.markElicitationResolved).toHaveBeenCalledWith('elic-3', 'cancelled', { userId: 'user1' });
  });

  it('T-TR3: expiresAt/resolvedAt Date → ISO 字符串，缺失返回 null', () => {
    expect(todoResolvers.TodoItem.expiresAt({ expiresAt: new Date('2026-10-21T00:00:00Z') }))
      .toBe('2026-10-21T00:00:00.000Z');
    expect(todoResolvers.TodoItem.resolvedAt({ resolvedAt: new Date('2026-10-21T01:00:00Z') }))
      .toBe('2026-10-21T01:00:00.000Z');
    expect(todoResolvers.TodoItem.expiresAt({})).toBeNull();
    expect(todoResolvers.TodoItem.resolvedAt({ resolvedAt: null })).toBeNull();
    expect(todoResolvers.TodoItem.resolution({})).toBeNull();
    expect(todoResolvers.TodoItem.resolution({ resolution: 'expired' })).toBe('expired');
  });

  describe('Mutation.respondHarnessLogin', () => {
    it('T-TD1a: 他人 requestId 拒绝（不 publish、不写终态）', async () => {
      vi.mocked(todoService.isRespondableTodo).mockResolvedValue(false);
      vi.mocked(harnessLoginService.cancelOwnedByUser).mockResolvedValue(false);

      await expect(
        todoResolvers.Mutation.respondHarnessLogin(
          {}, { requestId: 'hl-of-other', action: 'cancel' }, mockContext,
        ),
      ).rejects.toThrow('Todo item not found or already handled');

      expect(todoService.isRespondableTodo).toHaveBeenCalledWith('user1', 'hl-of-other', 'harness_login_request');
      expect(mockRedis.publish).not.toHaveBeenCalled();
      expect(todoService.markHarnessLoginResolved).not.toHaveBeenCalled();
    });

    it('T-TD1d: 设置源（无待办）归属命中 → 发布 cancel 并返回 true', async () => {
      vi.mocked(todoService.isRespondableTodo).mockResolvedValue(false);
      vi.mocked(harnessLoginService.cancelOwnedByUser).mockResolvedValue(true);

      const result = await todoResolvers.Mutation.respondHarnessLogin(
        {}, { requestId: 'hl-settings', action: 'cancel' }, mockContext,
      );

      expect(result).toBe(true);
      expect(harnessLoginService.cancelOwnedByUser).toHaveBeenCalledWith('user1', 'hl-settings');
      // 无待办不写待办终态
      expect(todoService.markHarnessLoginResolved).not.toHaveBeenCalled();
    });

    it('T-TD1b: 本人 → 发布 harness:login:cancel + 终态 cancelled', async () => {
      const result = await todoResolvers.Mutation.respondHarnessLogin(
        {}, { requestId: 'hl-1', action: 'cancel' }, mockContext,
      );

      expect(result).toBe(true);
      expect(mockRedis.publish).toHaveBeenCalledWith('harness:login:cancel', expect.any(String));
      const { _meta, ...hlPublished } = JSON.parse(mockRedis.publish.mock.calls[0][1]);
      expect(hlPublished).toEqual({ requestId: 'hl-1' });
      expect(todoService.markTodoAsResponded).toHaveBeenCalledWith('hl-1', 'user1');
      expect(todoService.markHarnessLoginResolved).toHaveBeenCalledWith('hl-1', 'cancelled', { userId: 'user1' });
    });

    it('T-TD1c: 未认证抛 Not authenticated', async () => {
      await expect(
        todoResolvers.Mutation.respondHarnessLogin({}, { requestId: 'hl-1', action: 'cancel' }, emptyContext),
      ).rejects.toThrow('Not authenticated');
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });
  });

  it('TodoItem.harnessLoginData 归一为 null（未赋值子文档）', () => {
    expect(todoResolvers.TodoItem.harnessLoginData({})).toBeNull();
    const data = { requestId: 'hl-1', userCode: 'CODE' };
    expect(todoResolvers.TodoItem.harnessLoginData({ harnessLoginData: data })).toBe(data);
  });
});
