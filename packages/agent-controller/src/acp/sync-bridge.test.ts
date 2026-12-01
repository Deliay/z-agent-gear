import { describe, it, expect, vi, beforeEach } from 'vitest';
import type * as acp from '@agentclientprotocol/sdk';
import type { AcpAdapterCallbacks, AcpProtocolAdapter, AcpSessionInitResult } from './adapters/types.js';

const { mockNegotiateProtocol } = vi.hoisted(() => ({
  mockNegotiateProtocol: vi.fn(),
}));

vi.mock('./adapters/negotiator.js', () => ({
  negotiateProtocol: mockNegotiateProtocol,
}));

import { AcpSyncBridge } from './sync-bridge.js';

function createMockSpawner() {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    stdin: new WritableStream(),
    stdout: new ReadableStream(),
    closed: new Promise<void>(() => {}),
  };
}

describe('AcpSyncBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ignores child session replay_complete and resolves only on target sessionId', async () => {
    let capturedCallbacks!: AcpAdapterCallbacks;
    let resolveResume!: (val: AcpSessionInitResult) => void;

    const fakeAdapter: Partial<AcpProtocolAdapter> = {
      protocolVersion: 2,
      initializeResult: {
        protocolVersion: 2,
        negotiatedVersion: 2,
        mismatch: null,
        agentInfo: null,
        agentCapabilitiesRaw: null,
        clientCapabilitiesRaw: null,
        authMethodsRaw: null,
        authMethods: [],
        promptCapabilities: null,
        mcpCapabilities: null,
        supportsAdditionalDirectories: false,
        supportsDelete: true,
        rawResult: {},
      },
      connect: vi.fn((_stream: acp.Stream, callbacks: AcpAdapterCallbacks) => {
        capturedCallbacks = callbacks;
      }),
      resumeSession: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveResume = resolve;
          }) as ReturnType<AcpProtocolAdapter['resumeSession']>,
      ),
      close: vi.fn(),
    };

    mockNegotiateProtocol.mockResolvedValue({
      adapter: fakeAdapter,
      stream: { readable: new ReadableStream(), writable: new WritableStream() },
    });

    const syncBridge = new AcpSyncBridge({ cwd: '/tmp' }, createMockSpawner() as never);
    await syncBridge.connect();

    const loadPromise = syncBridge.loadSession('parent-sess', '/tmp', 5000);
    let settled = false;
    loadPromise.then(() => {
      settled = true;
    });

    // Resolve resumeSession RPC, but replay_complete hasn't arrived for parent-sess yet
    resolveResume({ acpSessionId: 'parent-sess', configOptions: [], modes: [], currentModeId: null, raw: {} });
    await new Promise((r) => setTimeout(r, 15));
    expect(settled).toBe(false);

    // Child session replay_complete must NOT resolve parent's loadSession
    capturedCallbacks.onReplayComplete?.({ sessionId: 'child-sess' });
    await new Promise((r) => setTimeout(r, 15));
    expect(settled).toBe(false);

    // Collects user_message during replay
    await capturedCallbacks.onUpdate({
      sessionUpdate: 'user_message',
      messageId: 'u1',
      content: [{ type: 'text', text: 'replayed user' }],
    } as unknown as acp.SessionUpdate);

    // Target session replay_complete resolves loadSession
    capturedCallbacks.onReplayComplete?.({ sessionId: 'parent-sess' });
    const result = await loadPromise;
    expect(settled).toBe(true);
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].update).toMatchObject({
      sessionUpdate: 'user_message',
      messageId: 'u1',
    });
  });
});
