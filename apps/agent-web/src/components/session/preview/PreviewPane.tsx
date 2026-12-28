import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ExternalLink, Monitor } from 'lucide-react';
import { readCurrentPreviewUserId, usePreviewStore } from '../../../stores/preview';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { PreviewTabBar } from './PreviewTabBar';
import { CodePreview } from './CodePreview';
import { HtmlPreview } from './HtmlPreview';
import { MarkdownPreview } from './MarkdownPreview';
import { useSessionFileContent } from './useSessionFileContent';
import { type SessionReviewData, type SessionReviewStatus } from '../../../graphql/preview';
import { type GatewayData, type SessionPtyTokenData, type SessionReadOnlyReason, type GetGithubAccountsQuery } from '../../../graphql/types';
import { GET_GITHUB_ACCOUNTS } from '../../../graphql/queries';
import type { AnnotationBatch } from '../../../lib/preview/types';
import type { SessionGitStatusQuery } from '../../../graphql/generated/operations';
import type { PreviewAppTab, PreviewTab, PreviewTerminalTab } from '../../../stores/preview';
import type { AppPreviewProps } from './AppPreview';
import type { InteractiveTerminalPanelProps } from '../InteractiveTerminalPanel';
import { useWorkspaceAccess } from '../../../stores/workspace';

/**
 * 预览区容器（提案 §5.2 实现点 6）：标签栏 + 内容区，按 tab kind/扩展名分流渲染。
 * 文件内容经 `sessionFileContent` 懒加载（骨架屏）；Review tab 动态懒加载 ReviewPanel。
 */

export interface PreviewPaneProps {
  sessionId: string;
  /** 批注回传 → 提示词片段（由 SessionView 接 prompt-composer） */
  onAnnotation: (batch: AnnotationBatch) => void;
  /** Review 状态数据源（session_review_updated SSE + 轮询兜底由上层提供） */
  reviewStatuses?: Record<string, SessionReviewData['status']>;
  /** 单条评审状态回写（透传到 ReviewPanel，纠正列表窗口外的旧标签状态） */
  onReviewStatusChange?: (reviewId: string, status: SessionReviewStatus) => void;
  /** 评审不存在/不可见时「返回会话」（收起预览分屏） */
  onBackToSession?: () => void;
  /** Review 面板（注入以避免环依赖；缺省动态加载） */
  renderReview?: (
    reviewId: string,
    onStatusChange?: (reviewId: string, status: SessionReviewStatus) => void,
  ) => React.ReactNode;
  /** 会话只读：Git 面板保留查看、禁用写操作 */
  readOnly?: boolean;
  /** 服务端会话只读原因（PR 页签展示具体只读原因并禁用回传） */
  readOnlyReason?: SessionReadOnlyReason | null;
  /** 会话实际状态（含 ended；PR 页签只读判定依据） */
  sessionStatus?: string;
  /** 团队全局工作区只读（可显式传入；缺省从 WorkspaceAccess 读取） */
  workspaceReadOnly?: boolean;
  /** GITHUB_SCOPE_INSUFFICIENT 缺少 managementUrl 时的账号安装兜底地址 */
  managementUrlFallback?: string | null;
  /** 会话控制器 id（会话 PR 详情强制刷新 repoPullRequestDetail 的 gh 回退上下文） */
  sessionControllerId?: string | null;
  /** 会话工作目录 id（会话 PR 详情强制刷新 repoPullRequestDetail 的 gh 回退上下文） */
  sessionWorkingDirectoryId?: string | null;
  /** 会话 Git 状态（父级 SessionView 统一查询，角标与面板同源） */
  gitStatus?: SessionGitStatusQuery['sessionGitStatus'] | null;
  gitStatusLoading?: boolean;
  gitStatusError?: string | null;
  onRefreshGitStatus?: () => void | Promise<unknown>;
  /** 终端 Tab 的初始令牌与重开申请（由 SessionView 注入） */
  terminalAccess?: (ptyId: string) => TerminalAccess | undefined;
  /** 终端面板（注入以避免测试/环依赖；缺省动态加载） */
  renderTerminal?: (ptyId: string, access: TerminalAccess) => React.ReactNode;
  /** 新建终端（Tab 栏「+」入口，上限 2 时置灰） */
  onNewTerminal?: () => void;
  /** 已达单会话 2 个终端上限 */
  terminalLimitReached?: boolean;
  /** 令牌自动补签/重开后回写 Tab 的 ptyId（单一事实源） */
  onTerminalPtyIdChange?: (tabId: string, ptyId: string) => void;
  /** 应用预览：会话所属控制器与活跃网关列表（由 SessionView 聚合下传） */
  controllerId?: string;
  controllerOnline?: boolean;
  activeGateways?: GatewayData[];
  gatewaysLoading?: boolean;
  onGatewaysChanged?: () => void | Promise<unknown>;
  /** 当前 Agent 不支持图片输入（附带元素截图置灰，仅回传文本） */
  imageBlocked?: boolean;
  /** 会话已结束或只读：禁用「插入对话框」 */
  insertDisabled?: boolean;
  insertDisabledReason?: string;
  /** 只读会话 / 已结束 / 只读工作区：禁用「新建端口映射」并说明原因 */
  newGatewayDisabledReason?: string;
  /** 托管会话（HOSTED_TOOL_LOOP）：仅展示评审类标签，隐藏文件/Git/终端等控制器能力 */
  hosted?: boolean;
  /** 轨道 B：终端 CLI 会话不支持自动轮次快照（Git 面板展示空态/禁用单轮变更） */
  checkpointUnsupported?: boolean;
}

