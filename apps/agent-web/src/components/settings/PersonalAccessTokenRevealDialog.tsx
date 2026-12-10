import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import type { CreatePersonalAccessTokenPayloadData } from '@/graphql/types';
import { maskToken } from '@/lib/pat';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';

interface PersonalAccessTokenRevealDialogProps {
  open: boolean;
  /** 仅创建成功时存在；父级关闭即清空（令牌原文不可恢复） */
  payload: CreatePersonalAccessTokenPayloadData | null;
  onOpenChange: (open: boolean) => void;
  onOpenGuide: () => void;
}

/**
 * 令牌创建成功弹窗：`rawToken` 仅此一次展示（提案 §5.5）。
 *
 * 关闭后父级清空 payload，列表只保留 `tokenPrefix` 前缀预览，无任何找回路径。
 */
export default function PersonalAccessTokenRevealDialog({
  open,
  payload,
  onOpenChange,
  onOpenGuide,
}: PersonalAccessTokenRevealDialogProps) {
  const copyToken = async () => {
    if (!payload) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(payload.rawToken);
      toast.success('令牌已复制');
    } catch {
      toast.error('复制失败，请手动选择令牌原文复制');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0" data-testid="pat-reveal-dialog">
        <DialogHeader>
          <DialogTitle>令牌创建成功</DialogTitle>
          <DialogDescription>请立即复制并妥善保存令牌原文。</DialogDescription>
        </DialogHeader>

        {payload && (
          <div className="min-w-0 space-y-4">
            <p className="rounded-md border border-warning/30 bg-warning/15 p-2 text-xs text-warning-text">
              仅此一次展示：关闭后只能看到前缀预览，丢失需撤销并重新创建。
            </p>
            <div className="min-w-0 space-y-2">
              <Label htmlFor="pat-raw-token">令牌原文</Label>
              <div className="flex min-w-0 items-start gap-2">
                <code
                  id="pat-raw-token"
                  data-testid="pat-raw-token"
                  className="min-w-0 flex-1 break-all rounded-md bg-muted px-2 py-1.5 text-xs text-foreground"
                >
                  {payload.rawToken}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="复制令牌"
                  onClick={() => void copyToken()}
                >
                  <Copy className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                  复制
                </Button>
              </div>
            </div>
            <p className="break-words text-xs text-muted-foreground">
              名称：{payload.token.name} · 前缀：{maskToken(payload.token.tokenPrefix)}
            </p>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onOpenGuide}>
            接入配置
          </Button>
          <Button type="button" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
