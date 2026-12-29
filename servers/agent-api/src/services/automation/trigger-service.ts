import { GraphQLError } from 'graphql';
import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { AutomationTrigger } from '../../models/automation-trigger.js';
import { AutomationRun } from '../../models/automation-run.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { Workgroup } from '../../models/workgroup.js';
import {
  assertWorkspaceWritable,
  getWorkspaceContext,
  type WorkspaceContext,
} from '../workspace-context.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from './errors.js';
import {
  assertValidCronInterval,
  assertValidCronSyntax,
  nextCronRun,
  previewCronSchedule,
  type CronPreviewResult,
} from './cron-schedule.js';
import {
  compileAutomationTemplate,
  compileDedupeKeyExpr,
  extractDedupeKey,
  renderAutomationTemplate,
  STRIPPED_HEADERS,
  type TemplateRenderContext,
} from './template-engine.js';
import {
  DEFAULT_BEARER_SIGNATURE_HEADER,
  DEFAULT_HMAC_SIGNATURE_HEADER,
  DEFAULT_SIGNATURE_FORMAT,
  encryptWebhookSecret,
  generateWebhookSecret,
  isValidSignatureHeader,
  webhookSecretHint,
} from './webhook-auth.js';
import {
  normalizeTargetConfig,
  type NormalizedTargetConfig,
} from './target-config.js';
import { automationExecutor, type AutomationTriggerDocLike } from './executor.js';
import { mapAutomationRun, type AutomationRunView } from './views.js';
import {
  listAutomationWebhookPresets,
  type AutomationWebhookPreset,
} from './webhook-presets.js';

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

export interface AutomationWorkflowTargetConfigInput {
  configuredWorkflowId: string;
  workingDirectoryId: string;
  instanceNameTemplate?: string | null;
  createWorkflowWorktree?: boolean | null;
  autoCompleteFirstHumanNode?: boolean | null;
}

export interface AutomationSessionTargetConfigInput {
  controllerId: string;
  workingDirectoryId: string;
  acpServerType: string;
  modelId?: string | null;
  modeId?: string | null;
  titleTemplate?: string | null;
  initNewWorktree?: boolean | null;
  systemPrompt?: string | null;
}

export interface AutomationWorkgroupTargetConfigInput {
  workgroupId: string;
  subjectTemplate?: string | null;
  receiverSlugs?: string[] | null;
  delivery?: 'QUEUE' | 'INTERRUPT' | null;
}

export interface AutomationBotTargetConfigInput {
  botId: string;
  sessionStrategy?: 'ALWAYS_NEW' | 'REUSE_LATEST' | null;
}

export interface AutomationTargetConfigInput {
  workflow?: AutomationWorkflowTargetConfigInput | null;
  session?: AutomationSessionTargetConfigInput | null;
  workgroup?: AutomationWorkgroupTargetConfigInput | null;
  bot?: AutomationBotTargetConfigInput | null;
}

export interface CreateAutomationTriggerParams {
  name: string;
  description?: string | null;
  kind: 'CRON' | 'WEBHOOK';
  enabled?: boolean | null;
  targetKind: 'WORKFLOW' | 'SESSION' | 'WORKGROUP' | 'BOT';
  targetConfig: AutomationTargetConfigInput;
  cronExpr?: string | null;
  timezone?: string | null;
  authMode?: 'HMAC_SHA256' | 'BEARER_TOKEN' | null;
  signatureHeader?: string | null;
  signatureFormat?: 'SHA256_HEX_PREFIXED' | 'HEX' | 'BASE64' | null;
  rateLimitPerMinute?: number | null;
  payloadTemplate?: string | null;
  dedupeKeyExpr?: string | null;
  dedupeWindowSec?: number | null;
  cooldownSec?: number | null;
}

export interface UpdateAutomationTriggerParams {
  name?: string | null;
  description?: string | null;
  enabled?: boolean | null;
  targetKind?: 'WORKFLOW' | 'SESSION' | 'WORKGROUP' | 'BOT' | null;
  targetConfig?: AutomationTargetConfigInput | null;
  cronExpr?: string | null;
  timezone?: string | null;
  authMode?: 'HMAC_SHA256' | 'BEARER_TOKEN' | null;
  signatureHeader?: string | null;
  signatureFormat?: 'SHA256_HEX_PREFIXED' | 'HEX' | 'BASE64' | null;
  rateLimitPerMinute?: number | null;
  payloadTemplate?: string | null;
  dedupeKeyExpr?: string | null;
  dedupeWindowSec?: number | null;
  cooldownSec?: number | null;
}

