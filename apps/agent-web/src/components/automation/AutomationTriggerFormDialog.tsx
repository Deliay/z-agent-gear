import { filterAcpCapabilities } from '@/lib/acp-capabilities';
import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { Check, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { SegmentedControl } from '@/components/ui/segmented-control';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  CREATE_AUTOMATION_TRIGGER,
  PREVIEW_CRON_SCHEDULE,
  UPDATE_AUTOMATION_TRIGGER,
  type CreateAutomationTriggerMutation,
  type CreateAutomationTriggerMutationVariables,
  type PreviewCronScheduleQuery,
  type PreviewCronScheduleQueryVariables,
  type UpdateAutomationTriggerMutation,
  type UpdateAutomationTriggerMutationVariables,
} from '@/graphql/automation';
import type { AutomationTriggerFieldsFragment } from '@/graphql/generated/operations';
import type {
  AutomationSignatureFormat,
  AutomationTargetKind,
  AutomationTriggerKind,
  AutomationWebhookAuthMode,
  AutomationWebhookPreset,
  CreateAutomationTriggerInput,
  UpdateAutomationTriggerInput,
  AutomationTargetConfigInput,
} from '@/graphql/generated/schema';
import { GET_ACP_CAPABILITIES } from '@/graphql/queries';
import { GET_BOTS } from '@/graphql/bot';
import { GET_WORKGROUP_SUMMARIES } from '@/graphql/workgroup';
import type {
  GetAcpCapabilitiesQuery,
  GetBotsQuery,
  HomeOverviewData,
} from '@/graphql/types';
import type { GetWorkgroupSummariesQuery } from '@/graphql/workgroup';
import { useHomeOverview } from '@/stores/homeOverview';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  COMMON_TIMEZONES,
  CRON_PREVIEW_DEBOUNCE_MS,
  CRON_PRESETS,
  authModeLabel,
  automationErrorMessage,
  cronPreviewErrorMessage,
  detectBrowserTimezone,
  formatDateTimeInTimeZone,
} from '@/lib/automation-utils';

const DEFAULT_HMAC_HEADER = 'X-ZAG-Signature-256';
const DEFAULT_BEARER_HEADER = 'Authorization';

const PLACEHOLDERS = [
  '{{payload.title}}',
  '{{payload.issue.title}}',
  '{{headers.x-event}}',
  '{{trigger.name}}',
  '{{meta.triggeredAt}}',
] as const;

const TARGET_KIND_OPTIONS: Array<{ value: AutomationTargetKind; label: string }> = [
  { value: 'WORKFLOW', label: '已配置工作流' },
  { value: 'SESSION', label: '新建会话' },
  { value: 'WORKGROUP', label: '工作组' },
  { value: 'BOT', label: '常驻 Bot' },
];

const SIGNATURE_FORMAT_OPTIONS: Array<{ value: AutomationSignatureFormat; label: string }> = [
  { value: 'SHA256_HEX_PREFIXED', label: 'sha256=<hex>（默认）' },
  { value: 'HEX', label: '<hex>（原始十六进制）' },
  { value: 'BASE64', label: '<base64>' },
];

const KIND_OPTIONS: Array<{ value: AutomationTriggerKind; label: string }> = [
  { value: 'CRON', label: '定时触发（Cron）' },
  { value: 'WEBHOOK', label: 'Webhook 入站' },
];

export interface AutomationTriggerFormState {
  name: string;
  description: string;
  enabled: boolean;
  kind: AutomationTriggerKind;
  cronExpr: string;
  timezone: string;
  authMode: AutomationWebhookAuthMode;
  signatureHeader: string;
  signatureFormat: AutomationSignatureFormat;
  rateLimitPerMinute: string;
  dedupeKeyExpr: string;
  dedupeWindowSec: string;
  cooldownSec: string;
  payloadTemplate: string;
  targetKind: AutomationTargetKind;
  wfConfiguredWorkflowId: string;
  wfWorkingDirectoryId: string;
  wfInstanceNameTemplate: string;
  wfCreateWorktree: boolean;
  wfAutoCompleteFirstHumanNode: boolean;
  sessionControllerId: string;
  sessionWorkingDirectoryId: string;
  sessionAcpServerType: string;
  sessionModelId: string;
  sessionModeId: string;
  sessionTitleTemplate: string;
  sessionInitNewWorktree: boolean;
  sessionSystemPrompt: string;
  wgWorkgroupId: string;
  wgSubjectTemplate: string;
  wgReceiverSlugs: string;
  wgDelivery: 'QUEUE' | 'INTERRUPT';
  botId: string;
  botSessionStrategy: 'ALWAYS_NEW' | 'REUSE_LATEST';
  appliedPresetKey: string | null;
}

