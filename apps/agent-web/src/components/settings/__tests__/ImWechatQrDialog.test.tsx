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
    const contentRef = screen.getByTestId('im-wechat-qr-content');
    hoisted.pollState = {
      data: {
        // 契约：qrContent/qrImageDataUrl 仅在 PENDING 返回，SCANNED 返回 null
        wechatQrAuthSession: payload({
          status: 'SCANNED',
          qrContent: null,
          qrImageDataUrl: null,
        }),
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
    // 后台轮询刷新不卸载二维码（节点引用保持，即使轮询响应不返回二维码字段）
    expect(screen.getByTestId('im-wechat-qr-image')).toBe(imageRef);
    expect(screen.getByTestId('im-wechat-qr-content')).toBe(contentRef);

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

  it('CONFIRMED 后关闭再重新打开不重复触发 onBound，旧 qrId 的确认状态不覆盖新会话', async () => {
    const onBound = vi.fn();
    hoisted.start.mockResolvedValueOnce({
      data: { startWechatQrAuth: payload({ qrId: 'qr-1' }) },
    });
    hoisted.pollState = {
      data: { wechatQrAuthSession: payload({ qrId: 'qr-1', status: 'CONFIRMED' }) },
      loading: false,
      error: undefined,
    };
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      onBound,
      pollIntervalMs: 50,
    };
    const view = renders(<ImWechatQrDialog {...props} />);
    await screen.findByTestId('im-wechat-qr-confirmed');
    await waitFor(() => expect(onBound).toHaveBeenCalledTimes(1));

    // 关闭弹窗，保留旧 pollData（模拟缓存/旧响应）
    view.rerender(<ImWechatQrDialog {...props} open={false} />);
    await waitFor(() => expect(screen.queryByTestId('im-wechat-qr-confirmed')).toBeNull());

    hoisted.start.mockResolvedValueOnce({
      data: {
        startWechatQrAuth: payload({
          qrId: 'qr-2',
          qrImageDataUrl: 'data:image/png;base64,BBBB',
        }),
      },
    });
    view.rerender(<ImWechatQrDialog {...props} open={true} />);
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码'),
    );
    expect(screen.getByTestId('im-wechat-qr-image')).toHaveAttribute(
      'src',
      'data:image/png;base64,BBBB',
    );
    expect(screen.queryByTestId('im-wechat-qr-confirmed')).toBeNull();
    expect(onBound).toHaveBeenCalledTimes(1);
  });

  it('EXPIRED 后重新生成：旧 qrId 的过期状态不覆盖新二维码，新轮询失败仍展示新会话', async () => {
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      pollIntervalMs: 50,
    };
    const view = renders(<ImWechatQrDialog {...props} />);
    await screen.findByTestId('im-wechat-qr-image');
    hoisted.pollState = {
      data: {
        wechatQrAuthSession: payload({ qrId: 'qr-1', status: 'EXPIRED' }),
      },
      loading: false,
      error: undefined,
    };
    view.rerender(<ImWechatQrDialog {...props} />);
    await screen.findByTestId('im-wechat-qr-error');

    hoisted.start.mockResolvedValueOnce({
      data: {
        startWechatQrAuth: payload({
          qrId: 'qr-2',
          qrImageDataUrl: 'data:image/png;base64,BBBB',
        }),
      },
    });
    // 保留旧 qr-1 的 pollData（变量切换后旧响应残留）
    fireEvent.click(screen.getByTestId('im-wechat-qr-regenerate'));
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码'),
    );
    expect(screen.getByTestId('im-wechat-qr-image')).toHaveAttribute(
      'src',
      'data:image/png;base64,BBBB',
    );
    expect(screen.queryByTestId('im-wechat-qr-error')).toBeNull();

    // 新轮询失败但旧 qr-1 过期响应仍在：不得显示旧终态
    hoisted.pollState = {
      data: {
        wechatQrAuthSession: payload({ qrId: 'qr-1', status: 'EXPIRED' }),
      },
      loading: false,
      error: new Error('poll failed'),
    };
    view.rerender(<ImWechatQrDialog {...props} />);
    expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码');
    expect(screen.queryByTestId('im-wechat-qr-error')).toBeNull();
    expect(screen.getByTestId('im-wechat-qr-image')).toHaveAttribute(
      'src',
      'data:image/png;base64,BBBB',
    );
    expect(screen.getByText('状态刷新失败，正在重试…')).toBeInTheDocument();
  });

  it('重新生成 startWechatQrAuth 失败时展示错误，不被旧过期会话掩盖', async () => {
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      pollIntervalMs: 50,
    };
    const view = renders(<ImWechatQrDialog {...props} />);
    await screen.findByTestId('im-wechat-qr-image');
    hoisted.pollState = {
      data: {
        wechatQrAuthSession: payload({ qrId: 'qr-1', status: 'EXPIRED' }),
      },
      loading: false,
      error: undefined,
    };
    view.rerender(<ImWechatQrDialog {...props} />);
    await screen.findByTestId('im-wechat-qr-error');

    hoisted.start.mockRejectedValueOnce(new Error('IM_QR_AUTH_NOT_FOUND'));
    fireEvent.click(screen.getByTestId('im-wechat-qr-regenerate'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('生成授权二维码失败，请稍后重试'),
    );
    expect(screen.queryByTestId('im-wechat-qr-error')).toBeNull();
    expect(screen.queryByTestId('im-wechat-qr-status')).toBeNull();
    expect(screen.getByTestId('im-wechat-qr-regenerate')).toBeInTheDocument();
  });

  it.each([
    ['IM_QR_AUTH_NOT_FOUND', '扫码授权会话不存在或无权访问'],
    ['IM_QR_AUTH_EXPIRED', '二维码已过期，请重新生成'],
  ])(
    '轮询返回终态错误 %s：停止轮询、展示中文错误与重新生成，重生成后清除旧错误并展示新码',
    async (code, expectedMessage) => {
      const props = {
        open: true,
        onOpenChange: vi.fn(),
        appConnectionId: 'conn-wx',
        pollIntervalMs: 50,
      };
      const view = renders(<ImWechatQrDialog {...props} />);
      await screen.findByTestId('im-wechat-qr-image');
      hoisted.pollState = {
        data: undefined,
        loading: false,
        error: new Error(code),
      };
      view.rerender(<ImWechatQrDialog {...props} />);
      const errorBlock = await screen.findByTestId('im-wechat-qr-error');
      expect(errorBlock).toHaveTextContent(expectedMessage);
      expect(screen.queryByTestId('im-wechat-qr-image')).toBeNull();
      expect(screen.getByTestId('im-wechat-qr-regenerate')).toBeInTheDocument();
      await waitFor(() => {
        const last = hoisted.queryOptions[hoisted.queryOptions.length - 1];
        expect(last.skip).toBe(true);
      });

      const newSession = payload({
        qrId: 'qr-2',
        qrContent: 'https://weixin.example.com/qr/2',
        qrImageDataUrl: 'data:image/png;base64,BBBB',
      });
      hoisted.pollState = {
        data: { wechatQrAuthSession: newSession },
        loading: false,
        error: undefined,
      };
      hoisted.start.mockResolvedValueOnce({ data: { startWechatQrAuth: newSession } });
      fireEvent.click(screen.getByTestId('im-wechat-qr-regenerate'));
      await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码'),
      );
      expect(screen.getByTestId('im-wechat-qr-image')).toHaveAttribute(
        'src',
        'data:image/png;base64,BBBB',
      );
      expect(screen.getByTestId('im-wechat-qr-content')).toHaveTextContent(
        'https://weixin.example.com/qr/2',
      );
      expect(screen.queryByTestId('im-wechat-qr-error')).toBeNull();
    },
  );

  it('普通网络错误仍保留轮询重试提示，不误判过期且恢复后不卸载二维码', async () => {
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      pollIntervalMs: 50,
    };
    const view = renders(<ImWechatQrDialog {...props} />);
    await screen.findByTestId('im-wechat-qr-image');
    const imageRef = screen.getByTestId('im-wechat-qr-image');
    hoisted.pollState = {
      data: undefined,
      loading: false,
      error: new Error('network down'),
    };
    view.rerender(<ImWechatQrDialog {...props} />);
    expect(await screen.findByText('状态刷新失败，正在重试…')).toBeInTheDocument();
    expect(screen.queryByTestId('im-wechat-qr-error')).toBeNull();
    expect(screen.queryByTestId('im-wechat-qr-regenerate')).toBeNull();
    expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('等待扫码');
    expect(screen.getByTestId('im-wechat-qr-image')).toBe(imageRef);
    const last = hoisted.queryOptions[hoisted.queryOptions.length - 1];
    expect(last.skip).toBe(false);

    hoisted.pollState = {
      data: {
        wechatQrAuthSession: payload({
          status: 'SCANNED',
          qrContent: null,
          qrImageDataUrl: null,
        }),
      },
      loading: false,
      error: undefined,
    };
    view.rerender(<ImWechatQrDialog {...props} />);
    await waitFor(() =>
      expect(screen.getByTestId('im-wechat-qr-status')).toHaveTextContent('已扫码，等待确认'),
    );
    expect(screen.queryByText('状态刷新失败，正在重试…')).toBeNull();
    expect(screen.getByTestId('im-wechat-qr-image')).toBe(imageRef);
  });

  it('start 请求在弹窗关闭后才返回时被取消，不写入旧会话', async () => {
    const pending: { resolve?: (value: unknown) => void } = {};
    hoisted.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending.resolve = resolve;
        }),
    );
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      pollIntervalMs: 50,
    };
    const view = renders(<ImWechatQrDialog {...props} />);
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(1));
    view.rerender(<ImWechatQrDialog {...props} open={false} />);
    pending.resolve?.({
      data: { startWechatQrAuth: payload({ qrId: 'qr-late' }) },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('im-wechat-qr-image')).toBeNull();
    expect(screen.queryByTestId('im-wechat-qr-status')).toBeNull();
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
    expect(await screen.findByRole('alert')).toHaveTextContent('生成授权二维码失败，请稍后重试');
    expect(screen.getByTestId('im-wechat-qr-regenerate')).toBeInTheDocument();
  });

  it.each([
    ['IM_CONNECTIVITY_TEST_FAILED', '授权失败，请重新生成二维码'],
    ['Im connection not enabled', 'IM 接入未启用'],
    ['IM_BINDING_CONFLICT', '该 IM 账号已绑定其他用户'],
  ])(
    'FAILED 终态按扫码场景映射 errorCode=%s，并隐藏二维码与展示重新生成',
    async (errorCode, expectedMessage) => {
      const { rerender } = renders(
        <ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" pollIntervalMs={50} />,
      );
      await screen.findByTestId('im-wechat-qr-image');
      hoisted.pollState = {
        data: {
          wechatQrAuthSession: payload({
            status: 'FAILED',
            errorCode,
            qrContent: 'https://weixin.example.com/qr/1',
            qrImageDataUrl: 'data:image/png;base64,AAAA',
          }),
        },
        loading: false,
        error: undefined,
      };
      rerender(
        <ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" pollIntervalMs={50} />,
      );
      expect(await screen.findByTestId('im-wechat-qr-error')).toHaveTextContent(expectedMessage);
      expect(screen.queryByTestId('im-wechat-qr-image')).toBeNull();
      expect(screen.queryByTestId('im-wechat-qr-content')).toBeNull();
      expect(screen.getByTestId('im-wechat-qr-regenerate')).toBeInTheDocument();
    },
  );

  it.each(['CONFIRMED', 'EXPIRED', 'FAILED'] as const)(
    '终态 %s 隐藏并清空二维码展示区，不回填二维码字段',
    async (status) => {
      const { rerender } = renders(
        <ImWechatQrDialog
          open
          onOpenChange={vi.fn()}
          appConnectionId="conn-wx"
          onBound={vi.fn()}
          pollIntervalMs={50}
        />,
      );
      await screen.findByTestId('im-wechat-qr-image');
      hoisted.pollState = {
        data: {
          wechatQrAuthSession: payload({
            status,
            errorCode: status === 'FAILED' ? 'IM_CONNECTIVITY_TEST_FAILED' : status === 'EXPIRED' ? 'IM_QR_AUTH_EXPIRED' : null,
            qrContent: 'https://weixin.example.com/qr/1',
            qrImageDataUrl: 'data:image/png;base64,AAAA',
          }),
        },
        loading: false,
        error: undefined,
      };
      rerender(
        <ImWechatQrDialog
          open
          onOpenChange={vi.fn()}
          appConnectionId="conn-wx"
          onBound={vi.fn()}
          pollIntervalMs={50}
        />,
      );
      if (status === 'CONFIRMED') {
        expect(await screen.findByTestId('im-wechat-qr-confirmed')).toBeInTheDocument();
      } else {
        expect(await screen.findByTestId('im-wechat-qr-error')).toBeInTheDocument();
      }
      expect(screen.queryByTestId('im-wechat-qr-image')).toBeNull();
      expect(screen.queryByTestId('im-wechat-qr-content')).toBeNull();
    },
  );

  it('二维码图片加载失败时降级为可读提示与重新生成，不显示裂图；重新生成后恢复并清除失败态', async () => {
    renders(
      <ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" pollIntervalMs={50} />,
    );
    const image = await screen.findByTestId('im-wechat-qr-image');
    fireEvent.error(image);
    expect(screen.queryByTestId('im-wechat-qr-image')).toBeNull();
    expect(screen.getByTestId('im-wechat-qr-image-error')).toHaveTextContent(
      '二维码加载失败，请重新生成',
    );
    expect(screen.getAllByTestId('im-wechat-qr-regenerate')).toHaveLength(1);

    hoisted.start.mockResolvedValueOnce({
      data: {
        startWechatQrAuth: payload({
          qrId: 'qr-2',
          qrImageDataUrl: 'data:image/png;base64,BBBB',
        }),
      },
    });
    fireEvent.click(screen.getByTestId('im-wechat-qr-regenerate'));
    await waitFor(() => expect(hoisted.start).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('im-wechat-qr-image')).toHaveAttribute(
        'src',
        'data:image/png;base64,BBBB',
      ),
    );
    expect(screen.queryByTestId('im-wechat-qr-image-error')).toBeNull();
    expect(screen.queryByTestId('im-wechat-qr-regenerate')).toBeNull();
  });

  it('非终态缺少 qrImageDataUrl 时不渲染裂图，展示降级提示与重新生成入口', async () => {
    hoisted.start.mockResolvedValueOnce({
      data: {
        startWechatQrAuth: payload({
          qrImageDataUrl: null,
          qrContent: 'https://weixin.example.com/qr/1',
        }),
      },
    });
    renders(
      <ImWechatQrDialog open onOpenChange={vi.fn()} appConnectionId="conn-wx" pollIntervalMs={50} />,
    );
    await screen.findByTestId('im-wechat-qr-status');
    expect(screen.queryByTestId('im-wechat-qr-image')).toBeNull();
    expect(screen.getByTestId('im-wechat-qr-image-error')).toHaveTextContent(
      '二维码加载失败，请重新生成',
    );
    expect(screen.getByTestId('im-wechat-qr-content')).toHaveTextContent(
      'https://weixin.example.com/qr/1',
    );
    expect(screen.getByTestId('im-wechat-qr-regenerate')).toBeInTheDocument();
  });
});
