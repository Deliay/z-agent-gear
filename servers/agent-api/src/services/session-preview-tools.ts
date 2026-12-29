import mongoose from 'mongoose';
import path from 'path';
import { McpServer } from '../models/mcp-server.js';
import { Session } from '../models/session.js';
import { actorFilter } from './workspace-context.js';
import { isBotSessionOwnedBy } from './bot/session-ownership.js';
import {
  sessionReviewService,
  getMcpReviewTimeoutMs,
  type ReviewCancelReason,
  type ReviewWaitResult,
  type SessionReviewFileInput,
} from './session-review-service.js';
import {
  attachReviewId,
  beginReviewRequest,
  endReviewRequest,
  markReviewCancelled,
} from './session-review-request-registry.js';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'session-preview-tools' });

/** 平台内建会话预览工具服务（全会话默认装配；Review 工具同步等待用户结论） */
import { SESSION_PREVIEW_TOOLS_SERVER_NAME } from './platform-mcp-servers.js';

export { SESSION_PREVIEW_TOOLS_SERVER_NAME };

export const SESSION_REVIEW_MAX_FILES = 50;

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const SESSION_PREVIEW_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'review',
    description:
      '请求用户评审一个或多个文件：创建评审界面，等待用户逐文件批注并给出通过/驳回/仅评论的总体结论后返回结构化结果',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: SESSION_REVIEW_MAX_FILES,
          description: '相对运行目录的文件路径（或运行目录内绝对路径）',
        },
        summary: { type: 'string', description: '评审背景说明（展示给用户）' },
      },
      required: ['files'],
    },
  },
];

/** 幂等 upsert 会话预览平台工具服务，返回其 _id（对齐 ensureCloudHostToolsServer 形态） */
export async function ensureSessionPreviewToolsServer(userId: string): Promise<string> {
  try {
    const server = await McpServer.findOneAndUpdate(
      { userId, name: SESSION_PREVIEW_TOOLS_SERVER_NAME },
      {
        $setOnInsert: {
          userId,
          name: SESSION_PREVIEW_TOOLS_SERVER_NAME,
          transport: 'platform',
          source: 'platform',
          enabled: true,
          tools: SESSION_PREVIEW_TOOL_DEFINITIONS.map((tool) => ({
            name: tool.name,
            description: tool.description,
          })),
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return server._id.toString();
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code: number }).code === 11000) {
      const existing = await McpServer.findOne({ userId, name: SESSION_PREVIEW_TOOLS_SERVER_NAME }).lean();
      if (existing) return existing._id.toString();
    }
    throw err;
  }
}

export interface SessionPreviewToolCaller {
  userId: string;
  sessionId: string;
}

interface ResolvedReviewFiles {
  files: SessionReviewFileInput[];
  skipped: string[];
}

/**
 * 文件解析（裁决 12 / T-SPT3）：相对路径基于 `session.worktreePath ?? session.cwd` resolve；
 * normalize 后必须以会话根为前缀，否则越界剔除并标注 skipped；去重；>50 拒绝。
 */
export function resolveReviewFiles(
  sessionRoot: string,
  rawFiles: unknown,
): { ok: true; value: ResolvedReviewFiles } | { ok: false; message: string } {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    return { ok: false, message: 'files 必填（1~50 个路径）' };
  }
  const root = path.resolve(sessionRoot);
  const files: SessionReviewFileInput[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawFiles) {
    if (typeof raw !== 'string' || raw.trim() === '') {
      skipped.push(String(raw));
      continue;
    }
    const absPath = path.resolve(root, raw);
    const rel = path.relative(root, absPath);
    const outside = rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    if (outside) {
      skipped.push(raw);
      continue;
    }
    const display = rel.split(path.sep).join('/');
    if (seen.has(display)) continue;
    seen.add(display);
    files.push({ path: display, absPath });
  }
  if (files.length > SESSION_REVIEW_MAX_FILES) {
    return { ok: false, message: `too many files (max ${SESSION_REVIEW_MAX_FILES})` };
  }
  if (files.length === 0) {
    const listed = skipped
      .slice(0, 5)
      .map((item) => [...item.replace(/[\r\n]+/g, ' ')].slice(0, 80).join(''))
      .join(', ');
    return {
      ok: false,
      message: `no valid files (skipped ${skipped.length}${listed ? `: ${listed}` : ''})`,
    };
  }
  return { ok: true, value: { files, skipped } };
}

function toCancelReason(value: unknown): ReviewCancelReason {
  return value === 'session_closed' ||
    value === 'generation_cancelled' ||
    value === 'user_cancelled'
    ? value
    : 'timeout';
}

/** 已终态评审 → 唤醒等待器的统一结果（与 submit/cancel 的等待结果同源）。 */
function settleWithTerminalReview(reviewId: string, review: Record<string, unknown>): void {
  if (review.status === 'CANCELLED') {
    sessionReviewService.settleRegisteredWaiter(reviewId, {
      kind: 'cancelled',
      reason: toCancelReason(review.cancelReason),
    });
    return;
  }
  sessionReviewService.settleRegisteredWaiter(reviewId, { kind: 'resolved', review });
}

/** 终态/取消回执统一构造（禁止三处各自拼接）。 */
export function buildReviewToolResult(
  outcome: ReviewWaitResult,
  skipped: string[],
): { result: unknown } {
  if (outcome.kind === 'cancelled') {
    return {
      result: {
        content: [
          { type: 'text', text: JSON.stringify({ cancelled: true, reason: outcome.reason }) },
        ],
      },
    };
  }
  const finalReview = outcome.review;
  const statusText =
    finalReview.status === 'APPROVED' ? 'Approve' : finalReview.status === 'REJECTED' ? 'Reject' : 'Comment';
  return {
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            file_reviews: finalReview.fileReviews ?? {},
            comment: finalReview.comment ?? '',
            status: statusText,
            ...(skipped.length > 0 ? { skipped } : {}),
          }),
        },
      ],
    },
  };
}

