import { describe, it, expect, vi } from 'vitest';
import type { AnyMessage, Stream } from '@agentclientprotocol/sdk';
import { AcpV1Adapter } from './v1-adapter.js';
import { AcpV2Adapter } from './v2-adapter.js';
import type { AcpAdapterCallbacks, AcpInitializeResult } from './types.js';

function createDuplexStream(
  onClientMessage: (msg: AnyMessage, pushToClient: (m: AnyMessage) => void) => void,
): { stream: Stream; written: AnyMessage[]; pushToClient: (m: AnyMessage) => void } {
  const written: AnyMessage[] = [];
  let controller!: ReadableStreamDefaultController<AnyMessage>;
  const readable = new ReadableStream<AnyMessage>({
    start(c) {
      controller = c;
    },
  });
  const pushToClient = (m: AnyMessage) => controller.enqueue(m);
  const writable = new WritableStream<AnyMessage>({
    write(chunk) {
      written.push(chunk);
      onClientMessage(chunk, pushToClient);
    },
  });
  return { stream: { readable, writable }, written, pushToClient };
}

function baseInitResult(version: 1 | 2): AcpInitializeResult {
  return {
    protocolVersion: version,
    negotiatedVersion: version,
    mismatch: null,
    agentInfo: { name: 'test-agent', version: '1.0.0' },
    agentCapabilitiesRaw: {},
    clientCapabilitiesRaw: {},
    authMethodsRaw: [],
    authMethods: [],
    promptCapabilities: null,
    mcpCapabilities: null,
    supportsAdditionalDirectories: false,
    supportsDelete: false,
    rawResult: version === 2 ? { protocolVersion: 2, info: { name: 'test-agent', version: '1.0.0' }, capabilities: {} } : { protocolVersion: 1 },
  };
}

describe('AcpV1Adapter', () => {
  it('synthesizes running -> requires_action -> running -> idle state transitions around prompt and permission', async () => {
    const states: Array<{ state: string; stopReason?: string | null }> = [];
    let resolvePermissionGate!: () => void;
    const permissionGate = new Promise<void>((r) => {
      resolvePermissionGate = r;
    });

    const { stream, pushToClient } = createDuplexStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'session/prompt') {
        // Trigger a permission request mid-prompt
        push({
          jsonrpc: '2.0',
          id: 100,
          method: 'session/request_permission',
          params: {
            sessionId: 's1',
            toolCall: { toolCallId: 'tc1', title: 'Write file' },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
          },
        });
        // Wait for permission response (we'll complete prompt when we receive id=100 response)
        permissionGate.then(() => {
          push({
            jsonrpc: '2.0',
            id: msg.id,
            result: { stopReason: 'end_turn' },
          });
        });
      } else if (!('method' in msg) && 'id' in msg && msg.id === 100) {
        resolvePermissionGate();
      }
    });

    const adapter = new AcpV1Adapter(baseInitResult(1));
    const callbacks: AcpAdapterCallbacks = {
      onUpdate: vi.fn(),
      onStateUpdate: (s) => states.push(s),
      onRequestPermission: async () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    };

    adapter.connect(stream, callbacks);
    const res = await adapter.prompt({ sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] });
    expect(res.stopReason).toBe('end_turn');
    expect(states).toEqual([
      { state: 'running' },
      { state: 'requires_action' },
      { state: 'running' },
      { state: 'idle', stopReason: 'end_turn' },
    ]);
    adapter.close();
  });

  it('T-SAGA3: v1 主 ACP 会话通知不携带 scope，子会话仍携带', async () => {
    const updates: Array<{ update: unknown; scope: unknown }> = [];
    const { stream, pushToClient } = createDuplexStream(() => {});
    const adapter = new AcpV1Adapter(baseInitResult(1));
    adapter.connect(stream, {
      onUpdate: (u, scope) => { updates.push({ update: u, scope }); },
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });
    // 模拟 newSession 已完成：直接登记主 ACP 会话 id（v1 SDK 在 active session 下
    // 会把 session/update 路由进队列，无法用裸通知验证 onNotification 路径）。
    (adapter as unknown as { acpSessionId: string | null }).acpSessionId = 'main-1';

    const sendUpdate = (messageId: string, sessionId: string) =>
      pushToClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'x' } },
        },
      } as AnyMessage);
    sendUpdate('m-main', 'main-1');
    await new Promise((r) => setTimeout(r, 10));
    sendUpdate('m-sub', 'sub-1');
    await new Promise((r) => setTimeout(r, 20));

    expect(updates).toHaveLength(2);
    expect(updates[0].scope).toBeUndefined();
    expect(updates[1].scope).toEqual({ scopeSessionId: 'sub-1' });
    adapter.close();
  });
});

