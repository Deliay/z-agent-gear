import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { TOUCH_NOTIFICATION_ACTIVITY } from '@/graphql/mutations';

const { mockTouch } = vi.hoisted(() => ({ mockTouch: vi.fn() }));

vi.mock('@apollo/client/react', () => ({
  useMutation: (...args: unknown[]) => {
    expect(args[0]).toBe(TOUCH_NOTIFICATION_ACTIVITY);
    return [mockTouch, { loading: false }];
  },
}));

import { useNotificationPresence, NOTIFICATION_PRESENCE_HEARTBEAT_MS } from '../useNotificationPresence';

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
}

function lastVisibleArg(): boolean | undefined {
  const call = mockTouch.mock.calls.at(-1)?.[0] as { variables?: { visible?: boolean } } | undefined;
  return call?.variables?.visible;
}

describe('T-NTF5 在线活跃心跳（presence）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockTouch.mockReset();
    mockTouch.mockResolvedValue({ data: { touchNotificationActivity: true } });
    setVisibility('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('连接且页面可见时立即上报 visible=true，并按 30s 周期续约', async () => {
    renderHook(() => useNotificationPresence({ connected: true, enabled: true }));

    await act(async () => {});
    expect(lastVisibleArg()).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(NOTIFICATION_PRESENCE_HEARTBEAT_MS);
    });
    expect(mockTouch).toHaveBeenCalledTimes(2);
    expect(lastVisibleArg()).toBe(true);
  });

  it('页面隐藏立即上报 visible=false，隐藏期间心跳不再续约', async () => {
    renderHook(() => useNotificationPresence({ connected: true, enabled: true }));
    await act(async () => {});

    setVisibility('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(lastVisibleArg()).toBe(false);

    mockTouch.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(NOTIFICATION_PRESENCE_HEARTBEAT_MS * 2);
    });
    expect(mockTouch).not.toHaveBeenCalled();
  });

  it('从隐藏恢复可见时立即补报 visible=true', async () => {
    renderHook(() => useNotificationPresence({ connected: true, enabled: true }));
    await act(async () => {});

    setVisibility('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(lastVisibleArg()).toBe(true);
  });

  it('pagehide 上报 visible=false', async () => {
    renderHook(() => useNotificationPresence({ connected: true, enabled: true }));
    await act(async () => {});

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(lastVisibleArg()).toBe(false);
  });

  it('断连或未启用时不上报，卸载后清理心跳', async () => {
    const { unmount } = renderHook(() =>
      useNotificationPresence({ connected: false, enabled: true }),
    );
    await act(async () => {});
    expect(mockTouch).not.toHaveBeenCalled();
    unmount();

    const { unmount: unmount2 } = renderHook(() =>
      useNotificationPresence({ connected: true, enabled: false }),
    );
    await act(async () => {});
    expect(mockTouch).not.toHaveBeenCalled();

    unmount2();
    mockTouch.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(NOTIFICATION_PRESENCE_HEARTBEAT_MS * 3);
    });
    expect(mockTouch).not.toHaveBeenCalled();
  });

  it('上报失败静默，不影响页面', async () => {
    mockTouch.mockRejectedValue(new Error('network'));
    renderHook(() => useNotificationPresence({ connected: true, enabled: true }));

    await expect(
      act(async () => {
        vi.advanceTimersByTime(NOTIFICATION_PRESENCE_HEARTBEAT_MS);
      }),
    ).resolves.toBeUndefined();
  });
});
