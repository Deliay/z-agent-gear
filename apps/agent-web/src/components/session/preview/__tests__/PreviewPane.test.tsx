// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const fileQuery = vi.hoisted(() => ({
  data: {
    sessionFileContent: { path: 'src/a.ts', content: 'line1\nline2\n', truncated: false, sizeBytes: 11 },
  } as
    | { sessionFileContent?: { path: string; content: string; truncated: boolean; sizeBytes: number } }
    | undefined,
  loading: false,
  error: undefined as Error | undefined,
  refetch: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (_query: unknown, options: { skip?: boolean } = {}) => {
    // FileTabContent 的 sessionFileContent 查询：状态由 fileQuery 控制（成功/加载中/失败）
    if (options.skip) return { data: undefined, loading: false, error: undefined, refetch: fileQuery.refetch };
    return { data: fileQuery.data, loading: fileQuery.loading, error: fileQuery.error, refetch: fileQuery.refetch };
  },
  useLazyQuery: () => [vi.fn(), { loading: false }],
}));

vi.mock('../CodePreview', () => ({
  CodePreview: (props: { filePath: string; sessionId?: string }) => (
    <div data-testid="mock-code-preview" data-session-id={props.sessionId ?? ''}>{props.filePath}</div>
  ),
}));
vi.mock('../HtmlPreview', () => ({
  HtmlPreview: (props: { filePath?: string }) => <div data-testid="mock-html-preview">{props.filePath}</div>,
}));
vi.mock('../MarkdownPreview', () => ({
  MarkdownPreview: (props: { filePath?: string }) => <div data-testid="mock-md-preview">{props.filePath}</div>,
}));
vi.mock('../GitChangesPanel', () => ({
  default: (props: { sessionId: string; onOpenPrDetails?: () => void }) => (
    <div data-testid="mock-git-panel">
      {props.sessionId}
      <button type="button" data-testid="mock-open-pr" onClick={() => props.onOpenPrDetails?.()}>
        打开 PR 页签
      </button>
    </div>
  ),
}));
vi.mock('../PrDetailPanel', () => ({
  default: (props: {
    sessionId: string;
    readOnlyReason?: string | null;
    sessionStatus?: string;
    workspaceReadOnly?: boolean;
  }) => (
    <div
      data-testid="mock-pr-detail-panel"
      data-session-id={props.sessionId}
      data-readonly-reason={String(props.readOnlyReason)}
      data-session-status={String(props.sessionStatus)}
      data-workspace-readonly={String(props.workspaceReadOnly)}
    >
      PR 详情
    </div>
  ),
}));
vi.mock('../AppPreview', () => ({
  AppPreview: (props: { tab: { gatewayName: string | null }; sessionId: string }) => (
    <div
      data-testid="mock-app-preview"
      data-session-id={props.sessionId}
      data-gateway={props.tab.gatewayName ?? ''}
    />
  ),
}));

import { PreviewPane } from '../PreviewPane';
import { getPreviewStore, destroyPreviewStore } from '../../../../stores/preview';
import { extractLiveEvents } from '../../../../hooks/useLiveFileTracking';

