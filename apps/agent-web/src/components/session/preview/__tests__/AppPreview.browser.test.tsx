import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import { AppPreview, type AppPreviewProps } from '../AppPreview';
import { PreviewPane } from '../PreviewPane';
import { CREATE_GATEWAY_PREVIEW_TOKEN } from '../../../../graphql/mutations';
import type { GatewayData } from '../../../../graphql/types';
import type { PreviewAppTab } from '../../../../stores/preview';
import { destroyPreviewStore } from '../../../../stores/preview';

const GATEWAYS: GatewayData[] = [
  {
    id: 'gw-1',
    controllerId: 'ctrl-1',
    name: 'app-main',
    port: 3000,
    status: 'active',
    createdAt: '2026-12-25T00:00:00Z',
    endpoint: 'https://example.test/api/gateway/ctrl-1/app-main/',
  },
];

function tokenMock(gatewayName = 'app-main') {
  return {
    request: {
      query: CREATE_GATEWAY_PREVIEW_TOKEN,
      variables: { sessionId: 'sess-1', controllerId: 'ctrl-1', gatewayName },
    },
    result: {
      data: {
        createGatewayPreviewToken: {
          token: 'pt-token-browser',
          previewNonce: 'nonce-browser',
          basePath: `/api/gateway/ctrl-1/${gatewayName}/`,
          endpoint: `https://example.test/api/gateway/ctrl-1/${gatewayName}/`,
          expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        },
      },
    },
    maxUsageCount: 3,
  };
}

function Harness({
  initialTab,
  onInsert,
  ...rest
}: Partial<AppPreviewProps> & { initialTab?: Partial<PreviewAppTab> }) {
  const [tab, setTab] = useState<PreviewAppTab>({
    id: 'tab-app',
    kind: 'app',
    controllerId: 'ctrl-1',
    gatewayName: 'app-main',
    path: '/',
    ...initialTab,
  });
  return (
    <AppPreview
      sessionId="sess-1"
      controllerId="ctrl-1"
      tab={tab}
      controllerOnline
      activeGateways={GATEWAYS}
      onUpdateTab={(patch) =>
        setTab((previous) => ({
          ...previous,
          gatewayName: patch.gatewayName !== undefined ? patch.gatewayName : previous.gatewayName,
          path: patch.path !== undefined ? patch.path : previous.path,
        }))
      }
      onInsert={onInsert ?? vi.fn()}
      previewUrlBuilder={() => 'about:blank'}
      {...rest}
    />
  );
}

beforeEach(async () => {
  await setViewport('DESKTOP');
  destroyPreviewStore('sess-browser');
});

