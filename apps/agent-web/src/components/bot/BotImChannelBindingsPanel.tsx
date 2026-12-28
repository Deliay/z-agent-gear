import { useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Plus, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  DELETE_BOT_IM_CHANNEL_BINDING,
  GET_BOT_IM_CHANNEL_BINDINGS,
  GET_IM_BINDABLE_APPS,
  TEST_BOT_IM_CHANNEL_BINDING,
  UPDATE_BOT_IM_CHANNEL_BINDING,
} from '@/graphql/im';
import type {
  BotData,
  BotImChannelBindingData,
  DeleteBotImChannelBindingMutation,
  GetBotImChannelBindingsQuery,
  GetImBindableAppsQuery,
  ImBindableAppData,
  ImChannelTestResultData,
  TestBotImChannelBindingMutation,
  UpdateBotImChannelBindingMutation,
} from '@/graphql/types';
import { formatDateTime } from '@/lib/format';
import { imErrorMessage } from '@/lib/im-errors';
import {
  formatImChannelTestResult,
  isImRedactionForced,
  type ImTestResultPresentation,
} from '@/lib/im-form';
import {
  imPlatformLabel,
  imRouteTypeLabel,
} from '@/lib/im-labels';
import BotImChannelBindingDialog from './BotImChannelBindingDialog';

const EMPTY_APPS: ImBindableAppData[] = [];
const EMPTY_BINDINGS: BotImChannelBindingData[] = [];

export interface BotImChannelBindingsPanelProps {
  bot: BotData;
  readOnly?: boolean;
}

/**
 * Bot 详情页「绑定 IM 频道」标签页（PRD 3.4 / 提案 §5.7）。
 *
 * - `botImChannelBindings(botId)` 列表 + `imBindableApps` 供新增选择（公开字段，不要求管理员）；
 * - 启停/测试/编辑/删除（二次确认）；只读工作区禁用全部写操作并展示只读提示；
 * - `loading && !data` 骨架，错误内联重试，空态引导。
 */
