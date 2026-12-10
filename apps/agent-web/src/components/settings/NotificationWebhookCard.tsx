import { useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import {
  DELETE_WEBHOOK_ENDPOINT,
  TEST_WEBHOOK_ENDPOINT,
  UPDATE_WEBHOOK_ENDPOINT,
} from '@/graphql/mutations';
import type {
  DeleteWebhookEndpointMutation,
  TestWebhookEndpointMutation,
  UpdateWebhookEndpointMutation,
  WebhookEndpointData,
} from '@/graphql/types';
import {
  categoryLabel,
  deliveryStatusLabel,
  NOTIFICATION_COPY,
  WEBHOOK_DELIVERY_STATUS_TONE,
  WEBHOOK_SCOPE_LABELS,
} from '@/lib/notification-labels';
import { notificationErrorMessage } from '@/lib/notification-errors';
import { formatDateTime } from '@/lib/format';
import { useWorkspaceAccess } from '@/stores/workspace';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import WebhookEndpointDialog from './WebhookEndpointDialog';

interface NotificationWebhookCardProps {
  webhooks: WebhookEndpointData[]
  readOnly?: boolean
  onRefresh: () => void
}

/** Webhook 列表与操作：启停、测试、编辑、删除（二次确认）。 */
export default function NotificationWebhookCard({
  webhooks,
  readOnly = false,
  onRefresh,
}: NotificationWebhookCardProps) {
  const { readOnly: workspaceReadOnly } = useWorkspaceAccess();
  const isReadOnly = readOnly || workspaceReadOnly;
  const [updateEndpoint] = useMutation<UpdateWebhookEndpointMutation>(UPDATE_WEBHOOK_ENDPOINT);
  const [deleteEndpoint] = useMutation<DeleteWebhookEndpointMutation>(DELETE_WEBHOOK_ENDPOINT);
  const [testEndpoint] = useMutation<TestWebhookEndpointMutation>(TEST_WEBHOOK_ENDPOINT);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<WebhookEndpointData | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WebhookEndpointData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (endpoint: WebhookEndpointData) => {
    setEditing(endpoint);
    setDialogOpen(true);
  };

  const handleToggle = async (endpoint: WebhookEndpointData, enabled: boolean) => {
    setBusyId(endpoint.id);
    try {
      await updateEndpoint({ variables: { id: endpoint.id, input: { enabled } } });
      onRefresh();
    } catch (error) {
      toast.error(notificationErrorMessage(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      await deleteEndpoint({ variables: { id: deleteTarget.id } });
      toast.success(NOTIFICATION_COPY.webhookDeleted);
      setDeleteTarget(null);
      onRefresh();
    } catch (error) {
      toast.error(notificationErrorMessage(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (endpoint: WebhookEndpointData) => {
    setBusyId(endpoint.id);
    try {
      const { data } = await testEndpoint({ variables: { id: endpoint.id } });
      const result = data?.testWebhookEndpoint;
      if (result?.success) {
        toast.success(
          `测试成功（HTTP ${result.statusCode ?? '-'}，${result.durationMs}ms）`,
        );
      } else {
        toast.error(
          `测试失败${result?.statusCode ? `（HTTP ${result.statusCode}）` : ''}：${
            result?.error ?? '接收方未返回成功'
          }`,
        );
      }
    } catch (error) {
      toast.error(notificationErrorMessage(error));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card data-testid="notification-webhook-card">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>{NOTIFICATION_COPY.webhookTitle}</CardTitle>
          <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.webhookDescription}</p>
        </div>
        <Button size="sm" variant="outline" onClick={openCreate}>
          <Plus className="size-4" aria-hidden="true" />
          {NOTIFICATION_COPY.webhookCreate}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {isReadOnly ? (
          <p className="rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
            {NOTIFICATION_COPY.webhookReadOnly}
          </p>
        ) : null}

        {webhooks.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center">
            <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.webhookEmpty}</p>
          </div>
        ) : (
          <ul className="space-y-3">
            {webhooks.map((endpoint) => {
              const busy = busyId === endpoint.id;
              // 只读门控只作用于工作区级：USER 级 Webhook 始终由本人管理（后端同口径）
              const rowReadOnly = isReadOnly && endpoint.scope === 'WORKSPACE';
              return (
                <li
                  key={endpoint.id}
                  data-testid={`webhook-item-${endpoint.id}`}
                  className="min-w-0 rounded-lg border p-3"
                >
                  <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 break-all text-sm font-medium text-foreground">
                          {endpoint.name}
                        </span>
                        <Badge variant="outline">{WEBHOOK_SCOPE_LABELS[endpoint.scope]}</Badge>
                        {rowReadOnly ? <Badge variant="secondary">只读</Badge> : null}
                        {endpoint.lastDeliveryStatus ? (
                          <Badge variant={WEBHOOK_DELIVERY_STATUS_TONE[endpoint.lastDeliveryStatus]}>
                            {deliveryStatusLabel(endpoint.lastDeliveryStatus)}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="min-w-0 break-all text-xs text-muted-foreground">{endpoint.url}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {endpoint.eventCategories.map((category) => (
                          <Badge key={category} variant="secondary" size="sm">
                            {categoryLabel(category)}
                          </Badge>
                        ))}
                      </div>
                      <p className="text-xs tabular-nums text-muted-foreground">
                        {NOTIFICATION_COPY.webhookLastDelivery}：
                        {endpoint.lastDeliveryAt
                          ? formatDateTime(endpoint.lastDeliveryAt)
                          : NOTIFICATION_COPY.webhookNoDelivery}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <div className="flex items-center gap-2">
                        <Switch
                          aria-label={`启用 ${endpoint.name}`}
                          checked={endpoint.enabled}
                          disabled={rowReadOnly || busy}
                          onCheckedChange={(checked) => void handleToggle(endpoint, checked === true)}
                        />
                        <span className="text-xs text-muted-foreground">
                          {endpoint.enabled ? '已启用' : '已停用'}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleTest(endpoint)}
                      >
                        {NOTIFICATION_COPY.webhookTest}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={rowReadOnly || busy}
                        onClick={() => openEdit(endpoint)}
                      >
                        {NOTIFICATION_COPY.webhookEdit}
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={rowReadOnly || busy}
                        onClick={() => setDeleteTarget(endpoint)}
                      >
                        {NOTIFICATION_COPY.webhookDelete}
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <WebhookEndpointDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        endpoint={editing}
        workspaceReadOnly={isReadOnly}
        onSaved={onRefresh}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={NOTIFICATION_COPY.webhookDeleteTitle}
        description={NOTIFICATION_COPY.webhookDeleteDescription}
        confirmLabel="确认"
        loading={Boolean(deleteTarget && busyId === deleteTarget.id)}
        onConfirm={handleDelete}
      />
    </Card>
  );
}