describe('AcpV2Adapter', () => {
  it('T-SAGA1: 三类子会话变体解析透传并保留通知级 scope；其余 Phase-2 / _-prefixed / unknown 维持静默', async () => {
    const updates: Array<{ update: unknown; scope: unknown }> = [];
    const states: Array<{ state: string; stopReason?: string | null }> = [];
    const replayComplete = vi.fn();

    const { stream, pushToClient } = createDuplexStream(() => {});
    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: (u, scope) => { updates.push({ update: u, scope }); },
      onStateUpdate: (s) => states.push(s),
      onReplayComplete: replayComplete,
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });

    const sendUpdate = (update: Record<string, unknown>, sessionId = 's1') =>
      pushToClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      });

    sendUpdate({ sessionUpdate: 'state_update', state: 'running' });
    sendUpdate({
      sessionUpdate: 'agent_message',
      messageId: 'm1',
      content: [{ type: 'text', text: 'hello' }],
      _meta: { seq: 1 },
    }, 'sub-1');
    sendUpdate({
      sessionUpdate: 'agent_thought',
      messageId: 't1',
      content: [{ type: 'text', text: 'thinking' }],
    });
    sendUpdate({
      sessionUpdate: 'user_message',
      messageId: 'u1',
      content: [{ type: 'text', text: 'hi there' }],
      _meta: { source: 'replay' },
    });
    sendUpdate({
      sessionUpdate: 'tool_call_content_chunk',
      toolCallId: 'tc1',
      content: { type: 'content', content: { type: 'text', text: 'chunk' } },
    });
    // 原生子会话三条变体：转为一等处理并透传通知级 scope
    sendUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: '子会话 1',
      state: { state: 'running' },
      capabilities: { cancel: true },
    }, 's1');
    sendUpdate({
      sessionUpdate: 'session_message',
      messageId: 'sm1',
      senderSessionId: 'sub-1',
      recipientSessionId: 's1',
      content: [{ type: 'text', text: 'done' }],
    }, 'sub-1');
    sendUpdate({
      sessionUpdate: 'session_message_chunk',
      messageId: 'sm1',
      content: { type: 'text', text: 'do' },
    }, 'sub-1');
    // 会话体验增强变体：保真透传（归一在 controller-api）
    sendUpdate({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p1', entries: [] } });
    sendUpdate({ sessionUpdate: 'plan_removed', planId: 'p1' });
    sendUpdate({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' });
    sendUpdate({ sessionUpdate: 'notice', severity: 'info', title: 'info' });
    // 其余 extension / unknown variants — must be silently swallowed
    sendUpdate({ sessionUpdate: 'terminal_output_chunk', terminalId: 'term1', data: 'YQ==' });
    sendUpdate({ sessionUpdate: 'terminal_output_chunk', terminalId: 'term1', data: 'YQ==' });
    sendUpdate({ sessionUpdate: '_vendor_custom', foo: 'bar' });
    sendUpdate({ sessionUpdate: 'future_unseen_variant', data: 123 });
    sendUpdate({ sessionUpdate: 'replay_complete' });
    sendUpdate({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });

    // Allow microtasks to flush
    await new Promise((r) => setTimeout(r, 20));

    expect(states).toEqual([
      { state: 'running', stopReason: undefined },
      { state: 'idle', stopReason: 'end_turn' },
    ]);
    expect(replayComplete).toHaveBeenCalledTimes(1);
    expect(replayComplete).toHaveBeenCalledWith({ sessionId: 's1' });
    expect(updates.map((entry) => entry.update)).toEqual([
      { sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'hello' }], _meta: { seq: 1 } },
      { sessionUpdate: 'agent_thought', messageId: 't1', content: [{ type: 'text', text: 'thinking' }] },
      { sessionUpdate: 'user_message', messageId: 'u1', content: [{ type: 'text', text: 'hi there' }], _meta: { source: 'replay' } },
      { sessionUpdate: 'tool_call_content_chunk', toolCallId: 'tc1', content: { type: 'content', content: { type: 'text', text: 'chunk' } } },
      expect.objectContaining({ sessionUpdate: 'subagent_update', sessionId: 'sub-1', title: '子会话 1', state: { state: 'running' } }),
      { sessionUpdate: 'session_message', messageId: 'sm1', senderSessionId: 'sub-1', recipientSessionId: 's1', content: [{ type: 'text', text: 'done' }] },
      { sessionUpdate: 'session_message_chunk', messageId: 'sm1', content: { type: 'text', text: 'do' } },
      { sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p1', entries: [] } },
      { sessionUpdate: 'plan_removed', planId: 'p1' },
      { sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' },
      { sessionUpdate: 'notice', severity: 'info', title: 'info' },
    ]);
    expect(updates[0].scope).toEqual({ scopeSessionId: 'sub-1' });
    expect(updates[1].scope).toEqual({ scopeSessionId: 's1' });
    expect(updates[4].scope).toEqual({ scopeSessionId: 's1' });
    expect(updates[5].scope).toEqual({ scopeSessionId: 'sub-1' });
    expect(updates[6].scope).toEqual({ scopeSessionId: 'sub-1' });
    adapter.close();
  });

  it('T-SAGA2: v1 通知级 sessionId 作为 scope 透传（三类变体同口径）', async () => {
    const updates: Array<{ update: unknown; scope: unknown }> = [];
    const { stream, pushToClient } = createDuplexStream(() => {});
    const adapter = new AcpV1Adapter(baseInitResult(1));
    adapter.connect(stream, {
      onUpdate: (u, scope) => { updates.push({ update: u, scope }); },
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });

    const sendUpdate = (update: Record<string, unknown>, sessionId = 's1') =>
      pushToClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      });

    sendUpdate({ sessionUpdate: 'subagent_update', sessionId: 'sub-1', title: '子会话 1' }, 's1');
    await new Promise((r) => setTimeout(r, 10));
    sendUpdate({ sessionUpdate: 'session_message_chunk', messageId: 'sm1', content: { type: 'text', text: 'do' } }, 'sub-1');
    await new Promise((r) => setTimeout(r, 10));
    sendUpdate({ sessionUpdate: 'session_message', messageId: 'sm1' }, 'sub-1');
    await new Promise((r) => setTimeout(r, 100));

    expect(updates.map((entry) => (entry.update as { sessionUpdate: string }).sessionUpdate)).toEqual([
      'subagent_update',
      'session_message_chunk',
      'session_message',
    ]);
    expect(updates[0].scope).toEqual({ scopeSessionId: 's1' });
    expect(updates[1].scope).toEqual({ scopeSessionId: 'sub-1' });
    expect(updates[2].scope).toEqual({ scopeSessionId: 'sub-1' });
    adapter.close();
  });

  it('T-TSA-TERM: v2 terminal 变体归一化为 canonical patch / 独立字节块上报，不进消息流', async () => {
    const updates: unknown[] = [];
    const terminalUpdates: unknown[] = [];
    const terminalChunks: unknown[] = [];
    const { stream, pushToClient } = createDuplexStream(() => {});
    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: (u) => { updates.push(u); },
      onStateUpdate: vi.fn(),
      onTerminalUpdate: (patch) => { terminalUpdates.push(patch); },
      onTerminalOutputChunk: (chunk) => { terminalChunks.push(chunk); },
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });

    const sendUpdate = (update: Record<string, unknown>) =>
      pushToClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update },
      });

    sendUpdate({
      sessionUpdate: 'terminal_update',
      terminalId: 'term1',
      command: 'echo',
      cwd: null,
      capabilities: { cancel: {} },
    });
    sendUpdate({ sessionUpdate: 'terminal_output_chunk', terminalId: 'term1', data: 'YQ==' });
    await new Promise((r) => setTimeout(r, 20));

    expect(updates).toEqual([]);
    expect(terminalUpdates).toEqual([{
      terminalId: 'term1',
      command: 'echo',
      cwd: null,
      capabilities: { cancel: {} },
    }]);
    expect(terminalChunks).toEqual([{ terminalId: 'term1', data: 'YQ==' }]);
    adapter.close();
  });

  it('normalizes v2 request_permission subject into v1 toolCall shape', async () => {
    const receivedPermissions: unknown[] = [];
    const { stream, pushToClient } = createDuplexStream(() => {});
    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: vi.fn(),
      onStateUpdate: vi.fn(),
      onRequestPermission: async (params) => {
        receivedPermissions.push(params);
        return { outcome: { outcome: 'selected', optionId: 'allow' } };
      },
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });

    pushToClient({
      jsonrpc: '2.0',
      id: 42,
      method: 'session/request_permission',
      params: {
        sessionId: 's1',
        title: 'Run shell command',
        description: 'Needs approval',
        subject: { type: 'command', toolCallId: 'cmd1', command: 'ls -la', cwd: '/tmp' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(receivedPermissions).toHaveLength(1);
    expect(receivedPermissions[0]).toMatchObject({
      title: 'Run shell command',
      description: 'Needs approval',
      toolCall: {
        toolCallId: 'cmd1',
        title: 'Run shell command',
        kind: 'execute',
        rawInput: { command: 'ls -la' },
      },
    });
    adapter.close();
  });

  it('sends type:"id" and type:"boolean" for v2 session/set_config_option', async () => {
    const { stream, written } = createDuplexStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'session/set_config_option') {
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: { configOptions: [] },
        });
      }
    });

    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: vi.fn(),
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });

    await adapter.setConfigOption({ sessionId: 's1', configId: 'model', value: 'gpt-5', definitionType: 'select' });
    await adapter.setConfigOption({ sessionId: 's1', configId: 'auto', value: 'true', definitionType: 'boolean' });

    const req1 = (written[0] as { params: Record<string, unknown> }).params;
    const req2 = (written[1] as { params: Record<string, unknown> }).params;
    expect(req1).toEqual({ sessionId: 's1', configId: 'model', type: 'id', value: 'gpt-5' });
    expect(req2).toEqual({ sessionId: 's1', configId: 'auto', type: 'boolean', value: true });
    adapter.close();
  });

  it('T-SAGA4: v2 newSession 后主 ACP 会话通知不携带 scope，子会话仍携带', async () => {
    const updates: Array<{ update: unknown; scope: unknown }> = [];
    const { stream, pushToClient } = createDuplexStream((msg, push) => {
      if ((msg as { method?: string }).method === 'session/new') {
        push({
          jsonrpc: '2.0',
          id: (msg as { id: number }).id,
          result: { sessionId: 'main-1' },
        } as AnyMessage);
      }
    });
    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: (u, scope) => { updates.push({ update: u, scope }); },
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });
    const result = await adapter.newSession({ cwd: '/tmp', mcpServers: [] });
    expect(result.acpSessionId).toBe('main-1');

    const sendUpdate = (messageId: string, sessionId: string) =>
      pushToClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'x' } },
        },
      } as AnyMessage);
    sendUpdate('m-main', 'main-1');
    await new Promise((r) => setTimeout(r, 10));
    sendUpdate('m-sub', 'sub-1');
    await new Promise((r) => setTimeout(r, 20));

    expect(updates).toHaveLength(2);
    expect(updates[0].scope).toBeUndefined();
    expect(updates[1].scope).toEqual({ scopeSessionId: 'sub-1' });
    adapter.close();
  });
});

