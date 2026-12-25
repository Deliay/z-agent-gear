// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import { getPreviewStore, destroyPreviewStore } from '../../../stores/preview';
import { destroyPromptComposer, getPromptComposer } from '../../../stores/prompt-composer';

const appBatch = vi.hoisted(() => ({
  batch: {
    target: { source: 'app', gatewayName: 'app-main', routeUrl: '/orders' },
    comments: [
      {
        id: 'a1',
        anchor: {
          kind: 'app',
          selector: '#save',
          tagName: 'button',
          id: 'save',
          classes: ['btn'],
          textSnippet: '保存',
          outerHtmlSnippet: '<button id="save">保存</button>',
          computedStyles: { display: 'flex' },
          boundingRect: { x: 0, y: 0, width: 10, height: 10 },
          routeUrl: '/orders',
          screenshot: { data: 'SU1HMQ==', mimeType: 'image/png', byteLength: 4 },
          screenshotStatus: 'attached',
        },
        body: '圆角改 8px',
        createdAt: '2026-12-25T00:00:00Z',
      },
      {
        id: 'a2',
        anchor: {
          kind: 'app',
          selector: '#cancel',
          tagName: 'button',
          id: 'cancel',
          classes: [],
          textSnippet: '取消',
          outerHtmlSnippet: '<button id="cancel">取消</button>',
          computedStyles: {},
          boundingRect: null,
          routeUrl: '/orders',
          screenshot: { data: 'SU1HMg==', mimeType: 'image/jpeg', byteLength: 4 },
          screenshotStatus: 'attached',
        },
        body: '文案改关闭',
        createdAt: '2026-12-25T00:00:00Z',
      },
    ],
  },
}));

const mockUseQuery = vi.fn();
const homeState = vi.hoisted(() => ({
  data: null as unknown,
  refetch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../stores/homeOverview', () => ({
  useHomeOverview: () => ({
    data: homeState.data,
    loading: false,
    error: undefined,
    refetch: homeState.refetch,
  }),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} }), { loading: false }],
  useApolloClient: () => ({ query: vi.fn() }),
}));

vi.mock('../MessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('../InputBox', () => ({ default: () => <textarea data-testid="input-box" /> }));
vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));
vi.mock('../../MobileBackButton', () => ({ default: () => <div data-testid="mock-mobile-back" /> }));
vi.mock('../ReviewRecordsDialog', () => ({ default: () => null }));
vi.mock('../preview/AppPreview', () => ({
  AppPreview: (props: {
    controllerId: string;
    imageBlocked?: boolean;
    insertDisabled?: boolean;
    insertDisabledReason?: string;
    onInsert: (batch: unknown) => void;
  }) => (
    <div
      data-testid="mock-app-preview"
      data-controller={props.controllerId}
      data-image-blocked={String(Boolean(props.imageBlocked))}
      data-insert-disabled={String(Boolean(props.insertDisabled))}
      data-insert-reason={props.insertDisabledReason ?? ''}
    >
      <button
        type="button"
        data-testid="mock-app-insert"
        onClick={() => props.onInsert(appBatch.batch)}
      >
        插入对话框
      </button>
    </div>
  ),
}));

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
  }
}
vi.stubGlobal('EventSource', MockEventSource);

function sessionData(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    userId: 'u1',
    controllerId: 'c1',
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    status: 'idling',
    title: 's',
    externalSessionId: null,
    cwd: '/ws',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    promptCapabilities: null,
    ...overrides,
  };
}

let currentSession: Record<string, unknown>;

function installQueryMock(sessionId: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试 mock 复用任意 Apollo 选项
  mockUseQuery.mockImplementation((query: unknown, _options: Record<string, any> = {}) => {
    if (query === GET_SESSION) {
      return { data: { session: sessionData(sessionId, currentSession) }, loading: false, error: undefined, refetch: vi.fn() };
    }
    if (query === GET_CONTROLLERS) {
      return {
        data: { controllers: [{ id: 'c1', name: 'ctrl', status: 'online' }] },
        loading: false,
      };
    }
    if (query === GET_SESSION_REVIEWS) {
      return { data: { sessionReviews: [] }, loading: false, refetch: vi.fn() };
    }
    return { data: undefined, loading: false };
  });
}

