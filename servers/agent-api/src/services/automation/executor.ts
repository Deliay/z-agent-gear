import type { WorkspaceContext } from '../workspace-context.js';
import { runWithRequestAuth, runWithWorkspace } from '../workspace-context.js';
import { runWithLogContext } from '../../observability/log-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { Workspace } from '../../models/workspace.js';
import { AutomationRun } from '../../models/automation-run.js';
import {
  AutomationTrigger,
  type AutomationRunSource,
  type AutomationRunStatus,
  type AutomationTargetKind,
} from '../../models/automation-trigger.js';
import mongoose from 'mongoose';
import { evaluateAutomationActorPermission } from './actor-permission.js';
import { notificationEventPublisher } from '../notification/event-publisher.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from './errors.js';
import type { AutomationCreatedResourceType } from '../../models/automation-run.js';
import {
  compileAutomationTemplate,
  compileDedupeKeyExpr,
  extractDedupeKey,
  renderAutomationTemplate,
  STRIPPED_HEADERS,
  type CompiledTemplate,
  type TemplateRenderContext,
} from './template-engine.js';
import { normalizeTargetConfig } from './target-config.js';
import { automationTrafficGuard, type AutomationTrafficGuard } from './traffic-guard.js';
import { botTargetDispatcher } from './dispatchers/bot-dispatcher.js';
import { sessionTargetDispatcher } from './dispatchers/session-dispatcher.js';
import { workflowTargetDispatcher } from './dispatchers/workflow-dispatcher.js';
import { workgroupTargetDispatcher } from './dispatchers/workgroup-dispatcher.js';
import type { AutomationDispatchInput, AutomationTargetDispatcher } from './dispatchers/types.js';
import { mapAutomationRun, type AutomationRunView } from './views.js';

const log = rootLogger.child({ component: 'automation-executor' });

export interface AutomationTriggerDocLike {
  _id?: unknown;
  id?: string;
  // 允许 Mongoose ObjectId 或测试字符串 ID
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantId: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  workspaceId: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createdByUserId: any;
  name: string;
  kind: 'CRON' | 'WEBHOOK';
  signatureHeader?: string | null;
  targetKind: AutomationTargetKind;
  targetConfig: unknown;
  payloadTemplate?: string | null;
  dedupeKeyExpr?: string | null;
  dedupeWindowSec?: number;
  cooldownSec?: number;
  lastTriggeredAt?: Date | string | null;
  lastRunStatus?: string | null;
}

export interface ExecuteAutomationInput {
  trigger: AutomationTriggerDocLike;
  source: AutomationRunSource;
  payload?: unknown;
  headers?: Record<string, unknown>;
  sourceSummary: string;
  scheduledAt?: Date;
  previousLastTriggeredAt?: Date | string | null;
  now?: Date;
}

export interface ExecuteAutomationResult {
  run: AutomationRunView;
  status: AutomationRunStatus;
  runId: string;
  createdResourceType: string | null;
  createdResourceId: string | null;
  errorCode: string | null;
  renderedPrompt: string;
  truncated: boolean;
  dedupeKey: string | null;
}

export interface AutomationExecutorDeps {
  trafficGuard?: AutomationTrafficGuard;
  dispatchers?: Partial<Record<AutomationTargetKind, AutomationTargetDispatcher>>;
  notificationPublisher?: {
    enqueueAutomationRunFailed(input: {
      runId: string;
      triggerId: string;
      triggerName: string;
      tenantId: string;
      workspaceId?: string | null;
      createdByUserId: string;
      errorCode?: string | null;
      occurredAt?: string;
    }): Promise<void>;
  };
  now?: () => Date;
}

function sanitizeSummary(value: string): string {
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').trim();
  return (cleaned || '自动化执行').slice(0, 200);
}

function normalizeHeaders(
  headers: Record<string, unknown> | undefined,
  signatureHeader?: string | null,
): Record<string, string> {
  const blocked = new Set<string>(STRIPPED_HEADERS);
  if (signatureHeader) blocked.add(signatureHeader.toLowerCase());
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const lower = key.toLowerCase();
    if (blocked.has(lower)) continue;
    if (Array.isArray(value)) {
      if (typeof value[0] === 'string') out[lower] = value[0];
    } else if (typeof value === 'string') {
      out[lower] = value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[lower] = String(value);
    }
  }
  return out;
}

/** 统一自动化执行管线：脱离 ALS → 权限复核 → 去重/冷却 → 渲染 → 派发 → 审计落库 → 失败通知。 */
export class AutomationExecutor {
  private readonly trafficGuard: AutomationTrafficGuard;
  private readonly dispatchers: Record<AutomationTargetKind, AutomationTargetDispatcher>;
  private readonly notificationPublisher: NonNullable<AutomationExecutorDeps['notificationPublisher']>;
  private readonly now: () => Date;