export interface TestAutomationTriggerParams {
  samplePayloadJson?: string | null;
  sampleHeaders?: Record<string, unknown> | null;
  dryRun?: boolean | null;
}

export interface AutomationTriggerView {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  kind: 'CRON' | 'WEBHOOK';
  enabled: boolean;
  targetKind: string;
  targetConfig: NormalizedTargetConfig;
  cronExpr: string | null;
  timezone: string | null;
  authMode: string | null;
  signatureHeader: string | null;
  signatureFormat: string | null;
  webhookUrl: string | null;
  webhookSecretSet: boolean;
  webhookSecretHint: string | null;
  rateLimitPerMinute: number | null;
  payloadTemplate: string | null;
  dedupeKeyExpr: string | null;
  dedupeWindowSec: number;
  cooldownSec: number;
  lastTriggeredAt: string | null;
  lastRunStatus: string | null;
  nextRunAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date().toISOString();
}

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return iso(value);
}

function requireContext(): WorkspaceContext {
  const context = getWorkspaceContext();
  if (!context) throw new Error('workspace not found');
  return context;
}

function validateTemplateField(
  template: string | null | undefined,
  fieldName: string,
): string | null {
  if (template === null || template === undefined || template === '') return null;
  if (typeof template !== 'string') {
    throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTemplate, `invalid template: ${fieldName}`);
  }
  compileAutomationTemplate(template);
  return template;
}

function validateDedupeField(expr: string | null | undefined): string | null {
  if (expr === null || expr === undefined || expr === '') return null;
  if (typeof expr !== 'string') throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTemplate);
  compileDedupeKeyExpr(expr);
  return expr;
}

function validateIntInRange(
  value: number | null | undefined,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AutomationError(
      AUTOMATION_ERROR_CODES.invalidTargetConfig,
      `invalid ${label}: expected integer ${min}..${max}`,
    );
  }
  return value;
}

function validateName(raw: string): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 64) {
    throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'invalid trigger name');
  }
  return name;
}

function validateDescription(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'invalid description');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 500) {
    throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'description too long');
  }
  return trimmed;
}

function assertObjectId(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (!OBJECT_ID_RE.test(text)) {
    throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, `invalid ${label}`);
  }
  return text;
}

