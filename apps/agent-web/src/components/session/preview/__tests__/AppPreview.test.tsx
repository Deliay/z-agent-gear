// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppPreview, type AppPreviewProps } from '../AppPreview';
import {
  APP_READY_TIMEOUT_MS,
  PREVIEW_TOKEN_RETRY_DELAY_MS,
  buildGatewayExternalUrl,
  buildGatewayPreviewUrl,
  extractAppRouteFromIframeLocation,
} from '../../../../lib/preview/app-preview-url';
import type { PreviewAppTab } from '../../../../stores/preview';
import type { GatewayData, GatewayPreviewTokenData } from '../../../../graphql/types';
import type { ReviewComment } from '../../../../lib/preview/types';
import { buildEnvelope, type ZagElementPickedPayload } from '../../../../lib/preview/html-protocol';

const mocks = vi.hoisted(() => ({
  useMutation: vi.fn(),
  capture: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (...args: unknown[]) => mocks.useMutation(...args),
}));

vi.mock('../../../../lib/preview/element-screenshot', () => ({
  captureElementScreenshot: (...args: unknown[]) => mocks.capture(...args),
  MAX_SCREENSHOT_BYTES: 1024 * 1024,
}));

vi.mock('../../../GatewayDialog', () => ({
  default: (props: {
    controllerId: string;
    refetchControllerId?: string;
    onClose: () => void;
    onCreated?: (gateway: GatewayData) => void;
  }) => (
    <div data-testid="mock-gateway-dialog" data-controller={props.controllerId} data-refetch={props.refetchControllerId ?? ''}>
      <button
        type="button"
        data-testid="mock-gateway-create"
        onClick={() => {
          const next: GatewayData = {
            id: 'gw-new',
            controllerId: props.controllerId,
            name: 'brand-new',
            port: 5173,
            status: 'active',
            createdAt: '2026-12-25T00:00:00Z',
            endpoint: `https://example.test/api/gateway/${props.controllerId}/brand-new/`,
          };
          props.onCreated?.(next);
        }}
      >
        创建
      </button>
      <button type="button" data-testid="mock-gateway-close" onClick={props.onClose}>
        关闭
      </button>
    </div>
  ),
}));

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
  {
    id: 'gw-2',
    controllerId: 'ctrl-1',
    name: 'app-two',
    port: 4000,
    status: 'active',
    createdAt: '2026-12-25T00:00:00Z',
    endpoint: 'https://example.test/api/gateway/ctrl-1/app-two/',
  },
];

function tokenPayload(gatewayName: string, overrides: Partial<GatewayPreviewTokenData> = {}): GatewayPreviewTokenData {
  return {
    token: 'pt-token-1',
    previewNonce: 'nonce-1',
    basePath: `/api/gateway/ctrl-1/${gatewayName}/`,
    endpoint: `https://example.test/api/gateway/ctrl-1/${gatewayName}/`,
    expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function pickedPayload(overrides: Partial<ZagElementPickedPayload> = {}): ZagElementPickedPayload {
  return {
    selector: '#save.btn-primary',
    tagName: 'button',
    id: 'save',
    classes: ['btn-primary'],
    textSnippet: '保存订单',
    outerHtmlSnippet: '<button id="save" class="btn-primary">保存订单</button>',
    innerHtml: '保存订单',
    truncated: false,
    computedStyles: { display: 'flex', color: 'rgb(0, 0, 0)', gap: '8px' },
    boundingRect: { x: 10, y: 20, width: 120, height: 36 },
    routeUrl: '/orders?status=open',
    selected: true,
    ...overrides,
  };
}

interface HarnessProps extends Partial<AppPreviewProps> {
  initialTab?: Partial<PreviewAppTab>;
  onUpdateTabSpy?: (patch: { gatewayName?: string | null; path?: string }) => void;
}

function Harness({
  initialTab,
  onUpdateTabSpy,
  onInsert,
  ...rest
}: HarnessProps) {
  const [tab, setTab] = useState<PreviewAppTab>({
    id: 'tab-app',
    kind: 'app',
    controllerId: 'ctrl-1',
    gatewayName: 'app-main',
    path: '/',
    ...initialTab,
  });
  const insertSpy = onInsert ?? vi.fn();
  return (
    <AppPreview
      sessionId="sess-1"
      controllerId="ctrl-1"
      tab={tab}
      controllerOnline
      activeGateways={GATEWAYS}
      onUpdateTab={(patch) => {
        onUpdateTabSpy?.(patch);
        setTab((previous) => ({
          ...previous,
          gatewayName: patch.gatewayName !== undefined ? patch.gatewayName : previous.gatewayName,
          path: patch.path !== undefined ? patch.path : previous.path,
        }));
      }}
      onInsert={insertSpy}
      {...rest}
    />
  );
}

function renderApp(overrides: HarnessProps = {}) {
  const onInsert = vi.fn();
  const onUpdateTabSpy = vi.fn();
  const result = render(
    <Harness onInsert={onInsert} onUpdateTabSpy={onUpdateTabSpy} {...overrides} />,
  );
  return { ...result, onInsert, onUpdateTabSpy };
}

async function waitForIframe(): Promise<HTMLIFrameElement> {
  return waitFor(() => {
    const iframe = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    return iframe;
  });
}

function dispatchBridge(
  data: unknown,
  options: { origin?: string; source?: Window | null } = {},
): void {
  const iframe = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
  const event = new MessageEvent('message', {
    data,
    origin: options.origin ?? window.location.origin,
    source: options.source === undefined ? iframe.contentWindow : options.source,
  });
  act(() => {
    window.dispatchEvent(event);
  });
}

function dispatchReady(nonce = 'nonce-1', routeUrl = '/'): void {
  dispatchBridge(buildEnvelope(nonce, 'zag:ready', {
    capabilities: { annotate: true, locate: true, highlight: true, inspect: true },
    routeUrl,
  }));
}

function dispatchPicked(payload: Partial<ZagElementPickedPayload>, nonce = 'nonce-1'): void {
  dispatchBridge(buildEnvelope(nonce, 'zag:element-picked', pickedPayload(payload)));
}

function dispatchRoute(routeUrl: string, nonce = 'nonce-1'): void {
  dispatchBridge(buildEnvelope(nonce, 'zag:route-change', { routeUrl }));
}

function loadIframe(options: { body?: string; contentType?: string; url?: string } = {}): HTMLIFrameElement {
  const iframe = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
  if (options.url) iframe.contentWindow?.history.replaceState({}, '', options.url);
  const doc = iframe.contentDocument!;
  if (options.body !== undefined) {
    if (!doc.body) {
      doc.open();
      doc.write('<!doctype html><html><head></head><body></body></html>');
      doc.close();
    }
    doc.body.textContent = options.body;
  }
  if (options.contentType) {
    Object.defineProperty(doc, 'contentType', {
      configurable: true,
      get: () => options.contentType!,
    });
  }
  act(() => {
    fireEvent.load(iframe);
  });
  return iframe;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  });
}