describe('AppPreview · 真实浏览器视口仿真与溢出守卫（T-APV-B1~3）', () => {
  it('T-APV-B1 桌面 / 平板 768px / 手机 390px 视口切换宽度实时生效且无横向溢出', async () => {
    const screen = await renderWithProviders(<Harness />, {
      mocks: [tokenMock()],
      withToaster: false,
    });
    await expect.element(screen.getByTestId('app-preview-iframe')).toBeVisible();

    const desktopWidth = screen.getByTestId('app-preview-canvas').element().clientWidth;
    expect(desktopWidth).toBeGreaterThan(600);
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('app-viewport-tablet').click();
    await expect.element(screen.getByTestId('app-preview-viewport-ruler')).toBeVisible();
    expect(screen.getByTestId('app-preview-viewport-ruler').element().textContent).toContain('768');
    expect(screen.getByTestId('app-preview-viewport-frame').element().clientWidth).toBe(768);
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('app-viewport-mobile').click();
    expect(screen.getByTestId('app-preview-viewport-ruler').element().textContent).toContain('390');
    expect(screen.getByTestId('app-preview-viewport-frame').element().clientWidth).toBe(390);
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('app-viewport-desktop').click();
    expect(screen.getByTestId('app-preview-canvas').element().getAttribute('data-viewport')).toBe('desktop');
  });

  it('T-APV-B2 窄分屏（480px）下 768px 平板画布局部横向滚动，不撑破整页布局', async () => {
    await setViewport({ width: 480, height: 720 });
    const screen = await renderWithProviders(<Harness />, {
      mocks: [tokenMock()],
      withToaster: false,
    });
    await expect.element(screen.getByTestId('app-preview-iframe')).toBeVisible();
    await screen.getByTestId('app-viewport-tablet').click();

    const frame = screen.getByTestId('app-preview-viewport-frame').element();
    expect(frame.clientWidth).toBe(768);
    const stage = screen.getByTestId('app-preview-stage').element();
    expect(stage.scrollWidth).toBeGreaterThan(stage.clientWidth);
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('app-viewport-mobile').click();
    expect(screen.getByTestId('app-preview-viewport-frame').element().clientWidth).toBe(390);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-APV-B3 无活跃网关空态在移动端不横向溢出', async () => {
    await setViewport('MOBILE');
    const empty = await renderWithProviders(
      <Harness initialTab={{ gatewayName: null }} activeGateways={[]} />,
      { mocks: [], withToaster: false },
    );
    await expect.element(empty.getByTestId('app-preview-empty')).toBeVisible();
    expect(empty.getByTestId('app-preview-empty').element().textContent).toContain('暂无可预览的端口映射');
    expect(empty.getByTestId('app-preview-empty').element().textContent).toContain('前往网关设置');
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-APV-B4 控制器离线错误态在移动端不横向溢出', async () => {
    await setViewport('MOBILE');
    const offline = await renderWithProviders(<Harness controllerOnline={false} />, {
      mocks: [],
      withToaster: false,
    });
    await expect.element(offline.getByTestId('app-preview-offline')).toBeVisible();
    expect(offline.getByTestId('app-preview-offline').element().textContent).toContain('控制器已离线');
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-APV-B5 桥接未就绪警告在暗色主题下可见且不横向溢出', async () => {
    await setViewport('DESKTOP');
    const bridge = await renderWithProviders(<Harness />, {
      mocks: [tokenMock()],
      theme: 'dark',
      withToaster: false,
    });
    await expect.element(bridge.getByTestId('app-preview-iframe')).toBeVisible();
    await bridge.getByTestId('app-inspect-switch').click();
    await expect.element(bridge.getByTestId('app-preview-bridge-warning')).toBeVisible();
    expect(bridge.getByTestId('app-preview-bridge-warning').element().textContent).toContain(
      '当前页面暂不支持元素拾取',
    );
    expect(bridge.getByTestId('app-preview-bridge-warning').element().textContent).toContain('重新连接预览');
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-APV-B6 移动端（<768px）PreviewPane 展示桌面端使用引导与网关新窗口入口且无横向溢出', async () => {
    await setViewport('MOBILE');
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const screen = await renderWithProviders(
      <PreviewPane sessionId="sess-browser" onAnnotation={vi.fn()} activeGateways={GATEWAYS} />,
      { withToaster: false },
    );
    await expect.element(screen.getByTestId('preview-pane')).toBeVisible();
    expect(screen.getByTestId('preview-pane').element().textContent).toContain('分屏预览请在桌面端使用');
    expect(screen.getByTestId('preview-pane').element().textContent).toContain('页面元素拾取');
    const openButton = screen.getByTestId('preview-mobile-open-gateway-app-main');
    await expect.element(openButton).toBeVisible();
    expect(openButton.element().textContent).toContain('app-main');
    expectNoHorizontalOverflow(document.documentElement);
    await openButton.click();
    expect(openSpy).toHaveBeenCalledWith(
      'https://example.test/api/gateway/ctrl-1/app-main/',
      '_blank',
      'noopener,noreferrer',
    );
    openSpy.mockRestore();
  });
});
