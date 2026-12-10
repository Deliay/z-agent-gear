import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import {
  CREATE_WEBHOOK_ENDPOINT,
  UPDATE_WEBHOOK_ENDPOINT,
} from '@/graphql/mutations';
import type {
  CreateWebhookEndpointMutation,
  NotificationCategoryValue,
  UpdateWebhookEndpointMutation,
  WebhookEndpointData,
  WebhookScopeValue,
} from '@/graphql/types';
import {
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_CATEGORY_ORDER,
  NOTIFICATION_COPY,
  WEBHOOK_SCOPE_LABELS,
} from '@/lib/notification-labels';
import { notificationErrorMessage } from '@/lib/notification-errors';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface WebhookEndpointDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** null = 新建 */
  endpoint: WebhookEndpointData | null
  /** 只读工作区：仅禁止选择 WORKSPACE 作用域；USER 级仍可创建 */
  workspaceReadOnly?: boolean
  onSaved: () => void
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** 新建/编辑 Webhook 弹窗；密钥仅写入不回显，编辑时留空表示不轮换。 */
export default function WebhookEndpointDialog({
  open,
  onOpenChange,
  endpoint,
  workspaceReadOnly = false,
  onSaved,
}: WebhookEndpointDialogProps) {
  const [createEndpoint, { loading: creating }] =
    useMutation<CreateWebhookEndpointMutation>(CREATE_WEBHOOK_ENDPOINT);
  const [updateEndpoint, { loading: updating }] =
    useMutation<UpdateWebhookEndpointMutation>(UPDATE_WEBHOOK_ENDPOINT);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [scope, setScope] = useState<WebhookScopeValue>('USER');
  const [eventCategories, setEventCategories] = useState<NotificationCategoryValue[]>([
    ...NOTIFICATION_CATEGORY_ORDER,
  ]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(endpoint?.name ?? '');
    setUrl(endpoint?.url ?? '');
    setSecret('');
    setScope(endpoint?.scope ?? 'USER');
    setEventCategories(endpoint ? [...endpoint.eventCategories] : [...NOTIFICATION_CATEGORY_ORDER]);
    setError(null);
  }, [open, endpoint]);

  const toggleCategory = (category: NotificationCategoryValue, checked: boolean) => {
    setEventCategories((prev) =>
      checked ? [...new Set([...prev, category])] : prev.filter((item) => item !== category),
    );
  };

  const submitting = creating || updating;

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName) {
      setError(NOTIFICATION_COPY.webhookNameInvalid);
      return;
    }
    if (!isValidHttpUrl(trimmedUrl)) {
      setError(NOTIFICATION_COPY.webhookUrlInvalid);
      return;
    }
    if (eventCategories.length === 0) {
      setError(NOTIFICATION_COPY.webhookNoCategory);
      return;
    }
    if (!endpoint && (secret.length < 6 || secret.length > 128)) {
      setError(NOTIFICATION_COPY.webhookSecretInvalid);
      return;
    }
    if (endpoint && secret.length > 0 && (secret.length < 6 || secret.length > 128)) {
      setError(NOTIFICATION_COPY.webhookSecretInvalid);
      return;
    }

    setError(null);
    try {
      if (endpoint) {
        await updateEndpoint({
          variables: {
            id: endpoint.id,
            input: {
              name: trimmedName,
              url: trimmedUrl,
              eventCategories,
              enabled: endpoint.enabled,
              ...(secret ? { secret } : {}),
            },
          },
        });
        toast.success(NOTIFICATION_COPY.webhookUpdated);
      } else {
        await createEndpoint({
          variables: {
            input: {
              scope,
              name: trimmedName,
              url: trimmedUrl,
              secret,
              eventCategories,
            },
          },
        });
        toast.success(NOTIFICATION_COPY.webhookCreated);
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(notificationErrorMessage(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{endpoint ? '编辑 Webhook' : '新建 Webhook'}</DialogTitle>
          <DialogDescription>
            配置回调地址与共享密钥，平台按 HMAC-SHA256 签名外发事件摘要。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="webhook-name">{NOTIFICATION_COPY.webhookName}</Label>
            <Input
              id="webhook-name"
              aria-label={NOTIFICATION_COPY.webhookName}
              value={name}
              placeholder={NOTIFICATION_COPY.webhookNamePlaceholder}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="webhook-url">{NOTIFICATION_COPY.webhookUrl}</Label>
            <Input
              id="webhook-url"
              aria-label={NOTIFICATION_COPY.webhookUrl}
              value={url}
              placeholder={NOTIFICATION_COPY.webhookUrlPlaceholder}
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="webhook-secret">{NOTIFICATION_COPY.webhookSecret}</Label>
            <Input
              id="webhook-secret"
              aria-label={NOTIFICATION_COPY.webhookSecret}
              type="password"
              value={secret}
              placeholder={NOTIFICATION_COPY.webhookSecretPlaceholder}
              onChange={(event) => setSecret(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {endpoint ? NOTIFICATION_COPY.webhookSecretKeepHint : '密钥加密保存，创建后不可回读。'}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="webhook-scope">{NOTIFICATION_COPY.webhookScope}</Label>
            <select
              id="webhook-scope"
              aria-label={NOTIFICATION_COPY.webhookScope}
              className="h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
              value={scope}
              disabled={Boolean(endpoint)}
              onChange={(event) => setScope(event.target.value as WebhookScopeValue)}
            >
              <option value="USER">{WEBHOOK_SCOPE_LABELS.USER}</option>
              <option value="WORKSPACE" disabled={workspaceReadOnly}>
                {WEBHOOK_SCOPE_LABELS.WORKSPACE}
              </option>
            </select>
          </div>

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium text-foreground">
              {NOTIFICATION_COPY.webhookCategories}
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {NOTIFICATION_CATEGORY_ORDER.map((category) => (
                <label
                  key={category}
                  className="flex min-w-0 items-center gap-2 rounded-lg border p-2 text-sm"
                >
                  <Checkbox
                    aria-label={NOTIFICATION_CATEGORY_LABELS[category]}
                    checked={eventCategories.includes(category)}
                    onCheckedChange={(checked) => toggleCategory(category, checked === true)}
                  />
                  <span className="min-w-0">{NOTIFICATION_CATEGORY_LABELS[category]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {error ? (
            <p className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-text">{error}</p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={submitting} onClick={() => void handleSubmit()}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
