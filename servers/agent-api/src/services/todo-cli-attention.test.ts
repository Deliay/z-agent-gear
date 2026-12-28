import { describe, it, expect, vi, beforeEach } from 'vitest';
const mocks = vi.hoisted(() => ({
  TodoItem: { create: vi.fn(), findOne: vi.fn(), find: vi.fn(), updateOne: vi.fn() },
  Session: { findById: vi.fn() },
  publisher: vi.fn(),
}));
vi.mock('../models/todo-item.js', () => ({ TodoItem: mocks.TodoItem }));
vi.mock('../models/session.js', () => ({ Session: mocks.Session }));
vi.mock('../models/user.js', () => ({ User: {} }));
vi.mock('../models/workspace.js', () => ({ Workspace: {} }));
vi.mock('./workspace-context.js', () => ({ actorFilter: () => ({}) }));
vi.mock('../config/index.js', () => ({ config: { frontendUrl: 'http://localhost:5173' } }));
vi.mock('./notification/event-publisher.js', () => ({ notificationEventPublisher: { enqueueTodoCreated: mocks.publisher } }));
vi.mock('./notification/session-scope.js', () => ({ resolveSessionScope: vi.fn(async () => null) }));
import { todoService } from './todo-service.js';

describe('todo-service cli_attention_request', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.Session.findById.mockReturnValue({ select: () => ({ lean: async () => ({ workspaceId: null }) }) }); });
  it('创建：清洗控制字符、不设 expiresAt、幂等复用、入站 notification', async () => {
    mocks.TodoItem.create.mockResolvedValueOnce({ _id: 'todo-1', type: 'cli_attention_request', cliAttentionData: { sessionId: 's1', attentionSeq: 2, message: '请确认 继续' } });
    const created = await todoService.createCliAttentionTodo({ userId: 'u1', sessionId: 's1', attentionSeq: 2, message: '请确认\u0007继续' });
    expect(created.created).toBe(true);
    const args = mocks.TodoItem.create.mock.calls[0]![0];
    expect(args).toMatchObject({ type: 'cli_attention_request', priority: 'urgent', title: '终端 CLI 需要关注', cliAttentionData: { sessionId: 's1', attentionSeq: 2, message: '请确认 继续' } });
    expect(args.expiresAt).toBeUndefined();
    mocks.TodoItem.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    mocks.TodoItem.findOne.mockResolvedValueOnce({ _id: 'todo-1' });
    const dup = await todoService.createCliAttentionTodo({ userId: 'u1', sessionId: 's1', attentionSeq: 2, message: 'x' });
    expect(dup.created).toBe(false);
  });
  it('收敛：仅对 resolution=null 项写 accepted/resolvedAt', async () => {
    mocks.TodoItem.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: 'a' }, { _id: 'b' }] }) });
    mocks.TodoItem.updateOne.mockResolvedValueOnce({ modifiedCount: 1 }).mockResolvedValueOnce({ modifiedCount: 0 });
    await expect(todoService.resolveCliAttentionTodos({ sessionId: 's1' })).resolves.toBe(1);
    expect(mocks.TodoItem.updateOne).toHaveBeenCalledWith({ _id: 'a', resolution: null }, { $set: { resolution: 'accepted', resolvedAt: expect.any(Date), isRead: true } });
  });
});
