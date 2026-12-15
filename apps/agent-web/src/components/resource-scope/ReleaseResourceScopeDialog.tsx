import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';

export interface ReleaseResourceScopeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 资源类型文案：工作流 / 工作组 */
  resourceLabel?: string;
  resourceName: string;
  resourceUnreleased: boolean;
  archiving?: boolean;
  /** 快捷「立即释放资源」：仅在归档确认流程内使用，不自动触发归档 */
  onReleaseResource: () => void | Promise<void>;
  /** 仍要归档（不自动释放资源） */
  onConfirm: () => void | Promise<void>;
}

/**
 * 归档确认弹窗（工作流实例）：
 * - `resourceUnreleased=true` 展示「资源未释放」提醒与快捷「立即释放资源」入口；
 * - 仍可选择「仍要归档」，归档不自动释放资源；不改变其他操作无提醒规则。
 */
export default function ReleaseResourceScopeDialog({
  open,
  onOpenChange,
  resourceLabel = '工作流',
  resourceName,
  resourceUnreleased,
  archiving = false,
  onReleaseResource,
  onConfirm,
}: ReleaseResourceScopeDialogProps) {
  const [releasing, setReleasing] = useState(false);

  const handleQuickRelease = async () => {
    if (releasing) return;
    setReleasing(true);
    try {
      await onReleaseResource();
    } catch {
      // 错误由调用方 toast/就地提示；弹窗保持打开以保留归档确认
    } finally {
      setReleasing(false);
    }
  };

  const description = resourceUnreleased
    ? `该${resourceLabel}仍有未释放资源。归档不会自动释放资源；可先立即释放，或仍要归档并在归档后手动释放。`
    : `归档仅把${resourceLabel}移入已归档分组，不影响数据。`;

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`归档${resourceLabel}「${resourceName}」？`}
      description={description}
      confirmLabel={archiving ? '归档中…' : resourceUnreleased ? '仍要归档' : '确认归档'}
      loading={archiving}
      confirmDisabled={releasing}
      onConfirm={onConfirm}
    >
      {resourceUnreleased && (
        <div
          data-testid="archive-resource-unreleased-reminder"
          className="min-w-0 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning-text"
        >
          <p className="min-w-0 wrap-anywhere font-medium">
            该{resourceLabel}仍有未释放的后台进程/服务、子流程或网关资源
          </p>
          <div className="mt-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="archive-quick-release"
              disabled={releasing || archiving}
              onClick={() => void handleQuickRelease()}
            >
              {releasing ? '释放中…' : '立即释放资源'}
            </Button>
          </div>
        </div>
      )}
    </ConfirmDialog>
  );
}
