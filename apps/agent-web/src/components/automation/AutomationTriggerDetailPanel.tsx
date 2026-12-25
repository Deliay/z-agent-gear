import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import {
  KeyRound,
  Loader2,
  Pencil,
  Play,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import {
  PREVIEW_CRON_SCHEDULE,
  type PreviewCronScheduleQuery,
  type PreviewCronScheduleQueryVariables,
} from '@/graphql/automation';
import type { AutomationTriggerFieldsFragment } from '@/graphql/generated/operations';
import {
  authModeLabel,
  automationErrorMessage,
  automationTargetSummary,
  cronPreviewErrorMessage,
  formatDateTimeInTimeZone,
  signatureFormatLabel,
  targetKindLabel,
  triggerKindLabel,
} from '@/lib/automation-utils';
import { formatDateTime } from '@/lib/format';
import CopyButton from './CopyButton';
import AutomationRunHistoryList from './AutomationRunHistoryList';

export interface AutomationTriggerDetailPanelProps {
  trigger: AutomationTriggerFieldsFragment;
  readOnly?: boolean;
  highlightRunId?: string | null;
  refreshToken?: number;
  toggling?: boolean;
  rotating?: boolean;
  deleting?: boolean;
  onEdit: () => void;
  onToggleEnabled: (enabled: boolean) => void | Promise<void>;
  onRotateSecret: () => void | Promise<void>;
  onTest: () => void;
  onDelete: () => void | Promise<void>;
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere text-sm text-foreground sm:text-right">{children}</dd>
    </div>
  );
}

/**
 * 自动化触发器详情面板：配置摘要、Webhook 接入信息（不含密钥明文）、
 * Cron 未来 5 次预览、操作栏与执行历史。
 */
