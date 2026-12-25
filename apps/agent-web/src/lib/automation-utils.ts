import { CombinedGraphQLErrors } from '@apollo/client/errors';
import type {
  AutomationCreatedResourceType,
  AutomationRunSource,
  AutomationSignatureFormat,
  AutomationTargetConfig,
  AutomationTargetKind,
  AutomationTriggerKind,
  AutomationWebhookAuthMode,
} from '@/graphql/generated/schema';

/** 定时触发器常用 5 段 Cron 快捷预设（前端预设直接填入标准 5 段表达式）。 */
export interface CronPreset {
  key: string;
  label: string;
  expression: string;
}

export const CRON_PRESETS: readonly CronPreset[] = [
  { key: 'every-15-minutes', label: '每 15 分钟', expression: '*/15 * * * *' },
  { key: 'hourly', label: '每小时整点', expression: '0 * * * *' },
  { key: 'daily-0900', label: '每日 09:00', expression: '0 9 * * *' },
  { key: 'weekdays-0900', label: '工作日 09:00', expression: '0 9 * * 1-5' },
  { key: 'weekly-monday-0900', label: '每周一 09:00', expression: '0 9 * * 1' },
];

export const TRIGGER_KIND_LABELS: Record<AutomationTriggerKind, string> = {
  CRON: '定时',
  WEBHOOK: 'Webhook',
};

export const TARGET_KIND_LABELS: Record<AutomationTargetKind, string> = {
  WORKFLOW: '已配置工作流',
  SESSION: '新建会话',
  WORKGROUP: '工作组',
  BOT: '常驻 Bot',
};

export const RUN_SOURCE_LABELS: Record<AutomationRunSource, string> = {
  CRON: '定时',
  WEBHOOK: 'Webhook',
  MANUAL_TEST: '手动测试',
};

export const AUTH_MODE_LABELS: Record<AutomationWebhookAuthMode, string> = {
  HMAC_SHA256: 'HMAC-SHA256 签名',
  BEARER_TOKEN: '令牌校验',
};

export const SIGNATURE_FORMAT_LABELS: Record<AutomationSignatureFormat, string> = {
  SHA256_HEX_PREFIXED: 'sha256=<hex>',
  HEX: '<hex>',
  BASE64: '<base64>',
};

export function triggerKindLabel(kind: string | null | undefined): string {
  if (!kind) return '';
  return TRIGGER_KIND_LABELS[kind as AutomationTriggerKind] ?? kind;
}

export function targetKindLabel(kind: string | null | undefined): string {
  if (!kind) return '';
  return TARGET_KIND_LABELS[kind as AutomationTargetKind] ?? kind;
}

export function runSourceLabel(source: string | null | undefined): string {
  if (!source) return '';
  return RUN_SOURCE_LABELS[source as AutomationRunSource] ?? source;
}

export function authModeLabel(mode: string | null | undefined): string {
  if (!mode) return '';
  return AUTH_MODE_LABELS[mode as AutomationWebhookAuthMode] ?? mode;
}

export function signatureFormatLabel(format: string | null | undefined): string {
  if (!format) return '';
  return SIGNATURE_FORMAT_LABELS[format as AutomationSignatureFormat] ?? format;
}