async function addAnnotationFlow(body: string): Promise<void> {
  fireEvent.click(screen.getByTestId('app-add-annotation'));
  const popup = await screen.findByTestId('annotation-popup');
  const input = within(popup).getByTestId('annotation-input');
  fireEvent.change(input, { target: { value: body } });
  fireEvent.click(within(popup).getByTestId('annotation-confirm'));
  await waitFor(() => expect(screen.getAllByTestId('annotation-item').length).toBeGreaterThan(0));
}

beforeEach(() => {
  vi.useRealTimers();
  mocks.useMutation.mockReset();
  mocks.capture.mockReset();
  const issueToken = vi.fn().mockImplementation((options: { variables: { gatewayName: string } }) =>
    Promise.resolve({
      data: { createGatewayPreviewToken: tokenPayload(options.variables.gatewayName) },
    }),
  );
  mocks.useMutation.mockReturnValue([issueToken, { loading: false }]);
  mocks.capture.mockResolvedValue({
    screenshot: { data: 'QUJD', mimeType: 'image/png', byteLength: 1024 },
    status: 'attached',
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AppPreview · URL 构造（T-APV-URL）', () => {
  it('同源预览 URL 保留业务 query/hash 并拼接内部参数；新窗口 URL 不含 __zag_*', () => {
    expect(buildGatewayPreviewUrl('/api/gateway/c/g/', '/', 'tok')).toBe(
      '/api/gateway/c/g/?__zag_preview=1&__zag_pt=tok',
    );
    expect(buildGatewayPreviewUrl('/api/gateway/c/g', 'orders?status=open#top', 't&k')).toBe(
      '/api/gateway/c/g/orders?status=open&__zag_preview=1&__zag_pt=t%26k#top',
    );
    expect(buildGatewayExternalUrl('https://host/api/gateway/c/g/', '/orders?status=open#top')).toBe(
      'https://host/api/gateway/c/g/orders?status=open#top',
    );
    expect(buildGatewayExternalUrl('https://host/api/gateway/c/g', '/')).toBe(
      'https://host/api/gateway/c/g/',
    );
    expect(
      extractAppRouteFromIframeLocation(
        { pathname: '/api/gateway/c/g/orders', search: '?status=open&__zag_preview=1&__zag_pt=tok', hash: '#top' },
        '/api/gateway/c/g/',
      ),
    ).toBe('/orders?status=open#top');
    expect(
      extractAppRouteFromIframeLocation(
        { pathname: '/api/gateway/c/g', search: '', hash: '' },
        '/api/gateway/c/g/',
      ),
    ).toBe('/');
    expect(
      extractAppRouteFromIframeLocation({ pathname: '/login', search: '?next=%2F', hash: '' }, '/api/gateway/c/g/'),
    ).toBe('/login?next=%2F');
  });
});

describe('AppPreview · 网关选择、令牌签发与空态/错误态（T-APV1~3）', () => {
  it('选中网关签发令牌并加载同源代理 URL；工具栏展示名称与端口', async () => {
    renderApp();
    const iframe = await waitForIframe();
    expect(mocks.useMutation).toHaveBeenCalled();
    const issueToken = mocks.useMutation.mock.results[0].value[0] as ReturnType<typeof vi.fn>;
    expect(issueToken).toHaveBeenCalledWith({
      variables: { sessionId: 'sess-1', controllerId: 'ctrl-1', gatewayName: 'app-main' },
    });
    expect(iframe.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/?__zag_preview=1&__zag_pt=pt-token-1',
    );
    expect(screen.getByTestId('app-gateway-trigger').textContent).toContain('app-main');
    expect(screen.getByTestId('app-gateway-trigger').textContent).toContain(':3000');
    expect(screen.getByTestId('app-route-input')).toHaveValue('/');
  });

  it('未选择网关时默认选中第一个活跃网关并加载根路径', async () => {
    const { onUpdateTabSpy } = renderApp({ initialTab: { gatewayName: null } });
    await waitFor(() =>
      expect(onUpdateTabSpy).toHaveBeenCalledWith({ gatewayName: 'app-main', path: '/' }),
    );
    await waitForIframe();
  });

  it('无活跃端口映射展示空态；只读会话禁用新建并说明原因；前往网关设置可点击', () => {
    const onManageGateways = vi.fn();
    renderApp({
      initialTab: { gatewayName: null },
      activeGateways: [],
      readOnly: true,
      onManageGateways,
    });
    expect(screen.getByTestId('app-preview-empty')).toBeTruthy();
    expect(screen.getByText('暂无可预览的端口映射')).toBeTruthy();
    const newButton = screen.getByTestId('app-preview-empty-new');
    expect(newButton).toBeDisabled();
    expect(newButton).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('app-preview-empty-new-reason').textContent).toBe('会话只读，无法新建端口映射');
    fireEvent.click(screen.getByTestId('app-preview-empty-manage'));
    expect(onManageGateways).toHaveBeenCalledTimes(1);
  });

  it('控制器离线展示错误态卡片并禁用新建端口映射，可页面内重试', async () => {
    renderApp({ controllerOnline: false });
    expect(screen.getByTestId('app-preview-offline').textContent).toContain('控制器已离线');
    expect(screen.queryByTestId('app-preview-iframe')).toBeNull();
    expect(screen.getByTestId('app-preview-retry')).toBeTruthy();
    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    const menu = await screen.findByTestId('app-gateway-menu');
    expect(screen.getByTestId('app-gateway-new')).toHaveAttribute('title', '控制器已离线，无法新建端口映射');
    expect(within(menu).getByText('新建端口映射')).toBeTruthy();
  });

  it('令牌签发失败展示代理不可达错误态（区分离线），重试重新签发', async () => {
    const failOnce = vi.fn()
      .mockRejectedValueOnce(new Error('Proxy timeout'))
      .mockResolvedValue({ data: { createGatewayPreviewToken: tokenPayload('app-main') } });
    mocks.useMutation.mockReturnValue([failOnce, { loading: false }]);
    renderApp();
    await waitFor(() => expect(screen.getByTestId('app-preview-error')).toBeTruthy());
    expect(screen.getByTestId('app-preview-error').textContent).toContain('本地服务未启动或代理请求超时');
    fireEvent.click(screen.getByTestId('app-preview-retry'));
    await waitForIframe();
    expect(failOnce.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('菜单内「新建端口映射」打开 GatewayDialog，创建成功自动切换并刷新列表', async () => {
    const onGatewaysChanged = vi.fn();
    const { onUpdateTabSpy } = renderApp({ onGatewaysChanged });
    await waitForIframe();
    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    await screen.findByTestId('app-gateway-menu');
    fireEvent.click(screen.getByTestId('app-gateway-new'));
    const dialog = await screen.findByTestId('mock-gateway-dialog');
    expect(dialog.getAttribute('data-refetch')).toBe('ctrl-1');
    fireEvent.click(screen.getByTestId('mock-gateway-create'));
    await waitFor(() =>
      expect(onUpdateTabSpy).toHaveBeenCalledWith({ gatewayName: 'brand-new', path: '/' }),
    );
    expect(onGatewaysChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('mock-gateway-dialog')).toBeNull());
  });
});

describe('AppPreview · 路由栏/刷新/多视口/新窗口（T-APV4~6）', () => {
  it('路由输入补充前导 / 并回车导航；SPA 路由同步不重载；刷新重拼当前路由 URL', async () => {
    const { onUpdateTabSpy } = renderApp();
    const firstIframe = await waitForIframe();
    dispatchReady('nonce-1', '/');
    const input = screen.getByTestId('app-route-input');
    fireEvent.change(input, { target: { value: 'orders?status=open' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(onUpdateTabSpy).toHaveBeenCalledWith({ path: '/orders?status=open' }),
    );
    const secondIframe = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(firstIframe);
      return current;
    });
    expect(secondIframe.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/orders?status=open&__zag_preview=1&__zag_pt=pt-token-1',
    );

    // SPA 内部路由变化：输入框与 store 同步但不重载 iframe
    dispatchReady('nonce-1', '/');
    dispatchRoute('/detail/42?tab=a#top');
    await waitFor(() => expect(input).toHaveValue('/detail/42?tab=a#top'));
    expect(onUpdateTabSpy).toHaveBeenLastCalledWith({ path: '/detail/42?tab=a#top' });
    expect((screen.getByTestId('app-preview-iframe') as HTMLIFrameElement)).toBe(secondIframe);

    // 刷新：基于 basePath + currentRoute 重拼有效预览 URL（不调用裸 reload）
    fireEvent.click(screen.getByTestId('app-refresh'));
    const thirdIframe = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(secondIframe);
      return current;
    });
    expect(thirdIframe.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/detail/42?tab=a&__zag_preview=1&__zag_pt=pt-token-1#top',
    );
  });

  it('桌面/平板 768px/手机 390px 三档视口切换', async () => {
    renderApp();
    await waitForIframe();
    const canvas = () => screen.getByTestId('app-preview-canvas') as HTMLElement;
    expect(canvas().getAttribute('data-viewport')).toBe('desktop');

    fireEvent.click(screen.getByTestId('app-viewport-tablet'));
    expect(canvas().getAttribute('data-viewport')).toBe('tablet');
    expect(screen.getByTestId('app-preview-viewport-ruler').textContent).toContain('768');
    expect((screen.getByTestId('app-preview-viewport-frame') as HTMLElement).style.width).toBe('768px');

    fireEvent.click(screen.getByTestId('app-viewport-mobile'));
    expect(canvas().getAttribute('data-viewport')).toBe('mobile');
    expect(screen.getByTestId('app-preview-viewport-ruler').textContent).toContain('390');
    expect((screen.getByTestId('app-preview-viewport-frame') as HTMLElement).style.width).toBe('390px');

    fireEvent.click(screen.getByTestId('app-viewport-desktop'));
    expect(canvas().getAttribute('data-viewport')).toBe('desktop');
  });

  it('新窗口打开消费服务端 endpoint + 当前路由，不带 __zag_* 内部参数', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderApp();
    await waitForIframe();
    dispatchReady('nonce-1', '/orders?status=open');
    await waitFor(() => expect(screen.getByTestId('app-route-input')).toHaveValue('/orders?status=open'));
    fireEvent.click(screen.getByTestId('app-open-new-window'));
    expect(openSpy).toHaveBeenCalledWith(
      'https://example.test/api/gateway/ctrl-1/app-main/orders?status=open',
      '_blank',
      'noopener,noreferrer',
    );
  });
});

