import { useEffect, useRef, useState } from 'react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

export interface WorkgroupMemberDestroyDialogProps {
  open: boolean;
  /** 目标成员；关闭时可为 null */
  member: WorkgroupMemberData | null;
  onOpenChange: (open: boolean) => void;
  /**
   * 提交销毁：失败时抛出 Error，弹窗就地展示服务端文案且不关闭。
   */
  onConfirm: () => Promise<void>;
}

/**
 * 成员销毁二次确认弹窗（#765 / PRD 功能点 7）。
 *
 * - 明确风险：立即停止工作、会话转只读回看、**不删除工作副本**；
 * - 提交中禁用取消与确认，重复点击只生效一次；
 * - 失败逐字展示服务端文案（GraphQL `WorkgroupError`）。
 */
export default function WorkgroupMemberDestroyDialog({
  open,
  member,
  onOpenChange,
  onConfirm,
}: WorkgroupMemberDestroyDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, member?.id]);

  const handleConfirm = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '销毁失败，请重试');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const slug = member?.slug ?? '';
  const subject = member?.subject?.trim() || slug;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="workgroup-member-destroy-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>销毁成员</DialogTitle>
          <DialogDescription>
            确认销毁 {subject ? `「${subject}」` : '该成员'}（@{slug}）？销毁将立即停止其工作、
            关闭会话并保留只读回看；不会删除其工作副本（可在 Worktrees 页签按既有流程清理）。
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p
            role="alert"
            data-testid="workgroup-member-destroy-error"
            className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          >
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="workgroup-member-destroy-submit"
            aria-busy={submitting}
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '销毁中…' : '确认销毁'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