/** 自动化错误码中文友好文案（与 contracts/automation.graphql 错误码总表对齐）。 */
export const AUTOMATION_ERROR_MESSAGES: Record<string, string> = {
  WORKSPACE_READ_ONLY: '当前工作区为只读状态，无法执行该操作',
  AUTOMATION_TRIGGER_NOT_FOUND: '触发器不存在或已被删除',
  AUTOMATION_INVALID_CRON: '定时表达式不合法，请输入标准 5 段 Cron（分 时 日 月 周）',
  AUTOMATION_INVALID_TIMEZONE: '时区不合法，请输入合法的 IANA 时区（如 Asia/Shanghai）',
  AUTOMATION_CRON_INTERVAL_TOO_SHORT: '定时触发最小周期不能短于 5 分钟',
  AUTOMATION_INVALID_HEADER_NAME:
    '签名请求头名称不合法（仅字母、数字、连字符，1~64 字符，且不可使用保留头）',
  AUTOMATION_INVALID_TEMPLATE: '任务模板语法不合法或包含受禁用的字段路径',
  AUTOMATION_INVALID_TARGET_CONFIG: '触发目标配置不合法或目标资源不可用',
  AUTOMATION_WEBHOOK_ONLY: '仅 Webhook 触发器支持轮换密钥',
  AUTOMATION_ACTOR_PERMISSION_DENIED: '创建者已失去工作区写权限，无法执行',
  TARGET_CONTROLLER_OFFLINE: '目标控制器离线或已删除',
  TARGET_RESOURCE_NOT_FOUND: '目标资源不存在或已归档',
  BOT_RUNTIME_UNAVAILABLE: '常驻 Bot 运行时不可用',
  WEBHOOK_INVALID_JSON: 'Webhook 请求体不是合法的 JSON',
  AUTOMATION_DISPATCH_FAILED: '目标派发失败',
};

export const CRON_PREVIEW_DEBOUNCE_MS = 300;

const WORKSPACE_READ_ONLY_MESSAGE = 'global workspace is read-only';
const DEFAULT_CRON_PREVIEW_ERROR = '定时表达式或时区不合法，请检查后重试';

/**
 * Cron 预览错误归一：后端 previewCronSchedule 返回英文自由文本
 * （`invalid cron expression: ...` / `invalid timezone` / `cron interval must be at least 5 minutes`），
 * 前端统一映射为规范错误码对应的中文友好提示；无法识别时回退通用中文提示。
 */
export function cronPreviewErrorMessage(error: string | null | undefined): string {
  const text = typeof error === 'string' ? error.trim() : '';
  if (!text) return DEFAULT_CRON_PREVIEW_ERROR;
  if (AUTOMATION_ERROR_MESSAGES[text]) return AUTOMATION_ERROR_MESSAGES[text];
  const lower = text.toLowerCase();
  if (lower.includes('at least 5 minutes') || lower.includes('cron interval')) {
    return AUTOMATION_ERROR_MESSAGES.AUTOMATION_CRON_INTERVAL_TOO_SHORT;
  }
  if (lower.includes('timezone')) {
    return AUTOMATION_ERROR_MESSAGES.AUTOMATION_INVALID_TIMEZONE;
  }
  if (lower.includes('cron expression') || lower.startsWith('invalid cron')) {
    return AUTOMATION_ERROR_MESSAGES.AUTOMATION_INVALID_CRON;
  }
  return DEFAULT_CRON_PREVIEW_ERROR;
}

/**
 * 按目标 IANA 时区格式化完整日期时间（供 Cron 计划时间展示，避免浏览器本地时区
 * 与触发器目标时区不一致时展示错误时间），并附带时区偏移说明（如 GMT+8）。
 */