describe('AppPreview · 桥接消息 strict 校验与零重载拾取（T-APV7~9）', () => {
  it('非严格同源 origin / source / previewNonce 的消息一律丢弃', async () => {
    renderApp();
    await waitForIframe();
    const input = screen.getByTestId('app-route-input');
    dispatchReady('nonce-1', '/');
    // 错误 origin
    dispatchBridge(
      buildEnvelope('nonce-1', 'zag:route-change', { routeUrl: '/evil-origin' }),
      { origin: 'https://evil.example' },
    );
    expect(input).toHaveValue('/');
    // 错误 source
    dispatchBridge(
      buildEnvelope('nonce-1', 'zag:route-change', { routeUrl: '/evil-source' }),
      { source: window },
    );
    expect(input).toHaveValue('/');
    // 错误 token
    dispatchRoute('/evil-token', 'wrong-nonce');
    expect(input).toHaveValue('/');
    // 版本不匹配
    dispatchBridge({ ...buildEnvelope('nonce-1', 'zag:route-change', { routeUrl: '/evil-v' }), v: 2 });
    expect(input).toHaveValue('/');
    // 非法 shape 丢弃
    dispatchBridge(buildEnvelope('nonce-1', 'zag:route-change', { routeUrl: 123 }));
    expect(input).toHaveValue('/');
    // 合法消息生效
    dispatchRoute('/trusted');
    await waitFor(() => expect(input).toHaveValue('/trusted'));
  });

  it('开启/关闭「拾取元素」零重载发 zag:setInspectMode；关闭清理临时选区、保留已加入批注', async () => {
    renderApp();
    const iframe = await waitForIframe();
    dispatchReady('nonce-1', '/');
    const postSpy = vi.spyOn(iframe.contentWindow as Window, 'postMessage');
    const beforeToggle = screen.getByTestId('app-preview-iframe');

    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    await waitFor(() =>
      expect(postSpy.mock.calls.some(([message]) => (message as { type?: string }).type === 'zag:setInspectMode')).toBe(true),
    );
    const inspectCall = postSpy.mock.calls.find(
      ([message]) => (message as { type?: string }).type === 'zag:setInspectMode',
    );
    expect(inspectCall?.[0]).toMatchObject({
      zagPreview: true,
      v: 1,
      token: 'nonce-1',
      type: 'zag:setInspectMode',
      payload: { enabled: true },
    });
    expect(inspectCall?.[1]).toBe(window.location.origin);
    expect(screen.getByTestId('app-preview-iframe')).toBe(beforeToggle);

    // 选中一个元素并加入批注
    dispatchPicked({ selector: '#save.btn-primary' });
    await waitFor(() =>
      expect(screen.getByTestId('app-add-annotation').textContent).toContain('已选 1'),
    );
    await addAnnotationFlow('调整按钮圆角');
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(1);

    // 再选中一个元素，关闭拾取模式应清空临时选区但保留已加入批注
    dispatchPicked({ selector: '#cancel.btn', tagName: 'button', id: 'cancel', selected: true });
    await waitFor(() =>
      expect(screen.getByTestId('app-add-annotation').textContent).toContain('已选 1'),
    );
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    await waitFor(() =>
      expect(postSpy.mock.calls.some(
        ([message]) => (message as { type?: string }).type === 'zag:setInspectMode'
          && (message as { payload?: { enabled?: boolean } }).payload?.enabled === false,
      )).toBe(true),
    );
    expect(postSpy.mock.calls.some(
      ([message]) => (message as { type?: string }).type === 'zag:clearSelection',
    )).toBe(true);
    await waitFor(() =>
      expect(screen.getByTestId('app-add-annotation').textContent).toContain('已选 0'),
    );
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(1);
    // 关闭拾取后底部仍保留已批注列表
    expect(screen.getByTestId('app-preview-dock')).toBeTruthy();
    expect(screen.getByTestId('app-preview-iframe')).toBe(beforeToggle);
  });

  it('桥接未就绪时展示温和警告与重新连接/新窗口入口；ready 后消失', async () => {
    renderApp();
    await waitForIframe();
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    expect(screen.getByTestId('app-preview-bridge-warning').textContent).toContain(
      '当前页面暂不支持元素拾取',
    );
    expect(screen.getByTestId('app-preview-reconnect')).toBeTruthy();
    expect(screen.getByTestId('app-preview-warning-new-window')).toBeTruthy();

    // ready 后警告消失
    dispatchReady('nonce-1', '/');
    await waitFor(() => expect(screen.queryByTestId('app-preview-bridge-warning')).toBeNull());
  });

  it('未加载 ready 且未开拾取时，超时后同样给出桥接未就绪提示', async () => {
    vi.useFakeTimers();
    renderApp();
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(screen.getByTestId('app-preview-iframe')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(APP_READY_TIMEOUT_MS + 10);
    });
    expect(screen.getByTestId('app-preview-bridge-warning')).toBeTruthy();
  });

  it('zag:selector-invalid 给出「元素暂不支持拾取」温和提示', async () => {
    renderApp();
    await waitForIframe();
    dispatchReady('nonce-1', '/');
    dispatchBridge(buildEnvelope('nonce-1', 'zag:selector-invalid', { reason: 'too-long' }));
    await waitFor(() => expect(screen.getByTestId('app-preview-notice')).toBeTruthy());
    expect(screen.getByTestId('app-preview-notice').textContent).toContain('该元素暂不支持拾取');
  });
});

