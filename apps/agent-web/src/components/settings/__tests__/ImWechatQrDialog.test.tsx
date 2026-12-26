import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WechatQrAuthPayloadData } from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  start: vi.fn(),
  startLoading: false,
  pollState: { data: undefined as unknown, loading: false, error: undefined as unknown },
  queryOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [hoisted.start, { loading: hoisted.startLoading }],
  useQuery: (_doc: unknown, options: Record<string, unknown>) => {
    hoisted.queryOptions.push(options);
    return {
      data: hoisted.pollState.data,
      loading: hoisted.pollState.loading,
      error: hoisted.pollState.error,
    };
  },
}));

import ImWechatQrDialog from '../ImWechatQrDialog';

function payload(overrides: Partial<WechatQrAuthPayloadData> = {}): WechatQrAuthPayloadData {
  return {
    qrId: 'qr-1',
    status: 'PENDING',
    qrContent: 'https://weixin.example.com/qr/1',
    qrImageDataUrl: 'data:image/png;base64,AAAA',
    expiresAt: '2026-12-25T01:00:00Z',
    errorCode: null,
    ...overrides,
  };
}

function renders(ui: ReactElement) {
  return render(ui, { container: document.body.appendChild(document.createElement('div')) });
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.startLoading = false;
  hoisted.pollState = { data: undefined, loading: false, error: undefined };
  hoisted.queryOptions = [];
  hoisted.start.mockResolvedValue({ data: { startWechatQrAuth: payload() } });
});

describe('ImWechatQrDialog 个人微信扫码弹窗', () => {
  it('打开即生成二维码并轮询；SCANNED→CONFIRMED 不卸载二维码，确认触发上层刷新，查询带 notifyOnNetworkStatusChange:false', async () => {
    const onBound = vi.fn();
    const { rerender } = renders(
      <ImWechatQrDialog
        open
        onOpenChange={vi.fn()}
        appConnectionId="conn-wx"
        appName="个人微信通道"
        onBound={onBound}
        pollIntervalMs={50}
      />,
    );
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledWith({ variables: { appConnectionId: 'conn-wx' } }));
    expect(await screen.findByTestId('im-wechat-qr-image')).toBeInTheDocument();
    expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码');
    expect(screen.getByTestId('im-wechat-qr-content')).toHaveTextContent('https://weixin.example.com/qr/1');
    const queryOptions = hoisted.queryOptions[hoisted.queryOptions.length - 1];
    expect(queryOptions).toMatchObject({
      pollInterval: 50,
      notifyOnNetworkStatusChange: false,
      fetchPolicy: 'no-cache',
    });

    const imageRef = screen.getByTestId('im-wechat-qr-image');
    hoisted.pollState = {
      data: {
        wechatQrAuthSession: payload({ status: 'SCANNED' }),
      },
      loading: false,
      error: undefined,
    };
    rerender(
      <ImWechatQrDialog
        open
        onOpenChange={vi.fn()}
        appConnectionId="conn-wx"
        appName="个人微信通道"
        onBound={onBound}
        pollIntervalMs={50}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('已扫码，等待确认'),
    );
    // 后台轮询刷新不卸载二维码（节点引用保持）
    expect(screen.getByTestId('im-wechat-qr-image')).toBe(imageRef);

    hoisted.pollState = {
      data: {
        wechatQrAuthSession: payload({ status: 'CONFIRMED' }),
      },
      loading: false,
      error: undefined,
    };
    rerender(
      <ImWechatQrDialog
        open
        onOpenChange={vi.fn()}
        appConnectionId="conn-wx"
        appName="个人微信通道"
        onBound={onBound}
        pollIntervalMs={50}
      />,
    );
    expect(await screen.findByText(/个人微信已授权/)).toBeInTheDocument();
    await waitFor(() => expect(onBound).toHaveBeenCalledTimes(1));
    rerender(
      <ImWechatQrDialog
        open
        onOpenChange={vi.fn()}
        appConnectionId="conn-wx"
        appName="个人微信通道"
        onBound={onBound}
        pollIntervalMs={50}
      />,
    );
    expect(onBound).toHaveBeenCalledTimes(1);
    // CONFIRMED 终态后轮询跳过
    await waitFor(() => {
      const last = hoisted.queryOptions[hoisted.queryOptions.length - 1];
      expect(last.skip).toBe(true);
    });
  });

  it('轮询返回 EXPIRED/FAILED 时展示错误并提供重新生成', async () => {
    const { rerender } = renders(
      <ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" pollIntervalMs={50} />,
    );
    await screen.findByTestId('im-wechat-qr-image');
    hoisted.pollState = {
      data: { wechatQrAuthSession: payload({ status: 'FAILED', errorCode: 'IM_QR_AUTH_EXPIRED' }) },
      loading: false,
      error: undefined,
    };
    rerender(
      <ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" pollIntervalMs={50} />,
    );
    expect(await screen.findByTestId('im-wechat-qr-error')).toHaveTextContent('二维码已过期，请重新生成');
    expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('授权失败');

    hoisted.pollState = { data: undefined, loading: false, error: undefined };
    hoisted.start.mockResolvedValueOnce({
      data: { startWechatQrAuth: payload({ qrId: 'qr-2' }) },
    });
    fireEvent.click(screen.getByTestId('im-wechat-qr-regenerate'));
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码'),
    );
  });

  it('startWechatQrAuth 失败展示脱敏错误并可重试；关闭时不启动查询/轮询', async () => {
    const { unmount } = renders(
      <ImWechatQrDialog open={false} onOpenChange={vi.fn()} appConnectionId="conn-wx" />,
    );
    expect(hoisted.start).not.toHaveBeenCalled();
    expect(hoisted.queryOptions[hoisted.queryOptions.length - 1]?.skip).toBe(true);
    unmount();

    hoisted.start.mockRejectedValueOnce(new Error('IM_QR_AUTH_NOT_FOUND'));
    renders(<ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('扫码授权会话不存在或无权访问');
    expect(screen.getByTestId('im-wechat-qr-regenerate')).toBeInTheDocument();
  });
});
