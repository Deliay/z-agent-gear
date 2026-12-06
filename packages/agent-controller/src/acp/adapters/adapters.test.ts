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
    // 其余 Phase-2 / extension / unknown variants — must be silently swallowed
    sendUpdate({ sessionUpdate: 'terminal_update', terminalId: 'term1' });
    sendUpdate({ sessionUpdate: 'terminal_output_chunk', terminalId: 'term1', data: 'YQ==' });
    sendUpdate({ sessionUpdate: 'plan_update', planId: 'p1', type: 'items', items: [] });
    sendUpdate({ sessionUpdate: 'plan_removed', planId: 'p1' });
    sendUpdate({ sessionUpdate: 'compaction_update', status: 'in_progress' });
    sendUpdate({ sessionUpdate: 'notice', message: 'info' });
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
    expect(updates.map((entry) => (entry.update as { sessionUpdate: string }).sessionUpdate)).toEqual([
      'agent_message',
      'agent_thought',
      'user_message',
      'tool_call_content_chunk',
      'subagent_update',
      'session_message',
      'session_message_chunk',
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