describe('AppPreview · 元素批注、截图取证与优雅降级（T-APV10~14）', () => {
  async function setupInspect(nonce = 'nonce-1'): Promise<void> {
    renderApp();
    await waitForIframe();
    dispatchReady(nonce, '/');
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    await waitFor(() => expect(screen.getByTestId('app-preview-dock')).toBeTruthy());
  }

  it('多选元素确认保存批注：逐项截图（≤1MB）、批注列表可编辑/删除/定位', async () => {
    await setupInspect();
    dispatchPicked({ selector: '#save.btn-primary' });
    dispatchPicked({
      selector: '#cancel.btn',
      tagName: 'button',
      id: 'cancel',
      classes: ['btn'],
      textSnippet: '取消',
      outerHtmlSnippet: '<button id="cancel">取消</button>',
      selected: true,
    });
    await waitFor(() =>
      expect(screen.getByTestId('app-add-annotation').textContent).toContain('已选 2'),
    );
    expect(screen.getByTestId('app-add-annotation').textContent).toContain('2');
    await addAnnotationFlow('两处按钮统一圆角');
    await waitFor(() => expect(mocks.capture).toHaveBeenCalledTimes(2));
    const items = screen.getAllByTestId('annotation-item');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('button#save');
    expect(items[0].textContent).toContain('两处按钮统一圆角');
    expect(screen.getAllByTestId('app-annotation-screenshot')).toHaveLength(2);

    // 单条编辑
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    fireEvent.change(screen.getByTestId('annotation-edit-input'), { target: { value: '仅第一个按钮圆角 8px' } });
    fireEvent.click(screen.getByTestId('annotation-save'));
    expect(screen.getAllByTestId('annotation-item')[0].textContent).toContain('仅第一个按钮圆角 8px');

    // 单条取消附图
    fireEvent.click(screen.getAllByTestId('app-annotation-remove-screenshot')[0]);
    expect(screen.getAllByTestId('app-annotation-screenshot')).toHaveLength(1);

    // 定位：发送 zag:locate 并按 locate-result 回执更新「位置已变化」
    const iframe = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
    const postSpy = vi.spyOn(iframe.contentWindow as Window, 'postMessage');
    fireEvent.click(screen.getAllByTestId('annotation-locate')[0]);
    await waitFor(() =>
      expect(postSpy.mock.calls.some(([message]) => (message as { type?: string }).type === 'zag:locate')).toBe(true),
    );
    const locateEnvelope = postSpy.mock.calls
      .map(([message]) => message as { type?: string; requestId?: string; payload?: { selector?: string } })
      .find((message) => message.type === 'zag:locate');
    expect(locateEnvelope?.payload?.selector).toBe('#save.btn-primary');
    dispatchBridge(
      buildEnvelope('nonce-1', 'zag:locate-result', { requestId: locateEnvelope?.requestId, status: 'not-found' }, locateEnvelope?.requestId),
    );
    await waitFor(() => expect(screen.getByTestId('annotation-locate-failed')).toBeTruthy());
    expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化');
    // 再次定位成功：清除失效提示
    fireEvent.click(screen.getAllByTestId('annotation-locate')[0]);
    await waitFor(() => {
      const envelopes = postSpy.mock.calls
        .map(([message]) => message as { type?: string; requestId?: string })
        .filter((message) => message.type === 'zag:locate');
      expect(envelopes.length).toBeGreaterThanOrEqual(2);
    });
    const locateEnvelopes = postSpy.mock.calls
      .map(([message]) => message as { type?: string; requestId?: string })
      .filter((message) => message.type === 'zag:locate');
    const latestLocate = locateEnvelopes[locateEnvelopes.length - 1];
    dispatchBridge(
      buildEnvelope('nonce-1', 'zag:locate-result', { requestId: latestLocate.requestId, status: 'located' }, latestLocate.requestId),
    );
    await waitFor(() => expect(screen.queryByTestId('annotation-locate-failed')).toBeNull());

    // 删除第二条
    fireEvent.click(screen.getAllByTestId('annotation-remove')[1]);
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(1);
  });

  it('跨域截图受限自动降级为纯文本并提示，不阻断保存与回传；单条取消/删除仍可用', async () => {
    mocks.capture
      .mockResolvedValueOnce({ screenshot: null, status: 'tainted' })
      .mockResolvedValueOnce({
        screenshot: { data: 'QUJD', mimeType: 'image/png', byteLength: 1024 },
        status: 'attached',
      });
    await setupInspect();
    dispatchPicked({ selector: '#cross' });
    dispatchPicked({ selector: '#same', tagName: 'div', id: 'same', classes: [], selected: true });
    await waitFor(() => expect(screen.getByTestId('app-add-annotation').textContent).toContain('已选 2'));
    await addAnnotationFlow('跨域元素也需修改');
    await waitFor(() => expect(screen.getAllByTestId('annotation-item')).toHaveLength(2));
    const degraded = screen.getByTestId('app-annotation-degraded');
    expect(degraded.getAttribute('data-degraded-status')).toBe('tainted');
    expect(degraded.textContent).toBe('含跨域资源，已降级为纯文本上下文');
    expect(screen.getByTestId('app-preview-degraded-notice').textContent).toContain('含跨域资源');
    // 同源元素仍保留截图
    expect(screen.getAllByTestId('app-annotation-screenshot')).toHaveLength(1);
    // 可继续编辑降级条目
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    expect(screen.getByTestId('annotation-edit-input')).toBeTruthy();
  });

  it('Agent 不支持图片输入时附带元素截图置灰并提示，确认保存直接跳过截图', async () => {
    mocks.useMutation.mockReturnValue([
      vi.fn().mockResolvedValue({ data: { createGatewayPreviewToken: tokenPayload('app-main') } }),
      { loading: false },
    ]);
    const { onInsert } = renderApp({ imageBlocked: true });
    await waitForIframe();
    dispatchReady('nonce-1', '/');
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    await waitFor(() => expect(screen.getByTestId('app-preview-dock')).toBeTruthy());
    const screenshotSwitch = screen.getByTestId('app-screenshot-switch');
    expect(screenshotSwitch).toHaveAttribute('aria-disabled', 'true');
    expect(screenshotSwitch).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('app-screenshot-blocked-reason').textContent).toContain(
      '当前 Agent 不支持图片输入，仅回传文本信息',
    );
    dispatchPicked({ selector: '#save.btn-primary' });
    await addAnnotationFlow('仅文本描述');
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(screen.queryByTestId('app-annotation-screenshot')).toBeNull();

    fireEvent.change(screen.getByTestId('app-summary-input'), { target: { value: '整体说明' } });
    fireEvent.click(screen.getByTestId('app-insert-annotation'));
    expect(onInsert).toHaveBeenCalledTimes(1);
    const batch = onInsert.mock.calls[0][0] as { target: { source: string; gatewayName?: string; routeUrl?: string }; comments: ReviewComment[]; summary?: string };
    expect(batch.target).toMatchObject({ source: 'app', gatewayName: 'app-main', routeUrl: '/' });
    expect(batch.comments).toHaveLength(1);
    expect(batch.comments[0].anchor.kind).toBe('app');
    if (batch.comments[0].anchor.kind === 'app') {
      expect(batch.comments[0].anchor.screenshotStatus).toBe('disabled');
      expect(batch.comments[0].anchor.screenshot).toBeNull();
    }
    expect(batch.summary).toBe('整体说明');
    // 插入后清空临时批注列表
    expect(screen.queryByTestId('annotation-item')).toBeNull();
    expect(screen.getByTestId('app-insert-annotation')).toBeDisabled();
  });

  it('未开启截图或用户关闭「附带元素截图」时不生成/不附带图片', async () => {
    await setupInspect();
    const screenshotSwitch = screen.getByTestId('app-screenshot-switch');
    fireEvent.click(screenshotSwitch);
    expect(screenshotSwitch).toHaveAttribute('aria-checked', 'false');
    dispatchPicked({ selector: '#save.btn-primary' });
    await addAnnotationFlow('不截图');
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(screen.queryByTestId('app-annotation-screenshot')).toBeNull();
  });
});

