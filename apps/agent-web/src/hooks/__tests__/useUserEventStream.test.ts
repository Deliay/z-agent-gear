import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close = vi.fn();
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
}

const originalEventSource = globalThis.EventSource;

describe('T-NTF5 useUserEventStream 连接态回调', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.useFakeTimers();
    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.EventSource = originalEventSource;
  });

  async function loadHook(options: Record<string, unknown>) {
    const mod = await import('../useUserEventStream');
    return renderHook(() =>
      mod.useUserEventStream(
        options as unknown as Parameters<typeof mod.useUserEventStream>[0],
      ),
    );
  }

  it('onopen 上报 open，onerror 上报 closed，既有事件分发保持逐字不变', async () => {
    const onConnectionChange = vi.fn();
    const onSessionInteraction = vi.fn();
    const onHarnessLoginRequired = vi.fn();

    const { unmount } = await loadHook({
      onConnectionChange,
      onSessionInteraction,
      onHarnessLoginRequired,
    });

    const source = FakeEventSource.instances[0];
    expect(source).toBeDefined();

    act(() => source.onopen?.(new Event('open')));
    expect(onConnectionChange).toHaveBeenLastCalledWith('open');

    act(() =>
      source.onmessage?.({
        data: JSON.stringify({
          type: 'session_interaction',
          data: { sessionId: 's1', interactionId: 'i1' },
        }),
      } as MessageEvent),
    );
    expect(onSessionInteraction).toHaveBeenCalledWith({
      sessionId: 's1',
      interactionId: 'i1',
    });

    act(() =>
      source.onmessage?.({
        data: JSON.stringify({ type: 'harness_login_required', data: { requestId: 'r1' } }),
      } as MessageEvent),
    );
    expect(onHarnessLoginRequired).toHaveBeenCalledWith({ requestId: 'r1' });

    act(() => source.onerror?.(new Event('error')));
    expect(onConnectionChange).toHaveBeenLastCalledWith('closed');

    unmount();
  });

  it('未提供 onConnectionChange 时不影响既有分发', async () => {
    const onReady = vi.fn();
    const { unmount } = await loadHook({ onReady });

    const source = FakeEventSource.instances[0];
    act(() => source.onopen?.(new Event('open')));
    act(() =>
      source.onmessage?.({ data: JSON.stringify({ type: 'ready' }) } as MessageEvent),
    );
    expect(onReady).toHaveBeenCalled();

    unmount();
  });
});
