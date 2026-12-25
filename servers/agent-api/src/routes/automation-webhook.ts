import express, { type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { trace } from '@opentelemetry/api';
import { AutomationTrigger } from '../models/automation-trigger.js';
import { AutomationRun } from '../models/automation-run.js';
import { logger as rootLogger } from '../observability/logger.js';
import { runWithWorkspace } from '../services/workspace-context.js';
import { verifyAutomationWebhookSignature } from '../services/automation/webhook-auth.js';
import { automationTrafficGuard } from '../services/automation/traffic-guard.js';
import { automationExecutor, type AutomationTriggerDocLike } from '../services/automation/executor.js';
import { notificationEventPublisher } from '../services/notification/event-publisher.js';
import { AUTOMATION_ERROR_CODES } from '../services/automation/errors.js';

export const automationWebhookRouter = express.Router();

const logger = rootLogger.child({ component: 'automation-webhook' });

const UNAUTHORIZED_BODY = { error: 'unauthorized' } as const;

function isObjectId(value: string): boolean {
  return mongoose.isValidObjectId(value) && /^[a-f\d]{24}$/i.test(value);
}

function safeEventSummary(headers: Record<string, unknown>): string {
  for (const name of ['x-gitlab-event', 'x-github-event', 'x-zag-event', 'x-linear-event']) {
    const value = headers[name];
    if (typeof value === 'string' && value.trim()) {
      return `Webhook ${value.trim().slice(0, 80)}`.slice(0, 200);
    }
  }
  return 'Webhook 入站请求';
}

async function recordSchemeRun(
  trigger: Record<string, any>,
  fields: {
    status: 'FAILED' | 'SKIPPED_DISABLED' | 'SKIPPED_RATE_LIMITED';
    sourceSummary: string;
    errorCode?: string | null;
    error?: string | null;
  },
): Promise<string> {
  const run = await AutomationRun.create({
    tenantId: trigger.tenantId,
    workspaceId: trigger.workspaceId,
    triggerId: trigger._id,
    source: 'WEBHOOK',
    status: fields.status,
    sourceSummary: fields.sourceSummary,
    errorCode: fields.errorCode ?? null,
    error: fields.error ?? null,
    createdAt: new Date(),
  });
  return String(run._id);
}

automationWebhookRouter.post(
  '/webhooks/inbound/:triggerId',
  express.raw({ type: () => true, limit: '256kb' }),
  async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const rawTriggerId = req.params.triggerId;
    const triggerId = typeof rawTriggerId === 'string' ? rawTriggerId : '';
    const rawBody = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);

    try {
      if (!isObjectId(triggerId)) {
        logger.warn({ triggerId, statusCode: 401, durationMs: Date.now() - startedAt }, 'automation webhook unauthorized');
        res.status(401).json(UNAUTHORIZED_BODY);
        return;
      }

      const outcome = await runWithWorkspace(undefined, async (): Promise<
        | { kind: 'unauthorized' }
        | { kind: 'rate_limited'; retryAfterSec: number }
        | { kind: 'invalid_json'; runId: string }
        | { kind: 'executed'; result: Awaited<ReturnType<typeof automationExecutor.execute>>; trigger: Record<string, any> }
      > => {
        const trigger = (await AutomationTrigger.findOne({
          _id: triggerId,
          kind: 'WEBHOOK',
          deletedAt: null,
        }).lean()) as Record<string, any> | null;
        if (!trigger) return { kind: 'unauthorized' };
        const verification = verifyAutomationWebhookSignature(trigger as never, rawBody, req.headers);
        if (verification.decryptFailed) {
          logger.error({ triggerId }, 'automation webhook secret decrypt failed');
        }
        if (!verification.ok) return { kind: 'unauthorized' };

        const limit = Number(trigger.rateLimitPerMinute ?? 30);
        const rate = await automationTrafficGuard.checkRateLimit(triggerId, limit);
        if (!rate.allowed) {
          if (await automationTrafficGuard.shouldWriteRateLimitedAudit(triggerId)) {
            try {
              await recordSchemeRun(trigger, {
                status: 'SKIPPED_RATE_LIMITED',
                sourceSummary: 'Webhook 触发频率超过限额',
              });
            } catch (err) {
              logger.warn({ err, triggerId }, 'automation rate limit audit run write failed');
            }
          }
          return { kind: 'rate_limited', retryAfterSec: rate.retryAfterSec };
        }

        if (trigger.enabled === false) {
          const runId = await recordSchemeRun(trigger, {
            status: 'SKIPPED_DISABLED',
            sourceSummary: 'Webhook 入站（触发器已停用）',
          });
          await AutomationTrigger.updateOne(
            { _id: trigger._id },
            { $set: { lastRunStatus: 'SKIPPED_DISABLED' } },
          ).catch(() => undefined);
          return {
            kind: 'executed',
            trigger,
            result: {
              run: {
                id: runId,
                triggerId,
                workspaceId: String(trigger.workspaceId),
                source: 'WEBHOOK',
                status: 'SKIPPED_DISABLED',
                sourceSummary: 'Webhook 入站（触发器已停用）',
                dedupeKey: null,
                createdResourceType: null,
                createdResourceId: null,
                errorCode: null,
                error: null,
                durationMs: null,
                createdAt: new Date().toISOString(),
              },
              status: 'SKIPPED_DISABLED',
              runId,
              createdResourceType: null,
              createdResourceId: null,
              errorCode: null,
              renderedPrompt: '',
              truncated: false,
              dedupeKey: null,
            },
          };
        }

        let payload: unknown = {};
        if (rawBody.length > 0) {
          try {
            payload = JSON.parse(rawBody.toString('utf8'));
          } catch {
            const runId = await recordSchemeRun(trigger, {
              status: 'FAILED',
              sourceSummary: 'Webhook 入站（JSON 解析失败）',
              errorCode: AUTOMATION_ERROR_CODES.webhookInvalidJson,
              error: 'Webhook 请求体不是合法 JSON',
            });
            await AutomationTrigger.updateOne(
              { _id: trigger._id },
              { $set: { lastRunStatus: 'FAILED' } },
            ).catch(() => undefined);
            await notificationEventPublisher.enqueueAutomationRunFailed({
              runId,
              triggerId,
              triggerName: String(trigger.name ?? ''),
              tenantId: String(trigger.tenantId),
              workspaceId: String(trigger.workspaceId),
              createdByUserId: String(trigger.createdByUserId),
              errorCode: AUTOMATION_ERROR_CODES.webhookInvalidJson,
            });
            return { kind: 'invalid_json', runId };
          }
        }

        const result = await automationExecutor.execute({
          trigger: trigger as unknown as AutomationTriggerDocLike,
          source: 'WEBHOOK',
          payload,
          headers: req.headers as Record<string, unknown>,
          sourceSummary: safeEventSummary(req.headers as Record<string, unknown>),
        });
        return { kind: 'executed', result, trigger };
      });

      const durationMs = Date.now() - startedAt;
      if (outcome.kind === 'unauthorized') {
        trace.getActiveSpan()?.setAttribute('automation.trigger_id', triggerId);
        trace.getActiveSpan()?.setAttribute('automation.kind', 'WEBHOOK');
        logger.warn({ triggerId, statusCode: 401, durationMs }, 'automation webhook unauthorized');
        res.status(401).json(UNAUTHORIZED_BODY);
        return;
      }
      if (outcome.kind === 'rate_limited') {
        const retryAfterSec = Math.max(1, Math.ceil(outcome.retryAfterSec));
        trace.getActiveSpan()?.setAttribute('automation.webhook_status', 'SKIPPED_RATE_LIMITED');
        logger.warn(
          { triggerId, statusCode: 429, durationMs, retryAfterSec },
          'automation webhook rate limited',
        );
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({ error: 'rate_limited', retryAfterSec });
        return;
      }
      if (outcome.kind === 'invalid_json') {
        trace.getActiveSpan()?.setAttribute('automation.webhook_status', 'WEBHOOK_INVALID_JSON');
        logger.info(
          { triggerId, statusCode: 400, durationMs, errorCode: AUTOMATION_ERROR_CODES.webhookInvalidJson },
          'automation webhook invalid json',
        );
        res.status(400).json({ error: 'invalid_json', runId: outcome.runId });
        return;
      }

      const { result, trigger } = outcome;
      const targetKind = String(trigger.targetKind ?? '');
      const span = trace.getActiveSpan();
      span?.setAttribute('automation.trigger_id', triggerId);
      span?.setAttribute('automation.kind', 'WEBHOOK');
      span?.setAttribute('automation.target_kind', targetKind);
      span?.setAttribute('automation.run_status', result.status);
      logger.info(
        {
          triggerId,
          statusCode: 202,
          status: result.status,
          durationMs,
          errorCode: result.errorCode,
        },
        'automation webhook handled',
      );

      if (result.status === 'SUCCEEDED') {
        res.status(202).json({
          accepted: true,
          status: result.status,
          runId: result.runId,
          createdResourceType: result.createdResourceType,
          createdResourceId: result.createdResourceId,
        });
        return;
      }
      if (result.status === 'FAILED') {
        res.status(202).json({
          accepted: false,
          status: result.status,
          runId: result.runId,
          errorCode: result.errorCode,
        });
        return;
      }
      res.status(202).json({
        accepted: false,
        status: result.status,
        runId: result.runId,
      });
    } catch (err) {
      logger.error({ err, triggerId, durationMs: Date.now() - startedAt }, 'automation webhook handler failed');
      if (!res.headersSent) {
        res.status(500).json({ error: 'internal_error' });
      }
    }
  },
);

// 请求体超限（body-parser entity.too.large）在内层路由错误中间件转换，避免被全局错误处理返回 HTML。
automationWebhookRouter.use(
  (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const candidate = err as { type?: string; status?: number; statusCode?: number } | null;
    if (
      candidate &&
      (candidate.type === 'entity.too.large' ||
        candidate.status === 413 ||
        candidate.statusCode === 413)
    ) {
      res.status(413).json({ error: 'payload_too_large' });
      return;
    }
    next(err);
  },
);