export default function BotImChannelBindingsPanel({
  bot,
  readOnly = false,
}: BotImChannelBindingsPanelProps) {
  const {
    data: bindingsData,
    loading: bindingsLoading,
    error: bindingsError,
    refetch: refetchBindings,
  } = useQuery<GetBotImChannelBindingsQuery>(GET_BOT_IM_CHANNEL_BINDINGS, {
    variables: { botId: bot.id },
    fetchPolicy: 'cache-and-network',
  });
  const {
    data: appsData,
    loading: appsLoading,
    error: appsError,
    refetch: refetchApps,
  } = useQuery<GetImBindableAppsQuery>(GET_IM_BINDABLE_APPS, {
    fetchPolicy: 'cache-and-network',
  });

  const [updateBinding] = useMutation<UpdateBotImChannelBindingMutation>(
    UPDATE_BOT_IM_CHANNEL_BINDING,
  );
  const [deleteBinding, deleteState] = useMutation<DeleteBotImChannelBindingMutation>(
    DELETE_BOT_IM_CHANNEL_BINDING,
  );
  const [testBinding] = useMutation<TestBotImChannelBindingMutation>(
    TEST_BOT_IM_CHANNEL_BINDING,
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<BotImChannelBindingData | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BotImChannelBindingData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ImTestResultPresentation>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const bindings = bindingsData?.botImChannelBindings ?? EMPTY_BINDINGS;
  const apps = appsData?.imBindableApps ?? EMPTY_APPS;
  const appsLoaded = Boolean(appsData);
  const availableAppIds = new Set(apps.map((app) => app.appConnectionId));

  const refresh = async () => {
    await refetchBindings();
  };

  const openCreate = () => {
    if (readOnly) return;
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (binding: BotImChannelBindingData) => {
    if (readOnly) return;
    setEditing(binding);
    setDialogOpen(true);
  };

  const handleToggle = async (binding: BotImChannelBindingData, enabled: boolean) => {
    if (readOnly) return;
    setActionError(null);
    setActionNotice(null);
    setBusyId(binding.id);
    try {
      const result = await updateBinding({
        variables: { id: binding.id, input: { enabled } },
      });
      if (!result.data?.updateBotImChannelBinding) {
        setActionError('更新频道绑定状态失败，请稍后重试');
        return;
      }
      await refresh();
    } catch (error) {
      setActionError(imErrorMessage(error, '更新频道绑定状态失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (binding: BotImChannelBindingData) => {
    if (readOnly) return;
    setActionError(null);
    setActionNotice(null);
    setBusyId(binding.id);
    try {
      const result = await testBinding({ variables: { id: binding.id } });
      const payload: ImChannelTestResultData | null =
        result.data?.testBotImChannelBinding ?? null;
      if (!payload) {
        setActionError('测试消息发送失败，请稍后重试');
        return;
      }
      setTestResults((prev) => ({
        ...prev,
        [binding.id]: formatImChannelTestResult(payload),
      }));
    } catch (error) {
      setActionError(imErrorMessage(error, '测试消息发送失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || readOnly) return;
    setActionError(null);
    setActionNotice(null);
    setBusyId(deleteTarget.id);
    try {
      const result = await deleteBinding({ variables: { id: deleteTarget.id } });
      if (result.data?.deleteBotImChannelBinding === false) {
        setDeleteTarget(null);
        setActionError('删除频道绑定失败，请稍后重试');
        return;
      }
      setDeleteTarget(null);
      setActionNotice('IM 频道绑定已删除');
      await refresh();
    } catch (error) {
      setDeleteTarget(null);
      setActionError(imErrorMessage(error, '删除频道绑定失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  if (bindingsLoading && !bindingsData) {
    return (
      <div data-testid="bot-im-bindings-skeleton" className="space-y-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  if (bindingsError && !bindingsData) {
    return (
      <div
        className="rounded-lg border border-border bg-card p-6"
        data-testid="bot-im-bindings-error"
      >
        <div className="min-w-0 space-y-2">
          <p className="text-sm font-medium text-foreground">IM 频道绑定加载失败，请稍后重试</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void refetchBindings();
              void refetchApps();
            }}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            重试
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4" data-testid="bot-im-channel-bindings-panel">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-foreground">绑定 IM 频道</h3>
            {readOnly ? <Badge variant="secondary">只读</Badge> : null}
          </div>
          <p className="text-sm text-muted-foreground">
            将 IM 私聊、群组或频道路由到当前 Bot；群组与公开频道强制脱敏，个人微信仅支持私聊。
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={readOnly}
          onClick={openCreate}
          data-testid="bot-im-binding-create"
        >
          <Plus className="size-4" aria-hidden="true" />
          新增频道绑定
        </Button>
      </header>

      {readOnly ? (
        <p
          className="break-words rounded-md border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground"
          data-testid="bot-im-bindings-readonly-note"
        >
          当前工作区为只读，频道绑定的新增、启停、测试、编辑与删除均已禁用。
        </p>
      ) : null}

      {bindingsError && bindingsData ? (
        <p className="text-xs text-destructive-text" role="status">
          频道绑定刷新失败，已展示缓存数据。
        </p>
      ) : null}
      {appsError && appsData ? (
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2"
          data-testid="bot-im-apps-refresh-error"
        >
          <span className="min-w-0 break-words text-xs text-destructive-text">
            可绑定平台接入刷新失败，已展示缓存数据。
          </span>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => {
              setActionError(null);
              void refetchApps();
            }}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            重试
          </Button>
        </div>
      ) : null}
      {appsError && !appsData && !appsLoading ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2"
          data-testid="bot-im-apps-error"
        >
          <p className="break-words text-sm text-destructive-text">
            可绑定平台接入加载失败，请重试。
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => {
              setActionError(null);
              void refetchApps();
            }}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            重试
          </Button>
        </div>
      ) : null}
      {actionError ? (
        <div
          role="alert"
          className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {actionError}
        </div>
      ) : null}
      {actionNotice ? (
        <div
          role="status"
          className="break-words rounded-md border border-success/30 bg-success/10 px-4 py-3 text-sm text-success-text"
        >
          {actionNotice}
        </div>
      ) : null}

      {bindings.length === 0 ? (
        <div
          className="rounded-lg border border-dashed border-border p-8 text-center"
          data-testid="bot-im-bindings-empty"
        >
          <p className="text-sm text-muted-foreground">
            尚未绑定任何 IM 频道，点击「新增频道绑定」后即可在对应私聊/群组/频道中驱动此 Bot。
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {bindings.map((binding) => {
            const busy = busyId === binding.id;
            const testResult = testResults[binding.id];
            const forced = isImRedactionForced(binding.routeType);
            const isDefaultDm = binding.routeType === 'DM' && binding.channelId === '*';
            const unavailable = appsLoaded && !availableAppIds.has(binding.appConnectionId);
            const displayName = binding.channelName || binding.channelId;
            return (
              <li
                key={binding.id}
                data-testid={`bot-im-binding-${binding.id}`}
                className="min-w-0 rounded-lg border border-border bg-card p-4"
              >
                <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{imPlatformLabel(binding.platform)}</Badge>
                      <span className="min-w-0 break-all text-sm font-medium text-foreground">
                        {binding.appName}
                      </span>
                      <Badge variant="secondary">{imRouteTypeLabel(binding.routeType)}</Badge>
                      {isDefaultDm ? <Badge variant="info">默认私聊</Badge> : null}
                      {forced ? (
                        <Badge variant="warning">强制脱敏</Badge>
                      ) : binding.redactSensitiveContent ? (
                        <Badge variant="success">已脱敏</Badge>
                      ) : (
                        <Badge variant="secondary">未脱敏</Badge>
                      )}
                      {unavailable ? (
                        <Badge
                          variant="warning"
                          data-testid={`bot-im-binding-unavailable-${binding.id}`}
                        >
                          接入不可用
                        </Badge>
                      ) : null}
                    </div>
                    {unavailable ? (
                      <p className="break-words text-xs text-warning-text">
                        对应 IM 平台接入已停用或删除，此绑定不可用；请启用或重建接入后重试，或删除此绑定。
                      </p>
                    ) : null}
                    {binding.channelName ? (
                      <p className="min-w-0 break-all text-sm text-foreground">
                        {binding.channelName}
                      </p>
                    ) : null}
                    <p className="min-w-0 break-all font-mono text-xs text-muted-foreground">
                      标识：{binding.channelId}
                    </p>
                    <p className="text-xs tabular-nums text-muted-foreground">
                      最近活动：{binding.lastMessageAt ? formatDateTime(binding.lastMessageAt) : '暂无活动'}
                    </p>
                    {testResult ? (
                      <p
                        role={testResult.ok ? 'status' : 'alert'}
                        className={`break-words rounded-md border px-3 py-2 text-xs tabular-nums ${
                          testResult.ok
                            ? 'border-success/30 bg-success/10 text-success-text'
                            : 'border-destructive/30 bg-destructive/10 text-destructive-text'
                        }`}
                        data-testid={`bot-im-binding-test-result-${binding.id}`}
                      >
                        {testResult.message}（耗时 {testResult.durationMs}ms）
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                    <div className="flex items-center gap-2">
                      <Switch
                        aria-label={`启用路由 ${displayName}`}
                        checked={binding.enabled}
                        disabled={readOnly || busy}
                        onCheckedChange={(checked) => void handleToggle(binding, checked === true)}
                      />
                      <span className="text-xs text-muted-foreground">
                        {binding.enabled ? '已启用' : '已停用'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={readOnly || busy || unavailable}
                        onClick={() => void handleTest(binding)}
                        data-testid={`bot-im-binding-test-${binding.id}`}
                      >
                        {busy ? '处理中…' : '测试消息'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={readOnly || busy}
                        onClick={() => openEdit(binding)}
                        data-testid={`bot-im-binding-edit-${binding.id}`}
                      >
                        编辑
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={readOnly || busy}
                        onClick={() => setDeleteTarget(binding)}
                        data-testid={`bot-im-binding-delete-${binding.id}`}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <BotImChannelBindingDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        botId={bot.id}
        apps={apps}
        appsLoading={appsLoading}
        appsError={Boolean(appsError)}
        bindings={bindings}
        editing={editing}
        readOnly={readOnly}
        onSaved={() => {
          void refresh();
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title="删除 IM 频道绑定？"
        description="删除后将不再路由该私聊/群组/频道消息到当前 Bot，且无法恢复。"
        confirmLabel="确认删除"
        loading={deleteState.loading}
        onConfirm={handleDelete}
      />
    </div>
  );
}