/**
 * 平台 MCP 工具处理：`review` / `notifications/cancelled`。
 *
 * `tools/call`：请求登记（tombstone）→ 归属校验 → 文件解析 → createForMcp →
 * **先同步注册等待器**再 attach/回读终态（消除提交/取消早于等待登记的悬挂窗口）
 * → 按终态组装结构化结果 / 取消 JSON；`finally` 注销登记。
 * `notifications/cancelled`：按 `sessionId + requestId` 命中进行中评审并立即收敛。
 */
export async function handleSessionPreviewToolRequest(
  caller: SessionPreviewToolCaller,
  request: {
    id?: unknown;
    method?: string;
    params?: { name?: string; arguments?: Record<string, unknown>; requestId?: unknown };
  },
): Promise<{ result?: unknown; error?: { code: string; message: string } }> {
  switch (request.method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: SESSION_PREVIEW_TOOLS_SERVER_NAME, version: '1.0.0' },
        },
      };
    case 'notifications/initialized':
      return { result: {} };
    case 'notifications/cancelled': {
      const requestId = request.params?.requestId;
      const entry = markReviewCancelled(caller.sessionId, requestId);
      if (entry?.reviewId) {
        try {
          await sessionReviewService.cancelPendingReview(entry.reviewId, 'generation_cancelled', {
            sessionId: caller.sessionId,
            source: 'mcp',
          });
        } catch (err) {
          // 通知方不承担业务错误：仅告警
          log.warn(
            { err, sessionId: caller.sessionId, reviewId: entry.reviewId, source: 'mcp' },
            'review.cancel.failed',
          );
        }
      }
      log.debug(
        { sessionId: caller.sessionId, requestId: requestId ?? null, matched: Boolean(entry) },
        'review.mcp.cancel',
      );
      return { result: {} };
    }
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return { result: { tools: SESSION_PREVIEW_TOOL_DEFINITIONS } };
    case 'tools/call': {
      const toolName = request.params?.name;
      if (!toolName) {
        return { error: { code: 'INVALID_PARAMS', message: 'tools/call 缺少 params.name' } };
      }
      if (toolName !== 'review') {
        return { error: { code: 'METHOD_NOT_FOUND', message: `未知工具：${toolName}` } };
      }
      const entry = beginReviewRequest(caller.sessionId, request.id);
      try {
        // 归属校验：非本会话/非本人拒绝（T-SPT2）
        const session = await Session.findOne({
          _id: caller.sessionId,
          ...actorFilter(caller.userId),
        }).lean();
        if (!session || !isBotSessionOwnedBy(session as Record<string, unknown>, caller.userId)) {
          return { error: { code: 'UNAVAILABLE', message: 'Session not found' } };
        }
        const sessionRoot = String(session.worktreePath ?? session.cwd ?? '');
        if (!sessionRoot) {
          return { error: { code: 'UNAVAILABLE', message: 'session has no workspace root' } };
        }
        const args = request.params?.arguments ?? {};
        const resolved = resolveReviewFiles(sessionRoot, args.files);
        if (!resolved.ok) {
          return { error: { code: 'INVALID_PARAMS', message: resolved.message } };
        }
        const summary = typeof args.summary === 'string' ? args.summary : undefined;
        const review = await sessionReviewService.createForMcp({
          userId: caller.userId,
          // MCP relay 链路无请求 ALS（无工作区上下文）：显式继承会话租户，
          // 保证团队工作区下 Review 归属团队租户而非被 tenant-scope 回退成 userId。
          ...(session.tenantId ? { tenantId: String(session.tenantId) } : {}),
          sessionId: caller.sessionId,
          controllerId: String(session.controllerId),
          files: resolved.value.files,
          summary,
        });
        const reviewId = String(review.id);
        // 先同步占住 waiters 槽位，再做 attach / 终态回读：提交或取消早于登记时也能唤醒。
        const waitPromise = sessionReviewService.waitForResolution(
          reviewId,
          getMcpReviewTimeoutMs(),
        );
        if (entry) attachReviewId(entry, reviewId);

        if (entry?.cancelled) {
          const cancelled = await sessionReviewService.cancelPendingReview(
            reviewId,
            'generation_cancelled',
            { sessionId: caller.sessionId, source: 'mcp' },
          );
          if (!cancelled) {
            const terminal = await sessionReviewService.findById(caller.userId, reviewId);
            if (terminal) settleWithTerminalReview(reviewId, terminal);
          }
        } else {
          const existing = await sessionReviewService.findById(caller.userId, reviewId);
          if (existing && existing.status !== 'PENDING') {
            settleWithTerminalReview(reviewId, existing);
          }
        }

        const outcome = await waitPromise;
        return buildReviewToolResult(outcome, resolved.value.skipped);
      } catch (err) {
        log.warn({ err, sessionId: caller.sessionId }, 'review tool call failed');
        return {
          error: { code: 'INTERNAL_ERROR', message: (err as Error).message || 'internal error' },
        };
      } finally {
        if (entry) endReviewRequest(entry);
      }
    }
    default:
      return { error: { code: 'METHOD_NOT_FOUND', message: `不支持的方法：${request.method}` } };
  }
}
