import { describe, it, expect, afterEach } from 'vitest';
import type { AnyMessage, Stream } from '@agentclientprotocol/sdk';
import { negotiateProtocol, getMaxProtocolVersion } from './negotiator.js';

function createMockStream(
  onWrite: (msg: AnyMessage, pushIncoming: (m: AnyMessage) => void) => void,
): { stream: Stream; written: AnyMessage[]; pushIncoming: (m: AnyMessage) => void } {
  const written: AnyMessage[] = [];
  let controller!: ReadableStreamDefaultController<AnyMessage>;
  const readable = new ReadableStream<AnyMessage>({
    start(c) {
      controller = c;
    },
  });
  const pushIncoming = (m: AnyMessage) => controller.enqueue(m);
  const writable = new WritableStream<AnyMessage>({
    write(chunk) {
      written.push(chunk);
      onWrite(chunk, pushIncoming);
    },
  });
  return { stream: { readable, writable }, written, pushIncoming };
}

describe('negotiateProtocol', () => {
  const originalEnv = process.env.ACP_MAX_PROTOCOL_VERSION;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.ACP_MAX_PROTOCOL_VERSION;
    } else {
      process.env.ACP_MAX_PROTOCOL_VERSION = originalEnv;
    }
  });

  it('defaults to maxProtocolVersion=2 and respects ACP_MAX_PROTOCOL_VERSION=1', () => {
    delete process.env.ACP_MAX_PROTOCOL_VERSION;
    expect(getMaxProtocolVersion()).toBe(2);

    process.env.ACP_MAX_PROTOCOL_VERSION = '1';
    expect(getMaxProtocolVersion()).toBe(1);
    expect(getMaxProtocolVersion(2)).toBe(2);
  });

  it('sends dual-stack initialize (v2 default) and routes protocolVersion=2 to AcpV2Adapter without mismatch', async () => {
    const { stream, written } = createMockStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'initialize') {
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 2,
            info: { name: 'v2-agent', version: '2.0.0' },
            capabilities: { session: { prompt: { image: true }, delete: {} } },
            authMethods: [],
          },
        });
      }
    });

    const result = await negotiateProtocol({ stream });
    expect(written).toHaveLength(1);
    const initParams = (written[0] as { params: Record<string, unknown> }).params;
    expect(initParams.protocolVersion).toBe(2);
    expect(initParams.info).toBeDefined();
    expect(initParams.capabilities).toBeDefined();
    expect(initParams.clientInfo).toBeDefined();
    expect(initParams.clientCapabilities).toBeDefined();

    expect(result.adapter.protocolVersion).toBe(2);
    expect(result.adapter.initializeResult.mismatch).toBeNull();
    expect(result.adapter.initializeResult.agentInfo).toEqual({ name: 'v2-agent', version: '2.0.0' });
    expect(result.adapter.initializeResult.supportsDelete).toBe(true);
  });

  it('routes protocolVersion=1 response to AcpV1Adapter without mismatch', async () => {
    const { stream } = createMockStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'initialize') {
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'v1-agent', version: '1.0.0' },
            agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {} } },
            authMethods: [],
          },
        });
      }
    });

    const result = await negotiateProtocol({ stream });
    expect(result.adapter.protocolVersion).toBe(1);
    expect(result.adapter.initializeResult.mismatch).toBeNull();
    expect(result.adapter.initializeResult.agentInfo).toEqual({ name: 'v1-agent', version: '1.0.0' });
    expect(result.adapter.initializeResult.supportsDelete).toBe(true);
  });

  it('sends v1-only initialize when ACP_MAX_PROTOCOL_VERSION=1', async () => {
    process.env.ACP_MAX_PROTOCOL_VERSION = '1';
    const { stream, written } = createMockStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'initialize') {
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'v1-agent', version: '1.0.0' },
            agentCapabilities: {},
          },
        });
      }
    });

    const result = await negotiateProtocol({ stream });
    const initParams = (written[0] as { params: Record<string, unknown> }).params;
    expect(initParams.protocolVersion).toBe(1);
    expect(initParams.info).toBeUndefined();
    expect(result.adapter.protocolVersion).toBe(1);
    expect(result.adapter.initializeResult.mismatch).toBeNull();
  });

  it('records mismatch only when agent returns unsupported protocolVersion', async () => {
    const { stream } = createMockStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'initialize') {
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 99,
            agentInfo: { name: 'future-agent', version: '9.0.0' },
            agentCapabilities: {},
          },
        });
      }
    });

    const result = await negotiateProtocol({ stream });
    expect(result.adapter.initializeResult.mismatch).toEqual({
      expectedVersion: 2,
      agentVersion: 99,
    });
  });

  it('enforces ACP_MAX_PROTOCOL_VERSION=1 even if non-compliant agent replies protocolVersion=2', async () => {
    process.env.ACP_MAX_PROTOCOL_VERSION = '1';
    const { stream } = createMockStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'initialize') {
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 2,
            agentInfo: { name: 'stubborn-v2-agent', version: '2.0.0' },
            agentCapabilities: {},
          },
        });
      }
    });

    const result = await negotiateProtocol({ stream });
    expect(result.adapter.protocolVersion).toBe(1);
    expect(result.adapter.initializeResult.mismatch).toEqual({
      expectedVersion: 1,
      agentVersion: 2,
    });
  });

  it('preserves messages received before initialize response on adapted stream', async () => {
    const { stream } = createMockStream((msg, push) => {
      if ('method' in msg && 'id' in msg && msg.method === 'initialize') {
        push({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'notice' } } });
        push({
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: 2, info: { name: 'a', version: '1' }, capabilities: {} },
        });
      }
    });

    const result = await negotiateProtocol({ stream });
    const reader = result.stream.readable.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect((first.value as { method?: string }).method).toBe('session/update');
    reader.releaseLock();
  });

  it('rejects on exitPromise if process exits before initialize responds', async () => {
    const { stream } = createMockStream(() => {
      // never respond
    });
    const exitPromise = Promise.reject(new Error('ACP process exited unexpectedly'));
    exitPromise.catch(() => {});

    await expect(
      negotiateProtocol({ stream, exitPromise, timeoutMs: 5000 }),
    ).rejects.toThrow('ACP process exited unexpectedly');
  });

  it('rejects cleanly on timeoutMs with a real ReadableStream without unhandled rejection', async () => {
    const { stream } = createMockStream(() => {
      // never respond
    });

    await expect(
      negotiateProtocol({ stream, timeoutMs: 30 }),
    ).rejects.toThrow('ACP initialize timed out after 30ms');
  });
});
