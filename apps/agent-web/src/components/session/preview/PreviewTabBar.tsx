/* eslint-disable react-refresh/only-export-components -- 状态色映射常量与组件同文件共享（既有口径） */
import type { PreviewTab } from '../../../stores/preview';
import type { SessionReviewData } from '../../../graphql/preview';

/**
 * 预览区标签栏（提案 §5.2 实现点 6）：常开（pinned）/ 共享预览（预览语义）/
 * Review 标签；Review 图标四态色（PENDING 黄 / APPROVED 绿 / REJECTED 红 /
 * COMMENTED·CANCELLED 灰）。
 */

export const REVIEW_STATUS_CLASSES: Record<SessionReviewData['status'], string> = {
  PENDING: 'text-warning-text',
  APPROVED: 'text-success-text',
  REJECTED: 'text-destructive-text',
  COMMENTED: 'text-muted-foreground',
  CANCELLED: 'text-muted-foreground italic',
};

export interface PreviewTabBarProps {
  tabs: PreviewTab[];
  activeTabId: string | null;
  reviewStatuses: Record<string, SessionReviewData['status']>;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
}

function tabLabel(tab: PreviewTab): string {
  // Review 标签对齐 Stitch「变更审查」语义；reviewId 仅作内部锚点，不暴露给用户
  if (tab.kind === 'review') return '变更审查';
  const name = tab.filePath.split('/').pop() ?? tab.filePath;
  return name;
}

export function PreviewTabBar({ tabs, activeTabId, reviewStatuses, onActivate, onClose }: PreviewTabBarProps) {
  if (tabs.length === 0) return null;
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
              aria-label="关闭标签"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
