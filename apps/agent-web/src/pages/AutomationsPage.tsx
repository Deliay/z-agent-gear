import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import {
  ChevronLeft,
  Loader2,
  Plus,
  RefreshCw,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { EmptyState } from '@/components/ui/empty-state';
import {
  DELETE_AUTOMATION_TRIGGER,
  GET_AUTOMATION_TRIGGERS,
  GET_AUTOMATION_WEBHOOK_PRESETS,
  ROTATE_AUTOMATION_WEBHOOK_SECRET,
  UPDATE_AUTOMATION_TRIGGER,
  type DeleteAutomationTriggerMutation,
  type DeleteAutomationTriggerMutationVariables,
  type GetAutomationTriggersQuery,
  type GetAutomationWebhookPresetsQuery,
  type RotateAutomationWebhookSecretMutation,
  type RotateAutomationWebhookSecretMutationVariables,
  type UpdateAutomationTriggerMutation,
  type UpdateAutomationTriggerMutationVariables,
} from '@/graphql/automation';
import type { AutomationTriggerFieldsFragment } from '@/graphql/generated/operations';
import {
  automationErrorMessage,
  automationTargetSummary,
  formatDateTimeInTimeZone,
  targetKindLabel,
  triggerKindLabel,
} from '@/lib/automation-utils';
import { automationRunStatusVisual } from '@/lib/status-matrix';
import { formatDateTime } from '@/lib/format';
import { useWorkspaceAccess } from '@/stores/workspace';
import AutomationTriggerFormDialog, {
  type AutomationTriggerFormSavedPayload,
} from '@/components/automation/AutomationTriggerFormDialog';
import AutomationTriggerDetailPanel from '@/components/automation/AutomationTriggerDetailPanel';
import TestAutomationTriggerDialog from '@/components/automation/TestAutomationTriggerDialog';
import WebhookSecretOnceDialog, {
  type WebhookSecretTarget,
} from '@/components/automation/WebhookSecretOnceDialog';

type FilterKind = 'ALL' | 'CRON' | 'WEBHOOK';
type FilterEnabled = 'ALL' | 'ENABLED' | 'DISABLED';

interface SecretDialogState {
  trigger: WebhookSecretTarget;
  webhookSecret: string;
  mode: 'create' | 'rotate';
}

function TriggerListCard({
  trigger,
  selected,
  readOnly,
  toggling,
  onSelect,
  onToggleEnabled,
}: {
  trigger: AutomationTriggerFieldsFragment;
  selected: boolean;
  readOnly: boolean;
  toggling: boolean;
  onSelect: () => void;
  onToggleEnabled: (enabled: boolean) => void | Promise<void>;
}) {
  const lastVisual = trigger.lastRunStatus
    ? automationRunStatusVisual(trigger.lastRunStatus)
    : null;
  return (
    <li
      data-testid={`automation-trigger-item-${trigger.id}`}
      className={`min-w-0 rounded-lg border p-3 transition-colors ${
        selected ? 'border-primary/50 bg-accent/40' : 'border-border bg-card'
      }`}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <button
          type="button"
          data-testid={`automation-trigger-select-${trigger.id}`}
          aria-current={selected ? 'true' : undefined}
          aria-label={`查看触发器 ${trigger.name}`}
          onClick={onSelect}
          className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 wrap-anywhere text-sm font-medium text-foreground">
              {trigger.name}
            </span>
            <span className="shrink-0 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {triggerKindLabel(trigger.kind)}
            </span>
          </span>
          <span className="mt-1 block min-w-0 wrap-anywhere text-xs text-muted-foreground">
            {targetKindLabel(trigger.targetKind)} · {automationTargetSummary(trigger)}
          </span>
        </button>
        <Switch
          aria-label={`${trigger.enabled ? '停用' : '启用'} ${trigger.name}`}
          data-testid={`automation-list-toggle-${trigger.id}`}
          checked={trigger.enabled}
          disabled={readOnly || toggling}
          onCheckedChange={(checked) => void onToggleEnabled(checked === true)}
        />
      </div>

      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {lastVisual ? (
          <span
            data-testid="automation-list-last-status"
            data-status={trigger.lastRunStatus ?? undefined}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${lastVisual.badge}`}
          >
            <span aria-hidden="true" className={`size-1.5 rounded-full ${lastVisual.dot}`} />
            {lastVisual.label}
          </span>
        ) : (
          <span>尚未执行</span>
        )}
        {trigger.lastTriggeredAt && (
          <span className="tabular-nums" title={formatDateTime(trigger.lastTriggeredAt)}>
            最近触发 {formatDateTime(trigger.lastTriggeredAt)}
          </span>
        )}
        {trigger.kind === 'CRON' && (
          <span className="tabular-nums">
            {trigger.enabled
              ? trigger.nextRunAt
                ? `下次 ${formatDateTimeInTimeZone(trigger.nextRunAt, trigger.timezone)}`
                : '下次运行时间待计算'
              : '已停用'}
          </span>
        )}
        {toggling && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
      </div>
    </li>
  );
}

/** `/workflows/automations` 自动化触发器主从管理页（支持 `?triggerId=&runId=` 深链定位）。 */
export default function AutomationsPage() {
  const { readOnly } = useWorkspaceAccess();
  const [searchParams, setSearchParams] = useSearchParams();
  const triggerIdParam = searchParams.get('triggerId');
  const runIdParam = searchParams.get('runId');

  const [kindFilter, setKindFilter] = useState<FilterKind>('ALL');
  const [enabledFilter, setEnabledFilter] = useState<FilterEnabled>('ALL');

  const [formOpen, setFormOpen] = useState(false);
  const [editingTrigger, setEditingTrigger] = useState<AutomationTriggerFieldsFragment | null>(null);
  const [testTrigger, setTestTrigger] = useState<AutomationTriggerFieldsFragment | null>(null);
  const [secretDialog, setSecretDialog] = useState<SecretDialogState | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const { data, loading, error, refetch } = useQuery<GetAutomationTriggersQuery>(
    GET_AUTOMATION_TRIGGERS,
    { fetchPolicy: 'cache-and-network', notifyOnNetworkStatusChange: false },
  );
  const { data: presetsData } = useQuery<GetAutomationWebhookPresetsQuery>(
    GET_AUTOMATION_WEBHOOK_PRESETS,
    { fetchPolicy: 'cache-and-network', notifyOnNetworkStatusChange: false },
  );

  const [updateTrigger] = useMutation<
    UpdateAutomationTriggerMutation,
    UpdateAutomationTriggerMutationVariables
  >(UPDATE_AUTOMATION_TRIGGER);
  const [deleteTrigger] = useMutation<
    DeleteAutomationTriggerMutation,
    DeleteAutomationTriggerMutationVariables
  >(DELETE_AUTOMATION_TRIGGER);
  const [rotateSecret, { loading: rotating }] = useMutation<
    RotateAutomationWebhookSecretMutation,
    RotateAutomationWebhookSecretMutationVariables
  >(ROTATE_AUTOMATION_WEBHOOK_SECRET);

  const triggers = data?.automationTriggers ?? [];
  const presets = presetsData?.automationWebhookPresets ?? [];
  const visibleTriggers = triggers.filter((trigger) => {
    if (kindFilter !== 'ALL' && trigger.kind !== kindFilter) return false;
    if (enabledFilter === 'ENABLED' && !trigger.enabled) return false;
    if (enabledFilter === 'DISABLED' && trigger.enabled) return false;
    return true;
  });
  const selectedTrigger = triggerIdParam
    ? triggers.find((trigger) => trigger.id === triggerIdParam) ?? null
    : visibleTriggers[0] ?? null;

  const setSelection = (triggerId: string | null, runId: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (triggerId) next.set('triggerId', triggerId);
    else next.delete('triggerId');
    if (runId) next.set('runId', runId);
    else next.delete('runId');
    setSearchParams(next, { replace: true });
  };

  // 操作成功后刷新列表失败仅降级提示，不覆盖成功结果/一次性密钥展示
  const refreshTriggersQuietly = async () => {
    try {
      await refetch();
    } catch {
      toast.error('列表刷新失败，请稍后重试');
    }
  };

  const handleToggleEnabled = async (triggerId: string, enabled: boolean) => {
    if (readOnly) return;
    setTogglingId(triggerId);
    try {
      await updateTrigger({ variables: { id: triggerId, input: { enabled } } });
      toast.success(enabled ? '触发器已启用' : '触发器已停用');
      await refreshTriggersQuietly();
    } catch (toggleError) {
      toast.error(automationErrorMessage(toggleError, '启用状态更新失败，请稍后重试'));
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (trigger: AutomationTriggerFieldsFragment) => {
    if (readOnly) return;
    setDeleting(true);
    try {
      await deleteTrigger({ variables: { id: trigger.id } });
      toast.success('触发器已删除');
      if (triggerIdParam === trigger.id || !triggerIdParam) {
        setSelection(null, null);
      }
      await refreshTriggersQuietly();
    } catch (deleteError) {
      toast.error(automationErrorMessage(deleteError, '删除触发器失败，请稍后重试'));
    } finally {
      setDeleting(false);
    }
  };

  const handleRotateSecret = async () => {
    if (readOnly || !selectedTrigger || selectedTrigger.kind !== 'WEBHOOK') return;
    try {
      const { data: rotateData } = await rotateSecret({
        variables: { id: selectedTrigger.id },
      });
      const payload = rotateData?.rotateAutomationWebhookSecret;
      if (payload) {
        setSecretDialog({
          trigger: {
            name: payload.trigger.name,
            webhookUrl: payload.trigger.webhookUrl,
            authMode: payload.trigger.authMode,
            signatureHeader: payload.trigger.signatureHeader,
          },
          webhookSecret: payload.webhookSecret,
          mode: 'rotate',
        });
        await refreshTriggersQuietly();
      }
    } catch (rotateError) {
      toast.error(automationErrorMessage(rotateError, '轮换密钥失败，请稍后重试'));
    }
  };

  const handleSaved = async (payload: AutomationTriggerFormSavedPayload) => {
    setFormOpen(false);
    setEditingTrigger(null);
    toast.success(payload.mode === 'edit' ? '触发器已更新' : '触发器已创建');
    setSelection(payload.trigger.id, null);
    // 一次性密钥必须在创建成功后立即展示，不因后续列表刷新失败而丢失
    if (payload.webhookSecret && payload.trigger.kind === 'WEBHOOK') {
      setSecretDialog({
        trigger: {
          name: payload.trigger.name,
          webhookUrl: payload.trigger.webhookUrl,
          authMode: payload.trigger.authMode,
          signatureHeader: payload.trigger.signatureHeader,
        },
        webhookSecret: payload.webhookSecret,
        mode: 'create',
      });
    }
    await refreshTriggersQuietly();
  };

  const handleTestCompleted = async () => {
    setRefreshToken((prev) => prev + 1);
    await refreshTriggersQuietly();
  };

  const openCreateForm = () => {
    if (readOnly) return;
    setEditingTrigger(null);
    setFormOpen(true);
  };

  const firstPageLoading = loading && !data;
  const firstPageError = Boolean(error) && !data;

  return (
    <div
      className="mx-auto min-w-0 max-w-7xl space-y-5 px-4 py-6 sm:px-6 sm:py-8"
      data-testid="automations-page"
    >
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-muted-foreground" data-testid="automations-breadcrumb">
            工作流 / 自动化触发器
          </p>
          <h1 className="min-w-0 wrap-anywhere text-xl font-semibold tracking-tight text-foreground">
            自动化触发器
          </h1>
          <p className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
            按定时计划或外部 Webhook 事件自动驱动已配置工作流、新建会话、工作组任务派发与常驻 Bot。
          </p>
        </div>
        {!readOnly && (
          <Button
            type="button"
            data-testid="automations-new-button"
            onClick={openCreateForm}
          >
            <Plus className="size-4" />
            新建触发器
          </Button>
        )}
      </header>

      {readOnly && (
        <div
          role="status"
          data-testid="automations-readonly-banner"
          className="min-w-0 wrap-anywhere rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning-text"
        >
          全局工作区为只读状态：可查看触发器配置与执行历史，无法新建、编辑、启停、测试、删除或轮换密钥。
        </div>
      )}

      {firstPageLoading ? (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]" data-testid="automations-skeleton">
          <div className="min-w-0 space-y-2">
            <Skeleton variant="list-row" />
            <Skeleton variant="list-row" />
            <Skeleton variant="list-row" />
          </div>
          <div className="min-w-0 space-y-3">
            <Skeleton variant="card" />
            <Skeleton variant="card" />
          </div>
        </div>
      ) : firstPageError ? (
        <div
          className="flex min-w-0 flex-col items-center gap-3 rounded-lg border border-border bg-card px-4 py-12 text-center"
          data-testid="automations-error"
        >
          <p className="text-sm font-medium text-destructive-text">自动化触发器加载失败</p>
          <p className="max-w-sm min-w-0 wrap-anywhere text-xs text-muted-foreground">
            {automationErrorMessage(error, '请检查网络或服务状态后重试；本次失败不会被视为暂无触发器。')}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="automations-retry"
            onClick={() => void refetch()}
          >
            <RefreshCw className="size-3.5" />
            重试
          </Button>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <SegmentedControl<FilterKind>
              aria-label="触发类型筛选"
              size="sm"
              value={kindFilter}
              onValueChange={setKindFilter}
              options={[
                { value: 'ALL', label: '全部' },
                { value: 'CRON', label: '定时' },
                { value: 'WEBHOOK', label: 'Webhook' },
              ]}
            />
            <SegmentedControl<FilterEnabled>
              aria-label="启用状态筛选"
              size="sm"
              value={enabledFilter}
              onValueChange={setEnabledFilter}
              options={[
                { value: 'ALL', label: '全部状态' },
                { value: 'ENABLED', label: '已启用' },
                { value: 'DISABLED', label: '已停用' },
              ]}
            />
            <span className="text-xs text-muted-foreground tabular-nums" data-testid="automations-count">
              共 {visibleTriggers.length} 条
            </span>
            {error && data && (
              <button
                type="button"
                className="text-xs text-primary hover:underline"
                onClick={() => void refetch()}
              >
                刷新失败，点击重试
              </button>
            )}
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]">
            <section
              className={`min-w-0 space-y-3 ${triggerIdParam ? 'hidden lg:block' : 'block'}`}
              data-testid="automations-list-pane"
            >
              {triggers.length === 0 ? (
                <EmptyState
                  icon={Zap}
                  title="暂无自动化触发器"
                  description="创建定时或 Webhook 触发器，自动驱动工作流、会话、工作组与常驻 Bot"
                  action={
                    !readOnly ? (
                      <Button type="button" size="sm" onClick={openCreateForm}>
                        <Plus className="size-3.5" />
                        新建触发器
                      </Button>
                    ) : undefined
                  }
                />
              ) : visibleTriggers.length === 0 ? (
                <EmptyState
                  icon={Zap}
                  title="当前筛选下暂无触发器"
                  description="调整或清除筛选条件后查看其他触发器"
                  action={
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setKindFilter('ALL');
                        setEnabledFilter('ALL');
                      }}
                    >
                      清除筛选
                    </Button>
                  }
                />
              ) : (
                <ul role="list" data-testid="automation-trigger-list" className="min-w-0 space-y-2">
                  {visibleTriggers.map((trigger) => (
                    <TriggerListCard
                      key={trigger.id}
                      trigger={trigger}
                      selected={selectedTrigger?.id === trigger.id}
                      readOnly={readOnly}
                      toggling={togglingId === trigger.id}
                      onSelect={() => setSelection(trigger.id, null)}
                      onToggleEnabled={(enabled) => handleToggleEnabled(trigger.id, enabled)}
                    />
                  ))}
                </ul>
              )}
            </section>

            <section
              className={`min-w-0 ${triggerIdParam ? 'block' : 'hidden lg:block'}`}
              data-testid="automations-detail-pane"
            >
              {triggerIdParam && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mb-2 lg:hidden"
                  data-testid="automations-back-to-list"
                  onClick={() => setSelection(null, null)}
                >
                  <ChevronLeft className="size-4" />
                  返回列表
                </Button>
              )}
              {selectedTrigger ? (
                <AutomationTriggerDetailPanel
                  trigger={selectedTrigger}
                  readOnly={readOnly}
                  highlightRunId={runIdParam}
                  refreshToken={refreshToken}
                  toggling={togglingId === selectedTrigger.id}
                  rotating={rotating}
                  deleting={deleting}
                  onEdit={() => {
                    setEditingTrigger(selectedTrigger);
                    setFormOpen(true);
                  }}
                  onToggleEnabled={(enabled) => handleToggleEnabled(selectedTrigger.id, enabled)}
                  onRotateSecret={handleRotateSecret}
                  onTest={() => setTestTrigger(selectedTrigger)}
                  onDelete={() => handleDelete(selectedTrigger)}
                />
              ) : triggerIdParam ? (
                <div
                  className="flex min-w-0 flex-col items-center gap-3 rounded-lg border border-border bg-card px-4 py-12 text-center"
                  data-testid="automations-trigger-not-found"
                >
                  <p className="text-sm font-medium text-foreground">未找到该自动化触发器</p>
                  <p className="max-w-xs text-xs text-muted-foreground">
                    它可能已被删除，或不属于当前工作区。
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelection(null, null)}
                  >
                    查看触发器列表
                  </Button>
                </div>
              ) : (
                <div
                  className="flex min-w-0 flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-12 text-center"
                  data-testid="automations-detail-placeholder"
                >
                  <Zap className="size-9 text-muted-foreground/50" aria-hidden="true" />
                  <p className="text-sm font-medium text-foreground">选择一个自动化触发器</p>
                  <p className="max-w-xs text-xs text-muted-foreground">
                    点击左侧列表查看触发方式、目标配置与执行历史。
                  </p>
                </div>
              )}
            </section>
          </div>
        </>
      )}

      <AutomationTriggerFormDialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditingTrigger(null);
        }}
        trigger={editingTrigger}
        presets={presets}
        onSaved={handleSaved}
      />

      {testTrigger && (
        <TestAutomationTriggerDialog
          open={true}
          onOpenChange={(open) => {
            if (!open) setTestTrigger(null);
          }}
          trigger={testTrigger}
          presets={presets}
          onCompleted={handleTestCompleted}
        />
      )}

      <WebhookSecretOnceDialog
        open={Boolean(secretDialog)}
        onOpenChange={(open) => {
          if (!open) setSecretDialog(null);
        }}
        trigger={secretDialog?.trigger ?? null}
        webhookSecret={secretDialog?.webhookSecret ?? ''}
        mode={secretDialog?.mode ?? 'create'}
        onAcknowledged={() => setSecretDialog(null)}
      />
    </div>
  );
}
