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
import { ZAG_INSPECTOR_SCRIPT } from '../../../../../../../servers/agent-api/src/assets/zag-inspector';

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
    <div className="flex h-app-viewport w-full min-w-0">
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
    </div>
  );
}

function makeInspectorBlobUrl(options: { bodyHtml?: string; nonce?: string } = {}): string {
  const nonce = options.nonce ?? 'nonce-browser';
  const bodyHtml =
    options.bodyHtml ??
    '<button id="save" class="btn-primary" style="width:120px;height:40px;background:#3366cc;color:#fff;border:0;border-radius:4px;">保存</button>';
  const script = ZAG_INSPECTOR_SCRIPT.replace(/<\/script>/gi, '<\\/script>');
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px;font-family:sans-serif}</style></head>`
    + `<body>${bodyHtml}`
    + `<script data-zag-token="${nonce}" data-zag-base-path="/api/gateway/ctrl-1/app-main/">${script}</script>`
    + '</body></html>';
  return URL.createObjectURL(new Blob([html], { type: 'text/html' }));
}

function makeJsonBlobUrl(body: string, mimeType = 'application/json'): string {
  return URL.createObjectURL(new Blob([body], { type: mimeType }));
}

beforeEach(async () => {
  await setViewport('DESKTOP');
  destroyPreviewStore('sess-browser');
});

describe('AppPreview · 真实浏览器视口仿真与溢出守卫（T-APV-B1~3）', () => {
  it('T-APV-B1 桌面 / 平板 768px / 手机 390px 视口切换宽度实时生效、单行工具栏且无横向溢出', async () => {
    const screen = await renderWithProviders(<Harness />, {
      mocks: [tokenMock()],
      withToaster: false,
    });
    await expect.element(screen.getByTestId('app-preview-iframe')).toBeVisible();

    const toolbar = screen.getByTestId('app-preview-toolbar').element();
    const toolbarChildCenters = Array.from(toolbar.children).map((child) => {
      const rect = child.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    expect(Math.max(...toolbarChildCenters) - Math.min(...toolbarChildCenters)).toBeLessThanOrEqual(1);
    expect(toolbar.clientHeight).toBeLessThanOrEqual(44);

    const desktopWidth = screen.getByTestId('app-preview-canvas').element().clientWidth;
    const desktopHeight = screen.getByTestId('app-preview-canvas').element().clientHeight;
    expect(desktopWidth).toBeGreaterThan(600);
    expect(desktopHeight).toBeGreaterThan(600);
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('app-viewport-tablet').click();
    await expect.element(screen.getByTestId('app-preview-viewport-ruler')).toBeVisible();
    expect(screen.getByTestId('app-preview-viewport-ruler').element().textContent).toContain('768');
    const tabletFrame = screen.getByTestId('app-preview-viewport-frame').element();
    const tabletCanvas = screen.getByTestId('app-preview-canvas').element();
    expect(tabletFrame.clientWidth).toBe(768);
    // 固定视口容器占满预览可用高度（非仅 min-h 220px），画布随剩余高度拉伸
    expect(tabletFrame.clientHeight).toBeGreaterThan(600);
    expect(tabletCanvas.clientHeight).toBeGreaterThan(tabletFrame.clientHeight - 40);
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('app-viewport-mobile').click();
    expect(screen.getByTestId('app-preview-viewport-ruler').element().textContent).toContain('390');
    const mobileFrame = screen.getByTestId('app-preview-viewport-frame').element();
    expect(mobileFrame.clientWidth).toBe(390);
    expect(mobileFrame.clientHeight).toBeGreaterThan(600);
    expect(screen.getByTestId('app-preview-canvas').element().clientHeight).toBeGreaterThan(mobileFrame.clientHeight - 40);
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

    // 窄分屏下工具栏仍保持单行（内部横向滚动收敛，不撑破整页）
    const toolbar = screen.getByTestId('app-preview-toolbar').element();
    expect(toolbar.clientHeight).toBeLessThanOrEqual(44);
    const toolbarChildCenters = Array.from(toolbar.children).map((child) => {
      const rect = child.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    expect(Math.max(...toolbarChildCenters) - Math.min(...toolbarChildCenters)).toBeLessThanOrEqual(1);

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

describe('AppPreview · 真实同源 iframe 响应状态与 zag-inspector 链路（T-APV-B7~11）', () => {
  it('T-APV-B7 同源 iframe 真实加载 502 JSON 进入错误态卡片，不暴露原始 JSON，可重试', async () => {
    await setViewport('DESKTOP');
    const url = makeJsonBlobUrl('{"error":"Bad gateway"}');
    try {
      const screen = await renderWithProviders(
        <Harness previewUrlBuilder={() => url} />,
        { mocks: [{ ...tokenMock(), maxUsageCount: 3 }], withToaster: false },
      );
      await expect.element(screen.getByTestId('app-preview-error')).toBeVisible();
      const card = screen.getByTestId('app-preview-error').element();
      expect(card.getAttribute('data-error-kind')).toBe('proxy');
      expect(card.textContent).toContain('无法连接到目标端口');
      expect(card.textContent).not.toContain('Bad gateway');
      expect(document.querySelector('[data-testid="app-preview-iframe"]')).toBeNull();
      await expect.element(screen.getByTestId('app-preview-retry')).toBeVisible();
      expectNoHorizontalOverflow(document.documentElement);
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it('T-APV-B8 同源 iframe 真实加载非 HTML JSON 自动禁用拾取并提示', async () => {
    await setViewport('DESKTOP');
    const url = makeJsonBlobUrl('{"ok":true}');
    try {
      const screen = await renderWithProviders(
        <Harness previewUrlBuilder={() => url} />,
        { mocks: [tokenMock()], withToaster: false },
      );
      await expect.element(screen.getByTestId('app-preview-non-html')).toBeVisible();
      expect(screen.getByTestId('app-preview-non-html').element().textContent).toContain(
        '当前地址返回的不是网页，无法拾取元素',
      );
      const inspectSwitch = screen.getByTestId('app-inspect-switch');
      expect(inspectSwitch.element().getAttribute('aria-disabled')).toBe('true');
      expect(inspectSwitch.element().getAttribute('aria-checked')).toBe('false');
      expect(document.querySelector('[data-testid="app-preview-iframe"]')).not.toBeNull();
      expectNoHorizontalOverflow(document.documentElement);
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it('T-APV-B9 真实同源 iframe + zag-inspector：悬停高亮、Shadow DOM 隔离、点击拾取、真实截图、批注快捷提交/IME、定位与 DOM 净化', async () => {
    await setViewport('DESKTOP');
    const url = makeInspectorBlobUrl();
    const onInsert = vi.fn();
    try {
      const screen = await renderWithProviders(
        <Harness previewUrlBuilder={() => url} onInsert={onInsert} />,
        { mocks: [tokenMock()], withToaster: false },
      );
      await expect.element(screen.getByTestId('app-preview-iframe')).toBeVisible();
      await expect.poll(() => {
        const frame = screen.getByTestId('app-preview-iframe').element() as HTMLIFrameElement;
        return Boolean(frame.contentDocument?.querySelector('#save'));
      }).toBe(true);

      await screen.getByTestId('app-inspect-switch').click();
      let currentIframe = screen.getByTestId('app-preview-iframe').element() as HTMLIFrameElement;
      await expect.poll(() => {
        currentIframe = screen.getByTestId('app-preview-iframe').element() as HTMLIFrameElement;
        const doc = currentIframe.contentDocument;
        const button = doc?.querySelector('#save') as HTMLElement | null;
        if (!button) return false;
        button.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 24, clientY: 24 }));
        return Boolean(doc?.querySelector('[data-zag-inspector-overlay]'));
      }, { timeout: 5000 }).toBe(true);
      const doc = currentIframe.contentDocument!;
      const overlayHost = doc.querySelector('[data-zag-inspector-overlay]') as HTMLElement;
      // 悬停浮层使用 closed Shadow DOM：宿主存在但外部无法进入影子树，且不污染页面样式
      expect(overlayHost.shadowRoot).toBeNull();

      const button = doc.querySelector('#save') as HTMLElement;
      await expect.poll(() => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return button.getAttribute('data-zag-selected');
      }).toBe('1');
      await expect.poll(() =>
        screen.getByTestId('app-add-annotation').element().textContent ?? '',
      ).toContain('已选 1');

      await screen.getByTestId('app-add-annotation').click();
      await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
      await screen.getByTestId('annotation-input').fill('圆角改 8px');
      const inputEl = screen.getByTestId('annotation-input').element() as HTMLTextAreaElement;
      // IME 组合输入中的 Ctrl+Enter 不误触发提交
      inputEl.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
      }));
      expect(document.querySelector('[data-testid="annotation-item"]')).toBeNull();
      inputEl.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        ctrlKey: true,
        bubbles: true,
      }));
      await expect.element(screen.getByTestId('annotation-item')).toBeVisible();
      await expect.element(screen.getByTestId('annotation-item')).toBeVisible();
      expect(screen.getByTestId('annotation-item').element().textContent).toContain('圆角改 8px');

      // 真实同源 iframe DOM 上执行 html-to-image 截图：成功附带且不超过 1MB，不退化为降级
      await expect.element(screen.getByTestId('app-annotation-screenshot')).toBeVisible();
      expect(document.querySelector('[data-testid="app-annotation-degraded"]')).toBeNull();

      // 点击批注定位：真实脚本在目标元素上设置闪烁高亮，无「位置已变化」
      await screen.getByTestId('annotation-locate').click();
      await expect.poll(() => button.getAttribute('data-zag-highlight')).toBe('1');
      expect(document.querySelector('[data-testid="annotation-locate-failed"]')).toBeNull();

      // 插入回传：DOM 片段不含任何注入属性/浮层，截图状态 attached
      await screen.getByTestId('app-insert-annotation').click();
      expect(onInsert).toHaveBeenCalledTimes(1);
      const batch = onInsert.mock.calls[0][0] as {
        comments: Array<{
          anchor: {
            kind: string;
            outerHtmlSnippet: string;
            screenshotStatus: string;
            screenshot: { data: string; mimeType: string; byteLength: number } | null;
          };
        }>;
      };
      expect(batch.comments[0].anchor.kind).toBe('app');
      expect(batch.comments[0].anchor.outerHtmlSnippet).not.toContain('data-zag-');
      expect(batch.comments[0].anchor.outerHtmlSnippet).toContain('id="save"');
      expect(batch.comments[0].anchor.screenshotStatus).toBe('attached');
      expect(batch.comments[0].anchor.screenshot?.data.length).toBeGreaterThan(0);
      expect(batch.comments[0].anchor.screenshot?.byteLength).toBeGreaterThan(0);
      expect(batch.comments[0].anchor.screenshot?.byteLength).toBeLessThanOrEqual(1024 * 1024);
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it('T-APV-B10 真实 iframe 多次拾取批注后列表限高内部滚动', async () => {
    await setViewport('DESKTOP');
    const bodyHtml = Array.from(
      { length: 9 },
      (_, index) =>
        `<button id="btn-${index}" class="btn" style="display:block;margin:4px;width:120px;height:28px;">按钮 ${index}</button>`,
    ).join('');
    const url = makeInspectorBlobUrl({ bodyHtml });
    try {
      const screen = await renderWithProviders(
        <Harness previewUrlBuilder={() => url} />,
        { mocks: [tokenMock()], withToaster: false },
      );
      await expect.element(screen.getByTestId('app-preview-iframe')).toBeVisible();
      await expect.poll(() => {
        const frame = screen.getByTestId('app-preview-iframe').element() as HTMLIFrameElement;
        return Boolean(frame.contentDocument?.querySelector('#btn-0'));
      }).toBe(true);
      await screen.getByTestId('app-inspect-switch').click();
      let currentIframe = screen.getByTestId('app-preview-iframe').element() as HTMLIFrameElement;
      await expect.poll(() => {
        currentIframe = screen.getByTestId('app-preview-iframe').element() as HTMLIFrameElement;
        const first = currentIframe.contentDocument?.querySelector('#btn-0') as HTMLElement | null;
        if (!first) return false;
        first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return first.getAttribute('data-zag-selected');
      }).toBe('1');
      await expect.element(screen.getByTestId('app-screenshot-switch')).toBeVisible();
      // 关闭截图以聚焦列表滚动与批注交互
      await screen.getByTestId('app-screenshot-switch').click();
      expect(screen.getByTestId('app-screenshot-switch').element().getAttribute('aria-checked')).toBe('false');

      await screen.getByTestId('app-add-annotation').click();
      await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
      await screen.getByTestId('annotation-input').fill('批注 0');
      await screen.getByTestId('annotation-confirm').click();
      await expect.element(screen.getByTestId('annotation-item')).toBeVisible();

      for (let index = 1; index < 9; index += 1) {
        const doc = currentIframe.contentDocument!;
        const target = doc.querySelector(`#btn-${index}`) as HTMLElement;
        await expect.poll(() => {
          target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          return target.getAttribute('data-zag-selected');
        }).toBe('1');
        await screen.getByTestId('app-add-annotation').click();
        await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
        await screen.getByTestId('annotation-input').fill(`批注 ${index}`);
        await screen.getByTestId('annotation-confirm').click();
        await expect.poll(() => document.querySelectorAll('[data-testid="annotation-item"]').length).toBe(index + 1);
      }
      const scroll = screen.getByTestId('annotation-list-scroll').element() as HTMLElement;
      expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
      expectNoHorizontalOverflow(document.documentElement);
    } finally {
      URL.revokeObjectURL(url);
    }
  });
});