function setWideViewport() {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => {
      const minWidth = /min-width:\s*(\d+)px/.exec(query);
      return {
        matches: minWidth ? 1280 >= Number(minWidth[1]) : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    },
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  currentSession = {};
  homeState.refetch.mockClear();
  homeState.data = {
    controllers: [
      {
        id: 'c1',
        gateways: {
          gateways: [
            {
              id: 'gw-1',
              controllerId: 'c1',
              name: 'app-main',
              port: 3000,
              status: 'active',
              createdAt: '2026-12-25T00:00:00Z',
              endpoint: 'https://host/api/gateway/c1/app-main/',
            },
            {
              id: 'gw-2',
              controllerId: 'c1',
              name: 'app-two',
              port: 4000,
              status: 'active',
              createdAt: '2026-12-25T00:00:00Z',
              endpoint: 'https://host/api/gateway/c1/app-two/',
            },
            {
              id: 'gw-3',
              controllerId: 'c1',
              name: 'stopped-app',
              port: 5000,
              status: 'deleted',
              createdAt: '2026-12-25T00:00:00Z',
              endpoint: 'https://host/api/gateway/c1/stopped-app/',
            },
          ],
          total: 3,
          limit: 5,
        },
      },
    ],
  };
  destroyPreviewStore('sess-app');
  destroyPromptComposer('sess-app');
  setWideViewport();
  installQueryMock('sess-app');
});

describe('SessionView · 应用预览集成（T-APV-SVIEW）', () => {
  it('会话顶栏入口展示活跃网关角标；点击自动展开分屏并打开应用预览页签（默认首个活跃网关）', async () => {
    render(<SessionView sessionId="sess-app" />);
    const button = await screen.findByTestId('session-app-preview');
    expect(screen.getByTestId('session-app-preview-badge').textContent).toBe('2');
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).toBe('chat');

    fireEvent.click(button);
    await waitFor(() => {
      const tab = getPreviewStore('sess-app').getSnapshot().tabs.find((item) => item.kind === 'app');
      expect(tab).toMatchObject({ kind: 'app', gatewayName: 'app-main', path: '/' });
    });
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).toBe('horizontal');
    expect(await screen.findByTestId('mock-app-preview')).toHaveAttribute('data-controller', 'c1');
  });

  it('应用元素批注回传：追加结构化文本 + 有效局部截图图片片段', async () => {
    render(<SessionView sessionId="sess-app" />);
    fireEvent.click(await screen.findByTestId('session-app-preview'));
    fireEvent.click(await screen.findByTestId('mock-app-insert'));
    const parts = getPromptComposer('sess-app').getSnapshot().parts;
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatchObject({ type: 'text' });
    expect(parts[0].text).toContain('[应用元素批注] 共 2 条（app-main · /orders）');
    expect(parts[0].text).toContain('#save');
    expect(parts[0].text).toContain('<button id="save">保存</button>');
    expect(parts[1]).toMatchObject({ type: 'image', data: 'SU1HMQ==', mimeType: 'image/png' });
    expect(parts[2]).toMatchObject({ type: 'image', data: 'SU1HMg==', mimeType: 'image/jpeg' });
  });

  it('Agent 明确不支持图片输入：截图不附加，仍完整注入结构化文本上下文', async () => {
    currentSession = {
      features: [{ id: 'prompt.image', status: 'unsupported' }],
      agentCapabilities: {
        features: [{ id: 'prompt.image', status: 'unsupported' }],
      },
    };
    installQueryMock('sess-app');
    render(<SessionView sessionId="sess-app" />);
    fireEvent.click(await screen.findByTestId('session-app-preview'));
    const preview = await screen.findByTestId('mock-app-preview');
    expect(preview.getAttribute('data-image-blocked')).toBe('true');
    fireEvent.click(screen.getByTestId('mock-app-insert'));
    const parts = getPromptComposer('sess-app').getSnapshot().parts;
    expect(parts).toHaveLength(1);
    expect(parts[0].type).toBe('text');
    expect(parts[0].text).toContain('修改说明：圆角改 8px');
  });

  it('只读会话向应用预览透传 insertDisabled 与明确原因', async () => {
    currentSession = { readOnlyReason: 'WORKSPACE_MISSING' };
    installQueryMock('sess-app');
    render(<SessionView sessionId="sess-app" />);
    fireEvent.click(await screen.findByTestId('session-app-preview'));
    const preview = await screen.findByTestId('mock-app-preview');
    expect(preview.getAttribute('data-insert-disabled')).toBe('true');
    expect(preview.getAttribute('data-insert-reason')).toBe('会话只读，无法插入对话框');
  });

  it('未登录/刷新切换：切到其他分屏页签时应用预览页签保持常驻', async () => {
    render(<SessionView sessionId="sess-app" />);
    fireEvent.click(await screen.findByTestId('session-app-preview'));
    await screen.findByTestId('mock-app-preview');
    act(() => {
      getPreviewStore('sess-app').openGit();
    });
    await waitFor(() =>
      expect(screen.getByTestId('preview-app-tab').className).toContain('hidden'),
    );
    expect(screen.getByTestId('mock-app-preview')).toBeTruthy();
  });
});
