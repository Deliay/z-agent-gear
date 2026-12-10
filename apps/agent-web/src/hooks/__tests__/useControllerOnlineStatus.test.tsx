import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { GET_CONTROLLERS } from '@/graphql/queries';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

import { useControllerOnlineStatus } from '../useControllerOnlineStatus';

function controllersQueryOptions() {
  const call = mockUseQuery.mock.calls.at(-1);
  return call?.[1] as Record<string, unknown> | undefined;
}

function controller(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ctrl-1',
    keyId: 'key-1',
    status: 'online',
    ...overrides,
  };
}

describe('useControllerOnlineStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseQuery.mockReturnValue({ data: null });
  });

  it('T-WEB5 skips polling when the dialog is closed', () => {
    const { result } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: false }),
    );

    expect(mockUseQuery).toHaveBeenCalledWith(GET_CONTROLLERS, expect.any(Object));
    expect(controllersQueryOptions()).toMatchObject({
      skip: true,
      notifyOnNetworkStatusChange: false,
      fetchPolicy: 'network-only',
    });
    expect(result.current.state).toBe('waiting');
  });

  it('T-WEB5 does not trust an online cache hit when the dialog is closed', () => {
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-1', status: 'online' })],
      },
    });

    const { result } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: false }),
    );

    expect(result.current.state).toBe('waiting');
  });

  it('T-WEB5 skips polling when there is no key id', () => {
    renderHook(() => useControllerOnlineStatus({ keyId: null, enabled: true }));

    expect(controllersQueryOptions()).toMatchObject({ skip: true });
  });

  it('T-WEB5 polls every 3s while the dialog is open and the controller is not online', () => {
    const { result } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: true }),
    );

    expect(controllersQueryOptions()).toMatchObject({
      skip: false,
      pollInterval: 3000,
    });
    expect(result.current.state).toBe('waiting');
  });

  it('T-WEB5 reports online only for a controller bound to the same key id', () => {
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-1', status: 'online' })],
      },
    });

    const { result } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: true }),
    );

    expect(result.current.state).toBe('online');
  });

  it('T-WEB5 keeps waiting when the online controller belongs to another key', () => {
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-2', status: 'online' })],
      },
    });

    const { result } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: true }),
    );

    expect(result.current.state).toBe('waiting');
  });

  it('T-WEB5 stops polling after the controller is online', async () => {
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-1', status: 'online' })],
      },
    });

    const { result } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: true }),
    );

    expect(result.current.state).toBe('online');
    await waitFor(() => {
      expect(controllersQueryOptions()).toMatchObject({ pollInterval: 0 });
    });
  });

  it('T-WEB5 does not latch online when the next network response is unbound', () => {
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-1', status: 'online' })],
      },
    });

    const { result, rerender } = renderHook(() =>
      useControllerOnlineStatus({ keyId: 'key-1', enabled: true }),
    );
    expect(result.current.state).toBe('online');

    // 重置 Key 后控制器回落 unbound：状态必须由最新响应派生，不得锁存旧 online。
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-1', status: 'unbound' })],
      },
    });
    rerender();

    expect(result.current.state).toBe('waiting');
  });

  it('T-WEB5 resets to waiting when switching to a new key id', () => {
    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-1', status: 'online' })],
      },
    });

    const { result, rerender } = renderHook(
      ({ keyId }: { keyId: string }) =>
        useControllerOnlineStatus({ keyId, enabled: true }),
      { initialProps: { keyId: 'key-1' } },
    );
    expect(result.current.state).toBe('online');

    mockUseQuery.mockReturnValue({
      data: {
        controllers: [controller({ keyId: 'key-2', status: 'offline' })],
      },
    });
    rerender({ keyId: 'key-2' });

    expect(result.current.state).toBe('waiting');
  });
});
