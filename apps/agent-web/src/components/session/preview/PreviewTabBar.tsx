import type { PreviewTab } from '../../../stores/preview';
import type { SessionReviewStatus } from '../../../graphql/preview';
import { AppWindow, GitBranch, GitPullRequest } from 'lucide-react';
import { REVIEW_STATUS_CLASSES } from './review-status';

/**
 * 预览区标签栏（提案 §5.2 实现点 6）：常开（pinned）/ 共享预览（预览语义）/
 * Review 标签；Review 图标四态色（PENDING 黄 / APPROVED 绿 / REJECTED 红 /
 * COMMENTED·CANCELLED 灰）。状态色单一来源见 `./review-status`（侧边栏共用）。
 */

export { REVIEW_STATUS_CLASSES };

export interface PreviewTabBarProps {
  tabs: PreviewTab[];
  activeTabId: string | null;
  reviewStatuses: Record<string, SessionReviewStatus>;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  /** 新建终端（仅在存在终端 Tab 时渲染，上限 2 时置灰） */
  onNewTerminal?: () => void;
  /** 已达单会话 2 个终端上限 */
  terminalLimitReached?: boolean;
}

function tabLabel(tab: PreviewTab): string {
  // Review 标签对齐 Stitch「变更审查」语义，并以会话内稳定序号区分多个评审
  if (tab.kind === 'review') return `变更审查 #${tab.reviewOrdinal}`;
  if (tab.kind === 'git') return 'Git 变更';
  if (tab.kind === 'pr') return 'PR';
  // 终端 Tab 使用独立序号标题（终端 1 / 终端 2）
  if (tab.kind === 'terminal') return tab.title;
  if (tab.kind === 'app') return tab.gatewayName ? `应用预览 · ${tab.gatewayName}` : '应用预览';
  const name = tab.filePath.split('/').pop() ?? tab.filePath;
  return name;
}

export function PreviewTabBar({ tabs, activeTabId, reviewStatuses, onActivate, onClose, onNewTerminal, terminalLimitReached }: PreviewTabBarProps) {
  if (tabs.length === 0) return null;
  const hasTerminalTab = tabs.some((tab) => tab.kind === 'terminal');
  const newTerminalDisabledReason = terminalLimitReached ? '当前会话最多同时开启 2 个终端' : undefined;
  return (
    <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-card/50 px-2 py-1.5" data-testid="preview-tab-bar">
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        return (
          <div
            key={tab.id}
            className={`flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${isActive ? 'bg-muted font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'}`}
            data-testid="preview-tab"
            data-active={isActive}
            data-tab-kind={tab.kind}
          >
            <button type="button" className="inline-flex min-w-0 items-center gap-1.5 truncate" onClick={() => onActivate(tab.id)}>
              {tab.kind === 'file' && isActive && (
                <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
              )}
              {tab.kind === 'git' && <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />}
              {tab.kind === 'app' && <AppWindow className="size-3.5 shrink-0" aria-hidden="true" />}
              {tab.kind === 'pr' && <GitPullRequest className="size-3.5 shrink-0" aria-hidden="true" />}
              {tab.kind === 'review' && (
                <span
                  className={REVIEW_STATUS_CLASSES[reviewStatuses[tab.reviewId] ?? 'PENDING']}
                  data-testid="review-tab-status"
                  data-review-status={reviewStatuses[tab.reviewId] ?? 'PENDING'}
                >
                  ●
                </span>
              )}
              <span>{tabLabel(tab)}</span>
              {tab.kind === 'file' && tab.pinned && <span className="text-xs text-muted-foreground">常开</span>}
              {tab.kind === 'file' && !tab.pinned && <span className="text-xs text-muted-foreground">预览</span>}
            </button>
            <button
              type="button"
              className="text-muted-foreground transition-colors hover:text-destructive-text"
              onClick={() => onClose(tab.id)}
              data-testid="preview-tab-close"
              aria-label={`关闭${tabLabel(tab)}`}
            >
              ×
            </button>
          </div>
        );
      })}
      {onNewTerminal && hasTerminalTab && (
        <button
          type="button"
          className={`flex size-6 shrink-0 items-center justify-center rounded-md text-sm transition-colors ${
            terminalLimitReached
              ? 'cursor-not-allowed text-muted-foreground/50'
              : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
          }`}
          aria-label="新建终端"
          aria-disabled={terminalLimitReached || undefined}
          title={newTerminalDisabledReason ?? '新建终端'}
          data-testid="preview-new-terminal"
          onClick={() => {
            if (!terminalLimitReached) onNewTerminal();
          }}
        >
          +
        </button>
      )}
    </div>
  );
}
