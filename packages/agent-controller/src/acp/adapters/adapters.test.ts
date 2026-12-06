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
});

describe('AcpV2Adapter', () => {
  it('normalizes v2 SessionUpdate variants and silently ignores Phase-2 / _-prefixed / unknown variants', async () => {
    const updates: unknown[] = [];
    const terminalUpdates: unknown[] = [];
    const terminalChunks: unknown[] = [];
    const states: Array<{ state: string; stopReason?: string | null }> = [];
    const replayComplete = vi.fn();

    const { stream, pushToClient } = createDuplexStream(() => {});
    const adapter = new AcpV2Adapter(baseInitResult(2));
    adapter.connect(stream, {
      onUpdate: (u) => { updates.push(u); },
      onStateUpdate: (s) => states.push(s),
      onTerminalUpdate: (patch) => { terminalUpdates.push(patch); },
      onTerminalOutputChunk: (chunk) => { terminalChunks.push(chunk); },
      onReplayComplete: replayComplete,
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

    sendUpdate({ sessionUpdate: 'state_update', state: 'running' });
    sendUpdate({
      sessionUpdate: 'agent_message',
      messageId: 'm1',
      content: [{ type: 'text', text: 'hello' }],
      _meta: { seq: 1 },
    });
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
    // Phase-2 / extension / unknown variants — must be silently swallowed
    sendUpdate({ sessionUpdate: 'subagent_update', subagentId: 'sub1', status: 'running' });
    sendUpdate({
      sessionUpdate: 'terminal_update',
      terminalId: 'term1',
      command: 'echo',
      cwd: null,
      capabilities: { cancel: {} },
    });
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
    expect(updates).toEqual([
      { sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'hello' }], _meta: { seq: 1 } },
      { sessionUpdate: 'agent_thought', messageId: 't1', content: [{ type: 'text', text: 'thinking' }] },
      { sessionUpdate: 'user_message', messageId: 'u1', content: [{ type: 'text', text: 'hi there' }], _meta: { source: 'replay' } },
      { sessionUpdate: 'tool_call_content_chunk', toolCallId: 'tc1', content: { type: 'content', content: { type: 'text', text: 'chunk' } } },
    ]);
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
});
