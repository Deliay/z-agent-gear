import { filterAcpCapabilities } from '@/lib/acp-capabilities';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Bot as BotIcon, ChevronDown, Eye, Pencil } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { SegmentedControl } from '@/components/ui/segmented-control';
import MarkdownContent from '@/components/session/MarkdownContent';
import ProjectBotWarning from '@/components/bot/ProjectBotWarning';
import {
  GET_ACP_CAPABILITIES,
  GET_ACP_SERVER_OPTIONS,
} from '@/graphql/queries';
import type {
  BotRuntimeModeValue,
  BotScopeValue,
  BotToolGroupMetaData,
  ControllerData,
  CreateBotInputData,
  GetAcpCapabilitiesQuery,
  GetAcpServerOptionsQuery,
  ModelData,
  UpdateBotInputData,
  WorkingDirectoryData,
} from '@/graphql/types';
import { botErrorMessage } from '@/lib/bot-error-messages';
import {
  BOT_AVATAR_PRESETS,
  isImageAvatar,
  isValidBotAvatar,
  normalizeBotAvatar,
} from '@/lib/bot-avatar';

export interface BotFormValues {
  scope: BotScopeValue;
  slug: string;
  name: string;
  description: string;
  avatar: string;
  soulMarkdown: string;
  runtimeMode: BotRuntimeModeValue;
  controllerId: string;
  workingDirectoryId: string;
  defaultHarnessKey: string;
  defaultModelId: string;
  defaultModeId: string;
  enabledToolGroups: string[];
  autoDistillMemory: boolean;
  autoWakeCloudHost: boolean;
}

export interface BotFormProps {
  mode: 'create' | 'edit';
  initialValues?: Partial<BotFormValues> & { id?: string; projectBot?: boolean };
  toolGroups: BotToolGroupMetaData[];
  controllers?: ControllerData[];
  workingDirectories?: WorkingDirectoryData[];
  models?: ModelData[];
  modelsLoading?: boolean;
  modelsReady?: boolean;
  harnessOptions?: string[];
  modeOptions?: Array<{ id: string; name: string }>;
  readOnly?: boolean;
  draftKey?: string;
  submitting?: boolean;
  onSubmit: (input: CreateBotInputData | UpdateBotInputData) => Promise<void> | void;
  onCancel?: () => void;
}

export const BOT_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const BOT_NAME_MAX_LENGTH = 64;
export const BOT_SOUL_MAX_LENGTH = 200000;
const BOT_DESCRIPTION_MAX_LENGTH = 2000;

function normalizeValues(
  initialValues: BotFormProps['initialValues'],
  toolGroups: BotToolGroupMetaData[],
): BotFormValues {
  const scope = initialValues?.scope ?? (initialValues?.projectBot ? 'PROJECT' : 'WORKSPACE');
  const runtimeMode: BotRuntimeModeValue =
    scope === 'PROJECT'
      ? 'CONTROLLER'
      : initialValues?.runtimeMode ?? 'HOSTED';
  const defaultGroups =
    initialValues?.enabledToolGroups ??
    toolGroups.filter((group) => group.defaultEnabled).map((group) => group.key);
  const enabledToolGroups = [...defaultGroups];
  if (scope === 'WORKSPACE' && runtimeMode === 'HOSTED' && !enabledToolGroups.includes('bot_memory')) {
    enabledToolGroups.push('bot_memory');
  }
  return {
    scope,
    slug: initialValues?.slug ?? '',
    name: initialValues?.name ?? '',
    description: initialValues?.description ?? '',
    avatar: initialValues?.avatar ?? '',
    soulMarkdown: initialValues?.soulMarkdown ?? '',
    runtimeMode,
    controllerId: initialValues?.controllerId ?? '',
    workingDirectoryId: initialValues?.workingDirectoryId ?? '',
    defaultHarnessKey: initialValues?.defaultHarnessKey ?? '',
    defaultModelId: initialValues?.defaultModelId ?? '',
    defaultModeId: initialValues?.defaultModeId ?? '',
    enabledToolGroups,
    autoDistillMemory: initialValues?.autoDistillMemory ?? false,
    autoWakeCloudHost: initialValues?.autoWakeCloudHost ?? false,
  };
}

interface StoredDraft extends BotFormValues {
  savedAt?: string;
}

function readDraft(key: string | undefined): StoredDraft | null {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as StoredDraft;
  } catch {
    return null;
  }
}

function writeDraft(key: string | undefined, values: BotFormValues): void {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify({ ...values, savedAt: new Date().toISOString() }));
  } catch {
    // localStorage 不可写时仅本次会话生效
  }
}