/** 终端访问凭据（令牌只在内存中流转，不落到 tab 状态） */
export interface TerminalAccess {
  token: string;
  endpoint: string;
  cwd: string;
  onRequestToken: () => Promise<SessionPtyTokenData | null>;
}

function componentForPath(filePath: string): 'markdown' | 'html' | 'code' {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'code';
}

function displayLanguageForPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'TypeScript JSX';
  if (lower.endsWith('.ts')) return 'TypeScript';
  if (lower.endsWith('.jsx')) return 'JavaScript JSX';
  if (lower.endsWith('.js')) return 'JavaScript';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'Markdown';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'HTML';
  if (lower.endsWith('.css')) return 'CSS';
  if (lower.endsWith('.json')) return 'JSON';
  return 'Plain Text';
}

export function PreviewPane({
  sessionId,
  onAnnotation,
  reviewStatuses = {},
  onReviewStatusChange,
  onBackToSession,
  renderReview,
  readOnly,
  readOnlyReason = null,
  sessionStatus = '',
  workspaceReadOnly,
  managementUrlFallback = null,
  sessionControllerId = null,
  sessionWorkingDirectoryId = null,
  gitStatus,
  gitStatusLoading,
  gitStatusError,
  onRefreshGitStatus,
  terminalAccess,
  renderTerminal,
  onNewTerminal,
  terminalLimitReached,
  onTerminalPtyIdChange,
  controllerId,
  controllerOnline,
  activeGateways = [],
  gatewaysLoading,
  onGatewaysChanged,
  imageBlocked,
  insertDisabled,
  insertDisabledReason,
  newGatewayDisabledReason,
  hosted = false,
  checkpointUnsupported = false,
}: PreviewPaneProps) {
  const isMobile = useIsMobile();
  const store = usePreviewStore(sessionId, readCurrentPreviewUserId());
  const workspaceAccess = useWorkspaceAccess();
  const effectiveWorkspaceReadOnly = workspaceReadOnly ?? workspaceAccess.readOnly;
  const visibleTabs = hosted ? store.tabs.filter((tab) => tab.kind === 'review') : store.tabs;
  const active =
    visibleTabs.find((tab) => tab.id === store.activeTabId) ??
    visibleTabs[visibleTabs.length - 1] ??
    null;
  const effectiveManagementUrlFallback = managementUrlFallback;

  if (isMobile) {
    const openGateways = (activeGateways ?? []).filter((gateway) => Boolean(gateway.endpoint));
    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center" data-testid="preview-pane">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Monitor className="size-5" strokeWidth={1.75} aria-hidden />
        </div>
        <p className="text-sm font-medium text-foreground">分屏预览请在桌面端使用</p>
        <p className="max-w-xs text-xs text-muted-foreground">
          分屏代码预览、页面元素拾取与逐行批注仅桌面端提供；评审阅读与总体结论请在移动评审视图完成。
        </p>
        {openGateways.length > 0 && (
          <div className="mt-1 flex max-w-xs flex-wrap items-center justify-center gap-1.5" data-testid="preview-mobile-gateways">
            {openGateways.map((gateway) => (
              <button
                key={gateway.id}
                type="button"
                data-testid={`preview-mobile-open-gateway-${gateway.name}`}
                title={gateway.endpoint ?? undefined}
                onClick={() => {
                  if (gateway.endpoint) window.open(gateway.endpoint, '_blank', 'noopener,noreferrer');
                }}
                className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">
                  新窗口打开 {gateway.name}
                  <span className="ml-1 font-mono tabular-nums text-muted-foreground">:{gateway.port}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="preview-pane">
      <PreviewTabBar
        tabs={visibleTabs}
        activeTabId={active?.id ?? null}
        reviewStatuses={reviewStatuses}
        onActivate={store.setActive}
        onClose={store.closeTab}
        onNewTerminal={hosted ? undefined : onNewTerminal}
        terminalLimitReached={terminalLimitReached}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {visibleTabs.length === 0 && (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground" data-testid="preview-empty">
            暂无预览内容
          </div>
        )}
        {active && active.kind !== 'app' && active.kind !== 'terminal' && (
          <PreviewTabContent
            {...{
              sessionId,
              onAnnotation,
              reviewStatuses,
              onReviewStatusChange,
              onBackToSession,
              renderReview,
              readOnly,
              readOnlyReason,
              sessionStatus,
              workspaceReadOnly: effectiveWorkspaceReadOnly,
              managementUrlFallback: effectiveManagementUrlFallback,
              sessionControllerId,
              sessionWorkingDirectoryId,
              gitStatus,
              gitStatusLoading,
              gitStatusError,
              onRefreshGitStatus,
              terminalAccess,
              renderTerminal,
              controllerId,
              controllerOnline,
              activeGateways,
              gatewaysLoading,
              onGatewaysChanged,
              imageBlocked,
              insertDisabled,
              insertDisabledReason,
              newGatewayDisabledReason,
              hosted,
              checkpointUnsupported,
            }}
            tab={active}
            active
            hidden={false}
            onUpdateAppPreview={(patch) => store.updateAppPreview(patch)}
            onOpenPrDetails={() => store.openPr()}
          />
        )}
        {/* 应用预览 / 终端 Tab 常驻挂载：单实例内容由 PreviewTabContent 承载 */}
        {visibleTabs
          .filter((tab): tab is PreviewAppTab | PreviewTerminalTab => tab.kind === 'app' || tab.kind === 'terminal')
          .map((tab) => (
            <PreviewTabContent
              key={tab.id}
              {...{
                sessionId,
                onAnnotation,
                reviewStatuses,
                onReviewStatusChange,
                onBackToSession,
                renderReview,
                readOnly,
                readOnlyReason,
                sessionStatus,
                workspaceReadOnly: effectiveWorkspaceReadOnly,
                managementUrlFallback: effectiveManagementUrlFallback,
                sessionControllerId,
                sessionWorkingDirectoryId,
                gitStatus,
                gitStatusLoading,
                gitStatusError,
                onRefreshGitStatus,
                terminalAccess,
                renderTerminal,
                onTerminalPtyIdChange,
                controllerId,
                controllerOnline,
                activeGateways,
                gatewaysLoading,
                onGatewaysChanged,
                imageBlocked,
                insertDisabled,
                insertDisabledReason,
                newGatewayDisabledReason,
                hosted,
                checkpointUnsupported,
              }}
              tab={tab}
              active={tab.id === active?.id}
              hidden={tab.id !== active?.id}
              onUpdateAppPreview={(patch) => store.updateAppPreview(patch)}
              onOpenPrDetails={() => store.openPr()}
            />
          ))}
      </div>
      {active && active.kind === 'file' && (
        <div
          className="flex h-7 shrink-0 items-center justify-between border-t border-border bg-card/50 px-3 font-mono text-xs text-muted-foreground tabular-nums"
          data-testid="preview-status-bar"
        >
          <span>{displayLanguageForPath(active.filePath)} · UTF-8</span>
          <span>{active.focusLine ? `Ln ${active.focusLine}` : '只读预览'}</span>
        </div>
      )}
    </div>
  );
}

export interface PreviewTabContentProps extends PreviewPaneProps {
  tab: PreviewTab;
  /** 非激活标签/隐藏窗格保活（隐藏态不卸载组件实例） */
  hidden?: boolean;
  active?: boolean;
  onUpdateAppPreview?: (patch: { gatewayName?: string | null; path?: string }) => void;
  onOpenPrDetails?: () => void;
}

/**
 * 单标签内容渲染（F10）：不含标签栏与 store 订阅，由 PreviewPane（单栏/移动端兼容）
 * 与多窗格 TabContentHost Portal 宿主共同复用，保证跨窗格移动不重建内容实例。
 */
export function PreviewTabContent({
  tab,
  hidden = false,
  active = !hidden,
  onUpdateAppPreview,
  onOpenPrDetails,
  sessionId,
  onAnnotation,
  onReviewStatusChange,
  onBackToSession,
  renderReview,
  readOnly,
  readOnlyReason = null,
  sessionStatus = '',
  workspaceReadOnly,
  managementUrlFallback = null,
  sessionControllerId = null,
  sessionWorkingDirectoryId = null,
  gitStatus,
  gitStatusLoading,
  gitStatusError,
  onRefreshGitStatus,
  terminalAccess,
  renderTerminal,
  onTerminalPtyIdChange,
  controllerId,
  controllerOnline,
  activeGateways = [],
  gatewaysLoading,
  onGatewaysChanged,
  imageBlocked,
  insertDisabled,
  insertDisabledReason,
  newGatewayDisabledReason,
  hosted = false,
  checkpointUnsupported = false,
}: PreviewTabContentProps) {
  const workspaceAccess = useWorkspaceAccess();
  const effectiveWorkspaceReadOnly = workspaceReadOnly ?? workspaceAccess.readOnly;
  // 真实会话路径兜底：未显式传入 managementUrlFallback 时从既有 githubAccounts 安装信息取授权管理地址
  const { data: githubAccountsData } = useQuery<GetGithubAccountsQuery>(GET_GITHUB_ACCOUNTS, {
    fetchPolicy: 'cache-and-network',
  });
  const derivedManagementUrlFallback = useMemo(() => {
    for (const account of githubAccountsData?.githubAccounts ?? []) {
      for (const installation of account.installations ?? []) {
        if (installation.managementUrl) return installation.managementUrl;
      }
    }
    return null;
  }, [githubAccountsData]);
  const effectiveManagementUrlFallback = managementUrlFallback ?? derivedManagementUrlFallback;
  const wrapClass = hidden ? 'hidden' : 'h-full min-h-0';
  // 托管会话只允许 Review 内容挂载，避免经由 Workbench/Portal 泄露控制器能力标签
  if (hosted && tab.kind !== 'review') return null;

  if (tab.kind === 'file') {
    return (
      <div className={wrapClass} data-testid="preview-file-tab" data-tab-id={tab.id}>
        <FileTabContent
          key={`${tab.filePath}:${tab.nonce ?? 0}`}
          sessionId={sessionId}
          filePath={tab.filePath}
          diff={tab.diff}
          focusLine={tab.focusLine}
          onAnnotation={onAnnotation}
        />
      </div>
    );
  }
  if (tab.kind === 'review') {
    return (
      <div className={wrapClass} data-testid="preview-review-tab" data-tab-id={tab.id}>
        {renderReview ? (
          <div key={tab.reviewId} className="h-full min-h-0">
            {renderReview(tab.reviewId, onReviewStatusChange)}
          </div>
        ) : (
          <ReviewPanelLazy
            key={tab.reviewId}
            reviewId={tab.reviewId}
            sessionId={sessionId}
            onStatusChange={onReviewStatusChange}
            onBackToSession={onBackToSession}
          />
        )}
      </div>
    );
  }
  if (tab.kind === 'git') {
    return (
      <div className={wrapClass} data-testid="preview-git-tab" data-tab-id={tab.id}>
        <GitChangesPanelLazy
          sessionId={sessionId}
          status={gitStatus ?? null}
          statusLoading={gitStatusLoading}
          statusError={gitStatusError}
          readOnly={readOnly}
          onRefreshStatus={onRefreshGitStatus}
          onOpenPrDetails={onOpenPrDetails}
          managementUrlFallback={effectiveManagementUrlFallback}
          controllerId={sessionControllerId}
          workingDirectoryId={sessionWorkingDirectoryId}
          checkpointUnsupported={checkpointUnsupported}
        />
      </div>
    );
  }
  if (tab.kind === 'pr') {
    return (
      <div className={wrapClass} data-testid="preview-pr-tab" data-tab-id={tab.id}>
        <PrDetailPanelLazy
          key="tab-pr"
          sessionId={sessionId}
          readOnlyReason={readOnlyReason}
          sessionStatus={sessionStatus}
          workspaceReadOnly={effectiveWorkspaceReadOnly}
          managementUrlFallback={effectiveManagementUrlFallback}
          controllerId={sessionControllerId}
          workingDirectoryId={sessionWorkingDirectoryId}
        />
      </div>
    );
  }
  if (tab.kind === 'app') {
    return (
      <div
        className={wrapClass}
        data-testid="preview-app-tab"
        data-active={active}
        data-tab-id={tab.id}
      >
        <AppPreviewLazy
          sessionId={sessionId}
          controllerId={controllerId ?? tab.controllerId}
          tab={tab}
          controllerOnline={controllerOnline}
          activeGateways={activeGateways}
          gatewaysLoading={gatewaysLoading}
          onGatewaysChanged={onGatewaysChanged}
          onUpdateTab={onUpdateAppPreview ?? (() => undefined)}
          onInsert={onAnnotation}
          readOnly={readOnly}
          imageBlocked={imageBlocked}
          insertDisabled={insertDisabled}
          insertDisabledReason={insertDisabledReason}
          newGatewayDisabledReason={newGatewayDisabledReason}
        />
      </div>
    );
  }
  if (tab.kind === 'terminal') {
    const access = terminalAccess?.(tab.ptyId);
    return (
      <div
        className={wrapClass}
        data-testid="preview-terminal-tab"
        data-active={active}
        data-tab-id={tab.id}
      >
        {access ? (
          renderTerminal ? (
            renderTerminal(tab.ptyId, access)
          ) : (
            <InteractiveTerminalPanelLazy
              sessionId={sessionId}
              ptyId={tab.ptyId}
              token={access.token}
              endpoint={access.endpoint}
              cwd={access.cwd}
              onRequestToken={access.onRequestToken}
              onPtyIdChange={(nextPtyId) => onTerminalPtyIdChange?.(tab.id, nextPtyId)}
            />
          )
        ) : (
          <div className="p-4 text-sm text-muted-foreground" data-testid="preview-terminal-unavailable">
            终端凭证已失效，请关闭后重新开启
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={`${wrapClass} p-4 text-sm text-muted-foreground`} data-testid="preview-unknown-tab">
      当前预览标签类型暂不受支持，请升级客户端。
    </div>
  );
}

function FileTabContent({
  sessionId,
  filePath,
  diff,
  focusLine,
  onAnnotation,
}: {
  sessionId: string;
  filePath: string;
  diff?: { oldText: string | null; newText: string };
  focusLine?: number;
  onAnnotation: (batch: AnnotationBatch) => void;
}) {
  // 文件内容懒加载（切文件时拉取；Apollo 缓存去重）。diff 场景直接用上游文本，不发请求。
  const { status, content, truncated, error, retry } = useSessionFileContent(sessionId, filePath, Boolean(diff));

  if (!diff && status === 'loading') {
    return <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="preview-skeleton">加载中…</div>;
  }

  if (!diff && status === 'error') {
    return (
      <div className="flex flex-col gap-2 p-4 text-sm" data-testid="preview-error">
        <div className="text-destructive-text">加载失败：{error?.message ?? '文件内容读取失败'}</div>
        <div className="text-xs text-muted-foreground">
          控制器可能离线、文件不可读，或 agent-gear 版本过低；若持续失败，请确认控制器上的 agent-gear 已升级到最新版本。
        </div>
        <button
          type="button"
          className="self-start rounded-sm border border-input px-2 py-1 text-xs hover:bg-muted"
          data-testid="preview-retry"
          onClick={retry}
        >
          重试
        </button>
      </div>
    );
  }

  const kind = componentForPath(filePath);
  const renderedContent = diff?.newText ?? content;
  const renderedTruncated = diff ? false : truncated;

  if (kind === 'markdown') {
    return <MarkdownPreview source={renderedContent} filePath={filePath} truncated={renderedTruncated} onConfirm={onAnnotation} />;
  }
  if (kind === 'html') {
    return <HtmlPreview html={renderedContent} filePath={filePath} truncated={renderedTruncated} onConfirm={onAnnotation} />;
  }
  return (
    <CodePreview
      sessionId={sessionId}
      filePath={filePath}
      content={renderedContent}
      oldText={diff ? diff.oldText : undefined}
      focusLine={focusLine}
      truncated={renderedTruncated}
      onConfirm={onAnnotation}
    />
  );
}

type ReviewPanelComponent = React.ComponentType<{
  reviewId: string;
  sessionId: string;
  onStatusChange?: (reviewId: string, status: SessionReviewStatus) => void;
  onBackToSession?: () => void;
}>;

/** Review 面板动态懒加载（monaco/Mermaid 同型 seam） */
function ReviewPanelLazy(props: {
  reviewId: string;
  sessionId: string;
  onStatusChange?: (reviewId: string, status: SessionReviewStatus) => void;
  onBackToSession?: () => void;
}) {
  const [Component, setComponent] = useState<ReviewPanelComponent | null>(null);
  useEffect(() => {
    let disposed = false;
    void import('./ReviewPanel').then((module: { ReviewPanel: ReviewPanelComponent }) => {
      if (!disposed) setComponent(() => module.ReviewPanel);
    });
    return () => {
      disposed = true;
    };
  }, []);
  if (!Component) {
    return <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="review-skeleton">加载中…</div>;
  }
  return <Component {...props} />;
}

type GitChangesPanelComponent = React.ComponentType<{
  sessionId: string;
  status: SessionGitStatusQuery['sessionGitStatus'] | null;
  statusLoading?: boolean;
  statusError?: string | null;
  readOnly?: boolean;
  onRefreshStatus?: () => void | Promise<unknown>;
  onOpenPrDetails?: () => void;
  managementUrlFallback?: string | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
  checkpointUnsupported?: boolean;
}>;

type PrDetailPanelComponent = React.ComponentType<{
  sessionId: string;
  readOnlyReason?: SessionReadOnlyReason | null;
  sessionStatus?: string;
  workspaceReadOnly?: boolean;
  managementUrlFallback?: string | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
}>;

/** 会话 PR 详情页签动态懒加载（仅打开 PR 页签时加载） */
function PrDetailPanelLazy(props: React.ComponentProps<PrDetailPanelComponent>) {
  const [Component, setComponent] = useState<PrDetailPanelComponent | null>(null);
  useEffect(() => {
    let disposed = false;
    void import('./PrDetailPanel').then((module: { default: PrDetailPanelComponent }) => {
      if (!disposed) setComponent(() => module.default);
    });
    return () => {
      disposed = true;
    };
  }, []);
  if (!Component) {
    return <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="pr-detail-skeleton">加载中…</div>;
  }
  return <Component {...props} />;
}

/** Git 变更面板动态懒加载（仅打开页签时加载） */
function GitChangesPanelLazy(props: React.ComponentProps<GitChangesPanelComponent>) {
  const [Component, setComponent] = useState<GitChangesPanelComponent | null>(null);
  useEffect(() => {
    let disposed = false;
    void import('./GitChangesPanel').then((module: { default: GitChangesPanelComponent }) => {
      if (!disposed) setComponent(() => module.default);
    });
    return () => {
      disposed = true;
    };
  }, []);
  if (!Component) {
    return <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="git-panel-skeleton">加载中…</div>;
  }
  return <Component {...props} />;
}

type AppPreviewComponent = React.ComponentType<AppPreviewProps>;

/** 应用预览面板动态懒加载（仅在打开 app 页签时加载） */
function AppPreviewLazy(props: AppPreviewProps) {
  const [Component, setComponent] = useState<AppPreviewComponent | null>(null);
  useEffect(() => {
    let disposed = false;
    void import('./AppPreview').then((module: { AppPreview: AppPreviewComponent }) => {
      if (!disposed) setComponent(() => module.AppPreview);
    });
    return () => {
      disposed = true;
    };
  }, []);
  if (!Component) {
    return (
      <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="app-preview-skeleton">
        应用预览加载中…
      </div>
    );
  }
  return <Component {...props} />;
}

type InteractiveTerminalPanelComponent = React.ComponentType<InteractiveTerminalPanelProps>;

/** 交互式终端面板动态懒加载（xterm 重量级依赖首屏不加载） */
function InteractiveTerminalPanelLazy(props: InteractiveTerminalPanelProps) {
  const [Component, setComponent] = useState<InteractiveTerminalPanelComponent | null>(null);
  useEffect(() => {
    let disposed = false;
    void import('../InteractiveTerminalPanel').then(
      (module: { InteractiveTerminalPanel: InteractiveTerminalPanelComponent }) => {
        if (!disposed) setComponent(() => module.InteractiveTerminalPanel);
      },
    );
    return () => {
      disposed = true;
    };
  }, []);
  if (!Component) {
    return (
      <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="terminal-skeleton">
        终端加载中…
      </div>
    );
  }
  return <Component {...props} />;
}