export default function AutomationTriggerDetailPanel({
  trigger,
  readOnly = false,
  highlightRunId,
  refreshToken = 0,
  toggling = false,
  rotating = false,
  deleting = false,
  onEdit,
  onToggleEnabled,
  onRotateSecret,
  onTest,
  onDelete,
}: AutomationTriggerDetailPanelProps) {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const isCron = trigger.kind === 'CRON';
  const isWebhook = trigger.kind === 'WEBHOOK';
  const cronExpr = trigger.cronExpr?.trim() ?? '';
  const timezone = trigger.timezone?.trim() ?? '';
  const previewEnabled = isCron && Boolean(cronExpr) && Boolean(timezone);

  const {
    data: previewData,
    loading: previewLoading,
    error: previewError,
  } = useQuery<PreviewCronScheduleQuery, PreviewCronScheduleQueryVariables>(
    PREVIEW_CRON_SCHEDULE,
    {
      variables: { cronExpr, timezone, count: 5 },
      skip: !previewEnabled,
      fetchPolicy: 'cache-first',
      notifyOnNetworkStatusChange: false,
    },
  );
  const preview = previewData?.previewCronSchedule ?? null;

  const targetSummary = automationTargetSummary(trigger);
  const workflow = trigger.targetConfig.workflow;
  const session = trigger.targetConfig.session;
  const workgroup = trigger.targetConfig.workgroup;
  const bot = trigger.targetConfig.bot;

  return (
    <div className="min-w-0 space-y-4" data-testid="automation-detail-panel">
      <header className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="min-w-0 wrap-anywhere text-lg font-semibold text-foreground">
                {trigger.name}
              </h2>
              <Badge variant="outline" size="sm">
                {triggerKindLabel(trigger.kind)}
              </Badge>
              <Badge variant="secondary" size="sm">
                {targetKindLabel(trigger.targetKind)}
              </Badge>
              <span
                data-testid="automation-detail-enabled-state"
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  trigger.enabled
                    ? 'bg-success/15 text-success-text'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                {trigger.enabled ? '启用中' : '已停用'}
              </span>
            </div>
            {trigger.description && (
              <p className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
                {trigger.description}
              </p>
            )}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!readOnly && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onEdit}
                  data-testid="automation-detail-edit"
                >
                  <Pencil className="size-3.5" />
                  编辑
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onTest}
                  data-testid="automation-detail-test"
                >
                  <Play className="size-3.5" />
                  测试触发
                </Button>
                {isWebhook && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={rotating}
                    onClick={() => void onRotateSecret()}
                    data-testid="automation-detail-rotate"
                  >
                    {rotating ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="size-3.5" />
                    )}
                    轮换密钥
                  </Button>
                )}
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => setConfirmDeleteOpen(true)}
                  data-testid="automation-detail-delete"
                >
                  <Trash2 className="size-3.5" />
                  删除
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <span>启用状态</span>
            <Switch
              aria-label="启用状态"
              data-testid="automation-detail-enabled-switch"
              checked={trigger.enabled}
              disabled={readOnly || toggling}
              onCheckedChange={(checked) => void onToggleEnabled(checked === true)}
            />
            {toggling && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
          </span>
          <span className="tabular-nums">创建于 {formatDateTime(trigger.createdAt)}</span>
          {trigger.lastTriggeredAt && (
            <span className="tabular-nums">最近触发 {formatDateTime(trigger.lastTriggeredAt)}</span>
          )}
        </div>
      </header>

      <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
        <section
          className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4"
          data-testid="automation-detail-trigger-card"
        >
          <h3 className="text-sm font-semibold text-foreground">触发方式</h3>

          {isCron && (
            <div className="min-w-0 space-y-3">
              <dl className="min-w-0 space-y-2">
                <DetailRow label="Cron 表达式">
                  <code className="font-mono text-sm break-all">{trigger.cronExpr || '—'}</code>
                </DetailRow>
                <DetailRow label="时区">
                  <span className="font-mono text-xs break-all">{trigger.timezone || '—'}</span>
                </DetailRow>
                <DetailRow label="下次计划运行">
                  <span className="tabular-nums" data-testid="automation-detail-next-run">
                    {trigger.nextRunAt
                      ? formatDateTimeInTimeZone(trigger.nextRunAt, trigger.timezone)
                      : '—'}
                  </span>
                </DetailRow>
                <DetailRow label="冷却时间">
                  <span className="tabular-nums">{trigger.cooldownSec} 秒</span>
                </DetailRow>
              </dl>

              <div className="min-w-0 space-y-1.5 border-t border-border pt-3">
                <h4 className="min-w-0 wrap-anywhere text-xs font-medium text-muted-foreground">
                  未来 5 次运行时间（时区：{timezone || '—'}）
                </h4>
                {!previewEnabled ? (
                  <p className="text-xs text-muted-foreground">尚未配置合法的表达式与时区。</p>
                ) : previewLoading && !preview ? (
                  <p className="text-xs text-muted-foreground">计算中…</p>
                ) : previewError && !preview ? (
                  <p className="text-xs text-destructive-text" role="alert">
                    {automationErrorMessage(previewError, '预期运行时间计算失败')}
                  </p>
                ) : preview?.valid ? (
                  <ul
                    className="min-w-0 space-y-1"
                    data-testid="automation-detail-cron-preview"
                  >
                    {preview.nextRuns.map((iso) => (
                      <li key={iso} data-testid="automation-detail-cron-preview-time" title={iso} className="min-w-0 font-mono text-xs tabular-nums text-foreground break-all">
                        {formatDateTimeInTimeZone(iso, timezone)}
                      </li>
                    ))}
                    {preview.minIntervalSeconds !== null && (
                      <li className="text-xs text-muted-foreground tabular-nums">
                        最小触发间隔 {preview.minIntervalSeconds} 秒
                      </li>
                    )}
                  </ul>
                ) : (
                  <p
                    data-testid="automation-detail-cron-preview-error"
                    className="text-xs text-destructive-text wrap-anywhere"
                    role="alert"
                  >
                    {cronPreviewErrorMessage(preview?.error)}
                  </p>
                )}
              </div>
            </div>
          )}

          {isWebhook && (
            <div className="min-w-0 space-y-3">
              <div className="min-w-0 space-y-1.5">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">入站接收地址</span>
                  <CopyButton
                    value={trigger.webhookUrl}
                    ariaLabel="复制 Webhook 入站地址"
                    testId="automation-detail-copy-url"
                  />
                </div>
                <p
                  data-testid="automation-detail-webhook-url"
                  className="min-w-0 rounded-md border border-border bg-muted/40 px-2.5 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground"
                >
                  {trigger.webhookUrl || '—'}
                </p>
              </div>

              <dl className="min-w-0 space-y-2">
                <DetailRow label="鉴权方式">{authModeLabel(trigger.authMode) || '—'}</DetailRow>
                <DetailRow label="校验请求头">
                  <span className="font-mono text-xs break-all">
                    {trigger.signatureHeader ||
                      (trigger.authMode === 'BEARER_TOKEN'
                        ? 'Authorization'
                        : 'X-ZAG-Signature-256')}
                  </span>
                </DetailRow>
                {trigger.authMode === 'HMAC_SHA256' && (
                  <DetailRow label="签名格式">
                    <span className="font-mono text-xs">
                      {signatureFormatLabel(trigger.signatureFormat) || '—'}
                    </span>
                  </DetailRow>
                )}
                <DetailRow label="密钥状态">
                  <span>
                    {trigger.webhookSecretSet ? '密钥已配置' : '密钥未配置'}
                    {trigger.webhookSecretHint ? `（指纹 ${trigger.webhookSecretHint}）` : ''}
                  </span>
                </DetailRow>
                <DetailRow label="频率限制">
                  <span className="tabular-nums">
                    每分钟 {trigger.rateLimitPerMinute ?? 30} 次
                  </span>
                </DetailRow>
                <DetailRow label="幂等去重键">
                  <span className="font-mono text-xs break-all">
                    {trigger.dedupeKeyExpr || '未配置'}
                  </span>
                </DetailRow>
                <DetailRow label="去重窗口">
                  <span className="tabular-nums">{trigger.dedupeWindowSec} 秒</span>
                </DetailRow>
                <DetailRow label="冷却时间">
                  <span className="tabular-nums">{trigger.cooldownSec} 秒</span>
                </DetailRow>
              </dl>
            </div>
          )}
        </section>

        <section
          className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4"
          data-testid="automation-detail-target-card"
        >
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">触发目标 · {targetKindLabel(trigger.targetKind)}</h3>
            <p className="mt-0.5 min-w-0 wrap-anywhere text-xs text-muted-foreground">
              {targetSummary}
            </p>
          </div>

          <dl className="min-w-0 space-y-2">
            {trigger.targetKind === 'WORKFLOW' && workflow && (
              <>
                <DetailRow label="已配置工作流">
                  <span className="break-all">
                    {workflow.configuredWorkflowName || workflow.configuredWorkflowId}
                  </span>
                </DetailRow>
                <DetailRow label="工作目录">
                  <span className="break-all">
                    {workflow.workingDirectoryName || workflow.workingDirectoryId}
                  </span>
                </DetailRow>
                <DetailRow label="实例命名模板">
                  <span className="font-mono text-xs break-all">
                    {workflow.instanceNameTemplate || '默认'}
                  </span>
                </DetailRow>
                <DetailRow label="独立工作树">
                  {workflow.createWorkflowWorktree ? '是' : '否'}
                </DetailRow>
                <DetailRow label="自动完成首个输入节点">
                  {workflow.autoCompleteFirstHumanNode ? '是' : '否'}
                </DetailRow>
              </>
            )}

            {trigger.targetKind === 'SESSION' && session && (
              <>
                <DetailRow label="目标控制器">
                  <span className="break-all">
                    {session.controllerName || session.controllerId}
                  </span>
                </DetailRow>
                <DetailRow label="工作目录">
                  <span className="break-all">
                    {session.workingDirectoryName || session.workingDirectoryId}
                  </span>
                </DetailRow>
                <DetailRow label="执行环境">
                  <span className="font-mono text-xs break-all">{session.acpServerType || '—'}</span>
                </DetailRow>
                <DetailRow label="模型 / 模式">
                  <span className="break-all">
                    {session.modelId || '默认'} / {session.modeId || '默认'}
                  </span>
                </DetailRow>
                <DetailRow label="会话标题模板">
                  <span className="font-mono text-xs break-all">
                    {session.titleTemplate || '默认'}
                  </span>
                </DetailRow>
                <DetailRow label="独立工作树">
                  {session.initNewWorktree ? '是' : '否'}
                </DetailRow>
                {session.systemPrompt && (
                  <DetailRow label="系统提示词">
                    <span className="break-all">{session.systemPrompt}</span>
                  </DetailRow>
                )}
              </>
            )}

            {trigger.targetKind === 'WORKGROUP' && workgroup && (
              <>
                <DetailRow label="工作组">
                  <span className="break-all">
                    {workgroup.workgroupName || workgroup.workgroupId}
                  </span>
                </DetailRow>
                <DetailRow label="主题模板">
                  <span className="font-mono text-xs break-all">
                    {workgroup.subjectTemplate || '默认'}
                  </span>
                </DetailRow>
                <DetailRow label="接收角色">
                  <span className="break-all">
                    {workgroup.receiverSlugs?.length
                      ? workgroup.receiverSlugs.join(', ')
                      : '编排者 @orchestrator'}
                  </span>
                </DetailRow>
                <DetailRow label="投递方式">
                  {workgroup.delivery === 'INTERRUPT' ? '紧急打断' : '排队'}
                </DetailRow>
              </>
            )}

            {trigger.targetKind === 'BOT' && bot && (
              <>
                <DetailRow label="常驻 Bot">
                  <span className="break-all">{bot.botName || bot.botId}</span>
                </DetailRow>
                <DetailRow label="会话策略">
                  {bot.sessionStrategy === 'REUSE_LATEST'
                    ? '复用最近未结束会话'
                    : '每次新建会话'}
                </DetailRow>
              </>
            )}
          </dl>
        </section>
      </div>

      <section
        className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-4"
        data-testid="automation-detail-template-card"
      >
        <h3 className="text-sm font-semibold text-foreground">任务内容模板</h3>
        {trigger.payloadTemplate ? (
          <pre
            data-testid="automation-detail-template"
            className="max-h-48 min-w-0 overflow-auto rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground"
          >
            {trigger.payloadTemplate}
          </pre>
        ) : (
          <p className="text-xs text-muted-foreground">未配置任务模板（将使用默认任务内容）。</p>
        )}
      </section>

      <section className="min-w-0 space-y-2" data-testid="automation-detail-history">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">执行历史</h3>
          <span className="text-xs text-muted-foreground">保留最近 30 天，按时间倒序</span>
        </div>
        <AutomationRunHistoryList
          triggerId={trigger.id}
          highlightRunId={highlightRunId}
          refreshToken={refreshToken}
        />
      </section>

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="删除自动化触发器"
        description={`确定删除「${trigger.name}」吗？删除后将立即停止定时调度与 Webhook 接收，不再产生新的执行记录，且无法恢复。`}
        confirmLabel="删除触发器"
        loading={deleting}
        onConfirm={async () => {
          await onDelete();
          setConfirmDeleteOpen(false);
        }}
      />
    </div>
  );
}