export class AutomationTriggerService {
  private async validateTargetConfig(
    targetKind: string,
    inputConfig: unknown,
    context: WorkspaceContext,
  ): Promise<Record<string, unknown>> {
    const configObj = (inputConfig && typeof inputConfig === 'object'
      ? inputConfig
      : {}) as Record<string, any>;
    const branchKeys = ['workflow', 'session', 'workgroup', 'bot'] as const;
    const branchKey = targetKind.toLowerCase() as (typeof branchKeys)[number];
    if (!branchKeys.includes(branchKey)) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig);
    }
    for (const key of branchKeys) {
      if (key !== branchKey && configObj[key] !== null && configObj[key] !== undefined) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'target config mismatch');
      }
    }
    const branch = configObj[branchKey];
    if (!branch || typeof branch !== 'object') {
      throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'target config mismatch');
    }

    if (targetKind === 'WORKFLOW') {
      const configuredWorkflowId = assertObjectId(branch.configuredWorkflowId, 'configuredWorkflowId');
      const workingDirectoryId = assertObjectId(branch.workingDirectoryId, 'workingDirectoryId');
      const configured = await ConfiguredWorkflow.findOne({ _id: configuredWorkflowId }).lean();
      if (!configured) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'configured workflow not found');
      }
      const controllerId = String((configured as { controllerId?: unknown }).controllerId ?? '');
      const controller = controllerId
        ? await Controller.findOne({ _id: controllerId }).select('_id').lean()
        : null;
      if (!controller) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'target controller not found');
      }
      const directory = await WorkingDirectory.findOne({
        _id: workingDirectoryId,
        controllerId,
        tenantId: context.tenantId,
      })
        .select('_id')
        .lean();
      if (!directory) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'working directory not found');
      }
      return {
        workflow: {
          configuredWorkflowId,
          workingDirectoryId,
          instanceNameTemplate: validateTemplateField(branch.instanceNameTemplate, 'instanceNameTemplate'),
          createWorkflowWorktree: branch.createWorkflowWorktree === true,
          autoCompleteFirstHumanNode: branch.autoCompleteFirstHumanNode !== false,
        },
      };
    }

    if (targetKind === 'SESSION') {
      const controllerId = assertObjectId(branch.controllerId, 'controllerId');
      const workingDirectoryId = assertObjectId(branch.workingDirectoryId, 'workingDirectoryId');
      const controller = await Controller.findOne({ _id: controllerId }).select('_id').lean();
      if (!controller) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'target controller not found');
      }
      const directory = await WorkingDirectory.findOne({
        _id: workingDirectoryId,
        controllerId,
        tenantId: context.tenantId,
      })
        .select('_id')
        .lean();
      if (!directory) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'working directory not found');
      }
      const acpServerType = typeof branch.acpServerType === 'string' ? branch.acpServerType : '';
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(acpServerType)) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'invalid acpServerType');
      }
      return {
        session: {
          controllerId,
          workingDirectoryId,
          acpServerType,
          modelId: branch.modelId ? String(branch.modelId) : null,
          modeId: branch.modeId ? String(branch.modeId) : null,
          titleTemplate: validateTemplateField(branch.titleTemplate, 'titleTemplate'),
          initNewWorktree: branch.initNewWorktree === true,
          systemPrompt: branch.systemPrompt ? String(branch.systemPrompt) : null,
        },
      };
    }

    if (targetKind === 'WORKGROUP') {
      const workgroupId = assertObjectId(branch.workgroupId, 'workgroupId');
      const group = await Workgroup.findOne({ _id: workgroupId, deletedAt: null }).select('_id').lean();
      if (!group) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'workgroup not found');
      }
      let receiverSlugs: string[] | null = null;
      if (branch.receiverSlugs !== null && branch.receiverSlugs !== undefined) {
        if (
          !Array.isArray(branch.receiverSlugs) ||
          branch.receiverSlugs.some((item: unknown) => typeof item !== 'string' || !item.trim())
        ) {
          throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig, 'invalid receiverSlugs');
        }
        receiverSlugs = branch.receiverSlugs.map((item: string) => item.trim());
      }
      const delivery = branch.delivery === 'INTERRUPT' ? 'INTERRUPT' : 'QUEUE';
      return {
        workgroup: {
          workgroupId,
          subjectTemplate: validateTemplateField(branch.subjectTemplate, 'subjectTemplate'),
          ...(receiverSlugs !== null ? { receiverSlugs } : {}),
          delivery,
        },
      };
    }

    const botId = assertObjectId(branch.botId, 'botId');
    const sessionStrategy = branch.sessionStrategy === 'REUSE_LATEST' ? 'REUSE_LATEST' : 'ALWAYS_NEW';
    return { bot: { botId, sessionStrategy } };
  }

  private async mapTriggerView(raw: Record<string, any>): Promise<AutomationTriggerView> {
    const id = String(raw._id ?? raw.id ?? '');
    const kind = raw.kind as 'CRON' | 'WEBHOOK';
    const targetKind = raw.targetKind as 'WORKFLOW' | 'SESSION' | 'WORKGROUP' | 'BOT';
    const targetConfig = normalizeTargetConfig(targetKind, raw.targetConfig);

    // 读侧派生展示名（目标被删时为 null；失败不影响主查询）
    try {
      if (targetConfig.workflow) {
        const [workflow, directory] = await Promise.all([
          ConfiguredWorkflow.findById(targetConfig.workflow.configuredWorkflowId).select('name').lean(),
          WorkingDirectory.findById(targetConfig.workflow.workingDirectoryId).select('name').lean(),
        ]);
        targetConfig.workflow.configuredWorkflowName = workflow ? String((workflow as { name?: unknown }).name ?? '') : null;
        targetConfig.workflow.workingDirectoryName = directory ? String((directory as { name?: unknown }).name ?? '') : null;
      } else if (targetConfig.session) {
        const [controller, directory] = await Promise.all([
          Controller.findById(targetConfig.session.controllerId).select('name').lean(),
          WorkingDirectory.findById(targetConfig.session.workingDirectoryId).select('name').lean(),
        ]);
        targetConfig.session.controllerName = controller ? String((controller as { name?: unknown }).name ?? '') : null;
        targetConfig.session.workingDirectoryName = directory ? String((directory as { name?: unknown }).name ?? '') : null;
      } else if (targetConfig.workgroup) {
        const group = await Workgroup.findById(targetConfig.workgroup.workgroupId).select('name').lean();
        targetConfig.workgroup.workgroupName = group ? String((group as { name?: unknown }).name ?? '') : null;
      }
    } catch {
      // 展示名派生失败保持 null
    }

    return {
      id,
      workspaceId: String(raw.workspaceId ?? ''),
      name: String(raw.name ?? ''),
      description: raw.description ?? null,
      kind,
      enabled: raw.enabled !== false,
      targetKind,
      targetConfig,
      cronExpr: kind === 'CRON' ? (raw.cronExpr ?? null) : null,
      timezone: kind === 'CRON' ? (raw.timezone ?? null) : null,
      authMode: kind === 'WEBHOOK' ? (raw.authMode ?? 'HMAC_SHA256') : null,
      signatureHeader: kind === 'WEBHOOK' ? (raw.signatureHeader ?? null) : null,
      signatureFormat: kind === 'WEBHOOK' ? (raw.signatureFormat ?? null) : null,
      webhookUrl: kind === 'WEBHOOK' ? `${config.publicBaseUrl}/api/webhooks/inbound/${id}` : null,
      webhookSecretSet: kind === 'WEBHOOK' && Boolean(raw.webhookSecretEncrypted),
      webhookSecretHint: kind === 'WEBHOOK' ? (raw.webhookSecretHint ?? null) : null,
      rateLimitPerMinute: kind === 'WEBHOOK' ? (raw.rateLimitPerMinute ?? 30) : null,
      payloadTemplate: raw.payloadTemplate ?? null,
      dedupeKeyExpr: raw.dedupeKeyExpr ?? null,
      dedupeWindowSec: kind === 'WEBHOOK' ? (raw.dedupeWindowSec ?? 300) : 0,
      cooldownSec: raw.cooldownSec ?? 0,
      lastTriggeredAt: isoOrNull(raw.lastTriggeredAt),
      lastRunStatus: raw.lastRunStatus ?? null,
      nextRunAt: isoOrNull(raw.nextRunAt),
      createdByUserId: String(raw.createdByUserId ?? ''),
      createdAt: iso(raw.createdAt),
      updatedAt: iso(raw.updatedAt ?? raw.createdAt),
    };
  }

  private async loadOwnedTrigger(id: string, context: WorkspaceContext): Promise<Record<string, any>> {
    if (!mongoose.isValidObjectId(id)) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.triggerNotFound);
    }
    const doc = await AutomationTrigger.findOne({
      _id: id,
      tenantId: context.tenantId,
      deletedAt: null,
    }).lean();
    if (!doc) throw new AutomationError(AUTOMATION_ERROR_CODES.triggerNotFound);
    return doc as Record<string, any>;
  }

  async list(
    userId: string,
    filters: { kind?: string | null; enabled?: boolean | null } = {},
  ): Promise<AutomationTriggerView[]> {
    void userId;
    const context = requireContext();
    const query: Record<string, unknown> = {
      tenantId: context.tenantId,
      deletedAt: null,
    };
    if (filters.kind) query.kind = filters.kind;
    if (filters.enabled !== null && filters.enabled !== undefined) query.enabled = filters.enabled;
    const docs = (await AutomationTrigger.find(query)
      .sort({ createdAt: -1 })
      .lean()) as Array<Record<string, any>>;
    return Promise.all(docs.map((doc) => this.mapTriggerView(doc)));
  }

  async get(id: string, userId: string): Promise<AutomationTriggerView | null> {
    void userId;
    const context = requireContext();
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = await AutomationTrigger.findOne({
      _id: id,
      tenantId: context.tenantId,
      deletedAt: null,
    }).lean();
    if (!doc) return null;
    return this.mapTriggerView(doc as Record<string, any>);
  }

  async create(
    userId: string,
    input: CreateAutomationTriggerParams,
  ): Promise<{ trigger: AutomationTriggerView; webhookSecret: string | null }> {
    const context = requireContext();
    assertWorkspaceWritable(context);
    const now = new Date();
    const name = validateName(input.name);
    const description = validateDescription(input.description);
    const enabled = input.enabled !== false;
    const targetConfig = await this.validateTargetConfig(input.targetKind, input.targetConfig, context);
    const payloadTemplate = validateTemplateField(input.payloadTemplate, 'payloadTemplate');
    const cooldownSec = validateIntInRange(input.cooldownSec, 0, 0, 86_400, 'cooldownSec');

    const data: Record<string, unknown> = {
      tenantId: context.tenantId,
      workspaceId: context.id,
      createdByUserId: userId,
      updatedByUserId: null,
      name,
      description,
      kind: input.kind,
      enabled,
      targetKind: input.targetKind,
      targetConfig,
      payloadTemplate,
      cooldownSec,
      deletedAt: null,
      lastTriggeredAt: null,
      lastRunStatus: null,
    };

    let webhookSecret: string | null = null;
    if (input.kind === 'CRON') {
      const cronExpr = input.cronExpr ?? '';
      const timezone = input.timezone ?? '';
      if (!cronExpr.trim()) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidCron);
      if (!timezone.trim()) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTimezone);
      const fields = assertValidCronSyntax(cronExpr, timezone);
      assertValidCronInterval(fields, timezone, now);
      Object.assign(data, {
        cronExpr: cronExpr.trim(),
        timezone: timezone.trim(),
        nextRunAt: enabled ? nextCronRun(cronExpr, timezone, now) : null,
        authMode: null,
        signatureHeader: null,
        signatureFormat: null,
        webhookSecretEncrypted: null,
        webhookSecretHint: null,
        rateLimitPerMinute: null,
        dedupeKeyExpr: null,
        dedupeWindowSec: 0,
      });
    } else {
      const authMode = input.authMode ?? 'HMAC_SHA256';
      const signatureHeader =
        input.signatureHeader ??
        (authMode === 'BEARER_TOKEN'
          ? DEFAULT_BEARER_SIGNATURE_HEADER
          : DEFAULT_HMAC_SIGNATURE_HEADER);
      if (!isValidSignatureHeader(signatureHeader)) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidHeaderName);
      }
      const signatureFormat =
        authMode === 'BEARER_TOKEN' ? null : (input.signatureFormat ?? DEFAULT_SIGNATURE_FORMAT);
      const rateLimitPerMinute = validateIntInRange(
        input.rateLimitPerMinute,
        30,
        1,
        300,
        'rateLimitPerMinute',
      );
      const dedupeKeyExpr = validateDedupeField(input.dedupeKeyExpr);
      const dedupeWindowSec = validateIntInRange(input.dedupeWindowSec, 300, 0, 86_400, 'dedupeWindowSec');
      webhookSecret = generateWebhookSecret();
      Object.assign(data, {
        cronExpr: null,
        timezone: null,
        nextRunAt: null,
        authMode,
        signatureHeader,
        signatureFormat,
        webhookSecretEncrypted: encryptWebhookSecret(webhookSecret),
        webhookSecretHint: webhookSecretHint(webhookSecret),
        rateLimitPerMinute,
        dedupeKeyExpr,
        dedupeWindowSec,
      });
    }

    const created = await AutomationTrigger.create(data);
    const plain = (created.toObject ? created.toObject() : created) as Record<string, any>;
    return { trigger: await this.mapTriggerView(plain), webhookSecret };
  }

  async update(
    userId: string,
    id: string,
    input: UpdateAutomationTriggerParams,
  ): Promise<AutomationTriggerView> {
    const context = requireContext();
    assertWorkspaceWritable(context);
    const existing = await this.loadOwnedTrigger(id, context);
    const kind = existing.kind as 'CRON' | 'WEBHOOK';
    const now = new Date();
    const set: Record<string, unknown> = { updatedByUserId: userId };

    if (input.name !== undefined && input.name !== null) set.name = validateName(input.name);
    if (input.description !== undefined) set.description = validateDescription(input.description);
    const enabled = input.enabled !== undefined && input.enabled !== null
      ? input.enabled === true
      : existing.enabled !== false;
    if (input.enabled !== undefined && input.enabled !== null) set.enabled = enabled;

    if (input.targetKind !== undefined && input.targetKind !== null || input.targetConfig !== undefined) {
      const targetKind = (input.targetKind ?? existing.targetKind) as string;
      const rawConfig = input.targetConfig ?? existing.targetConfig;
      set.targetKind = targetKind;
      set.targetConfig = await this.validateTargetConfig(targetKind, rawConfig, context);
    }

    if (input.payloadTemplate !== undefined) {
      set.payloadTemplate = validateTemplateField(input.payloadTemplate, 'payloadTemplate');
    }
    if (input.cooldownSec !== undefined && input.cooldownSec !== null) {
      set.cooldownSec = validateIntInRange(input.cooldownSec, 0, 0, 86_400, 'cooldownSec');
    }

    if (kind === 'CRON') {
      const cronExpr = input.cronExpr !== undefined && input.cronExpr !== null
        ? input.cronExpr
        : existing.cronExpr;
      const timezone = input.timezone !== undefined && input.timezone !== null
        ? input.timezone
        : existing.timezone;
      const cronChanged =
        input.cronExpr !== undefined ||
        input.timezone !== undefined ||
        input.enabled !== undefined ||
        !existing.nextRunAt;
      if (enabled) {
        if (cronChanged || !existing.nextRunAt) {
          if (!cronExpr || !String(cronExpr).trim()) {
            throw new AutomationError(AUTOMATION_ERROR_CODES.invalidCron);
          }
          if (!timezone || !String(timezone).trim()) {
            throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTimezone);
          }
          const fields = assertValidCronSyntax(String(cronExpr), String(timezone));
          assertValidCronInterval(fields, String(timezone), now);
          set.cronExpr = String(cronExpr).trim();
          set.timezone = String(timezone).trim();
          set.nextRunAt = nextCronRun(String(cronExpr), String(timezone), now);
        }
      } else {
        set.nextRunAt = null;
        if (input.cronExpr !== undefined && input.cronExpr !== null) {
          if (!String(input.cronExpr).trim()) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidCron);
          if (!timezone || !String(timezone).trim()) {
            throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTimezone);
          }
          const fields = assertValidCronSyntax(String(input.cronExpr), String(timezone));
          assertValidCronInterval(fields, String(timezone), now);
          set.cronExpr = String(input.cronExpr).trim();
        }
        if (input.timezone !== undefined && input.timezone !== null) {
          if (!String(input.timezone).trim()) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTimezone);
          if (!cronExpr || !String(cronExpr).trim()) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidCron);
          assertValidCronSyntax(String(cronExpr), String(input.timezone));
          set.timezone = String(input.timezone).trim();
        }
      }
      set.dedupeKeyExpr = null;
      set.dedupeWindowSec = 0;
    } else {
      const oldAuthMode = (existing.authMode ?? 'HMAC_SHA256') as 'HMAC_SHA256' | 'BEARER_TOKEN';
      const newAuthMode = input.authMode ?? oldAuthMode;
      if (input.authMode !== undefined && input.authMode !== null) set.authMode = newAuthMode;

      let signatureHeader: string;
      if (input.signatureHeader !== undefined && input.signatureHeader !== null) {
        signatureHeader = input.signatureHeader;
      } else if (newAuthMode !== oldAuthMode) {
        if (newAuthMode === 'BEARER_TOKEN') {
          signatureHeader =
            existing.signatureHeader === DEFAULT_HMAC_SIGNATURE_HEADER
              ? DEFAULT_BEARER_SIGNATURE_HEADER
              : existing.signatureHeader || DEFAULT_BEARER_SIGNATURE_HEADER;
        } else {
          signatureHeader =
            existing.signatureHeader === DEFAULT_BEARER_SIGNATURE_HEADER
              ? DEFAULT_HMAC_SIGNATURE_HEADER
              : existing.signatureHeader || DEFAULT_HMAC_SIGNATURE_HEADER;
        }
      } else {
        signatureHeader =
          existing.signatureHeader ||
          (newAuthMode === 'BEARER_TOKEN'
            ? DEFAULT_BEARER_SIGNATURE_HEADER
            : DEFAULT_HMAC_SIGNATURE_HEADER);
      }
      if (!isValidSignatureHeader(signatureHeader)) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.invalidHeaderName);
      }
      if (
        input.authMode !== undefined ||
        input.signatureHeader !== undefined ||
        newAuthMode === 'BEARER_TOKEN'
      ) {
        set.signatureHeader = signatureHeader;
      }

      if (newAuthMode === 'BEARER_TOKEN') {
        set.signatureFormat = null;
      } else if (input.signatureFormat !== undefined && input.signatureFormat !== null) {
        set.signatureFormat = input.signatureFormat;
      } else if (input.authMode !== undefined && newAuthMode !== oldAuthMode) {
        set.signatureFormat = DEFAULT_SIGNATURE_FORMAT;
      } else if (!existing.signatureFormat) {
        set.signatureFormat = DEFAULT_SIGNATURE_FORMAT;
      }

      if (input.rateLimitPerMinute !== undefined && input.rateLimitPerMinute !== null) {
        set.rateLimitPerMinute = validateIntInRange(
          input.rateLimitPerMinute,
          30,
          1,
          300,
          'rateLimitPerMinute',
        );
      }
      if (input.dedupeKeyExpr !== undefined) {
        set.dedupeKeyExpr = validateDedupeField(input.dedupeKeyExpr);
      }
      if (input.dedupeWindowSec !== undefined && input.dedupeWindowSec !== null) {
        set.dedupeWindowSec = validateIntInRange(input.dedupeWindowSec, 300, 0, 86_400, 'dedupeWindowSec');
      }
      set.nextRunAt = null;
    }

    const updated = await AutomationTrigger.findOneAndUpdate(
      { _id: id, tenantId: context.tenantId, deletedAt: null },
      { $set: set },
      { returnDocument: 'after', lean: true },
    );
    if (!updated) throw new AutomationError(AUTOMATION_ERROR_CODES.triggerNotFound);
    return this.mapTriggerView(updated as Record<string, any>);
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const context = requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new AutomationError(AUTOMATION_ERROR_CODES.triggerNotFound);
    const result = await AutomationTrigger.updateOne(
      { _id: id, tenantId: context.tenantId, deletedAt: null },
      {
        $set: {
          deletedAt: new Date(),
          enabled: false,
          nextRunAt: null,
          updatedByUserId: userId,
        },
      },
    );
    if (result.matchedCount === 0) throw new AutomationError(AUTOMATION_ERROR_CODES.triggerNotFound);
    return true;
  }

  async rotateSecret(
    userId: string,
    id: string,
  ): Promise<{ trigger: AutomationTriggerView; webhookSecret: string }> {
    const context = requireContext();
    assertWorkspaceWritable(context);
    const existing = await this.loadOwnedTrigger(id, context);
    if (existing.kind !== 'WEBHOOK') {
      throw new AutomationError(AUTOMATION_ERROR_CODES.webhookOnly);
    }
    const newSecret = generateWebhookSecret();
    const updated = await AutomationTrigger.findOneAndUpdate(
      { _id: id, tenantId: context.tenantId, deletedAt: null },
      {
        $set: {
          webhookSecretEncrypted: encryptWebhookSecret(newSecret),
          webhookSecretHint: webhookSecretHint(newSecret),
          updatedByUserId: userId,
        },
      },
      { returnDocument: 'after', lean: true },
    );
    if (!updated) throw new AutomationError(AUTOMATION_ERROR_CODES.triggerNotFound);
    return { trigger: await this.mapTriggerView(updated as Record<string, any>), webhookSecret: newSecret };
  }

  async test(
    userId: string,
    id: string,
    input: TestAutomationTriggerParams = {},
  ): Promise<{
    dryRun: boolean;
    renderedPrompt: string;
    truncated: boolean;
    extractedDedupeKey: string | null;
    run: AutomationRunView | null;
  }> {
    const context = requireContext();
    assertWorkspaceWritable(context);
    const trigger = await this.loadOwnedTrigger(id, context);
    const dryRun = input.dryRun !== false;
    const samplePayloadJson = input.samplePayloadJson;
    let payload: unknown = {};
    if (samplePayloadJson !== null && samplePayloadJson !== undefined && samplePayloadJson.trim() !== '') {
      try {
        payload = JSON.parse(samplePayloadJson);
      } catch {
        throw new AutomationError(AUTOMATION_ERROR_CODES.webhookInvalidJson);
      }
    }
    const signatureHeader =
      trigger.signatureHeader === null || trigger.signatureHeader === undefined
        ? null
        : String(trigger.signatureHeader);
    const blockedHeaders = new Set<string>(STRIPPED_HEADERS);
    if (signatureHeader) blockedHeaders.add(signatureHeader.toLowerCase());
    const headers: Record<string, string> = {};
    if (input.sampleHeaders && typeof input.sampleHeaders === 'object' && !Array.isArray(input.sampleHeaders)) {
      for (const [key, value] of Object.entries(input.sampleHeaders)) {
        const lower = key.toLowerCase();
        if (blockedHeaders.has(lower)) continue;
        if (value !== null && value !== undefined) headers[lower] = String(value);
      }
    }
    const now = new Date();
    const templateCtx: TemplateRenderContext = {
      payload,
      headers,
      trigger: { id: String(trigger._id), name: String(trigger.name), kind: String(trigger.kind) },
      meta: { triggeredAt: now.toISOString(), source: 'MANUAL_TEST' },
      strippedHeaders: signatureHeader ? [signatureHeader] : [],
    };
    const renderIds = {
      userId,
      tenantId: context.tenantId,
      workspaceId: context.id,
    };
    const compiled = trigger.payloadTemplate ? compileAutomationTemplate(trigger.payloadTemplate) : null;
    const rendered = compiled
      ? await renderAutomationTemplate(compiled, templateCtx, renderIds)
      : { text: '', truncated: false };
    const dedupeKey = extractDedupeKey(compileDedupeKeyExpr(trigger.dedupeKeyExpr), templateCtx);

    if (dryRun) {
      return {
        dryRun: true,
        renderedPrompt: rendered.text,
        truncated: rendered.truncated,
        extractedDedupeKey: dedupeKey,
        run: null,
      };
    }

    const result = await automationExecutor.execute({
      trigger: trigger as unknown as AutomationTriggerDocLike,
      source: 'MANUAL_TEST',
      payload,
      headers,
      sourceSummary: '手动测试触发',
      now,
    });
    return {
      dryRun: false,
      renderedPrompt: result.renderedPrompt || rendered.text,
      truncated: result.truncated || rendered.truncated,
      extractedDedupeKey: dedupeKey ?? result.dedupeKey,
      run: result.run,
    };
  }

  async runs(
    userId: string,
    triggerId: string,
    options: { first?: number | null; after?: string | null } = {},
  ): Promise<{ items: AutomationRunView[]; nextCursor: string | null; hasNextPage: boolean }> {
    void userId;
    const context = requireContext();
    const first = options.first ?? 20;
    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new GraphQLError('first must be an integer between 1 and 100', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }
    if (!mongoose.isValidObjectId(triggerId)) {
      return { items: [], nextCursor: null, hasNextPage: false };
    }
    const filter: Record<string, unknown> = {
      tenantId: context.tenantId,
      triggerId,
    };
    if (options.after) {
      let decoded: string;
      try {
        decoded = Buffer.from(options.after, 'base64').toString('utf8');
      } catch {
        throw new GraphQLError('invalid cursor', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      const separator = decoded.lastIndexOf('|');
      if (separator <= 0) {
        throw new GraphQLError('invalid cursor', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      const createdIso = decoded.slice(0, separator);
      const idPart = decoded.slice(separator + 1);
      const createdAt = new Date(createdIso);
      if (Number.isNaN(createdAt.getTime()) || !mongoose.isValidObjectId(idPart)) {
        throw new GraphQLError('invalid cursor', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      filter.$or = [
        { createdAt: { $lt: createdAt } },
        { createdAt, _id: { $lt: new mongoose.Types.ObjectId(idPart) } },
      ];
    }
    const docs = (await AutomationRun.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(first + 1)
      .lean()) as Array<Record<string, any>>;
    const hasNextPage = docs.length > first;
    const page = hasNextPage ? docs.slice(0, first) : docs;
    const items = page.map((doc) => mapAutomationRun(doc));
    const last = page[page.length - 1];
    const nextCursor =
      hasNextPage && last
        ? Buffer.from(`${iso(last.createdAt)}|${String(last._id)}`, 'utf8').toString('base64')
        : null;
    return { items, nextCursor, hasNextPage };
  }

  previewCron(cronExpr: string, timezone: string, count = 5): CronPreviewResult {
    return previewCronSchedule(cronExpr, timezone, count);
  }

  webhookPresets(): AutomationWebhookPreset[] {
    return listAutomationWebhookPresets();
  }
}

export const automationTriggerService = new AutomationTriggerService();
