import { ShieldAlert } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import CopyButton from './CopyButton';
import { authModeLabel } from '@/lib/automation-utils';

export interface WebhookSecretTarget {
  name: string;
  webhookUrl: string | null;
  authMode: string | null;
  signatureHeader: string | null;
}

export interface WebhookSecretOnceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: WebhookSecretTarget | null;
  /** 一次性明文密钥；关闭后父级必须立即清空，不得再次回显 */
  webhookSecret: string;
  mode?: 'create' | 'rotate';
  onAcknowledged?: () => void;
}

function buildCurlExample(
  url: string,
  authMode: string | null,
  signatureHeader: string | null,
): string {
  if (authMode === 'BEARER_TOKEN') {
    const header = signatureHeader || 'Authorization';
    const headerValue = header.toLowerCase() === 'authorization' ? 'Bearer <密钥>' : '<密钥>';
    return `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -H '${header}: ${headerValue}' \\\n  -d '{"message":"hello"}'`;
  }
  const header = signatureHeader || 'X-ZAG-Signature-256';
  return `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -H '${header}: sha256=<HMAC-SHA256 签名>' \\\n  -d '{"message":"hello"}'`;
}

/**
 * Webhook 密钥一次性展示弹窗：仅创建 Webhook 触发器或轮换密钥成功后弹出。
 * 密钥原文只展示一次；关闭后平台不再回读或展示。
 */
export default function WebhookSecretOnceDialog({
  open,
  onOpenChange,
  trigger,
  webhookSecret,
  mode = 'create',
  onAcknowledged,
}: WebhookSecretOnceDialogProps) {
  const url = trigger?.webhookUrl ?? '';
  const curlExample = buildCurlExample(
    url || '<入站地址>',
    trigger?.authMode ?? null,
    trigger?.signatureHeader ?? null,
  );

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) onAcknowledged?.();
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        className="min-w-0 grid-cols-1 sm:max-w-2xl"
        data-testid="webhook-secret-once-dialog"
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle className="min-w-0 wrap-anywhere">
            {mode === 'rotate' ? 'Webhook 密钥已轮换' : 'Webhook 触发器已创建'}
          </DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">
            {mode === 'rotate'
              ? `${trigger?.name ? `触发器「${trigger.name}」的` : ''}新密钥已立即生效，旧密钥已立即失效。请复制并妥善保存以下一次性密钥。`
              : trigger?.name
                ? `触发器「${trigger.name}」的入站地址与一次性密钥如下，请复制并妥善保存。`
                : '请复制并妥善保存以下入站地址与一次性密钥。'}
          </DialogDescription>
        </DialogHeader>

        <div
          role="alert"
          data-testid="webhook-secret-warning"
          className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5 text-sm text-warning-text"
        >
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 wrap-anywhere">
            密钥仅展示本次，关闭后将无法再次查看，请妥善保存。平台日志、执行历史与通知均不会包含密钥明文。
          </p>
        </div>

        <div className="min-w-0 space-y-4">
          <section className="min-w-0 space-y-1.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">入站接收地址</h3>
              <CopyButton
                value={url}
                ariaLabel="复制入站接收地址"
                testId="webhook-secret-copy-url"
              />
            </div>
            <p
              data-testid="webhook-secret-url"
              className="min-w-0 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground"
            >
              {url || '—'}
            </p>
          </section>

          <section className="min-w-0 space-y-1.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">Webhook 密钥</h3>
              <CopyButton
                value={webhookSecret}
                ariaLabel="复制 Webhook 密钥"
                testId="webhook-secret-copy-secret"
              />
            </div>
            <p
              data-testid="webhook-secret-value"
              className="min-w-0 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground"
            >
              {webhookSecret}
            </p>
            <p className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
              鉴权方式：{authModeLabel(trigger?.authMode) || '—'}
              {trigger?.authMode === 'BEARER_TOKEN'
                ? ` · 校验请求头 ${trigger?.signatureHeader || 'Authorization'}`
                : ` · 签名请求头 ${trigger?.signatureHeader || 'X-ZAG-Signature-256'}`}
            </p>
          </section>

          <section className="min-w-0 space-y-1.5">
            <h3 className="text-sm font-medium text-foreground">调用示例</h3>
            <pre
              data-testid="webhook-secret-curl"
              className="min-w-0 overflow-x-auto rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-muted-foreground"
            >
              {curlExample}
            </pre>
          </section>
        </div>

        <DialogFooter>
          <Button
            type="button"
            onClick={() => handleClose(false)}
            data-testid="webhook-secret-acknowledge"
          >
            我已妥善保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