describe('PreviewPane（T-PANE / 返工 A1）', () => {
  beforeEach(() => {
    cleanup();
    destroyPreviewStore('pane-sess');
    fileQuery.data = {
      sessionFileContent: { path: 'src/a.ts', content: 'line1\nline2\n', truncated: false, sizeBytes: 11 },
    };
    fileQuery.loading = false;
    fileQuery.error = undefined;
    fileQuery.refetch.mockClear();
  });

  it('A1 高度链：根容器 h-full/flex-1（Monaco 可见前提）', () => {
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    const root = screen.getByTestId('preview-pane');
    expect(root.className).toContain('h-full');
    expect(root.className).toContain('flex-1');
  });

  it('空态展示', () => {
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(screen.getByTestId('preview-empty')).toBeTruthy();
  });

  it('tab 渲染分流：.md→MarkdownPreview / .html→HtmlPreview / 其余→CodePreview', () => {
    const store = getPreviewStore('pane-sess');
    store.openFile({ filePath: 'src/a.md', pinned: false });
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(screen.getByTestId('mock-md-preview')).toBeTruthy();

    cleanup();
    destroyPreviewStore('pane-sess');
    getPreviewStore('pane-sess').openFile({ filePath: 'a.html', pinned: true });
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(screen.getByTestId('mock-html-preview')).toBeTruthy();

    cleanup();
    destroyPreviewStore('pane-sess');
    getPreviewStore('pane-sess').openFile({ filePath: 'src/a.ts', pinned: true });
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(screen.getByTestId('mock-code-preview')).toBeTruthy();
  });

  it('T-MIA-WEB16 CodePreview 收到当前 sessionId 透传', () => {
    getPreviewStore('pane-sess').openFile({ filePath: 'src/a.ts', pinned: true });
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(screen.getByTestId('mock-code-preview').getAttribute('data-session-id')).toBe('pane-sess');
  });

  it('关闭 tab / 激活切换', async () => {
    const store = getPreviewStore('pane-sess');
    store.openFile({ filePath: 'src/a.ts', pinned: true });
    store.openFile({ filePath: 'src/b.ts', pinned: true });
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(screen.getAllByTestId('preview-tab')).toHaveLength(2);

    fireEvent.click(screen.getAllByTestId('preview-tab-close')[0]);
    await waitFor(() => expect(screen.getAllByTestId('preview-tab')).toHaveLength(1));
  });

  it('Review tab 渲染注入的 ReviewPanel（A1 review 包装 h-full）', () => {
    getPreviewStore('pane-sess').openReview('rev-1');
    render(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        renderReview={() => <div data-testid="mock-review" />}
      />,
    );
    expect(screen.getByTestId('mock-review')).toBeTruthy();
    const wrapper = screen.getByTestId('preview-review-tab');
    expect(wrapper.className).toContain('h-full');
    expect(wrapper.className).toContain('min-h-0');
  });

  it('T-RLH-WEB7 review 状态回调经 renderReview 透传到上层', () => {
    const onReviewStatusChange = vi.fn();
    getPreviewStore('pane-sess').openReview('rev-1');
    render(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        onReviewStatusChange={onReviewStatusChange}
        renderReview={(reviewId, onStatusChange) => (
          <button
            type="button"
            data-testid="mock-review-status"
            onClick={() => onStatusChange?.(reviewId, 'APPROVED')}
          >
            mock-review-status
          </button>
        )}
      />,
    );

    fireEvent.click(screen.getByTestId('mock-review-status'));
    expect(onReviewStatusChange).toHaveBeenCalledWith('rev-1', 'APPROVED');
  });

  it('Git 变更 tab：标签文案「Git 变更」并懒加载面板', async () => {
    getPreviewStore('pane-sess').openGit();
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);

    expect(screen.getByTestId('preview-tab')).toHaveTextContent('Git 变更');
    expect(screen.getByTestId('preview-tab').getAttribute('data-tab-kind')).toBe('git');
    expect(await screen.findByTestId('mock-git-panel')).toHaveTextContent('pane-sess');
  });

  it('Git 变更面板「查看 PR 详情」打开单例 PR 页签并透传只读上下文', async () => {
    getPreviewStore('pane-sess').openGit();
    const { rerender } = render(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        readOnlyReason="WORKSPACE_MISSING"
        sessionStatus="ended"
        workspaceReadOnly
      />,
    );
    fireEvent.click(await screen.findByTestId('mock-open-pr'));
    expect(await screen.findByTestId('preview-pr-tab')).toBeInTheDocument();
    const panel = await screen.findByTestId('mock-pr-detail-panel');
    expect(panel).toHaveAttribute('data-session-id', 'pane-sess');
    expect(panel).toHaveAttribute('data-readonly-reason', 'WORKSPACE_MISSING');
    expect(panel).toHaveAttribute('data-session-status', 'ended');
    expect(panel).toHaveAttribute('data-workspace-readonly', 'true');

    expect(screen.getAllByTestId('preview-tab').filter((tab) => tab.getAttribute('data-tab-kind') === 'pr')).toHaveLength(1);
    expect(screen.getAllByTestId('preview-tab-close')[0]).toHaveAttribute('aria-label', '关闭Git 变更');
    expect(screen.getAllByTestId('preview-tab-close')[1]).toHaveAttribute('aria-label', '关闭PR');
    rerender(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        readOnlyReason="WORKSPACE_MISSING"
        sessionStatus="ended"
        workspaceReadOnly
      />,
    );
    // 重复渲染不产生第二个 PR 页签
    expect(screen.getAllByTestId('preview-tab').filter((tab) => tab.getAttribute('data-tab-kind') === 'pr')).toHaveLength(1);
    expect(screen.getByTestId('mock-pr-detail-panel')).toBeInTheDocument();
  });

  it('直接 openPr 渲染 PR 页签，关闭按钮 aria-label 为「关闭PR」', async () => {
    getPreviewStore('pane-sess').openPr();
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    const tabs = screen.getAllByTestId('preview-tab');
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toHaveTextContent('PR');
    expect(tabs[0]).toHaveAttribute('data-tab-kind', 'pr');
    expect(screen.getByTestId('preview-tab-close')).toHaveAttribute('aria-label', '关闭PR');
    expect(await screen.findByTestId('mock-pr-detail-panel')).toBeInTheDocument();
  });

  it('T-D04: 真实 read tool call 驱动文件预览 Tab（+ Review 变更审查 Tab），无数据保持空态', () => {
    const store = getPreviewStore('pane-sess');
    // 真实链路：useLiveFileTracking 的 extractLiveEvents → openFile
    const [readEvent] = extractLiveEvents({
      toolCallId: 'tc-read-1',
      kind: 'read',
      status: 'completed',
      locations: [{ path: 'src/a.ts', line: 2 }],
      content: [],
    });
    store.openFile(readEvent);
    store.openReview('rev-1');
    // 聚焦回文件 Tab，验证预览内容形态；Review Tab 仅验证存在与文案
    store.setActive(store.getSnapshot().tabs[0].id);

    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);

    const items = screen.getAllByTestId('preview-tab');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('a.ts');
    expect(items[0].textContent).toContain('预览');
    expect(items[1].textContent).toContain('变更审查');
    expect(screen.getByTestId('mock-code-preview')).toBeTruthy();
  });

  it('查询失败展示错误态与重试（不再无限骨架）', () => {
    fileQuery.data = undefined;
    fileQuery.loading = false;
    fileQuery.error = new Error('Controller offline or file read timeout');
    getPreviewStore('pane-sess').openFile({ filePath: 'src/a.ts', pinned: false });

    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);

    expect(screen.queryByTestId('preview-skeleton')).toBeNull();
    const error = screen.getByTestId('preview-error');
    expect(error.textContent).toContain('加载失败');
    expect(error.textContent).toContain('Controller offline or file read timeout');
    fireEvent.click(screen.getByTestId('preview-retry'));
    expect(fileQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it('查询无数据且无错误（空响应）也按失败处理，不无限骨架', () => {
    fileQuery.data = undefined;
    fileQuery.loading = false;
    fileQuery.error = undefined;
    getPreviewStore('pane-sess').openFile({ filePath: 'src/a.ts', pinned: false });

    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);

    expect(screen.queryByTestId('preview-skeleton')).toBeNull();
    expect(screen.getByTestId('preview-error')).toBeTruthy();
  });

  it('查询中展示骨架屏', () => {
    fileQuery.data = undefined;
    fileQuery.loading = true;
    getPreviewStore('pane-sess').openFile({ filePath: 'src/a.ts', pinned: false });

    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);

    expect(screen.getByTestId('preview-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('preview-error')).toBeNull();
  });

  it('终端 Tab 分流：注入 terminalAccess 渲染 InteractiveTerminalPanel，非激活 Tab 仅隐藏（连接不断）', async () => {
    const store = getPreviewStore('pane-sess');
    store.openTerminal('sess:pty-1');
    store.openTerminal('sess:pty-2');
    const onRequestToken = vi.fn().mockResolvedValue(null);

    render(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        terminalAccess={(ptyId) => ({
          token: `tk-${ptyId}`,
          endpoint: 'http://controller.local',
          cwd: '/ws',
          onRequestToken,
        })}
        renderTerminal={(ptyId, access) => (
          <div data-testid="mock-interactive-terminal" data-pty-id={ptyId} data-token={access.token} />
        )}
      />,
    );

    await waitFor(() => expect(screen.getAllByTestId('mock-interactive-terminal')).toHaveLength(2));
    const wrappers = screen.getAllByTestId('preview-terminal-tab');
    expect(wrappers[0].className).toContain('hidden');
    expect(wrappers[1].className).not.toContain('hidden');
    expect(screen.getAllByTestId('mock-interactive-terminal')[0].getAttribute('data-token')).toBe('tk-sess:pty-1');
    // 终端 Tab 不渲染文件状态栏
    expect(screen.queryByTestId('preview-status-bar')).toBeNull();
    expect(screen.getByTestId('preview-tab-bar').textContent).toContain('终端 1');
    expect(screen.getByTestId('preview-tab-bar').textContent).toContain('终端 2');
  });

  it('终端 Tab 缺少访问凭据时展示失效提示（不渲染面板）', async () => {
    getPreviewStore('pane-sess').openTerminal('sess:pty-1');
    render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
    expect(await screen.findByTestId('preview-terminal-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('mock-interactive-terminal')).toBeNull();
  });

  it('T-RXP-WEB20 移动端不再宣称评审仅桌面端，给出移动评审视图指引', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    try {
      render(<PreviewPane sessionId="pane-sess" onAnnotation={vi.fn()} />);
      const pane = screen.getByTestId('preview-pane');
      expect(pane.textContent).toContain('移动评审视图');
      expect(pane.textContent).not.toContain('评审仅在桌面端');
      expect(pane.textContent).not.toContain('桌面端专属功能');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('应用预览 Tab 常驻挂载：切走仅 hidden 不卸载，切回保持挂载', async () => {
    const store = getPreviewStore('pane-sess');
    store.openAppPreview({ controllerId: 'ctrl-1', gatewayName: 'app-main' });
    render(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        controllerId="ctrl-1"
        controllerOnline
        activeGateways={[
          {
            id: 'gw-1',
            controllerId: 'ctrl-1',
            name: 'app-main',
            port: 3000,
            status: 'active',
            createdAt: '2026-12-25T00:00:00Z',
          },
        ]}
      />,
    );
    expect(await screen.findByTestId('mock-app-preview')).toBeTruthy();
    const wrapper = screen.getByTestId('preview-app-tab');
    expect(wrapper.className).not.toContain('hidden');

    store.openGit();
    await waitFor(() => expect(screen.getByTestId('preview-app-tab').className).toContain('hidden'));
    expect(screen.getByTestId('mock-app-preview')).toBeTruthy();
    expect(screen.getByTestId('mock-app-preview').getAttribute('data-gateway')).toBe('app-main');

    store.setActive('tab-app');
    await waitFor(() => expect(screen.getByTestId('preview-app-tab').className).not.toContain('hidden'));
    expect(screen.getByTestId('mock-app-preview')).toBeTruthy();
  });

  it('hosted 托管会话仅保留评审标签：文件/Git/终端标签隐藏而 ReviewPanel 可见', () => {
    const store = getPreviewStore('pane-sess');
    store.openFile({ filePath: 'src/a.ts', pinned: true });
    store.openGit();
    store.openTerminal('sess:pty-1');
    store.openReview('rev-hosted');
    render(
      <PreviewPane
        sessionId="pane-sess"
        onAnnotation={vi.fn()}
        hosted
        renderReview={() => <div data-testid="mock-hosted-review" />}
      />,
    );
    expect(screen.getByTestId('mock-hosted-review')).toBeTruthy();
    expect(screen.getByTestId('preview-review-tab')).toBeTruthy();
    expect(screen.queryByTestId('mock-code-preview')).toBeNull();
    expect(screen.queryByTestId('preview-terminal-tab')).toBeNull();
    expect(screen.getByTestId('preview-tab-bar').textContent).not.toContain('终端');
  });
});