describe('AppPreview · 网关切换确认与只读限制（T-APV15~17）', () => {
  it('切换网关无未插入批注直接切换并加载新网关', async () => {
    const { onUpdateTabSpy } = renderApp();
    await waitForIframe();
    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    await screen.findByTestId('app-gateway-menu');
    fireEvent.click(screen.getByTestId('app-gateway-option-app-two'));
    await waitFor(() =>
      expect(onUpdateTabSpy).toHaveBeenCalledWith({ gatewayName: 'app-two', path: '/' }),
    );
    await waitFor(() => {
      const iframe = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(iframe.getAttribute('src')).toContain('/api/gateway/ctrl-1/app-two/');
    });
  });

  it('切换网关存在未插入批注时弹出确认，取消保留、确认清空原批注并加载新网关', async () => {
    const { onUpdateTabSpy } = renderApp();
    await waitForIframe();
    dispatchReady('nonce-1', '/');
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    await waitFor(() => expect(screen.getByTestId('app-preview-dock')).toBeTruthy());
    dispatchPicked({ selector: '#save.btn-primary' });
    await waitFor(() => expect(screen.getByTestId('app-add-annotation').textContent).toContain('已选 1'));
    await addAnnotationFlow('切换前批注');
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    await screen.findByTestId('app-gateway-menu');
    fireEvent.click(screen.getByTestId('app-gateway-option-app-two'));
    const confirmText = await screen.findByText(
      '切换网关将清空当前未插入的 1 条元素批注，确认切换？',
    );
    expect(confirmText).toBeTruthy();
    // 取消：不切换
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() =>
      expect(screen.queryByText('切换网关将清空当前未插入的 1 条元素批注，确认切换？')).toBeNull(),
    );
    expect(onUpdateTabSpy).not.toHaveBeenCalledWith({ gatewayName: 'app-two', path: '/' });
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(1);

    // 再次切换并确认
    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    await screen.findByTestId('app-gateway-menu');
    fireEvent.click(screen.getByTestId('app-gateway-option-app-two'));
    await screen.findByText('切换网关将清空当前未插入的 1 条元素批注，确认切换？');
    fireEvent.click(screen.getByRole('button', { name: '确认切换' }));
    await waitFor(() =>
      expect(onUpdateTabSpy).toHaveBeenCalledWith({ gatewayName: 'app-two', path: '/' }),
    );
    await waitFor(() => expect(screen.queryByTestId('annotation-item')).toBeNull());
  });

  it('只读/已结束会话禁用插入并给原因；仍可浏览、切视口与新窗口打开', async () => {
    const { onInsert } = renderApp({
      readOnly: true,
      insertDisabled: true,
      insertDisabledReason: '会话只读，无法插入对话框',
    });
    await waitForIframe();
    dispatchReady('nonce-1', '/');
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    await waitFor(() => expect(screen.getByTestId('app-preview-dock')).toBeTruthy());
    dispatchPicked({ selector: '#save.btn-primary' });
    await addAnnotationFlow('只读会话批注');
    const insertButton = screen.getByTestId('app-insert-annotation');
    expect(insertButton).toBeDisabled();
    expect(insertButton).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('app-preview-insert-disabled-reason').textContent).toBe(
      '会话只读，无法插入对话框',
    );
    fireEvent.click(insertButton);
    expect(onInsert).not.toHaveBeenCalled();
    // 视口切换仍可用
    fireEvent.click(screen.getByTestId('app-viewport-mobile'));
    expect(screen.getByTestId('app-preview-canvas').getAttribute('data-viewport')).toBe('mobile');
    // 新建端口映射禁用并说明原因
    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    await screen.findByTestId('app-gateway-menu');
    expect(screen.getByTestId('app-gateway-new')).toHaveAttribute('title', '会话只读，无法新建端口映射');
    expect(screen.getByTestId('app-gateway-new')).toHaveAttribute('aria-disabled', 'true');
  });

  it('已结束会话与只读工作区透传准确的新建禁用原因，同时保留浏览能力', async () => {
    renderApp({
      readOnly: true,
      newGatewayDisabledReason: '会话已结束，无法新建端口映射',
    });
    await waitForIframe();
    expect(screen.getByTestId('app-preview-iframe')).toBeTruthy();
    fireEvent.click(screen.getByTestId('app-gateway-trigger'));
    await screen.findByTestId('app-gateway-menu');
    expect(screen.getByTestId('app-gateway-new')).toHaveAttribute('title', '会话已结束，无法新建端口映射');
    expect(screen.getByTestId('app-gateway-new')).toHaveAttribute('aria-disabled', 'true');
  });

  it('只读工作区空态：禁用新建并展示工作区只读原因', () => {
    renderApp({
      initialTab: { gatewayName: null },
      activeGateways: [],
      readOnly: true,
      newGatewayDisabledReason: '当前工作区只读，无法新建端口映射',
    });
    const newButton = screen.getByTestId('app-preview-empty-new');
    expect(newButton).toBeDisabled();
    expect(newButton).toHaveAttribute('title', '当前工作区只读，无法新建端口映射');
    expect(screen.getByTestId('app-preview-empty-new-reason').textContent).toBe(
      '当前工作区只读，无法新建端口映射',
    );
  });
});