function buildInitialState(trigger?: AutomationTriggerFieldsFragment | null): AutomationTriggerFormState {
  const config = trigger?.targetConfig;
  const workflow = config?.workflow;
  const session = config?.session;
  const workgroup = config?.workgroup;
  const bot = config?.bot;
  const authMode = trigger?.authMode ?? 'HMAC_SHA256';
  return {
    name: trigger?.name ?? '',
    description: trigger?.description ?? '',
    enabled: trigger?.enabled ?? true,
    kind: trigger?.kind ?? 'CRON',
    cronExpr: trigger?.cronExpr ?? '0 9 * * *',
    timezone: trigger?.timezone ?? detectBrowserTimezone(),
    authMode,
    signatureHeader:
      trigger?.signatureHeader ??
      (authMode === 'BEARER_TOKEN' ? DEFAULT_BEARER_HEADER : DEFAULT_HMAC_HEADER),
    signatureFormat: trigger?.signatureFormat ?? 'SHA256_HEX_PREFIXED',
    rateLimitPerMinute: String(trigger?.rateLimitPerMinute ?? 30),
    dedupeKeyExpr: trigger?.dedupeKeyExpr ?? '',
    dedupeWindowSec: String(trigger?.dedupeWindowSec ?? 300),
    cooldownSec: String(trigger?.cooldownSec ?? 0),
    payloadTemplate: trigger?.payloadTemplate ?? '',
    targetKind: trigger?.targetKind ?? 'WORKFLOW',
    wfConfiguredWorkflowId: workflow?.configuredWorkflowId ?? '',
    wfWorkingDirectoryId: workflow?.workingDirectoryId ?? '',
    wfInstanceNameTemplate: workflow?.instanceNameTemplate ?? '',
    wfCreateWorktree: workflow?.createWorkflowWorktree ?? false,
    wfAutoCompleteFirstHumanNode: workflow?.autoCompleteFirstHumanNode ?? true,
    sessionControllerId: session?.controllerId ?? '',
    sessionWorkingDirectoryId: session?.workingDirectoryId ?? '',
    sessionAcpServerType: session?.acpServerType ?? '',
    sessionModelId: session?.modelId ?? '',
    sessionModeId: session?.modeId ?? '',
    sessionTitleTemplate: session?.titleTemplate ?? '',
    sessionInitNewWorktree: session?.initNewWorktree ?? false,
    sessionSystemPrompt: session?.systemPrompt ?? '',
    wgWorkgroupId: workgroup?.workgroupId ?? '',
    wgSubjectTemplate: workgroup?.subjectTemplate ?? '',
    wgReceiverSlugs: (workgroup?.receiverSlugs ?? []).join(', '),
    wgDelivery: workgroup?.delivery ?? 'QUEUE',
    botId: bot?.botId ?? '',
    botSessionStrategy: bot?.sessionStrategy ?? 'ALWAYS_NEW',
    appliedPresetKey: null,
  };
}

export interface AutomationTriggerFormSavedPayload {
  trigger: AutomationTriggerFieldsFragment;
  webhookSecret: string | null;
  mode: 'create' | 'edit';
}

export interface AutomationTriggerFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 编辑态传入；新建态为 null/undefined */
  trigger?: AutomationTriggerFieldsFragment | null;
  presets?: AutomationWebhookPreset[];
  onSaved?: (payload: AutomationTriggerFormSavedPayload) => void | Promise<void>;
}

function parseInteger(value: string): number {
  if (!/^\d+$/.test(value.trim())) return NaN;
  return Number(value.trim());
}

function isValidHeaderName(value: string): boolean {
  return /^[A-Za-z0-9-]{1,64}$/.test(value);
}

/**
 * 新建 / 编辑自动化触发器表单：
 * - 基础信息、触发方式（Cron 实时未来 5 次预览 / Webhook 4 套外部预设与鉴权配置）、
 * - 四类触发目标选择器（复用 useHomeOverview 控制器/工作目录/已配置工作流，离线项显式标注）、
 * - 任务模板与占位符快捷插入。
 */