  constructor(deps: AutomationExecutorDeps = {}) {
    this.trafficGuard = deps.trafficGuard ?? automationTrafficGuard;
    this.dispatchers = {
      WORKFLOW: deps.dispatchers?.WORKFLOW ?? workflowTargetDispatcher,
      SESSION: deps.dispatchers?.SESSION ?? sessionTargetDispatcher,
      WORKGROUP: deps.dispatchers?.WORKGROUP ?? workgroupTargetDispatcher,
      BOT: deps.dispatchers?.BOT ?? botTargetDispatcher,
    };
    this.notificationPublisher = deps.notificationPublisher ?? notificationEventPublisher;
    this.now = deps.now ?? (() => new Date());
  }

  async execute(input: ExecuteAutomationInput): Promise<ExecuteAutomationResult> {
    return runWithWorkspace(undefined, () => this.executeDetached(input));
  }

  private async recordRun(
    input: ExecuteAutomationInput,
    fields: {
      status: AutomationRunStatus;
      sourceSummary: string;
      dedupeKey?: string | null;
      createdResourceType?: AutomationCreatedResourceType | null;
      createdResourceId?: string | null;
      errorCode?: string | null;
      error?: string | null;
      durationMs?: number | null;
      createdAt: Date;
    },
  ): Promise<{ run: AutomationRunView; runId: string }> {
    const trigger = input.trigger;
    const run = (await AutomationRun.create({
      tenantId: trigger.tenantId,
      workspaceId: trigger.workspaceId,
      triggerId: String(trigger._id ?? trigger.id),
      source: input.source,
      status: fields.status,
      sourceSummary: sanitizeSummary(fields.sourceSummary),
      dedupeKey: fields.dedupeKey ?? null,
      createdResourceType: fields.createdResourceType ?? null,
      createdResourceId: fields.createdResourceId ?? null,
      errorCode: fields.errorCode ?? null,
      error: fields.error ? String(fields.error).slice(0, 500) : null,
      durationMs: fields.durationMs ?? null,
      createdAt: fields.createdAt,
    })) as unknown as {
      _id: unknown;
      toObject?: () => Record<string, unknown>;
    };
    const plain = typeof run.toObject === 'function' ? run.toObject() : run;
    return { run: mapAutomationRun(plain as Record<string, unknown>), runId: String(run._id) };
  }

  private async notifyFailure(
    input: ExecuteAutomationInput,
    runId: string,
    errorCode: string | null,
    occurredAt: Date,
  ): Promise<void> {
    if (input.source === 'MANUAL_TEST') return;
    const trigger = input.trigger;
    try {
      await this.notificationPublisher.enqueueAutomationRunFailed({
        runId,
        triggerId: String(trigger._id ?? trigger.id),
        triggerName: trigger.name,
        tenantId: String(trigger.tenantId),
        workspaceId: String(trigger.workspaceId),
        createdByUserId: String(trigger.createdByUserId),
        errorCode,
        occurredAt: occurredAt.toISOString(),
      });
    } catch (err) {
      log.error({ err, runId }, 'automation failure notification failed');
    }
  }

  private async updateTriggerState(
    triggerId: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    try {
      await AutomationTrigger.updateOne({ _id: triggerId }, { $set: fields });
    } catch (err) {
      log.warn({ err, triggerId }, 'automation trigger state update failed');
    }
  }