export function formatDateTimeInTimeZone(
  value: string | null | undefined,
  timeZone: string | null | undefined,
): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const zone = typeof timeZone === 'string' ? timeZone.trim() : '';
  if (!zone) return date.toLocaleString('zh-CN', { hour12: false });
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
    });
    const parts: Record<string, string> = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== 'literal') parts[part.type] = part.value;
    }
    const offset = parts.timeZoneName ? ` (${parts.timeZoneName})` : '';
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}${offset}`;
  } catch {
    return date.toLocaleString('zh-CN', { hour12: false });
  }
}

interface GraphQLErrorLike {
  message?: string;
  extensions?: { code?: string };
}

interface AutomationErrorLike {
  graphQLErrors?: GraphQLErrorLike[];
  /** Apollo Client v4 `CombinedGraphQLErrors` 暴露 `.errors`（无 `.graphQLErrors`） */
  errors?: GraphQLErrorLike[];
  message?: string;
}

function collectGraphQLErrorLists(error: unknown): Array<ReadonlyArray<GraphQLErrorLike> | undefined> {
  const lists: Array<ReadonlyArray<GraphQLErrorLike> | undefined> = [];
  // Apollo Client v4 真实运行时形状：CombinedGraphQLErrors 仅暴露 `.errors`
  if (CombinedGraphQLErrors.is(error)) {
    lists.push((error as unknown as AutomationErrorLike).errors);
  }
  const candidate = error as AutomationErrorLike;
  // 兼容旧 mock 形状与测试替身
  lists.push(candidate.graphQLErrors);
  lists.push(candidate.errors);
  return lists;
}

function extractErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  for (const graphQLErrors of collectGraphQLErrorLists(error)) {
    if (!Array.isArray(graphQLErrors)) continue;
    for (const graphQLError of graphQLErrors) {
      const code = graphQLError?.extensions?.code;
      if (typeof code === 'string' && AUTOMATION_ERROR_MESSAGES[code]) return code;
    }
  }
  const candidate = error as AutomationErrorLike;
  if (candidate.message === WORKSPACE_READ_ONLY_MESSAGE) return 'WORKSPACE_READ_ONLY';
  return null;
}

/** 从 Apollo / GraphQL 错误中提取规范错误码并转为中文文案；未知错误回退调用方文案。 */
export function automationErrorMessage(
  error: unknown,
  fallback: string = '操作失败，请稍后重试',
): string {
  if (!error || typeof error !== 'object') return fallback;
  const code = extractErrorCode(error);
  if (code) return AUTOMATION_ERROR_MESSAGES[code];
  const candidate = error as AutomationErrorLike;
  if (candidate.message === WORKSPACE_READ_ONLY_MESSAGE) return AUTOMATION_ERROR_MESSAGES.WORKSPACE_READ_ONLY;
  return fallback;
}

/** 产出资源直达深链映射（PRD 功能点 6）。 */
export function automationResourceLink(
  resourceType: string | null | undefined,
  resourceId: string | null | undefined,
): string | null {
  if (!resourceType || !resourceId) return null;
  const encodedId = encodeURIComponent(resourceId);
  switch (resourceType as AutomationCreatedResourceType) {
    case 'WORKFLOW_INSTANCE':
      return `/workflows/${encodedId}`;
    case 'SESSION':
    case 'BOT_SESSION':
      return `/sessions/${encodedId}`;
    case 'WORKGROUP':
      return `/workgroups/${encodedId}`;
    default:
      return null;
  }
}

/** 浏览器默认 IANA 时区探测（失败回退 Asia/Shanghai）。 */
export function detectBrowserTimezone(): string {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

/** 常用 IANA 时区列表（表单快捷选择）。 */
export const COMMON_TIMEZONES: readonly string[] = [
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Singapore',
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
];

/** 触发目标可读摘要（列表与详情共用，仅依赖读模型派生展示名）。 */
export interface TargetSummaryInput {
  targetKind: string;
  targetConfig: Partial<AutomationTargetConfig>;
}

export function automationTargetSummary(trigger: TargetSummaryInput): string {
  const config = trigger.targetConfig;
  if (trigger.targetKind === 'WORKFLOW') {
    const workflow = config.workflow;
    if (!workflow) return '已配置工作流';
    const workflowName = workflow.configuredWorkflowName || workflow.configuredWorkflowId;
    const directoryName = workflow.workingDirectoryName || workflow.workingDirectoryId;
    return `${workflowName} · ${directoryName}`;
  }
  if (trigger.targetKind === 'SESSION') {
    const session = config.session;
    if (!session) return '新建会话';
    const controllerName = session.controllerName || session.controllerId;
    const directoryName = session.workingDirectoryName || session.workingDirectoryId;
    return `${controllerName} · ${directoryName}`;
  }
  if (trigger.targetKind === 'WORKGROUP') {
    const workgroup = config.workgroup;
    if (!workgroup) return '工作组';
    return workgroup.workgroupName || workgroup.workgroupId;
  }
  if (trigger.targetKind === 'BOT') {
    const bot = config.bot;
    if (!bot) return '常驻 Bot';
    return bot.botName || bot.botId;
  }
  return trigger.targetKind;
}