describe('会话体验增强协议面（T-SXPADP1~7）', () => {
  const SYSTEM_PROMPT = {
    mode: 'append' as const,
    content: [{ type: 'text' as const, text: '角色设定' }],
  };

  function connectV2(
    onClientMessage: (msg: AnyMessage, push: (m: AnyMessage) => void) => void,
    updates: unknown[],
  ) {
    const { stream, written, pushToClient } = createDuplexStream(onClientMessage);
    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: (u) => { updates.push(u); },
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });
    return { adapter, written, pushToClient };
  }

  it('T-SXPADP2/3/4/5: v2 保真透传 plan_update/plan_removed/compaction_*/notice（不再静默丢弃）', async () => {
    const updates: unknown[] = [];
    const { adapter, pushToClient } = connectV2(() => {}, updates);
    const sendUpdate = (update: Record<string, unknown>) =>
      pushToClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update },
      });

    const planItems = {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'A', status: 'pending', priority: 'high' }] },
    };
    const planMarkdown = {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'plan-b', content: '# Plan', path: '/tmp/plan.md' },
    };
    const planRemoved = { sessionUpdate: 'plan_removed', planId: 'plan-a' };
    const compactionUpdate = { sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' };
    const compactionChunk = { sessionUpdate: 'compaction_summary_chunk', compactionId: 'c1', content: { type: 'text', text: 'part' } };
    const notice = { sessionUpdate: 'notice', severity: 'warning', title: 'Quota' };

    for (const update of [planItems, planMarkdown, planRemoved, compactionUpdate, compactionChunk, notice]) {
      sendUpdate(update);
    }
    // 仍静默容忍其余 Phase 2 变体
    sendUpdate({ sessionUpdate: 'subagent_update', subagentId: 'sub1' });
    sendUpdate({ sessionUpdate: 'terminal_update', terminalId: 't1' });
    sendUpdate({ sessionUpdate: 'future_unseen_variant', data: 1 });

    await new Promise((r) => setTimeout(r, 20));

    expect(updates).toEqual([planItems, planMarkdown, planRemoved, compactionUpdate, compactionChunk, notice]);
    adapter.close();
  });

  it('T-SXPADP7: v1/v2 session/new 透传 canonical systemPrompt（仅 append 纯文本块）', async () => {
    const v1Wire: AnyMessage[] = [];
    const v1 = new AcpV1Adapter(baseInitResult(1));
    const v1Stream = createDuplexStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'session/new') {
        push({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [] } });
      }
    });
    v1.connect(v1Stream.stream, {
      onUpdate: vi.fn(),
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });
    await v1.newSession({ cwd: '/tmp', mcpServers: [], systemPrompt: SYSTEM_PROMPT });
    v1Wire.push(...v1Stream.written);
    expect((v1Wire[0] as { params: Record<string, unknown> }).params).toMatchObject({
      systemPrompt: SYSTEM_PROMPT,
    });
    v1.close();

    const v2Wire: AnyMessage[] = [];
    const v2 = connectV2((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'session/new') {
        push({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [] } });
      }
    }, []);
    await v2.adapter.newSession({ cwd: '/tmp', mcpServers: [], systemPrompt: SYSTEM_PROMPT });
    v2Wire.push(...v2.written);
    const newSession = v2Wire.find(
      (msg) => 'method' in msg && msg.method === 'session/new',
    ) as { params: Record<string, unknown> };
    expect(newSession.params).toMatchObject({ systemPrompt: SYSTEM_PROMPT });
    v2.adapter.close();
  });

  it('T-SXPADP6: v1/v2 session/fork 与 session/set_title wire 形态', async () => {
    const v1Wire: AnyMessage[] = [];
    const v1 = new AcpV1Adapter(baseInitResult(1));
    const v1Stream = createDuplexStream((msg, push) => {
      if (!('method' in msg) || !('id' in msg)) return;
      if (msg.method === 'session/fork') {
        push({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'forked-1', configOptions: [] } });
      } else if (msg.method === 'session/set_title') {
        push({ jsonrpc: '2.0', id: msg.id, result: { title: '  Agent 归一化标题  ' } });
      }
    });
    v1.connect(v1Stream.stream, {
      onUpdate: vi.fn(),
      onStateUpdate: vi.fn(),
      onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      onCreateElicitation: async () => ({ action: 'cancel' }),
      onCompleteElicitation: vi.fn(),
    });
    const forked = await v1.forkSession({ sessionId: 'source-1', cwd: '/tmp', mcpServers: [] });
    expect(forked.acpSessionId).toBe('forked-1');
    const title = await v1.setSessionTitle('s1', '新标题');
    expect(title).toBe('Agent 归一化标题');
    v1Wire.push(...v1Stream.written);
    const forkReq = v1Wire.find((m) => 'method' in m && m.method === 'session/fork') as { params: Record<string, unknown> };
    expect(forkReq.params).toEqual({ sessionId: 'source-1', cwd: '/tmp', mcpServers: [] });
    expect(forkReq.params).not.toHaveProperty('cursorId');
    const titleReq = v1Wire.find((m) => 'method' in m && m.method === 'session/set_title') as { params: Record<string, unknown> };
    expect(titleReq.params).toEqual({ sessionId: 's1', title: '新标题' });
    v1.close();

    const v2Wire: AnyMessage[] = [];
    const v2 = connectV2((msg, push) => {
      if (!('method' in msg) || !('id' in msg)) return;
      if (msg.method === 'session/fork') {
        push({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'forked-2', configOptions: [] } });
      } else if (msg.method === 'session/set_title') {
        push({ jsonrpc: '2.0', id: msg.id, result: { title: 'x'.repeat(250) } });
      }
    }, []);
    const forkedV2 = await v2.adapter.forkSession({ sessionId: 'source-2', cwd: '/tmp', mcpServers: [] });
    expect(forkedV2.acpSessionId).toBe('forked-2');
    const longTitle = await v2.adapter.setSessionTitle('s2', '新标题');
    expect(longTitle).toHaveLength(200);
    v2Wire.push(...v2.written);
    const forkReqV2 = v2Wire.find((m) => 'method' in m && m.method === 'session/fork') as { params: Record<string, unknown> };
    expect(forkReqV2.params).toEqual({ sessionId: 'source-2', cwd: '/tmp', mcpServers: [] });
    v2.adapter.close();
  });
});