  private async executeDetached(input: ExecuteAutomationInput): Promise<ExecuteAutomationResult> {
    const startMs = this.now().getTime();
    const trigger = input.trigger;
    const triggerId = String(trigger._id ?? trigger.id);
    const tenantId = String(trigger.tenantId);
    const workspaceId = String(trigger.workspaceId);
    const createdByUserId = String(trigger.createdByUserId);
    const sourceSummary = sanitizeSummary(input.sourceSummary);
    const createdAt = new Date(startMs);

    const permission = await evaluateAutomationActorPermission({
      tenantId,
      workspaceId,
      userId: createdByUserId,
    });
    if (permission.reason === 'WORKSPACE_NOT_FOUND') {
      const { run, runId } = await this.recordRun(input, {
        status: 'FAILED',
        sourceSummary,
        errorCode: AUTOMATION_ERROR_CODES.targetResourceNotFound,
        error: '所属工作区不存在或已删除',
        createdAt,
      });
      await this.updateTriggerState(triggerId, { lastRunStatus: 'FAILED' });
      await this.notifyFailure(input, runId, AUTOMATION_ERROR_CODES.targetResourceNotFound, createdAt);
      return {
        run,
        status: 'FAILED',
        runId,
        createdResourceType: null,
        createdResourceId: null,
        errorCode: AUTOMATION_ERROR_CODES.targetResourceNotFound,
        renderedPrompt: '',
        truncated: false,
        dedupeKey: null,
      };
    }

    if (!permission.allowed) {
      const { run, runId } = await this.recordRun(input, {
        status: 'FAILED',
        sourceSummary,
        errorCode: AUTOMATION_ERROR_CODES.actorPermissionDenied,
        error: '创建者已移出租户、工作区或权限已降级为只读',
        createdAt,
      });
      await this.updateTriggerState(triggerId, { lastRunStatus: 'FAILED' });
      await this.notifyFailure(input, runId, AUTOMATION_ERROR_CODES.actorPermissionDenied, createdAt);
      return {
        run,
        status: 'FAILED',
        runId,
        createdResourceType: null,
        createdResourceId: null,
        errorCode: AUTOMATION_ERROR_CODES.actorPermissionDenied,
        renderedPrompt: '',
        truncated: false,
        dedupeKey: null,
      };
    }

    const isGlobal = permission.type === 'global';
    const memberRole = permission.role ?? 'developer';
    const globalWorkspace = await Workspace.findOne({ tenantId, type: 'global' })
      .select('_id')
      .lean();
    const context: WorkspaceContext = {
      id: workspaceId,
      tenantId,
      type: isGlobal ? 'global' : 'normal',
      role: memberRole === 'admin' ? 'admin' : 'developer',
      readOnly: false,
      globalWorkspaceId: globalWorkspace ? String(globalWorkspace._id) : workspaceId,
    };

    return runWithWorkspace(context, () =>
      runWithRequestAuth(
        {
          user: { id: createdByUserId, tenantId, name: '' },
          workspace: context,
        },
        () =>
          runWithLogContext({ tenantId, workspaceId, userId: createdByUserId }, () =>
            this.executeInContext(input, {
              triggerId,
              tenantId,
              workspaceId,
              createdByUserId,
              sourceSummary,
              startMs,
            }),
          ),
      ),
    );
  }