describe('AppPreview · 代理错误响应与非 HTML 响应（T-APV-ERR）', () => {
  it('403 Invalid preview token 自动重签并重载当前路由；再次 403 进入错误态且不暴露原始 JSON', async () => {
    let calls = 0;
    const issueToken = vi.fn().mockImplementation((options: { variables: { gatewayName: string } }) => {
      calls += 1;
      return Promise.resolve({
        data: {
          createGatewayPreviewToken: tokenPayload(options.variables.gatewayName, {
            token: `pt-${calls}`,
            previewNonce: `nonce-${calls}`,
          }),
        },
      });
    });
    mocks.useMutation.mockReturnValue([issueToken, { loading: false }]);
    renderApp();
    const iframe1 = await waitForIframe();
    expect(issueToken).toHaveBeenCalledTimes(1);

    loadIframe({ body: '{"error":"Invalid preview token"}' });
    await waitFor(() => expect(issueToken).toHaveBeenCalledTimes(2));
    const iframe2 = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(iframe1);
      return current;
    });
    expect(iframe2.getAttribute('src')).toContain('__zag_pt=pt-2');
    expect(screen.queryByTestId('app-preview-error')).toBeNull();

    // 重签后仍返回 403：进入内联错误态，iframe 卸载不暴露 {"error":...}
    loadIframe({ body: '{"error":"Invalid preview token"}' });
    await waitFor(() => expect(screen.getByTestId('app-preview-error')).toBeTruthy());
    expect(screen.getByTestId('app-preview-error').getAttribute('data-error-kind')).toBe('invalid-token');
    expect(screen.getByTestId('app-preview-error').textContent).toContain('预览凭证无效或已过期');
    expect(issueToken).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('app-preview-iframe')).toBeNull();
  });

  it('iframe 加载 502 Bad gateway 展示内联错误态卡片与重试（即使令牌未过期）且不暴露原始 JSON', async () => {
    renderApp();
    const iframe1 = await waitForIframe();
    const issueToken = mocks.useMutation.mock.results[0].value[0] as ReturnType<typeof vi.fn>;
    loadIframe({ body: '{"error":"Bad gateway"}' });
    await waitFor(() => expect(screen.getByTestId('app-preview-error')).toBeTruthy());
    const card = screen.getByTestId('app-preview-error');
    expect(card.getAttribute('data-error-kind')).toBe('proxy');
    expect(card.textContent).toContain('无法连接到目标端口');
    expect(card.textContent).toContain('本地服务未启动或代理请求超时');
    expect(card.textContent).not.toContain('Bad gateway');
    expect(screen.queryByTestId('app-preview-iframe')).toBeNull();
    expect(screen.getByTestId('app-preview-error-switch-gateway')).toBeTruthy();

    fireEvent.click(screen.getByTestId('app-preview-retry'));
    await waitFor(() => expect(issueToken).toHaveBeenCalledTimes(2));
    const iframe2 = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(iframe1);
      return current;
    });
    expect(iframe2.getAttribute('src')).toContain('/api/gateway/ctrl-1/app-main/');
  });

  it('403 Forbidden / Gateway not found 映射为对应错误态文案', async () => {
    renderApp();
    await waitForIframe();
    loadIframe({ body: '{"error":"Forbidden"}' });
    await waitFor(() => expect(screen.getByTestId('app-preview-error')).toBeTruthy());
    expect(screen.getByTestId('app-preview-error').getAttribute('data-error-kind')).toBe('forbidden');
    expect(screen.getByTestId('app-preview-error').textContent).toContain('当前账号无权访问该端口映射');
  });

  it('非 HTML 响应自动关闭并禁用「拾取元素」，提示当前地址返回的不是网页', async () => {
    renderApp();
    const iframe = await waitForIframe();
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    expect(screen.getByTestId('app-inspect-switch')).toHaveAttribute('aria-checked', 'true');

    loadIframe({ contentType: 'application/json', body: '{"ok":true}' });
    await waitFor(() => expect(screen.getByTestId('app-preview-non-html')).toBeTruthy());
    expect(screen.getByTestId('app-preview-non-html').textContent).toContain(
      '当前地址返回的不是网页，无法拾取元素',
    );
    const inspectSwitch = screen.getByTestId('app-inspect-switch');
    expect(inspectSwitch).toHaveAttribute('aria-disabled', 'true');
    expect(inspectSwitch).toHaveAttribute('aria-checked', 'false');
    expect(inspectSwitch).toHaveAttribute('title', '当前地址返回的不是网页，无法拾取元素');
    expect(screen.queryByTestId('app-preview-bridge-warning')).toBeNull();
    // 非错误响应保持正常展示（不卸载 iframe）
    expect(screen.getByTestId('app-preview-iframe')).toBe(iframe);
  });
});