function clearDraft(key: string | undefined): void {
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/** 让草稿 key 中的 scope 段始终与当前表单 values.scope 一致。 */
function draftKeyForScope(baseKey: string, scope: BotScopeValue): string {
  const parts = baseKey.split(':');
  if (
    parts.length >= 3 &&
    parts[0] === 'bot-form-draft' &&
    (parts[1] === 'create' || parts[1] === 'edit')
  ) {
    parts[2] = scope;
    return parts.join(':');
  }
  return `${baseKey}:${scope}`;
}

/** 恢复草稿时按当前形态/运行方式清理不兼容字段，避免跨形态/遗留草稿污染。 */
function sanitizeDraftValues(
  initial: BotFormValues,
  draft: StoredDraft,
  toolGroups: BotToolGroupMetaData[],
): BotFormValues {
  const knownKeys = new Set(toolGroups.map((group) => group.key));
  const scopeMatches = draft.scope === initial.scope;
  const draftGroups = (Array.isArray(draft.enabledToolGroups) ? draft.enabledToolGroups : []).filter(
    (key) => knownKeys.has(key),
  );
  const baseGroups = (scopeMatches ? draftGroups : initial.enabledToolGroups).filter((key) =>
    knownKeys.has(key),
  );
  const next: BotFormValues = {
    ...initial,
    ...draft,
    scope: initial.scope,
    runtimeMode: !scopeMatches
      ? initial.runtimeMode
      : initial.scope === 'PROJECT'
        ? 'CONTROLLER'
        : draft.runtimeMode === 'CONTROLLER' || draft.runtimeMode === 'HOSTED'
          ? draft.runtimeMode
          : initial.runtimeMode,
    // 跨形态残留草稿：清空运行绑定/Harness/模式等不兼容字段
    controllerId: scopeMatches ? draft.controllerId ?? '' : '',
    workingDirectoryId: scopeMatches ? draft.workingDirectoryId ?? '' : '',
    defaultHarnessKey: scopeMatches ? draft.defaultHarnessKey ?? '' : '',
    defaultModeId: scopeMatches ? draft.defaultModeId ?? '' : '',
    autoWakeCloudHost:
      scopeMatches && initial.scope === 'PROJECT' ? Boolean(draft.autoWakeCloudHost) : false,
  };
  if (next.scope === 'PROJECT') {
    next.runtimeMode = 'CONTROLLER';
    next.enabledToolGroups = baseGroups.filter((key) => key !== 'bot_memory');
  } else if (next.runtimeMode === 'HOSTED') {
    next.controllerId = '';
    next.workingDirectoryId = '';
    next.defaultHarnessKey = '';
    next.defaultModeId = '';
    next.enabledToolGroups = Array.from(new Set([...baseGroups, 'bot_memory']));
  } else {
    next.enabledToolGroups = baseGroups.filter((key) => key !== 'bot_memory');
  }
  return next;
}

function controllerUnavailableReason(controller: ControllerData | undefined): string | null {
  if (!controller) return '请选择控制器';
  if (controller.type === 'cloud') {
    if (!controller.cloudHost || controller.cloudHost.status === 'STOPPED') {
      return '云电脑处于休眠状态，请先启动云电脑后再保存项目 Bot';
    }
    if (controller.cloudHost.deletedAt) return '云容器已删除，请重新选择控制器';
    if (controller.cloudHost.status !== 'RUNNING') {
      return '云电脑未运行，请先启动云电脑后再保存项目 Bot';
    }
  }
  if (controller.status !== 'online') return '控制器离线，请先启动控制器后再保存项目 Bot';
  return null;
}

/** 受控 Bot 创建/编辑表单（草稿持久化、工具组元数据驱动、项目 Bot 强提示确认）。 */
export default function BotForm({
  mode,
  initialValues,
  toolGroups,
  controllers = [],
  workingDirectories = [],
  models = [],
  modelsLoading = false,
  modelsReady = true,
  harnessOptions,
  modeOptions,
  readOnly = false,
  draftKey,
  submitting = false,
  onSubmit,
  onCancel,
}: BotFormProps) {
  const draftScope = initialValues?.scope ?? (initialValues?.projectBot ? 'PROJECT' : 'WORKSPACE');
  const draftKeyBase =
    draftKey ?? `bot-form-draft:${mode}:${draftScope}:${initialValues?.id ?? initialValues?.slug ?? 'new'}`;
  const initialDraftKey = draftKeyForScope(draftKeyBase, draftScope);
  const [baseline] = useState<BotFormValues>(() => normalizeValues(initialValues, toolGroups));

  const [values, setValues] = useState<BotFormValues>(() => {
    const initial = normalizeValues(initialValues, toolGroups);
    const draft = readDraft(initialDraftKey);
    if (!draft) return initial;
    return sanitizeDraftValues(initial, draft, toolGroups);
  });
  const effectiveDraftKey = draftKeyForScope(draftKeyBase, values.scope);
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [soulPreview, setSoulPreview] = useState(false);
  const [unavailableDefaultModelId, setUnavailableDefaultModelId] = useState('');

  const candidateModelIds = useMemo(() => new Set(models.map((model) => model.id)), [models]);

  useEffect(() => {
    if (!modelsReady) return;
    const savedDefaultModelId = baseline.defaultModelId;
    const savedUnavailable =
      Boolean(savedDefaultModelId) && !candidateModelIds.has(savedDefaultModelId);
    setUnavailableDefaultModelId(savedUnavailable ? savedDefaultModelId : '');
    setValues((prev) => {
      const currentDefaultModelId = prev.defaultModelId;
      if (!currentDefaultModelId || candidateModelIds.has(currentDefaultModelId)) return prev;
      return { ...prev, defaultModelId: '' };
    });
  }, [baseline.defaultModelId, candidateModelIds, modelsReady]);

  const bindingChanged =
    values.controllerId !== baseline.controllerId ||
    values.workingDirectoryId !== baseline.workingDirectoryId;
  const soulChanged = values.soulMarkdown !== baseline.soulMarkdown;
  const runtimeChanged = values.runtimeMode !== baseline.runtimeMode;
  const needsProjectAck =
    values.scope === 'PROJECT' &&
    (mode === 'create' || bindingChanged || soulChanged || runtimeChanged);

  useEffect(() => {
    writeDraft(effectiveDraftKey, values);
  }, [effectiveDraftKey, values]);

  // harness 选项：未注入时按所选控制器查询 ACP 能力
  const { data: capabilitiesData } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId: values.controllerId },
    skip: !values.controllerId || harnessOptions !== undefined,
  });

  // mode 选项：未注入时按控制器 + Harness 探测
  const { data: serverOptionsData } = useQuery<GetAcpServerOptionsQuery>(GET_ACP_SERVER_OPTIONS, {
    variables: { controllerId: values.controllerId, acpServerType: values.defaultHarnessKey },
    skip: !values.controllerId || !values.defaultHarnessKey || modeOptions !== undefined,
  });

  const resolvedHarnessOptions = useMemo(() => {
    if (harnessOptions) return harnessOptions;
    const capabilities = filterAcpCapabilities(capabilitiesData?.acpCapabilities);
    return capabilities.filter((item) => item.available).map((item) => item.type);
  }, [capabilitiesData, harnessOptions]);

  const resolvedModeOptions = useMemo(() => {
    if (modeOptions) return modeOptions;
    return serverOptionsData?.acpServerOptions?.modes ?? [];
  }, [modeOptions, serverOptionsData]);

  const visibleControllers = useMemo(
    () => controllers.filter((controller) => !(controller.type === 'cloud' && controller.cloudHost?.deletedAt)),
    [controllers],
  );
  const selectedController = visibleControllers.find((controller) => controller.id === values.controllerId);
  const controllerOptions = useMemo(() => {
    if (selectedController || !values.controllerId) return visibleControllers;
    return visibleControllers;
  }, [selectedController, values.controllerId, visibleControllers]);

  const availableWorkingDirectories = useMemo(
    () =>
      workingDirectories.filter(
        (directory) => directory.isEnabled && directory.controllerId === values.controllerId,
      ),
    [values.controllerId, workingDirectories],
  );

  const projectProjectUnavailableReason =
    values.scope === 'PROJECT'
      ? controllerUnavailableReason(selectedController)
      : null;

  const update = <K extends keyof BotFormValues>(key: K, value: BotFormValues[K]) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!prev[key as string]) return prev;
      const next = { ...prev };
      delete next[key as string];
      return next;
    });
  };

  const handleScopeChange = (scope: BotScopeValue) => {
    setValues((prev) => {
      const nextRuntime: BotRuntimeModeValue = scope === 'PROJECT' ? 'CONTROLLER' : prev.runtimeMode;
      const baseGroups = prev.enabledToolGroups.filter((key) => key !== 'bot_memory');
      if (scope === 'WORKSPACE' && nextRuntime === 'HOSTED') baseGroups.push('bot_memory');
      return {
        ...prev,
        scope,
        runtimeMode: nextRuntime,
        controllerId: scope === 'PROJECT' ? prev.controllerId : prev.controllerId,
        workingDirectoryId: scope === 'PROJECT' ? prev.workingDirectoryId : prev.workingDirectoryId,
        enabledToolGroups: baseGroups,
      };
    });
    if (scope === 'PROJECT') setAcknowledged(false);
    setErrors({});
  };

  const handleRuntimeModeChange = (runtimeMode: BotRuntimeModeValue) => {
    if (values.scope === 'PROJECT' && runtimeMode !== 'CONTROLLER') return;
    setValues((prev) => {
      const next = { ...prev, runtimeMode };
      if (runtimeMode === 'HOSTED') {
        next.controllerId = '';
        next.workingDirectoryId = '';
        next.defaultHarnessKey = '';
        next.defaultModeId = '';
        if (!next.enabledToolGroups.includes('bot_memory')) next.enabledToolGroups = [...next.enabledToolGroups, 'bot_memory'];
      } else {
        next.enabledToolGroups = next.enabledToolGroups.filter((key) => key !== 'bot_memory');
      }
      return next;
    });
    if (values.scope === 'PROJECT') setAcknowledged(false);
  };

  const handleControllerChange = (controllerId: string) => {
    setValues((prev) => ({
      ...prev,
      controllerId,
      workingDirectoryId: '',
      defaultHarnessKey: '',
      defaultModeId: '',
    }));
    if (values.scope === 'PROJECT') setAcknowledged(false);
  };

  const handleWorkingDirectoryChange = (workingDirectoryId: string) => {
    update('workingDirectoryId', workingDirectoryId);
    if (values.scope === 'PROJECT') setAcknowledged(false);
  };

  const handleSoulChange = (soulMarkdown: string) => {
    update('soulMarkdown', soulMarkdown);
    if (values.scope === 'PROJECT') setAcknowledged(false);
  };

  const handleToolGroupChange = (key: string, checked: boolean) => {
    setValues((prev) => {
      const next = new Set(prev.enabledToolGroups);
      if (checked) next.add(key);
      else next.delete(key);
      return { ...prev, enabledToolGroups: Array.from(next) };
    });
  };

  const validate = (): Record<string, string> => {
    const next: Record<string, string> = {};
    const name = values.name.trim();
    if (!name) next.name = '请输入 Bot 名称';
    else if (name.length > BOT_NAME_MAX_LENGTH) next.name = `名称不能超过 ${BOT_NAME_MAX_LENGTH} 个字符`;
    if (values.description.length > BOT_DESCRIPTION_MAX_LENGTH) {
      next.description = `描述不能超过 ${BOT_DESCRIPTION_MAX_LENGTH} 个字符`;
    }
    if (mode === 'create') {
      if (!values.slug.trim()) next.slug = '请输入短标识';
      else if (!BOT_SLUG_REGEX.test(values.slug.trim())) {
        next.slug = '仅允许小写字母、数字与连字符，长度 1~64，且需以字母或数字开头';
      }
    }
    if (values.soulMarkdown.length > BOT_SOUL_MAX_LENGTH) {
      next.soulMarkdown = `人设内容不能超过 ${BOT_SOUL_MAX_LENGTH} 个字符`;
    }
    if (values.runtimeMode === 'CONTROLLER' || values.scope === 'PROJECT') {
      if (!values.controllerId) next.controllerId = '请选择控制器';
      if (!values.workingDirectoryId) next.workingDirectoryId = '请选择工作目录';
    }
    if (values.scope === 'PROJECT' && needsProjectAck && projectProjectUnavailableReason) {
      next.controllerId = projectProjectUnavailableReason;
    }
    if (needsProjectAck && !acknowledged) {
      next.acknowledged = '请先勾选确认将人设与长期记忆写入项目仓库 .zag/bots/';
    }
    const normalizedAvatar = normalizeBotAvatar(values.avatar);
    if (!isValidBotAvatar(normalizedAvatar)) {
      next.avatar = '头像需为 http(s) URL 或 preset:<标识> 预设';
    }
    if (values.scope === 'WORKSPACE' && values.runtimeMode === 'HOSTED' && (values.controllerId || values.workingDirectoryId)) {
      next.controllerId = '服务端托管的工作区 Bot 不应绑定控制器';
    }
    return next;
  };

  const buildEnabledGroups = (): string[] => {
    const groups = values.enabledToolGroups.filter((key) => {
      if (key === 'bot_memory') return values.scope === 'WORKSPACE' && values.runtimeMode === 'HOSTED';
      return true;
    });
    if (values.scope === 'WORKSPACE' && values.runtimeMode === 'HOSTED' && !groups.includes('bot_memory')) {
      groups.push('bot_memory');
    }
    return Array.from(new Set(groups));
  };

  const buildPayload = (): CreateBotInputData | UpdateBotInputData => {
    const common = {
      name: values.name.trim(),
      description: values.description.trim() ? values.description.trim() : null,
      avatar: normalizeBotAvatar(values.avatar) || null,
      runtimeMode: values.scope === 'PROJECT' ? 'CONTROLLER' : values.runtimeMode,
      controllerId:
        values.scope === 'PROJECT' || values.runtimeMode === 'CONTROLLER' ? values.controllerId || null : null,
      workingDirectoryId:
        values.scope === 'PROJECT' || values.runtimeMode === 'CONTROLLER' ? values.workingDirectoryId || null : null,
      defaultHarnessKey:
        values.runtimeMode === 'CONTROLLER' && values.defaultHarnessKey ? values.defaultHarnessKey : null,
      defaultModelId: values.defaultModelId || null,
      defaultModeId: values.defaultModeId || null,
      enabledToolGroups: buildEnabledGroups(),
      autoDistillMemory: values.autoDistillMemory,
      autoWakeCloudHost: values.scope === 'PROJECT' ? values.autoWakeCloudHost : false,
      repoWriteAcknowledged: values.scope === 'PROJECT' ? acknowledged : false,
    };
    if (mode === 'create') {
      return {
        ...common,
        scope: values.scope,
        slug: values.slug.trim(),
        soulMarkdown: values.soulMarkdown,
      };
    }
    const payload: UpdateBotInputData = { ...common };
    if (values.scope === 'PROJECT') {
      // 契约：UpdateBotInput.soulMarkdown 只要出现即视为人设变更并要求强确认
      if (soulChanged) payload.soulMarkdown = values.soulMarkdown;
    } else {
      payload.soulMarkdown = values.soulMarkdown;
    }
    return payload;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (readOnly || busy || submitting) return;
    const validation = validate();
    if (Object.keys(validation).length > 0) {
      setErrors(validation);
      setSubmitError(null);
      return;
    }
    setErrors({});
    setSubmitError(null);
    setBusy(true);
    try {
      await onSubmit(buildPayload());
      clearDraft(effectiveDraftKey);
      setAcknowledged(false);
    } catch (error) {
      setSubmitError(botErrorMessage(error, '保存 Bot 失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const disabled = readOnly || busy || submitting;
  const submitDisabled =
    disabled ||
    (values.scope === 'PROJECT' && needsProjectAck && projectProjectUnavailableReason !== null) ||
    (needsProjectAck && !acknowledged);

  const isHostedWorkspace = values.scope === 'WORKSPACE' && values.runtimeMode === 'HOSTED';
  const soulTargetLabel =
    values.scope === 'PROJECT' ? `.zag/bots/${values.slug || '<slug>'}/SOUL.md` : '工作区 Bot 独立人设';

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="bot-form"
      className="min-w-0 space-y-6"
      noValidate
    >
      {readOnly && (
        <div
          role="status"
          data-testid="bot-form-readonly"
          className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning-text"
        >
          全局工作区为只读状态，无法创建或修改 Bot。
        </div>
      )}

      {values.scope === 'PROJECT' && (
        <ProjectBotWarning
          acknowledged={acknowledged}
          onAcknowledgedChange={setAcknowledged}
          readOnly={readOnly}
        />
      )}

      <section className="min-w-0 grid grid-cols-1 gap-4">
        <h2 className="text-base font-semibold text-foreground">基础信息</h2>
        <div className="min-w-0 grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <label htmlFor="bot-name" className="block text-sm font-medium text-foreground">
              名称
            </label>
            <Input
              id="bot-name"
              data-testid="bot-name-input"
              value={values.name}
              disabled={disabled}
              maxLength={BOT_NAME_MAX_LENGTH + 20}
              placeholder="例如：发布助手"
              onChange={(event) => update('name', event.target.value)}
              aria-invalid={Boolean(errors.name)}
            />
            {errors.name && (
              <p role="alert" data-testid="bot-name-error" className="text-xs text-destructive-text">
                {errors.name}
              </p>
            )}
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor="bot-slug" className="block text-sm font-medium text-foreground">
              短标识（slug）
            </label>
            <Input
              id="bot-slug"
              data-testid="bot-slug-input"
              value={values.slug}
              disabled={disabled || mode === 'edit'}
              readOnly={mode === 'edit'}
              maxLength={80}
              placeholder="例如：release-helper"
              onChange={(event) => update('slug', event.target.value)}
              aria-invalid={Boolean(errors.slug)}
            />
            <p className="text-xs text-muted-foreground">
              {mode === 'edit'
                ? '短标识创建后不可修改（避免破坏项目仓库目录与引用）'
                : '仅允许小写字母、数字与连字符，长度 1~64，创建后不可修改'}
            </p>
            {errors.slug && (
              <p role="alert" data-testid="bot-slug-error" className="text-xs text-destructive-text">
                {errors.slug}
              </p>
            )}
          </div>
        </div>

        <div className="min-w-0 space-y-1.5">
          <label htmlFor="bot-description" className="block text-sm font-medium text-foreground">
            描述
          </label>
          <Input
            id="bot-description"
            data-testid="bot-description-input"
            value={values.description}
            disabled={disabled}
            placeholder="简要说明这个 Bot 的职责"
            onChange={(event) => update('description', event.target.value)}
            aria-invalid={Boolean(errors.description)}
          />
          {errors.description && (
            <p role="alert" className="text-xs text-destructive-text">
              {errors.description}
            </p>
          )}
        </div>

        <div className="min-w-0 space-y-1.5">
          <label htmlFor="bot-avatar" className="block text-sm font-medium text-foreground">
            头像 URL（选填）
          </label>
          <div className="flex min-w-0 items-center gap-2">
            {isImageAvatar(values.avatar) ? (
              <img
                src={values.avatar}
                alt=""
                aria-hidden="true"
                className="size-8 shrink-0 rounded-full object-cover"
              />
            ) : (
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary"
              >
                <BotIcon className="size-4" />
              </span>
            )}
            <Input
              id="bot-avatar"
              data-testid="bot-avatar-input"
              value={values.avatar}
              disabled={disabled}
              placeholder="https://… 或 preset:bot"
              aria-invalid={Boolean(errors.avatar)}
              onChange={(event) => update('avatar', event.target.value)}
            />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="bot-avatar-presets">
            <span className="text-xs text-muted-foreground">预设头像：</span>
            {BOT_AVATAR_PRESETS.map((preset) => {
              const active = normalizeBotAvatar(values.avatar) === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  data-testid={`bot-avatar-preset-${preset.value}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => update('avatar', active ? '' : preset.value)}
                  className={`rounded-full border px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
                    active
                      ? 'border-primary/40 bg-primary/10 text-primary'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          {errors.avatar && (
            <p role="alert" data-testid="bot-avatar-error" className="text-xs text-destructive-text">
              {errors.avatar}
            </p>
          )}
        </div>
      </section>

      <section className="min-w-0 space-y-3" data-testid="bot-form-scope-section">
        <h2 className="text-base font-semibold text-foreground">形态与运行方式</h2>
        <div className="min-w-0 space-y-1.5">
          <span className="block text-sm font-medium text-foreground">形态</span>
          {mode === 'create' ? (
            <SegmentedControl
              aria-label="Bot 形态"
              value={values.scope}
              onValueChange={(next) => handleScopeChange(next)}
              options={[
                { value: 'WORKSPACE', label: '工作区 Bot', disabled: disabled },
                { value: 'PROJECT', label: '项目 Bot', disabled: disabled },
              ]}
            />
          ) : (
            <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              <Badge variant={values.scope === 'PROJECT' ? 'info' : 'secondary'}>
                {values.scope === 'PROJECT' ? '项目 Bot' : '工作区 Bot'}
              </Badge>
              <span>形态创建后不可修改</span>
            </div>
          )}
        </div>

        <div className="min-w-0 space-y-1.5">
          <span className="block text-sm font-medium text-foreground">运行方式</span>
          {values.scope === 'PROJECT' ? (
            <p className="text-sm text-muted-foreground" data-testid="bot-runtime-fixed">
              控制器运行（项目 Bot 固定绑定项目控制器会话）
            </p>
          ) : (
            <SegmentedControl
              aria-label="运行方式"
              value={values.runtimeMode}
              onValueChange={(next) => handleRuntimeModeChange(next as BotRuntimeModeValue)}
              options={[
                {
                  value: 'HOSTED',
                  label: '服务端托管（7×24 在线）',
                  disabled: disabled,
                },
                { value: 'CONTROLLER', label: '控制器运行', disabled: disabled },
              ]}
            />
          )}
          {isHostedWorkspace && (
            <p className="text-xs text-muted-foreground">
              服务端托管无需控制器即可 7×24 对话，按实际 Token 计费。
            </p>
          )}
        </div>

        {(values.scope === 'PROJECT' || values.runtimeMode === 'CONTROLLER') && (
          <div className="min-w-0 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <label htmlFor="bot-controller" className="block text-sm font-medium text-foreground">
                绑定控制器
              </label>
              <select
                id="bot-controller"
                data-testid="bot-controller-select"
                value={values.controllerId}
                disabled={disabled}
                onChange={(event) => handleControllerChange(event.target.value)}
                className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <option value="">请选择控制器</option>
                {controllerOptions.map((controller) => {
                  const offline =
                    controller.status !== 'online' ||
                    (controller.type === 'cloud' &&
                      (controller.cloudHost?.status !== 'RUNNING' || Boolean(controller.cloudHost?.deletedAt)));
                  return (
                    <option key={controller.id} value={controller.id}>
                      {controller.name || controller.hostname}
                      {offline ? '（离线/未运行）' : ''}
                    </option>
                  );
                })}
              </select>
              {errors.controllerId && (
                <p role="alert" data-testid="bot-controller-error" className="text-xs text-destructive-text">
                  {errors.controllerId}
                </p>
              )}
              {values.scope === 'PROJECT' && selectedController && projectProjectUnavailableReason && (
                <p className="text-xs text-warning-text" data-testid="bot-controller-unavailable">
                  {projectProjectUnavailableReason}
                  {mode === 'edit' && !needsProjectAck
                    ? '（本次仅修改平台配置，可正常保存；绑定或人设变更需控制器在线/云电脑运行中）'
                    : ''}
                </p>
              )}
            </div>

            <div className="min-w-0 space-y-1.5">
              <label htmlFor="bot-working-directory" className="block text-sm font-medium text-foreground">
                绑定工作目录
              </label>
              <select
                id="bot-working-directory"
                data-testid="bot-working-directory-select"
                value={values.workingDirectoryId}
                disabled={disabled || !values.controllerId}
                onChange={(event) => handleWorkingDirectoryChange(event.target.value)}
                className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <option value="">请选择工作目录</option>
                {availableWorkingDirectories.map((directory) => (
                  <option key={directory.id} value={directory.id}>
                    {directory.name}（{directory.path}）
                  </option>
                ))}
              </select>
              {values.controllerId && availableWorkingDirectories.length === 0 && (
                <p className="text-xs text-muted-foreground">该控制器暂无启用的工作目录</p>
              )}
              {errors.workingDirectoryId && (
                <p role="alert" data-testid="bot-working-directory-error" className="text-xs text-destructive-text">
                  {errors.workingDirectoryId}
                </p>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="min-w-0 space-y-3">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">人设（SOUL）</h2>
            <p className="text-xs text-muted-foreground" data-testid="bot-soul-target">
              将写入 {soulTargetLabel}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="bot-soul-preview-toggle"
            onClick={() => setSoulPreview((value) => !value)}
            disabled={disabled && !soulPreview}
          >
            {soulPreview ? <Pencil className="size-3.5" /> : <Eye className="size-3.5" />}
            <span>{soulPreview ? '编辑' : '预览'}</span>
          </Button>
        </div>
        {soulPreview ? (
          <div
            data-testid="bot-soul-preview"
            className="min-h-32 min-w-0 overflow-auto rounded-lg border border-border bg-card p-3 text-sm"
          >
            {values.soulMarkdown.trim() ? (
              <MarkdownContent content={values.soulMarkdown} />
            ) : (
              <p className="text-xs text-muted-foreground">暂无人设内容</p>
            )}
          </div>
        ) : (
          <Textarea
            aria-label="人设 Markdown"
            data-testid="bot-soul-input"
            value={values.soulMarkdown}
            disabled={disabled}
            rows={8}
            placeholder="描述 Bot 的角色、语气、职责边界与工作约定（支持 Markdown）"
            onChange={(event) => handleSoulChange(event.target.value)}
            aria-invalid={Boolean(errors.soulMarkdown)}
          />
        )}
        <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
          <span data-testid="bot-soul-count" className="tabular-nums">
            {values.soulMarkdown.length} / {BOT_SOUL_MAX_LENGTH}
          </span>
          {errors.soulMarkdown && (
            <span role="alert" className="text-destructive-text">
              {errors.soulMarkdown}
            </span>
          )}
        </div>
      </section>

      <section className="min-w-0 space-y-3">
        <h2 className="text-base font-semibold text-foreground">默认配置</h2>
        <div className="min-w-0 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0 space-y-1.5">
            <label htmlFor="bot-harness" className="block text-sm font-medium text-foreground">
              默认 Harness
            </label>
            <select
              id="bot-harness"
              data-testid="bot-harness-select"
              value={values.defaultHarnessKey}
              disabled={disabled || values.runtimeMode !== 'CONTROLLER'}
              onChange={(event) => update('defaultHarnessKey', event.target.value)}
              className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
            >
              <option value="">使用默认 Harness</option>
              {resolvedHarnessOptions.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor="bot-model" className="block text-sm font-medium text-foreground">
              默认模型
            </label>
            <select
              id="bot-model"
              data-testid="bot-model-select"
              value={values.defaultModelId}
              disabled={disabled || modelsLoading || !modelsReady}
              aria-busy={modelsLoading ? true : undefined}
              aria-describedby={
                [
                  modelsReady && !modelsLoading && models.length === 0
                    ? 'bot-model-empty-hint'
                    : null,
                  unavailableDefaultModelId && values.defaultModelId === ''
                    ? 'bot-model-unavailable-hint'
                    : null,
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              onChange={(event) => update('defaultModelId', event.target.value)}
              className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
            >
              {modelsLoading ? (
                <option value="">模型加载中…</option>
              ) : !modelsReady ? (
                <option value="">模型候选加载失败</option>
              ) : (
                <>
                  <option value="">使用默认模型</option>
                  {models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </>
              )}
            </select>
            {modelsReady && !modelsLoading && models.length === 0 && (
              <p
                id="bot-model-empty-hint"
                className="text-xs text-muted-foreground wrap-anywhere"
                data-testid="bot-model-empty"
              >
                当前工作区没有可用模型，请检查模型与供应商配置
              </p>
            )}
            {unavailableDefaultModelId && values.defaultModelId === '' && (
              <p
                id="bot-model-unavailable-hint"
                role="status"
                className="text-xs text-warning-text wrap-anywhere"
                data-testid="bot-model-unavailable-notice"
              >
                {readOnly
                  ? '当前默认模型已不可用，请联系工作区管理员调整'
                  : '当前默认模型已不可用，请重新选择可用的模型或改为「使用默认模型」'}
              </p>
            )}
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor="bot-mode" className="block text-sm font-medium text-foreground">
              默认模式
            </label>
            <select
              id="bot-mode"
              data-testid="bot-mode-select"
              value={values.defaultModeId}
              disabled={disabled}
              onChange={(event) => update('defaultModeId', event.target.value)}
              className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
            >
              <option value="">使用默认模式</option>
              {resolvedModeOptions.map((modeOption) => (
                <option key={modeOption.id} value={modeOption.id}>
                  {modeOption.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <section className="min-w-0 space-y-3" data-testid="bot-tool-groups">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">启用工具组</h2>
          <p className="text-xs text-muted-foreground">
            未启用的工具组不会暴露给模型；工具实际权限仍按当前对话用户的真实工作区角色裁决。
          </p>
        </div>
        <div className="min-w-0 grid grid-cols-1 gap-2 md:grid-cols-2">
          {toolGroups.map((group) => {
            const forcedBotMemory = group.key === 'bot_memory';
            const botMemoryForcedChecked = forcedBotMemory && isHostedWorkspace;
            const botMemoryForcedDisabled = forcedBotMemory && !isHostedWorkspace;
            const checked = botMemoryForcedChecked || values.enabledToolGroups.includes(group.key);
            const groupDisabled = disabled || botMemoryForcedChecked || botMemoryForcedDisabled;
            return (
              <label
                key={group.key}
                data-testid={`bot-tool-group-${group.key}`}
                className={`flex min-w-0 items-start gap-2 rounded-lg border border-border p-2.5 text-sm ${
                  groupDisabled ? 'bg-muted/30' : 'bg-card'
                }`}
              >
                <Checkbox
                  checked={checked}
                  disabled={groupDisabled}
                  onCheckedChange={(next) => handleToolGroupChange(group.key, next === true)}
                />
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-foreground">
                    <span className="min-w-0 truncate">{group.label}</span>
                    <span className="text-xs font-normal text-muted-foreground">{group.key}</span>
                    {group.reserved && (
                      <Badge variant="outline" size="sm" className="px-1.5 text-xs">
                        预留
                      </Badge>
                    )}
                    {botMemoryForcedChecked && (
                      <Badge variant="primary" size="sm" className="px-1.5 text-xs">
                        自动启用
                      </Badge>
                    )}
                  </span>
                  <span className="block text-xs text-muted-foreground wrap-anywhere">
                    {group.description}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </section>

      <section className="min-w-0 space-y-3">
        <h2 className="text-base font-semibold text-foreground">自动化行为</h2>
        <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">自动沉淀记忆</p>
            <p className="text-xs text-muted-foreground">
              每轮对话正常结束后自动提炼新增偏好与约定并写入长期记忆；只读用户对话不触发写入。
            </p>
          </div>
          <Switch
            aria-label="自动沉淀记忆"
            data-testid="bot-auto-distill-switch"
            checked={values.autoDistillMemory}
            disabled={disabled}
            onCheckedChange={(checked) => update('autoDistillMemory', checked)}
          />
        </div>
        {values.scope === 'PROJECT' && (
          <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">自动唤醒云电脑</p>
              <p className="text-xs text-muted-foreground">
                绑定控制器为休眠云电脑时，打开会话或发送消息将触发按需开机并等待就绪（最长 180 秒）。
              </p>
            </div>
            <Switch
              aria-label="自动唤醒云电脑"
              data-testid="bot-auto-wake-switch"
              checked={values.autoWakeCloudHost}
              disabled={disabled}
              onCheckedChange={(checked) => update('autoWakeCloudHost', checked)}
            />
          </div>
        )}
      </section>

      {(submitError || Object.keys(errors).length > 0) && (
        <div
          role="alert"
          data-testid="bot-form-error"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
        >
          {submitError ?? Object.values(errors)[0]}
        </div>
      )}

      {!readOnly && (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel} disabled={disabled}>
              取消
            </Button>
          )}
          <Button
            type="submit"
            data-testid="bot-form-submit"
            disabled={submitDisabled}
          >
            {busy || submitting ? (
              <>
                <ChevronDown className="size-3.5 animate-spin" aria-hidden="true" />
                保存中…
              </>
            ) : (
              '保存 Bot'
            )}
          </Button>
        </div>
      )}
      {values.scope === 'PROJECT' && needsProjectAck && !acknowledged && (
        <p className="text-xs text-warning-text" data-testid="bot-form-ack-hint">
          请先勾选上方确认项后再保存项目 Bot。
        </p>
      )}
    </form>
  );
}
