import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { GET_QUEUED_PROMPT } from '../../graphql/queries';
import type {
  GetQueuedPromptQuery,
  QueuedPromptData,
  QueuedPromptPartData,
} from '../../graphql/types';
import type { PromptPartInput } from '../../graphql/generated/schema';

interface QueuedPromptEditDialogProps {
  open: boolean;
  sessionId: string;
  prompt: QueuedPromptData | null;
  onOpenChange: (open: boolean) => void;
  /**
   * 保存：`parts` 缺省=保留非文本片段仅重建文本；显式 `[]`=清空全部片段走纯文本
   * （对齐契约 `updateQueuedPrompt` 覆盖/保留语义）。返回 true 表示保存成功。
   */
  onSave: (content: string, parts: PromptPartInput[] | undefined) => Promise<boolean>;
}

const PART_TYPE_LABELS: Record<string, string> = {
  image: '图片',
  audio: '音频',
  resource: '资源',
  resource_link: '资源链接',
};

function partDescription(part: QueuedPromptPartData): string {
  const pieces: string[] = [PART_TYPE_LABELS[part.type] ?? part.type];
  const name = part.name ?? part.title ?? part.uri ?? part.description;
  if (name) pieces.push(name);
  if (typeof part.size === 'number' && part.size > 0) {
    pieces.push(`${Math.max(1, Math.round(part.size / 1024))} KB`);
  }
  return pieces.join(' · ');
}

/**
 * 编辑待发消息（T-PQW5）。
 *
 * 打开时经 `queuedPrompt` 单条 Query 拉取全量 `parts`（含 base64 data，
 * 摘要投影中非文本块 data 为 null）；默认保存仅提交 `content`（服务端保留
 * 非文本片段并重建文本）；勾选「移除全部附件」时显式提交 `parts: []`。
 */
export default function QueuedPromptEditDialog({
  open,
  sessionId,
  prompt,
  onOpenChange,
  onSave,
}: QueuedPromptEditDialogProps) {
  const [content, setContent] = useState('');
  const [removeAttachments, setRemoveAttachments] = useState(false);
  const [saving, setSaving] = useState(false);

  const { data, loading, error } = useQuery<GetQueuedPromptQuery>(GET_QUEUED_PROMPT, {
    variables: { sessionId, queuedPromptId: prompt?.id ?? '' },
    skip: !open || !prompt?.id,
    // no-cache：单条队列项全量读取（含 base64）不得写入 Apollo 规范化缓存，
    // 否则会广播 GET_SESSION 并以旧成员集合覆盖 SSE 实时队列（P1 返工）
    fetchPolicy: 'no-cache',
  });

  const fullPrompt = data?.queuedPrompt ?? null;
  const attachments = useMemo(
    () => (fullPrompt?.parts ?? prompt?.parts ?? []).filter((part) => part.type !== 'text'),
    [fullPrompt, prompt],
  );

  useEffect(() => {
    if (!open) return;
    const source = fullPrompt ?? prompt;
    setContent(source?.content ?? '');
    setRemoveAttachments(false);
  }, [open, fullPrompt, prompt]);

  const trimmed = content.trim();
  // 仅附件项允许留空文本保存（parts 缺省保留非文本片段）；移除全部附件时必须提供文本
  const canSave = !saving && !loading && (trimmed !== '' || (attachments.length > 0 && !removeAttachments));

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const parts: PromptPartInput[] | undefined = removeAttachments && attachments.length > 0
        ? []
        : undefined;
      const ok = await onSave(trimmed, parts);
      if (ok) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="queued-prompt-edit-dialog">
        <DialogHeader>
          <DialogTitle>编辑待发消息</DialogTitle>
          <DialogDescription>
            保存后该条仍按原顺序排队；也可在队列栏直接删除或转为立即纠偏。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label className="block text-xs text-muted-foreground" htmlFor="queued-prompt-edit-content">
            消息内容
          </label>
          <textarea
            id="queued-prompt-edit-content"
            data-testid="queued-prompt-edit-content"
            className="min-h-24 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring/20"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            disabled={loading || !open}
            placeholder="输入待发消息内容"
          />
          {loading && <p className="text-xs text-muted-foreground">正在加载完整内容…</p>}
          {error && <p className="text-xs text-destructive-text">加载失败，请重试</p>}
          {attachments.length > 0 && !removeAttachments && (
            <p className="text-xs text-muted-foreground">文本可留空，保留附件即可保存。</p>
          )}
          {attachments.length > 0 && (
            <div className="space-y-1" data-testid="queued-prompt-edit-attachments">
              <p className="text-xs text-muted-foreground">附件</p>
              <div className="flex flex-wrap gap-1">
                {attachments.map((part, index) => (
                  <span
                    key={`attachment-${index}`}
                    className="max-w-full truncate rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground"
                    data-testid="queued-prompt-edit-attachment"
                    data-part-type={part.type}
                  >
                    {partDescription(part)}
                  </span>
                ))}
              </div>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={removeAttachments}
                  onChange={(event) => setRemoveAttachments(event.target.checked)}
                  data-testid="queued-prompt-edit-remove-attachments"
                />
                移除全部附件，仅保留文本
              </label>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          <Button onClick={() => void handleSave()} disabled={!canSave} data-testid="queued-prompt-edit-save">
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