export default function AutomationTriggerFormDialog({
  open,
  onOpenChange,
  trigger = null,
  presets = [],
  onSaved,
}: AutomationTriggerFormDialogProps) {
  const isEdit = Boolean(trigger);
  const [form, setForm] = useState<AutomationTriggerFormState>(() => buildInitialState(trigger));
  const [formError, setFormError] = useState<string | null>(null);

  const [createTrigger, { loading: creating }] = useMutation<
    CreateAutomationTriggerMutation,
    CreateAutomationTriggerMutationVariables
  >(CREATE_AUTOMATION_TRIGGER);
  const [updateTrigger, { loading: updating }] = useMutation<
    UpdateAutomationTriggerMutation,
    UpdateAutomationTriggerMutationVariables
  >(UPDATE_AUTOMATION_TRIGGER);
  const saving = creating || updating;

  // 打开/切换编辑对象时重置本地表单；后台刷新同一触发器不覆盖用户输入
  useEffect(() => {
    if (!open) return;
    setForm(buildInitialState(trigger));
    setFormError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, trigger?.id]);

  const setField = <K extends keyof AutomationTriggerFormState>(
    key: K,
    value: AutomationTriggerFormState[K],
  ) => setForm((prev) => ({ ...prev, [key]: value }));

  const { data: homeData } = useHomeOverview();
  const home: HomeOverviewData | null = homeData ?? null;
  const controllers = home?.controllers ?? [];
  const allWorkingDirectories = home?.workingDirectories ?? [];
  const configuredWorkflows = home?.configuredWorkflows ?? [];

  const { data: workgroupData } = useQuery<GetWorkgroupSummariesQuery>(GET_WORKGROUP_SUMMARIES, {
    variables: { archived: false },
    skip: !open || form.targetKind !== 'WORKGROUP',
    fetchPolicy: 'cache-and-network',
  });
  const { data: botsData } = useQuery<GetBotsQuery>(GET_BOTS, {
    skip: !open || form.targetKind !== 'BOT',
    fetchPolicy: 'cache-and-network',
  });
  const { data: acpData } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId: form.sessionControllerId },
    skip: !open || form.targetKind !== 'SESSION' || !form.sessionControllerId,
    fetchPolicy: 'cache-and-network',
  });

  const cronExprTrimmed = form.cronExpr.trim();
  const timezoneTrimmed = form.timezone.trim();
  const previewCronExpr = useDebouncedValue(cronExprTrimmed, CRON_PREVIEW_DEBOUNCE_MS);
  const previewTimezone = useDebouncedValue(timezoneTrimmed, CRON_PREVIEW_DEBOUNCE_MS);
  const previewPending =
    previewCronExpr !== cronExprTrimmed || previewTimezone !== timezoneTrimmed;
  const previewMatchesCurrent = !previewPending;
  const previewEnabled =
    open && form.kind === 'CRON' && Boolean(previewCronExpr) && Boolean(previewTimezone);
  const {
    data: previewData,
    loading: previewLoading,
    error: previewError,
  } = useQuery<PreviewCronScheduleQuery, PreviewCronScheduleQueryVariables>(PREVIEW_CRON_SCHEDULE, {
    variables: { cronExpr: previewCronExpr, timezone: previewTimezone, count: 5 },
    skip: !previewEnabled,
    fetchPolicy: 'cache-first',
    notifyOnNetworkStatusChange: false,
  });
  const preview = previewData?.previewCronSchedule ?? null;

  const isControllerOnline = (controllerId: string) =>
    controllers.find((controller) => controller.id === controllerId)?.status === 'online';
  const directoryOptionSuffix = (directory: (typeof allWorkingDirectories)[number]): string => {
    const suffix: string[] = [];
    if (!isControllerOnline(directory.controllerId)) suffix.push('（控制器离线）');
    if (!directory.isEnabled) suffix.push('（已停用）');
    return suffix.join('');
  };

  const selectedWorkflow =
    configuredWorkflows.find((workflow) => workflow.id === form.wfConfiguredWorkflowId) ?? null;
  const workflowController = controllers.find(
    (controller) => controller.id === selectedWorkflow?.controllerId,
  );
  const workflowDirectoryBase = allWorkingDirectories.filter(
    (directory) =>
      directory.isEnabled &&
      isControllerOnline(directory.controllerId) &&
      (!selectedWorkflow || directory.controllerId === selectedWorkflow.controllerId),
  );
  // 仅展示在线且未停用控制器下的工作目录；编辑存量绑定时保留当前值并显式标注不可用原因
  const selectedWorkflowDirectory = allWorkingDirectories.find(
    (directory) => directory.id === form.wfWorkingDirectoryId,
  );
  const workflowDirectories =
    selectedWorkflowDirectory &&
    !workflowDirectoryBase.some((directory) => directory.id === selectedWorkflowDirectory.id)
      ? [...workflowDirectoryBase, selectedWorkflowDirectory]
      : workflowDirectoryBase;

  const sessionControllerOnline = isControllerOnline(form.sessionControllerId);
  const sessionDirectoryBase = allWorkingDirectories.filter(
    (directory) =>
      directory.controllerId === form.sessionControllerId &&
      directory.isEnabled &&
      sessionControllerOnline,
  );
  const selectedSessionDirectory = allWorkingDirectories.find(
    (directory) => directory.id === form.sessionWorkingDirectoryId,
  );
  const sessionDirectories =
    selectedSessionDirectory &&
    selectedSessionDirectory.controllerId === form.sessionControllerId &&
    !sessionDirectoryBase.some((directory) => directory.id === selectedSessionDirectory.id)
      ? [...sessionDirectoryBase, selectedSessionDirectory]
      : sessionDirectoryBase;
  const acpCapabilities = filterAcpCapabilities(acpData?.acpCapabilities).filter((capability) => capability.available);
  const acpOptions = Array.from(
    new Set([
      ...acpCapabilities.map((capability) => capability.type),
      ...(form.sessionAcpServerType ? [form.sessionAcpServerType] : []),
    ]),
  );
  if (acpOptions.length === 0) {
    acpOptions.push('opencode');
  }
  const workgroups = workgroupData?.workgroupSummaries ?? [];
  const bots = botsData?.bots ?? [];
  const timezoneChoices = Array.from(
    new Set([...COMMON_TIMEZONES, form.timezone.trim(), detectBrowserTimezone()].filter(Boolean)),
  );

  // 控制器选中且 Harness 尚未填写时，自动带入第一个可用执行环境
  useEffect(() => {
    if (!open || form.targetKind !== 'SESSION' || form.sessionAcpServerType) return;
    const firstAvailable = filterAcpCapabilities(acpData?.acpCapabilities).find((capability) => capability.available)?.type;
    if (firstAvailable) {
      setForm((prev) => ({ ...prev, sessionAcpServerType: firstAvailable }));
    }
  }, [open, form.targetKind, form.sessionAcpServerType, acpData]);

  const handleAuthModeChange = (nextMode: AutomationWebhookAuthMode) => {
    setForm((prev) => {
      if (prev.authMode === nextMode) return prev;
      let signatureHeader = prev.signatureHeader.trim();
      let signatureFormat = prev.signatureFormat;
      if (nextMode === 'BEARER_TOKEN') {
        if (!signatureHeader || signatureHeader.toLowerCase() === DEFAULT_HMAC_HEADER.toLowerCase()) {
          signatureHeader = DEFAULT_BEARER_HEADER;
        }
      } else {
        if (!signatureHeader || signatureHeader.toLowerCase() === DEFAULT_BEARER_HEADER.toLowerCase()) {
          signatureHeader = DEFAULT_HMAC_HEADER;
        }
        if (!signatureFormat) signatureFormat = 'SHA256_HEX_PREFIXED';
      }
      return {
        ...prev,
        authMode: nextMode,
        signatureHeader,
        signatureFormat,
        appliedPresetKey: null,
      };
    });
  };

  const applyPreset = (preset: AutomationWebhookPreset) => {
    setForm((prev) => ({
      ...prev,
      authMode: preset.authMode,
      signatureHeader: preset.signatureHeader,
      signatureFormat:
        preset.signatureFormat ??
        (preset.authMode === 'HMAC_SHA256' ? 'SHA256_HEX_PREFIXED' : prev.signatureFormat),
      dedupeKeyExpr: preset.dedupeKeyExpr ?? '',
      dedupeWindowSec: String(preset.dedupeWindowSec),
      cooldownSec: String(preset.cooldownSec),
      payloadTemplate: preset.payloadTemplate,
      appliedPresetKey: preset.key,
    }));
  };

  const insertPlaceholder = (token: string) => {
    setForm((prev) => {
      const base = prev.payloadTemplate;
      if (!base) return { ...prev, payloadTemplate: token };
      const separator = base.endsWith('\n') ? '' : '\n';
      return { ...prev, payloadTemplate: `${base}${separator}${token}` };
    });
  };

  const validate = (): string | null => {
    const name = form.name.trim();
    if (!name || name.length > 64) return '请填写触发器名称（1~64 字符）';
    if (form.description.trim().length > 500) return '描述不能超过 500 字符';

    if (form.kind === 'CRON') {
      if (!cronExprTrimmed) return '请填写 5 段 Cron 表达式（分 时 日 月 周）';
      if (!timezoneTrimmed) return '请填写时区（IANA，如 Asia/Shanghai）';
      if (previewMatchesCurrent && preview && !preview.valid) {
        return cronPreviewErrorMessage(preview.error);
      }
    } else {
      if (!isValidHeaderName(form.signatureHeader.trim())) {
        return '校验请求头名称不合法（仅字母、数字、连字符，1~64 字符）';
      }
      const rateLimit = parseInteger(form.rateLimitPerMinute);
      if (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 300) {
        return '限流上限需为 1~300 的整数（次/分钟）';
      }
      if (form.dedupeKeyExpr.length > 512) return '幂等去重键表达式不能超过 512 字符';
      const dedupeWindow = parseInteger(form.dedupeWindowSec);
      if (!Number.isInteger(dedupeWindow) || dedupeWindow < 0 || dedupeWindow > 86400) {
        return '去重时间窗口需为 0~86400 的整数（秒）';
      }
    }

    const cooldown = parseInteger(form.cooldownSec);
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 86400) {
      return '冷却时间需为 0~86400 的整数（秒）';
    }
    if (form.payloadTemplate.length > 16384) return '任务模板不能超过 16,384 字符';

    if (form.targetKind === 'WORKFLOW') {
      if (!form.wfConfiguredWorkflowId) return '请选择已配置工作流';
      if (!form.wfWorkingDirectoryId) return '请选择工作目录';
    } else if (form.targetKind === 'SESSION') {
      if (!form.sessionControllerId) return '请选择目标控制器';
      if (!form.sessionWorkingDirectoryId) return '请选择工作目录';
      if (!form.sessionAcpServerType.trim()) return '请选择执行环境（Harness）';
    } else if (form.targetKind === 'WORKGROUP') {
      if (!form.wgWorkgroupId) return '请选择工作组';
    } else if (form.targetKind === 'BOT') {
      if (!form.botId) return '请选择常驻 Bot';
    }
    return null;
  };

  const buildTargetConfig = (): AutomationTargetConfigInput => {
    if (form.targetKind === 'WORKFLOW') {
      return {
        workflow: {
          configuredWorkflowId: form.wfConfiguredWorkflowId,
          workingDirectoryId: form.wfWorkingDirectoryId,
          instanceNameTemplate: form.wfInstanceNameTemplate.trim() || null,
          createWorkflowWorktree: form.wfCreateWorktree,
          autoCompleteFirstHumanNode: form.wfAutoCompleteFirstHumanNode,
        },
      };
    }
    if (form.targetKind === 'SESSION') {
      return {
        session: {
          controllerId: form.sessionControllerId,
          workingDirectoryId: form.sessionWorkingDirectoryId,
          acpServerType: form.sessionAcpServerType.trim(),
          modelId: form.sessionModelId.trim() || null,
          modeId: form.sessionModeId.trim() || null,
          titleTemplate: form.sessionTitleTemplate.trim() || null,
          initNewWorktree: form.sessionInitNewWorktree,
          systemPrompt: form.sessionSystemPrompt.trim() || null,
        },
      };
    }
    if (form.targetKind === 'WORKGROUP') {
      const receiverSlugs = form.wgReceiverSlugs
        .split(/[,\s]+/)
        .map((slug) => slug.trim())
        .filter(Boolean);
      return {
        workgroup: {
          workgroupId: form.wgWorkgroupId,
          subjectTemplate: form.wgSubjectTemplate.trim() || null,
          receiverSlugs: receiverSlugs.length > 0 ? receiverSlugs : null,
          delivery: form.wgDelivery,
        },
      };
    }
    return {
      bot: {
        botId: form.botId,
        sessionStrategy: form.botSessionStrategy,
      },
    };
  };

  const buildCommonInput = () => ({
    name: form.name.trim(),
    description: form.description.trim() || null,
    targetKind: form.targetKind,
    targetConfig: buildTargetConfig(),
    payloadTemplate: form.payloadTemplate || null,
    cooldownSec: parseInteger(form.cooldownSec),
  });

  const buildCreateInput = (): CreateAutomationTriggerInput => {
    const base = buildCommonInput();
    if (form.kind === 'CRON') {
      return {
        ...base,
        kind: 'CRON',
        enabled: form.enabled,
        cronExpr: cronExprTrimmed,
        timezone: timezoneTrimmed,
        dedupeKeyExpr: null,
        dedupeWindowSec: 0,
      };
    }
    return {
      ...base,
      kind: 'WEBHOOK',
      enabled: form.enabled,
      authMode: form.authMode,
      signatureHeader: form.signatureHeader.trim(),
      signatureFormat: form.authMode === 'HMAC_SHA256' ? form.signatureFormat : null,
      rateLimitPerMinute: parseInteger(form.rateLimitPerMinute),
      dedupeKeyExpr: form.dedupeKeyExpr.trim() || null,
      dedupeWindowSec: parseInteger(form.dedupeWindowSec),
    };
  };

  const buildUpdateInput = (): UpdateAutomationTriggerInput => {
    const base = buildCommonInput();
    if (form.kind === 'CRON') {
      return {
        ...base,
        enabled: form.enabled,
        cronExpr: cronExprTrimmed,
        timezone: timezoneTrimmed,
        dedupeKeyExpr: null,
        dedupeWindowSec: 0,
      };
    }
    return {
      ...base,
      enabled: form.enabled,
      authMode: form.authMode,
      signatureHeader: form.signatureHeader.trim(),
      signatureFormat: form.authMode === 'HMAC_SHA256' ? form.signatureFormat : null,
      rateLimitPerMinute: parseInteger(form.rateLimitPerMinute),
      dedupeKeyExpr: form.dedupeKeyExpr.trim() || null,
      dedupeWindowSec: parseInteger(form.dedupeWindowSec),
    };
  };

  const handleSubmit = async () => {
    const validationError = validate();
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError(null);
    try {
      if (isEdit && trigger) {
        const { data } = await updateTrigger({
          variables: { id: trigger.id, input: buildUpdateInput() },
        });
        const updated = data?.updateAutomationTrigger;
        if (updated) {
          await onSaved?.({ trigger: updated, webhookSecret: null, mode: 'edit' });
        }
      } else {
        const { data } = await createTrigger({
          variables: { input: buildCreateInput() },
        });
        const payload = data?.createAutomationTrigger;
        if (payload) {
          await onSaved?.({
            trigger: payload.trigger,
            webhookSecret: payload.webhookSecret ?? null,
            mode: 'create',
          });
        }
      }
    } catch (error) {
      const message = automationErrorMessage(
        error,
        isEdit ? '更新触发器失败，请稍后重试' : '创建触发器失败，请稍后重试',
      );
      setFormError(message);
      toast.error(message);
    }
  };

  const previewButtonLabel = form.kind === 'CRON' ? '定时触发（Cron）' : 'Webhook 入站';

  const previewRunsList = preview?.valid ? (
    <ol className="mt-1.5 min-w-0 space-y-1">
      {preview.nextRuns.map((iso, index) => (
        <li key={iso} data-testid="automation-cron-preview-time" title={iso} className="min-w-0 overflow-hidden rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-xs tabular-nums text-foreground break-all">
          {index + 1}. {formatDateTimeInTimeZone(iso, previewTimezone)}
        </li>
      ))}
    </ol>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="min-w-0 grid-cols-1 sm:max-w-3xl"
        data-testid="automation-trigger-form-dialog"
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle className="min-w-0 wrap-anywhere">
            {isEdit ? `编辑自动化触发器 · ${trigger?.name ?? ''}` : '新建自动化触发器'}
          </DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">
            配置触发方式、触发目标与任务内容模板。保存后可在详情页预览渲染并手动测试触发。
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-5">
          {/* 基础信息 */}
          <section className="min-w-0 space-y-3">
            <h3 className="text-sm font-semibold text-foreground">基础信息</h3>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="automation-form-name">名称</Label>
                <Input
                  id="automation-form-name"
                  aria-label="名称"
                  value={form.name}
                  maxLength={64}
                  placeholder="如：每日安全巡检"
                  onChange={(event) => setField('name', event.target.value)}
                />
                <p className="text-xs text-muted-foreground tabular-nums">{form.name.trim().length} / 64</p>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="automation-form-description">描述（可选）</Label>
                <Input
                  id="automation-form-description"
                  aria-label="描述"
                  value={form.description}
                  maxLength={500}
                  placeholder="简要描述该触发器的用途"
                  onChange={(event) => setField('description', event.target.value)}
                />
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <Switch
                aria-label="启用触发器"
                data-testid="automation-form-enabled"
                checked={form.enabled}
                onCheckedChange={(checked) => setField('enabled', checked === true)}
              />
              <span className="text-sm text-muted-foreground">
                {form.enabled ? '保存后立即启用' : '保存为停用状态'}
              </span>
            </div>
          </section>

          {/* 触发方式 */}
          <section className="min-w-0 space-y-3 border-t border-border pt-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">触发方式</h3>
              {isEdit ? (
                <span data-testid="automation-form-kind-locked" className="text-xs text-muted-foreground">
                  创建后触发类型不可更改 · {previewButtonLabel}
                </span>
              ) : (
                <SegmentedControl<AutomationTriggerKind>
                  aria-label="触发类型"
                  size="sm"
                  value={form.kind}
                  onValueChange={(value) => setField('kind', value)}
                  options={KIND_OPTIONS}
                />
              )}
            </div>

            {form.kind === 'CRON' && (
              <div className="min-w-0 space-y-3">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="常用定时预设">
                  {CRON_PRESETS.map((preset) => {
                    const active = form.cronExpr.trim() === preset.expression;
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        data-testid={`cron-preset-${preset.key}`}
                        aria-pressed={active}
                        onClick={() => setField('cronExpr', preset.expression)}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          active
                            ? 'border-primary/50 bg-primary/12 text-primary'
                            : 'border-border bg-card text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-cron-expr">Cron 表达式（5 段）</Label>
                    <Input
                      id="automation-form-cron-expr"
                      aria-label="Cron 表达式"
                      value={form.cronExpr}
                      placeholder="分 时 日 月 周，如 0 9 * * 1-5"
                      className="font-mono"
                      onChange={(event) => setField('cronExpr', event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      标准 5 段表达式（分 时 日 月 周），任意相邻触发间隔不得小于 5 分钟。
                    </p>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-timezone">时区（IANA）</Label>
                    <Input
                      id="automation-form-timezone"
                      aria-label="时区"
                      list="automation-timezone-options"
                      value={form.timezone}
                      placeholder="Asia/Shanghai"
                      className="font-mono"
                      onChange={(event) => setField('timezone', event.target.value)}
                    />
                    <datalist id="automation-timezone-options">
                      {timezoneChoices.map((zone) => (
                        <option key={zone} value={zone} />
                      ))}
                    </datalist>
                  </div>
                </div>

                <div
                  className="min-w-0 rounded-lg border border-border bg-muted/25 p-3"
                  data-testid="automation-cron-preview"
                >
                  <h4 className="min-w-0 wrap-anywhere text-xs font-medium text-muted-foreground">
                    未来 5 次运行时间（时区：{previewTimezone || '—'}）
                  </h4>
                  {!cronExprTrimmed || !timezoneTrimmed ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      输入合法的 5 段 Cron 表达式与时区后展示未来 5 次运行时间。
                    </p>
                  ) : previewPending ? (
                    <>
                      <p className="mt-1 text-xs text-muted-foreground">预览计算中…</p>
                      {previewRunsList}
                    </>
                  ) : previewLoading && !preview ? (
                    <p className="mt-1 text-xs text-muted-foreground">预览计算中…</p>
                  ) : previewError && !preview ? (
                    <p className="mt-1 text-xs text-destructive-text" role="alert">
                      {automationErrorMessage(previewError, '定时表达式校验失败，请稍后重试')}
                    </p>
                  ) : preview?.valid ? (
                    previewRunsList
                  ) : (
                    <p
                      className="mt-1 text-xs text-destructive-text wrap-anywhere"
                      role="alert"
                      data-testid="automation-cron-preview-error"
                    >
                      {cronPreviewErrorMessage(preview?.error)}
                    </p>
                  )}
                </div>
              </div>
            )}

            {form.kind === 'WEBHOOK' && (
              <div className="min-w-0 space-y-4">
                <div className="min-w-0 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">外部系统预设（一键填充，可继续修改）</p>
                  {presets.length > 0 ? (
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                      {presets.map((preset) => {
                        const active = form.appliedPresetKey === preset.key;
                        return (
                          <button
                            key={preset.key}
                            type="button"
                            data-testid={`automation-preset-${preset.key}`}
                            aria-pressed={active}
                            onClick={() => applyPreset(preset)}
                            className={`min-w-0 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              active
                                ? 'border-primary/50 bg-primary/10'
                                : 'border-border bg-card hover:bg-muted/40'
                            }`}
                          >
                            <span className="flex min-w-0 items-center justify-between gap-2">
                              <span className="min-w-0 wrap-anywhere text-sm font-medium text-foreground">
                                {preset.label}
                              </span>
                              {active && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
                            </span>
                            <span className="mt-0.5 block min-w-0 wrap-anywhere text-xs text-muted-foreground">
                              {preset.description}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      暂无可用的外部系统预设，可直接手动配置鉴权、去重与冷却参数。
                    </p>
                  )}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <span className="text-sm font-medium text-foreground">鉴权模式</span>
                  <div>
                    <SegmentedControl<AutomationWebhookAuthMode>
                      aria-label="鉴权模式"
                      size="sm"
                      value={form.authMode}
                      onValueChange={handleAuthModeChange}
                      options={[
                        { value: 'HMAC_SHA256', label: authModeLabel('HMAC_SHA256') },
                        { value: 'BEARER_TOKEN', label: authModeLabel('BEARER_TOKEN') },
                      ]}
                    />
                  </div>
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-signature-header">校验请求头</Label>
                    <Input
                      id="automation-form-signature-header"
                      aria-label="校验请求头"
                      value={form.signatureHeader}
                      placeholder={
                        form.authMode === 'BEARER_TOKEN'
                          ? 'Authorization 或 X-Gitlab-Token'
                          : 'X-ZAG-Signature-256 或 Linear-Signature'
                      }
                      className="font-mono"
                      onChange={(event) => setField('signatureHeader', event.target.value)}
                    />
                  </div>
                  {form.authMode === 'HMAC_SHA256' ? (
                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor="automation-form-signature-format">签名格式</Label>
                      <select
                        id="automation-form-signature-format"
                        aria-label="签名格式"
                        className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                        value={form.signatureFormat}
                        onChange={(event) =>
                          setField('signatureFormat', event.target.value as AutomationSignatureFormat)
                        }
                      >
                        {SIGNATURE_FORMAT_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="flex min-w-0 items-end">
                      <p className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
                        令牌校验：Authorization 校验 Bearer &lt;密钥&gt;；自定义请求头原值比对密钥。
                      </p>
                    </div>
                  )}
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-dedupe-key">幂等去重键表达式（可选）</Label>
                    <Input
                      id="automation-form-dedupe-key"
                      aria-label="幂等去重键表达式"
                      value={form.dedupeKeyExpr}
                      placeholder="如 gitlab:{{payload.object_kind}}:{{payload.object_attributes.iid}}"
                      className="font-mono text-xs"
                      onChange={(event) => setField('dedupeKeyExpr', event.target.value)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-dedupe-window">去重时间窗口（秒，0~86400）</Label>
                    <Input
                      id="automation-form-dedupe-window"
                      aria-label="去重时间窗口"
                      type="number"
                      min={0}
                      max={86400}
                      value={form.dedupeWindowSec}
                      onChange={(event) => setField('dedupeWindowSec', event.target.value)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-cooldown">冷却时间（秒，0~86400）</Label>
                    <Input
                      id="automation-form-cooldown"
                      aria-label="冷却时间"
                      type="number"
                      min={0}
                      max={86400}
                      value={form.cooldownSec}
                      onChange={(event) => setField('cooldownSec', event.target.value)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-rate-limit">频率限制（次/分钟，1~300）</Label>
                    <Input
                      id="automation-form-rate-limit"
                      aria-label="频率限制"
                      type="number"
                      min={1}
                      max={300}
                      value={form.rateLimitPerMinute}
                      onChange={(event) => setField('rateLimitPerMinute', event.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 触发目标 */}
          <section className="min-w-0 space-y-3 border-t border-border pt-4">
            <h3 className="text-sm font-semibold text-foreground">触发目标</h3>
            <div>
              <SegmentedControl<AutomationTargetKind>
                aria-label="触发目标类型"
                size="sm"
                value={form.targetKind}
                onValueChange={(value) => setField('targetKind', value)}
                options={TARGET_KIND_OPTIONS}
              />
            </div>

            {form.targetKind === 'WORKFLOW' && (
              <div className="min-w-0 space-y-3">
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-workflow">已配置工作流</Label>
                    <select
                      id="automation-form-workflow"
                      aria-label="已配置工作流"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.wfConfiguredWorkflowId}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        const nextWorkflow =
                          configuredWorkflows.find((workflow) => workflow.id === nextId) ?? null;
                        const matchingDirectories = allWorkingDirectories.filter(
                          (directory) =>
                            directory.isEnabled &&
                            isControllerOnline(directory.controllerId) &&
                            (!nextWorkflow || directory.controllerId === nextWorkflow.controllerId),
                        );
                        setForm((prev) => ({
                          ...prev,
                          wfConfiguredWorkflowId: nextId,
                          wfWorkingDirectoryId: matchingDirectories.some(
                            (directory) => directory.id === prev.wfWorkingDirectoryId,
                          )
                            ? prev.wfWorkingDirectoryId
                            : '',
                        }));
                      }}
                    >
                      <option value="">请选择已配置工作流</option>
                      {configuredWorkflows.map((workflow) => {
                        const controller = controllers.find(
                          (item) => item.id === workflow.controllerId,
                        );
                        const offline = controller && controller.status !== 'online';
                        return (
                          <option key={workflow.id} value={workflow.id}>
                            {workflow.name} · {controller?.name ?? '未知控制器'}
                            {offline ? '（离线）' : ''}
                          </option>
                        );
                      })}
                    </select>
                    {selectedWorkflow && workflowController && workflowController.status !== 'online' && (
                      <p className="text-xs text-warning-text">
                        目标控制器当前离线，暂无可用工作目录；触发时可能失败，请等待控制器上线。
                      </p>
                    )}
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-workflow-directory">工作目录</Label>
                    <select
                      id="automation-form-workflow-directory"
                      aria-label="工作目录"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.wfWorkingDirectoryId}
                      onChange={(event) => setField('wfWorkingDirectoryId', event.target.value)}
                    >
                      <option value="">请选择工作目录</option>
                      {workflowDirectories.map((directory) => (
                        <option key={directory.id} value={directory.id}>
                          {directory.name}
                          {directoryOptionSuffix(directory)}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-muted-foreground">
                      仅展示在线控制器下已启用的工作目录。
                    </p>
                  </div>
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-instance-name">实例命名模板（可选）</Label>
                    <Input
                      id="automation-form-instance-name"
                      aria-label="实例命名模板"
                      value={form.wfInstanceNameTemplate}
                      placeholder="如 巡检-{{trigger.name}}"
                      className="font-mono text-xs"
                      onChange={(event) => setField('wfInstanceNameTemplate', event.target.value)}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-2 text-sm">
                    <label className="flex min-w-0 items-center gap-2">
                      <Switch
                        aria-label="启用工作流级独立工作树"
                        checked={form.wfCreateWorktree}
                        onCheckedChange={(checked) => setField('wfCreateWorktree', checked === true)}
                      />
                      <span className="text-muted-foreground">启用工作流级独立工作树</span>
                    </label>
                    <label className="flex min-w-0 items-center gap-2">
                      <Switch
                        aria-label="自动完成首个输入节点"
                        checked={form.wfAutoCompleteFirstHumanNode}
                        onCheckedChange={(checked) =>
                          setField('wfAutoCompleteFirstHumanNode', checked === true)
                        }
                      />
                      <span className="text-muted-foreground">自动完成首个输入节点</span>
                    </label>
                  </div>
                </div>
              </div>
            )}

            {form.targetKind === 'SESSION' && (
              <div className="min-w-0 space-y-3">
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-session-controller">目标控制器</Label>
                    <select
                      id="automation-form-session-controller"
                      aria-label="目标控制器"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.sessionControllerId}
                      onChange={(event) =>
                        setForm((prev) => ({
                          ...prev,
                          sessionControllerId: event.target.value,
                          sessionWorkingDirectoryId: '',
                        }))
                      }
                    >
                      <option value="">请选择目标控制器</option>
                      {controllers.map((controller) => (
                        <option key={controller.id} value={controller.id}>
                          {controller.name}
                          {controller.status !== 'online' ? '（离线）' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-session-directory">工作目录</Label>
                    <select
                      id="automation-form-session-directory"
                      aria-label="工作目录"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.sessionWorkingDirectoryId}
                      onChange={(event) => setField('sessionWorkingDirectoryId', event.target.value)}
                    >
                      <option value="">请选择工作目录</option>
                      {sessionDirectories.map((directory) => (
                        <option key={directory.id} value={directory.id}>
                          {directory.name}
                          {directoryOptionSuffix(directory)}
                        </option>
                      ))}
                    </select>
                    {form.sessionControllerId && !sessionControllerOnline && (
                      <p className="text-xs text-warning-text">
                        目标控制器当前离线，暂无可用工作目录；请等待控制器上线或选择在线控制器。
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      仅展示在线控制器下已启用的工作目录。
                    </p>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-session-harness">执行环境（Harness）</Label>
                    <select
                      id="automation-form-session-harness"
                      aria-label="执行环境"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.sessionAcpServerType}
                      onChange={(event) => setField('sessionAcpServerType', event.target.value)}
                    >
                      <option value="">请选择执行环境</option>
                      {acpOptions.map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-session-title">会话标题模板（可选）</Label>
                    <Input
                      id="automation-form-session-title"
                      aria-label="会话标题模板"
                      value={form.sessionTitleTemplate}
                      placeholder="如 告警排查-{{trigger.name}}"
                      className="font-mono text-xs"
                      onChange={(event) => setField('sessionTitleTemplate', event.target.value)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-session-model">模型 ID（可选）</Label>
                    <Input
                      id="automation-form-session-model"
                      aria-label="模型 ID"
                      value={form.sessionModelId}
                      placeholder="留空使用默认模型"
                      onChange={(event) => setField('sessionModelId', event.target.value)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-session-mode">模式 ID（可选）</Label>
                    <Input
                      id="automation-form-session-mode"
                      aria-label="模式 ID"
                      value={form.sessionModeId}
                      placeholder="留空使用默认模式"
                      onChange={(event) => setField('sessionModeId', event.target.value)}
                    />
                  </div>
                </div>
                <label className="flex min-w-0 items-center gap-2 text-sm">
                  <Switch
                    aria-label="初始化独立工作树"
                    checked={form.sessionInitNewWorktree}
                    onCheckedChange={(checked) => setField('sessionInitNewWorktree', checked === true)}
                  />
                  <span className="text-muted-foreground">初始化独立工作树</span>
                </label>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="automation-form-session-system-prompt">系统提示词（可选）</Label>
                  <Textarea
                    id="automation-form-session-system-prompt"
                    aria-label="系统提示词"
                    value={form.sessionSystemPrompt}
                    placeholder="为新会话追加的系统提示词"
                    className="min-h-16 min-w-0 break-all"
                    onChange={(event) => setField('sessionSystemPrompt', event.target.value)}
                  />
                </div>
              </div>
            )}

            {form.targetKind === 'WORKGROUP' && (
              <div className="min-w-0 space-y-3">
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-workgroup">工作组</Label>
                    <select
                      id="automation-form-workgroup"
                      aria-label="工作组"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.wgWorkgroupId}
                      onChange={(event) => setField('wgWorkgroupId', event.target.value)}
                    >
                      <option value="">请选择工作组</option>
                      {workgroups.map((workgroup) => (
                        <option key={workgroup.id} value={workgroup.id}>
                          {workgroup.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-workgroup-delivery">投递方式</Label>
                    <select
                      id="automation-form-workgroup-delivery"
                      aria-label="投递方式"
                      className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={form.wgDelivery}
                      onChange={(event) =>
                        setField('wgDelivery', event.target.value as 'QUEUE' | 'INTERRUPT')
                      }
                    >
                      <option value="QUEUE">排队（默认）</option>
                      <option value="INTERRUPT">紧急打断</option>
                    </select>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-workgroup-subject">主题模板（可选）</Label>
                    <Input
                      id="automation-form-workgroup-subject"
                      aria-label="主题模板"
                      value={form.wgSubjectTemplate}
                      placeholder="如 自动化任务 {{trigger.name}}"
                      className="font-mono text-xs"
                      onChange={(event) => setField('wgSubjectTemplate', event.target.value)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="automation-form-workgroup-receivers">接收角色 slug（可选，逗号分隔）</Label>
                    <Input
                      id="automation-form-workgroup-receivers"
                      aria-label="接收角色 slug"
                      value={form.wgReceiverSlugs}
                      placeholder="留空默认发给编排者 @orchestrator"
                      onChange={(event) => setField('wgReceiverSlugs', event.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {form.targetKind === 'BOT' && (
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="automation-form-bot">常驻 Bot</Label>
                  <select
                    id="automation-form-bot"
                    aria-label="常驻 Bot"
                    className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    value={form.botId}
                    onChange={(event) => setField('botId', event.target.value)}
                  >
                    <option value="">请选择常驻 Bot</option>
                    {bots.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        {bot.name}（{bot.scope === 'WORKSPACE' ? '工作区 Bot' : '项目 Bot'}
                        {bot.controllerOnline === false ? ' · 离线' : ''}）
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="automation-form-bot-strategy">会话策略</Label>
                  <select
                    id="automation-form-bot-strategy"
                    aria-label="会话策略"
                    className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    value={form.botSessionStrategy}
                    onChange={(event) =>
                      setField(
                        'botSessionStrategy',
                        event.target.value as 'ALWAYS_NEW' | 'REUSE_LATEST',
                      )
                    }
                  >
                    <option value="ALWAYS_NEW">每次新建会话</option>
                    <option value="REUSE_LATEST">复用最近未结束会话</option>
                  </select>
                </div>
              </div>
            )}
          </section>

          {/* 任务模板 */}
          <section className="min-w-0 space-y-3 border-t border-border pt-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">任务内容模板</h3>
              <span className="text-xs text-muted-foreground tabular-nums">
                {form.payloadTemplate.length} / 16384
              </span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">插入占位符：</span>
              {PLACEHOLDERS.map((placeholder) => (
                <Button
                  key={placeholder}
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid={`automation-placeholder-${placeholder}`}
                  aria-label={`插入占位符 ${placeholder}`}
                  onClick={() => insertPlaceholder(placeholder)}
                >
                  <Plus className="size-3" />
                  <span className="font-mono">{placeholder}</span>
                </Button>
              ))}
            </div>
            <Textarea
              id="automation-form-payload-template"
              aria-label="任务内容模板"
              data-testid="automation-form-payload-template"
              value={form.payloadTemplate}
              maxLength={16384}
              placeholder="使用 {{payload.issue.title}} 等占位符安全提取入站字段，如：处理事件：{{payload.issue.title}}"
              className="min-h-28 min-w-0 font-mono text-xs break-all"
              onChange={(event) => setField('payloadTemplate', event.target.value)}
            />
            <p className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
              支持 {'{{payload.字段}}'}、{'{{headers.名称}}'}、{'{{trigger.name}}'}、{'{{meta.triggeredAt}}'}；
              严禁脚本或表达式求值，单次渲染超过 32,000 字符自动截断。
            </p>
          </section>

          {formError && (
            <p
              role="alert"
              data-testid="automation-form-error"
              className="min-w-0 wrap-anywhere rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
            >
              {formError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button
            type="button"
            data-testid="automation-form-submit"
            disabled={saving}
            onClick={() => void handleSubmit()}
          >
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            {isEdit ? '保存修改' : '创建触发器'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