  private async executeInContext(
    input: ExecuteAutomationInput,
    ids: {
      triggerId: string;
      tenantId: string;
      workspaceId: string;
      createdByUserId: string;
      sourceSummary: string;
      startMs: number;
    },
  ): Promise<ExecuteAutomationResult> {
    const trigger = input.trigger;
    const now = new Date(ids.startMs);
    const payload = input.payload ?? {};
    const headers = normalizeHeaders(input.headers, trigger.signatureHeader);
    const templateCtx: TemplateRenderContext = {
      payload,
      headers,
      trigger: { id: ids.triggerId, name: trigger.name, kind: trigger.kind },
      meta: {
        triggeredAt: now.toISOString(),
        source: input.source,
        ...(input.scheduledAt ? { scheduledAt: input.scheduledAt.toISOString() } : {}),
      },
      strippedHeaders: trigger.signatureHeader ? [trigger.signatureHeader] : [],
    };
    const renderIds = {
      userId: ids.createdByUserId,
      tenantId: ids.tenantId,
      workspaceId: ids.workspaceId,
    };

    let compiled: CompiledTemplate | null = null;
    if (trigger.payloadTemplate) {
      compiled = compileAutomationTemplate(trigger.payloadTemplate);
    }
    const rendered = compiled
      ? await renderAutomationTemplate(compiled, templateCtx, renderIds)
      : { text: '', truncated: false };

    let dedupeKey: string | null = null;
    if (input.source === 'WEBHOOK') {
      const dedupeCompiled = compileDedupeKeyExpr(trigger.dedupeKeyExpr);
      dedupeKey = extractDedupeKey(dedupeCompiled, templateCtx);
    }

    const finishSkipped = async (
      status: AutomationRunStatus,
    ): Promise<ExecuteAutomationResult> => {
      const { run, runId } = await this.recordRun(input, {
        status,
        sourceSummary: ids.sourceSummary,
        dedupeKey,
        createdAt: now,
        durationMs: this.now().getTime() - ids.startMs,
      });
      await this.updateTriggerState(ids.triggerId, { lastRunStatus: status });
      return {
        run,
        status,
        runId,
        createdResourceType: null,
        createdResourceId: null,
        errorCode: null,
        renderedPrompt: rendered.text,
        truncated: rendered.truncated,
        dedupeKey,
      };
    };

    // 1) 幂等去重（仅 WEBHOOK）
    let dedupeAcquired = false;
    if (
      input.source === 'WEBHOOK' &&
      dedupeKey &&
      (trigger.dedupeWindowSec ?? 0) > 0
    ) {
      const preRunId = new mongoose.Types.ObjectId().toString();
      const acquired = await this.trafficGuard.acquireDedupe(
        ids.triggerId,
        dedupeKey,
        trigger.dedupeWindowSec ?? 0,
        preRunId,
      );
      if (acquired.state === 'DUPLICATE') {
        return finishSkipped('SKIPPED_DEDUPE');
      }
      if (acquired.state === 'REDIS_ERROR') {
        const existing = await AutomationRun.findOne({
          tenantId: trigger.tenantId,
          workspaceId: trigger.workspaceId,
          triggerId: ids.triggerId,
          dedupeKey,
          status: 'SUCCEEDED',
          createdAt: { $gte: new Date(ids.startMs - (trigger.dedupeWindowSec ?? 0) * 1000) },
        })
          .select('_id')
          .lean();
        if (existing) return finishSkipped('SKIPPED_DEDUPE');
      } else {
        dedupeAcquired = true;
      }
    }

    const releaseDedupe = async (): Promise<void> => {
      if (dedupeAcquired && dedupeKey) {
        await this.trafficGuard.releaseDedupe(ids.triggerId, dedupeKey);
        dedupeAcquired = false;
      }
    };

    // 2) 冷却防抖
    if ((trigger.cooldownSec ?? 0) > 0) {
      const cooldown = await this.trafficGuard.acquireCooldown(
        ids.triggerId,
        trigger.cooldownSec ?? 0,
      );
      if (cooldown.state === 'ACTIVE') {
        await releaseDedupe();
        return finishSkipped('SKIPPED_COOLDOWN');
      }
      if (cooldown.state === 'REDIS_ERROR') {
        const previous = input.previousLastTriggeredAt ?? trigger.lastTriggeredAt ?? null;
        const previousMs = previous ? new Date(previous).getTime() : Number.NaN;
        if (
          Number.isFinite(previousMs) &&
          previousMs + (trigger.cooldownSec ?? 0) * 1000 > ids.startMs
        ) {
          await releaseDedupe();
          return finishSkipped('SKIPPED_COOLDOWN');
        }
      }
    }

    // 3) 实际进入执行：记录 lastTriggeredAt（仅此处更新）
    await this.updateTriggerState(ids.triggerId, { lastTriggeredAt: now });

    const targetConfig = normalizeTargetConfig(trigger.targetKind, trigger.targetConfig);
    const dispatchInput: AutomationDispatchInput = {
      userId: ids.createdByUserId,
      tenantId: ids.tenantId,
      workspaceId: ids.workspaceId,
      trigger: {
        id: ids.triggerId,
        tenantId: ids.tenantId,
        workspaceId: ids.workspaceId,
        name: trigger.name,
        kind: trigger.kind,
        targetKind: trigger.targetKind,
        targetConfig,
        createdByUserId: ids.createdByUserId,
        payloadTemplate: trigger.payloadTemplate ?? null,
        dedupeKeyExpr: trigger.dedupeKeyExpr ?? null,
        dedupeWindowSec: trigger.dedupeWindowSec ?? 0,
        cooldownSec: trigger.cooldownSec ?? 0,
        lastTriggeredAt: trigger.lastTriggeredAt ?? null,
        lastRunStatus: trigger.lastRunStatus ?? null,
      },
      source: input.source,
      sourceSummary: ids.sourceSummary,
      renderedPrompt: rendered.text,
      renderTemplate: async (template) => {
        if (!template) return '';
        const compiledTemplate = compileAutomationTemplate(template);
        const result = await renderAutomationTemplate(compiledTemplate, templateCtx, renderIds);
        return result.text;
      },
    };

    let status: AutomationRunStatus = 'SUCCEEDED';
    let createdResourceType: AutomationCreatedResourceType | null = null;
    let createdResourceId: string | null = null;
    let errorCode: string | null = null;
    let error: string | null = null;
    try {
      const result = await this.dispatchers[trigger.targetKind].dispatch(dispatchInput);
      createdResourceType = result.createdResourceType as AutomationCreatedResourceType;
      createdResourceId = result.createdResourceId;
    } catch (err) {
      status = 'FAILED';
      if (err instanceof AutomationError) {
        errorCode = err.code;
        error = err.message;
      } else {
        errorCode = AUTOMATION_ERROR_CODES.dispatchFailed;
        error = '目标派发失败';
        log.error({ err, triggerId: ids.triggerId }, 'automation dispatch failed');
      }
      await releaseDedupe();
    }

    const { run, runId } = await this.recordRun(input, {
      status,
      sourceSummary: ids.sourceSummary,
      dedupeKey,
      createdResourceType,
      createdResourceId,
      errorCode,
      error,
      durationMs: this.now().getTime() - ids.startMs,
      createdAt: now,
    });
    await this.updateTriggerState(ids.triggerId, { lastRunStatus: status });
    if (status === 'FAILED') {
      await this.notifyFailure(input, runId, errorCode, now);
    }
    return {
      run,
      status,
      runId,
      createdResourceType,
      createdResourceId,
      errorCode,
      renderedPrompt: rendered.text,
      truncated: rendered.truncated,
      dedupeKey,
    };
  }
}

export const automationExecutor = new AutomationExecutor();