describe('AppPreview · 整页导航路由同步与重连、令牌续签（T-APV-NAV/TOKEN）', () => {
  it('整页跳转/重定向后同步路由栏与 store；重连/再次开启拾取按当前路由重载并忽略过期旧页面 load', async () => {
    const { onUpdateTabSpy } = renderApp();
    const iframe1 = await waitForIframe();
    dispatchReady('nonce-1', '/');

    iframe1.contentWindow?.history.replaceState(
      {},
      '',
      '/api/gateway/ctrl-1/app-main/orders/42?tab=open&__zag_preview=1&__zag_pt=old#details',
    );
    act(() => {
      fireEvent.load(iframe1);
    });
    await waitFor(() =>
      expect(screen.getByTestId('app-route-input')).toHaveValue('/orders/42?tab=open#details'),
    );
    expect(onUpdateTabSpy).toHaveBeenCalledWith({ path: '/orders/42?tab=open#details' });

    // 重连/刷新按最新同步路由重拼有效预览 URL
    fireEvent.click(screen.getByTestId('app-refresh'));
    const iframe2 = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(iframe1);
      return current;
    });
    expect(iframe2.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/orders/42?tab=open&__zag_preview=1&__zag_pt=pt-token-1#details',
    );

    // 新页面加载后尚未建立桥接（模拟整页跳转脱连）
    loadIframe({});
    // 过期旧 iframe 的 load 事件被忽略，不回写旧路由
    act(() => {
      fireEvent.load(iframe1);
    });
    expect(screen.getByTestId('app-route-input')).toHaveValue('/orders/42?tab=open#details');

    // 再次开启「拾取元素」：按当前实际路由自动无缝重连（复用有效令牌）
    fireEvent.click(screen.getByTestId('app-inspect-switch'));
    const iframe3 = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(iframe2);
      return current;
    });
    expect(iframe3.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/orders/42?tab=open&__zag_preview=1&__zag_pt=pt-token-1#details',
    );
  });

  it('静默续签不重载当前 iframe；后续导航使用续签后的新令牌', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const issueToken = vi.fn().mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          data: {
            createGatewayPreviewToken: tokenPayload('app-main', {
              token: 'pt-1',
              previewNonce: 'nonce-1',
              expiresAt: new Date(Date.now() + 61_000).toISOString(),
            }),
          },
        });
      }
      return Promise.resolve({
        data: {
          createGatewayPreviewToken: tokenPayload('app-main', {
            token: 'pt-2',
            previewNonce: 'nonce-2',
            expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
          }),
        },
      });
    });
    mocks.useMutation.mockReturnValue([issueToken, { loading: false }]);
    renderApp();
    await flushMicrotasks();
    const iframe = screen.getByTestId('app-preview-iframe');
    expect(issueToken).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await flushMicrotasks();
    expect(issueToken).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('app-preview-iframe')).toBe(iframe);

    // 导航使用新令牌与新 nonce 加载
    const input = screen.getByTestId('app-route-input');
    fireEvent.change(input, { target: { value: '/orders' } });
    fireEvent.submit(input.closest('form')!);
    await flushMicrotasks();
    const nextIframe = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
    expect(nextIframe).not.toBe(iframe);
    expect(nextIframe.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/orders?__zag_preview=1&__zag_pt=pt-2',
    );
  });

  it('静默续签失败按间隔自动重试，期间不重载 iframe', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const issueToken = vi.fn().mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          data: {
            createGatewayPreviewToken: tokenPayload('app-main', {
              token: 'pt-1',
              previewNonce: 'nonce-1',
              expiresAt: new Date(Date.now() + 61_000).toISOString(),
            }),
          },
        });
      }
      if (calls === 2) return Promise.reject(new Error('network down'));
      return Promise.resolve({
        data: {
          createGatewayPreviewToken: tokenPayload('app-main', {
            token: 'pt-3',
            previewNonce: 'nonce-3',
            expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
          }),
        },
      });
    });
    mocks.useMutation.mockReturnValue([issueToken, { loading: false }]);
    renderApp();
    await flushMicrotasks();
    const iframe = screen.getByTestId('app-preview-iframe');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await flushMicrotasks();
    expect(issueToken).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('app-preview-iframe')).toBe(iframe);

    act(() => {
      vi.advanceTimersByTime(PREVIEW_TOKEN_RETRY_DELAY_MS);
    });
    await flushMicrotasks();
    expect(issueToken).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('app-preview-iframe')).toBe(iframe);
  });

  it('导航前令牌已过期自动重新签发，不带过期令牌触发 403', async () => {
    let calls = 0;
    const issueToken = vi.fn().mockImplementation((options: { variables: { gatewayName: string } }) => {
      calls += 1;
      return Promise.resolve({
        data: {
          createGatewayPreviewToken: tokenPayload(options.variables.gatewayName, {
            token: `pt-${calls}`,
            previewNonce: `nonce-${calls}`,
            expiresAt:
              calls === 1
                ? new Date(Date.now() + 5_000).toISOString()
                : new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
          }),
        },
      });
    });
    mocks.useMutation.mockReturnValue([issueToken, { loading: false }]);
    renderApp();
    const iframe1 = await waitForIframe();
    expect(issueToken).toHaveBeenCalledTimes(1);

    const input = screen.getByTestId('app-route-input');
    fireEvent.change(input, { target: { value: '/orders?status=open' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(issueToken).toHaveBeenCalledTimes(2));
    const iframe2 = await waitFor(() => {
      const current = screen.getByTestId('app-preview-iframe') as HTMLIFrameElement;
      expect(current).not.toBe(iframe1);
      return current;
    });
    expect(iframe2.getAttribute('src')).toBe(
      '/api/gateway/ctrl-1/app-main/orders?status=open&__zag_preview=1&__zag_pt=pt-2',
    );
  });
});
