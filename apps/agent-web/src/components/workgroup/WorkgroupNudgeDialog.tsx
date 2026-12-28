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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

const NOTE_MAX_LENGTH = 500;

export interface WorkgroupNudgeDialogProps {
  open: boolean;
  /** 目标成员；关闭时可为 null */
  member: WorkgroupMemberData | null;
  onOpenChange: (open: boolean) => void;
  /**
   * 提交催促：note 为单行化后的可选备注（空备注传 undefined）。
   * 失败时抛出 Error，弹窗就地展示服务端文案且不关闭。
   */
  onConfirm: (note?: string) => Promise<void>;
}

/**
 * 一键催促备注弹窗（#761 / PRD 功能点 5，D14）。
 *
 * - 备注可选、单行化、≤500 字；
 * - 提交中互斥（重复点击只提交一次），成功后关闭并由父级刷新；
 * - 失败逐字展示服务端文案（GraphQL `WorkgroupError`）。
 */
export default function WorkgroupNudgeDialog({
  open,
  member,
  onOpenChange,
  onConfirm,
}: WorkgroupNudgeDialogProps) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  // 每次打开（或切换成员）重置草稿与错误，避免带上一次备注
  useEffect(() => {
    if (!open) return;
    setNote('');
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
      await onConfirm(note.trim() ? note.trim() : undefined);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '催促失败，请重试');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const slug = member?.slug ?? '';
  const subject = member?.subject?.trim() || slug;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="workgroup-nudge-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>催促继续</DialogTitle>
          <DialogDescription>
            向 {subject ? `「${subject}」` : '该成员'}（@{slug}）发送一条催促消息，并复位其停滞周期。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="workgroup-nudge-note">备注（可选）</Label>
          <Textarea
            id="workgroup-nudge-note"
            data-testid="workgroup-nudge-note"
            value={note}
            maxLength={NOTE_MAX_LENGTH}
            rows={3}
            placeholder="例如：请继续补充测试并汇报进展"
            onChange={(event) => {
              // 备注单行化：换行替换为空格，避免注入多行系统消息
              setNote(event.target.value.replace(/[\r\n]+/g, ' ').slice(0, NOTE_MAX_LENGTH));
            }}
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground">
            最多 {NOTE_MAX_LENGTH} 字，可留空使用默认催促文案。
          </p>
        </div>

        {error && (
          <p
            role="alert"
            data-testid="workgroup-nudge-error"
            className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          >
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button
            type="button"
            className="min-h-11"
            data-testid="workgroup-nudge-submit"
            aria-busy={submitting}
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '催促中…' : '发送催促'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
