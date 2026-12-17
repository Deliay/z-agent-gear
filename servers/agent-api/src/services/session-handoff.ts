/**
 * 跨 Harness 会话接力（Portable Handoff，#726）编排服务（agent-api 唯一入口）。
 *
 * 流程：守卫矩阵 → 有界读源（计划 / 最近轮次 / Compaction / Git 摘要）→
 * 五节交接包装配（24,000 字符确定性裁剪）→ `createHandoff` 同工作区拉起目标 Harness →
 * `acp:start:{requestId}` 回执二分判定（失败清理 / 队列兜底）→ notice 留痕。
 *
 * 源会话全程只读：不写状态 / 标题 / 消息 / 计划 / 血缘。
 */

import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { Session } from '../models/session.js';
import { SessionPlan } from '../models/session-plan.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudContainer } from '../models/cloud-container.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { legacyFindWorkingDirectories } from './working-directory-compat.js';
import { McpSessionEndpoint } from '../models/mcp-session-endpoint.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { config } from '../config/index.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from './workspace-context.js';
import { assertHarnessKey } from './workload-visibility.js';
import { resolveHarnessKeysFromHost } from '../models/harness-keys.js';
import { sessionService } from './session.js';
import { gitChangesService, type SessionGitStatusView } from './git-changes-service.js';
import { sessionQueueService } from './session-queue.js';
import { modelSummaryClient } from './model-summary-client.js';
import { mcpEndpointService } from './mcp-endpoint.js';
import {
  HANDOFF_CUSTOM_NOTE_MAX,
  HANDOFF_MESSAGE_TEXT_MAX,
  HANDOFF_PACK_MAX_CHARS,
  HANDOFF_RECENT_TURNS_MAX,
  HANDOFF_RECENT_TURNS_MIN,
  renderHandoffPack,
  type HandoffContextStrategy,
  type HandoffGitStatusLike,
  type HandoffMessageLike,
  type HandoffPlanLike,
} from './session-handoff-context.js';

const logger = rootLogger.child({ component: 'session-handoff' });

/** `acp:start:{requestId}` 轮询：35×1s（略大于 controller-api 30s `registerPendingRequest`） */
const RESULT_POLL_INTERVAL_MS = 1_000;
const RESULT_POLL_ATTEMPTS = 35;
/** `git:status` 摘要等待上限 */
const GIT_STATUS_TIMEOUT_MS = 5_000;
/** 增量摘要模型调用超时 */
const SUMMARY_TIMEOUT_MS = 15_000;
/** 关键轮次确定性摘要长度上限 */
const KEY_TURNS_MAX_CHARS = 8_000;

export interface HandoffSessionServiceInput {
  sourceSessionId: string;
  targetAcpServerType: string;
  targetModeId?: string | null;
  targetModelId?: string | null;
  strategy?: HandoffContextStrategy | null;
  recentTurnsCount?: number | null;
  includeGitDiff?: boolean | null;
  customNote?: string | null;
}

interface SourceSessionDoc {
  _id: mongoose.Types.ObjectId;
  controllerId: mongoose.Types.ObjectId;
  controllerName?: string;
  workingDirectoryId?: mongoose.Types.ObjectId | null;
  controllerWorkspaceId?: mongoose.Types.ObjectId | null;
  workspaceId?: mongoose.Types.ObjectId | null;
  tenantId?: mongoose.Types.ObjectId;
  acpServerType: string;
  status?: string;
  title?: string;
  cwd?: string | null;
  worktreePath?: string | null;
  currentModeId?: string | null;
  currentModelId?: string | null;
  availableModels?: Array<{ id?: string }>;
  workflowInstanceId?: unknown;
  workgroupInstanceId?: unknown;
}

type ContextDelivery = 'system_prompt' | 'first_message' | 'failed';

function handoffError(code: string, message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}

function badUserInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

/** 读取最近一次 Compaction 摘要文本（`{content:{summary}}` 或 `{content:{content:{summary}}}` 容错）。 */
function compactionSummaryOf(doc: Record<string, unknown> | null): string | null {
  if (!doc) return null;
  const content = doc.content;
  if (!content) return null;
  if (typeof content === 'string') return content.trim() || null;
  if (typeof content !== 'object') return null;
  const record = content as Record<string, unknown>;
  const candidates = [record.summary, (record.content as Record<string, unknown> | undefined)?.summary];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

function textOf(message: { content?: unknown }): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!content || typeof content !== 'object') return '';
  const record = content as Record<string, unknown>;
  const direct = record.content;
  if (typeof direct === 'string') return direct;
  if (direct && typeof direct === 'object' && typeof (direct as Record<string, unknown>).text === 'string') {
    return String((direct as Record<string, unknown>).text);
  }
  if (typeof record.text === 'string') return record.text;
  return '';
}

/** 关键轮次提取（模型不可用时的确定性降级）：用户意图 + 回复首段，不调模型。 */
export function extractKeyTurns(messages: HandoffMessageLike[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.type === 'tool_call' || message.type === 'tool_result') continue;
    const text = textOf(message).trim();
    if (!text) continue;
    if (message.direction === 'input') {
      lines.push(`User: ${text.slice(0, 500)}`);
    } else {
      const firstParagraph = text.split(/\n\s*\n/)[0] ?? text;
      lines.push(`Assistant: ${firstParagraph.slice(0, 500)}`);
    }
  }
  return lines.join('\n').slice(0, KEY_TURNS_MAX_CHARS);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function toGitStatusLike(status: SessionGitStatusView): HandoffGitStatusLike {
  return {
    isGitRepo: status.isGitRepo,
    currentBranch: status.currentBranch,
    baseBranch: status.baseBranch,
    ahead: status.ahead,
    behind: status.behind,
    staged: status.staged,
    unstaged: status.unstaged,
    untracked: status.untracked,
    totalCount: status.totalCount,
  };
}

function buildSummaryPrompt(sourceTitle: string, compaction: string | null, incrementalText: string): string {
  const blocks = [`源会话标题：${sourceTitle}`];
  if (compaction) blocks.push(`已有压缩摘要（更早历史）：\n${compaction}`);
  blocks.push(`需要摘要的增量对话（按时间升序）：\n${incrementalText}`);
  return blocks.join('\n\n');
}

export class SessionHandoffService {
  async handoffSession(
    input: HandoffSessionServiceInput,
    userId: string,
  ): Promise<{ session: Record<string, unknown> }> {
    try {
      assertWorkspaceWritable(getWorkspaceContext());
    } catch (err) {
      throw new GraphQLError(err instanceof Error ? err.message : String(err));
    }
    const startedAt = Date.now();
    const source = (await Session.findOne({
      _id: input.sourceSessionId,
      ...actorFilter(userId),
    }).lean()) as unknown as SourceSessionDoc | null;
    if (!source) {
      throw new GraphQLError('Session not found');
    }

    // G2 只读六场景（WORKGROUP_MEMBER_FAILED 不放行）
    const readOnlyReason = await sessionService.resolveSessionReadOnlyReason(
      source as unknown as Record<string, unknown>,
      userId,
    );
    if (readOnlyReason) {
      throw new GraphQLError('session is ended');
    }

    // G3 源上下文就绪：状态 + 工作目录 + 非编排会话
    if (source.status === 'creating' || source.status === 'connecting') {
      throw handoffError('HANDOFF_SOURCE_UNAVAILABLE', 'HANDOFF_SOURCE_UNAVAILABLE');
    }
    if (source.workflowInstanceId != null || source.workgroupInstanceId != null) {
      throw handoffError('HANDOFF_SOURCE_UNSUPPORTED', 'HANDOFF_SOURCE_UNSUPPORTED');
    }
    const sourceDir = source.worktreePath ?? source.cwd ?? null;
    if (!sourceDir) {
      throw handoffError('HANDOFF_SOURCE_UNAVAILABLE', 'HANDOFF_SOURCE_UNAVAILABLE');
    }

    // G4 目标 Harness 可用（先做 key 格式校验，避免任意字符串透传）
    try {
      assertHarnessKey(input.targetAcpServerType);
    } catch (err) {
      throw handoffError('INVALID_HARNESS_KEY', (err as Error).message);
    }
    await this.assertTargetAvailable(source, input.targetAcpServerType, userId);

    // G5 入参边界
    const recentTurnsCount = input.recentTurnsCount ?? 6;
    if (
      !Number.isInteger(recentTurnsCount) ||
      recentTurnsCount < HANDOFF_RECENT_TURNS_MIN ||
      recentTurnsCount > HANDOFF_RECENT_TURNS_MAX
    ) {
      throw badUserInput(
        `recentTurnsCount must be ${HANDOFF_RECENT_TURNS_MIN}-${HANDOFF_RECENT_TURNS_MAX}`,
      );
    }
    const customNote = (input.customNote ?? '').trim();
    if (customNote.length > HANDOFF_CUSTOM_NOTE_MAX) {
      throw badUserInput(`customNote must be at most ${HANDOFF_CUSTOM_NOTE_MAX} characters`);
    }
    const strategy: HandoffContextStrategy = input.strategy ?? 'HYBRID';
    const includeGitDiff = input.includeGitDiff !== false;
    const sourceTitle = source.title || 'New Session';

    // 有界读源
    const sessionId = String(source._id);
    const plans = (await SessionPlan.find({ sessionId })
      .sort({ updatedAt: -1, planId: 1 })
      .limit(2)
      .lean()) as unknown as HandoffPlanLike[];
    const readLimit = Math.min(400, Math.max(recentTurnsCount * 4, 40));
    const recentDesc = (await AcpMessage.find({
      sessionId,
      subagentId: null,
      reverted: { $ne: true },
    })
      .sort({ createdAt: -1 })
      .limit(readLimit)
      .lean()) as unknown as Array<HandoffMessageLike & { createdAt?: Date }>;
    const messages = recentDesc.slice().reverse();
    const compactionDoc = (await AcpMessage.findOne({
      sessionId,
      type: 'compaction',
      subagentId: null,
    })
      .sort({ createdAt: -1 })
      .lean()) as unknown as Record<string, unknown> | null;
    const compactionSummary = compactionSummaryOf(compactionDoc);

    const git = includeGitDiff
      ? await withTimeout(gitChangesService.status(sessionId, userId), GIT_STATUS_TIMEOUT_MS).catch(
          (err: unknown) => {
            logger.warn({ event: 'handoff.git-status-degraded', sessionId, err }, 'git status unavailable, omitting section');
            return null;
          },
        )
      : null;

    // 摘要（第 3 节）
    let incrementalSummary: string | null = null;
    let keyTurnsSummary: string | null = null;
    const includeSummary = strategy === 'SUMMARY' || strategy === 'HYBRID';
    if (includeSummary) {
      const compactionAt = (compactionDoc?.createdAt as Date | undefined) ?? null;
      const incrementalMessages = compactionAt
        ? messages.filter((message) => {
            const at = message.createdAt ? new Date(message.createdAt as Date).getTime() : 0;
            return at > compactionAt.getTime();
          })
        : messages;
      keyTurnsSummary = incrementalMessages.length > 0 ? extractKeyTurns(incrementalMessages) : null;
      if (incrementalMessages.length > 0) {
        const incrementalText = incrementalMessages
          .filter((message) => message.type !== 'tool_call' && message.type !== 'tool_result')
          .map((message) => {
            const role = message.direction === 'input' ? 'User' : 'Assistant';
            const text = textOf(message).trim();
            return text ? `${role}: ${text.slice(0, HANDOFF_MESSAGE_TEXT_MAX)}` : '';
          })
          .filter(Boolean)
          .join('\n')
          .slice(0, HANDOFF_PACK_MAX_CHARS);
        if (incrementalText) {
          try {
            const completion = await modelSummaryClient.generateText({
              sessionId,
              tenantId: String(source.tenantId ?? ''),
              candidates: [
                config.handoffSummaryModel,
                source.currentModelId,
                source.availableModels?.[0]?.id,
              ],
              messages: [
                {
                  role: 'system',
                  content:
                    '你是会话交接摘要助手。请用中文精炼总结这段开发会话的进展、关键决策、涉及文件与待办，不超过 1200 字，不要输出代码块。',
                },
                {
                  role: 'user',
                  content: buildSummaryPrompt(sourceTitle, compactionSummary, incrementalText),
                },
              ],
              timeoutMs: SUMMARY_TIMEOUT_MS,
              name: `handoff-summary:${sessionId}`,
            });
            incrementalSummary = completion.content.trim() || null;
          } catch (err) {
            logger.warn(
              { event: 'handoff.summary-degraded', sessionId, err },
              'summary unavailable, falling back to key turns',
            );
          }
        }
      }
    }

    const { pack, truncated, sectionFlags } = renderHandoffPack({
      sourceTitle,
      sourceSessionId: sessionId,
      customNote,
      strategy,
      recentTurnsCount,
      plans,
      messages,
      compactionSummary,
      incrementalSummary,
      keyTurnsSummary,
      git: git ? toGitStatusLike(git) : null,
      includeGitDiff,
    });

    // 拉起形态
    const targetAcpServerType = input.targetAcpServerType;
    const sameHarness = targetAcpServerType === source.acpServerType;
    const modeId = input.targetModeId ?? (sameHarness ? source.currentModeId ?? undefined : undefined);
    const modelId = input.targetModelId ?? (sameHarness ? source.currentModelId ?? undefined : undefined);
    const workspaceId = await this.resolveWorkspaceId(source, userId);
    const sourceEndpoint = (await McpSessionEndpoint.findOne({ sessionId })
      .sort({ updatedAt: -1 })
      .lean()) as unknown as {
      mcpServerIds?: string[];
      customMcpServers?: Array<{ id: string; name: string }>;
    } | null;
    const requestId = `hof_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    // 预生成首条上下文消息 id：保证 first_message 落库序在后续输出之前（D8）
    const handoffMessageId = new mongoose.Types.ObjectId();

    const created = await sessionService.createHandoff(userId, {
      controllerId: String(source.controllerId),
      acpServerType: targetAcpServerType,
      workspaceId,
      ...(source.worktreePath ? { existingWorktreePath: source.worktreePath } : {}),
      ...(!source.worktreePath && source.cwd ? { cwd: source.cwd } : {}),
      title: `接力自 ${sourceTitle}`,
      handedOffFromSessionId: sessionId,
      acpStartRequestId: requestId,
      handoffPack: pack,
      mcpServerIds: (sourceEndpoint?.mcpServerIds ?? []).filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
      customMcpServers: (sourceEndpoint?.customMcpServers ?? []).map((entry) => ({
        id: String(entry.id),
        name: String(entry.name),
      })),
      ...(modeId ? { modeId } : {}),
      ...(modelId ? { modelId } : {}),
    });
    const newSessionId = String((created.session as { id: string }).id);

    // 建会话后的一切步骤都必须原子：任何异常（Redis 抖动 / 送达失败 / 落库失败）先清理再抛，
    // 不留 Mongo 脏文档与控制器侧孤儿运行时（D10）。
    try {
      const outcome = await this.waitForStartResult(requestId);
      if (outcome.kind !== 'success') {
        throw handoffError('HANDOFF_TARGET_UNAVAILABLE', 'HANDOFF_TARGET_UNAVAILABLE');
      }

      const delivery: ContextDelivery | null = outcome.contextDelivery;
      let effectiveDelivery: ContextDelivery = delivery ?? 'failed';
      if (delivery === 'system_prompt') {
        effectiveDelivery = 'system_prompt';
      } else if (delivery === 'first_message') {
        try {
          await sessionService.appendHandoffContextMessage(newSessionId, pack, handoffMessageId);
        } catch (err) {
          logger.error(
            { event: 'handoff.context-delivery-failed', sessionId: newSessionId, err },
            'first handoff message persist failed',
          );
          throw handoffError('HANDOFF_CONTEXT_DELIVERY_FAILED', 'HANDOFF_CONTEXT_DELIVERY_FAILED');
        }
        effectiveDelivery = 'first_message';
      } else {
        // success:true 且 contextDelivery 为 failed/null（旧 agent-gear 未回传）→ 待发队列兜底
        try {
          await sessionQueueService.enqueue(newSessionId, userId, { content: pack });
        } catch (err) {
          logger.error(
            { event: 'handoff.context-delivery-failed', sessionId: newSessionId, err },
            'queue fallback failed',
          );
          throw handoffError('HANDOFF_CONTEXT_DELIVERY_FAILED', 'HANDOFF_CONTEXT_DELIVERY_FAILED');
        }
        effectiveDelivery = 'failed';
      }

      await sessionService
        .appendHandoffNotice(
          newSessionId,
          `接力自 ${sourceTitle}`,
          `策略 ${strategy} · 注入形态 ${effectiveDelivery}${truncated ? ' · 内容已按长度裁剪' : ''}`,
        )
        .catch((err: unknown) => {
          logger.warn({ event: 'handoff.notice-failed', sessionId: newSessionId, err }, 'handoff notice failed');
        });

      logger.info(
        {
          event: 'handoff.created',
          sourceSessionId: sessionId,
          sessionId: newSessionId,
          targetAcpServerType,
          strategy,
          contextDelivery: effectiveDelivery,
          packChars: pack.length,
          truncated,
          sectionFlags,
          durationMs: Date.now() - startedAt,
        },
        'session handoff created',
      );

      const fresh = await Session.findById(newSessionId).lean();
      return { session: sessionService.mapSession((fresh ?? created.session) as Record<string, unknown>) };
    } catch (err) {
      await this.cleanupHandoff(newSessionId, userId).catch((cleanupErr: unknown) => {
        logger.error(
          { event: 'handoff.cleanup-failed', sessionId: newSessionId, err: cleanupErr },
          'handoff cleanup failed',
        );
      });
      if (err instanceof GraphQLError) throw err;
      logger.error({ event: 'handoff.failed', sessionId: newSessionId, err }, 'handoff failed after session creation');
      throw err;
    }
  }

  /** G4：控制器 `available:true`；云会话叠加 CloudHost RUNNING ∧ harnessTypes（A-11 映射）。 */
  private async assertTargetAvailable(
    source: SourceSessionDoc,
    targetAcpServerType: string,
    userId: string,
  ): Promise<void> {
    const unavailable = () =>
      handoffError('HANDOFF_TARGET_UNAVAILABLE', 'HANDOFF_TARGET_UNAVAILABLE');
    const controller = await Controller.findOne({
      _id: source.controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller) throw unavailable();

    if (controller.type === 'cloud') {
      const host = await CloudHost.findOne({
        controllerId: source.controllerId,
        ...actorFilter(userId),
        deletedAt: null,
      }).lean();
      if (!host || host.status !== 'RUNNING') throw unavailable();
      const container = await CloudContainer.findOne({ hostId: String(host._id) })
        .sort({ createdAt: -1 })
        .select('harnessTypes')
        .lean();
      const hostKeys = resolveHarnessKeysFromHost(host);
      const allowed = new Set<string>([
        ...hostKeys,
        ...((container?.harnessTypes ?? []) as string[]),
      ]);
      if (allowed.size > 0 && !allowed.has(targetAcpServerType)) throw unavailable();
    }

    const capabilities = await sessionService.getAcpCapabilities(
      String(source.controllerId),
      userId,
    );
    const target = capabilities.find(
      (entry) => String((entry as { type?: unknown }).type) === targetAcpServerType,
    ) as { available?: boolean } | undefined;
    if (!target || target.available !== true) throw unavailable();
  }

  /** 工作区归属：优先源 `controllerWorkspaceId`，旧数据按 cwd 前缀回退匹配。 */
  private async resolveWorkspaceId(source: SourceSessionDoc, userId: string): Promise<string> {
    if (source.workingDirectoryId ?? source.controllerWorkspaceId) {
      return String(source.workingDirectoryId ?? source.controllerWorkspaceId);
    }
    const canonical = (await WorkingDirectory.find({
      controllerId: source.controllerId,
      ...actorFilter(userId),
    })
      .select('_id path')
      .lean()) as unknown as Array<{ _id: unknown; path?: string }>;
    const legacy = (await legacyFindWorkingDirectories({
      controllerId: source.controllerId,
      ...actorFilter(userId),
    })) as unknown as Array<{ _id: unknown; path?: string }>;
    const byId = new Map<string, { _id: unknown; path?: string }>();
    for (const row of [...legacy, ...canonical]) byId.set(String(row._id), row);
    const dir = source.worktreePath ?? source.cwd ?? '';
    const matched = [...byId.values()]
      .filter((workspace) => typeof workspace.path === 'string')
      .sort((a, b) => String(b.path).length - String(a.path).length)
      .find((workspace) => dir === workspace.path || dir.startsWith(`${workspace.path}/`));
    if (!matched) {
      throw handoffError('HANDOFF_SOURCE_UNAVAILABLE', 'HANDOFF_SOURCE_UNAVAILABLE');
    }
    return String(matched._id);
  }

  private async waitForStartResult(
    requestId: string,
  ): Promise<
    | { kind: 'missing' }
    | { kind: 'failed'; error?: string }
    | { kind: 'success'; contextDelivery: ContextDelivery | null }
  > {
    const redis = getRedisClient();
    // 首次立即读取 + 35 次 1s 间隔（约 35s，语义对齐「35×1s」；略大于 controller-api 30s 超时）
    for (let attempt = 0; attempt <= RESULT_POLL_ATTEMPTS; attempt += 1) {
      const raw = await redis.get(`acp:start:${requestId}`);
      if (raw) {
        await redis.del(`acp:start:${requestId}`).catch(() => {});
        try {
          const parsed = JSON.parse(raw) as {
            success?: boolean;
            error?: string;
            contextDelivery?: ContextDelivery | null;
          };
          if (parsed.success === true) {
            return { kind: 'success', contextDelivery: parsed.contextDelivery ?? null };
          }
          return { kind: 'failed', error: parsed.error };
        } catch {
          return { kind: 'failed' };
        }
      }
      if (attempt === RESULT_POLL_ATTEMPTS) break;
      await new Promise((resolve) => setTimeout(resolve, RESULT_POLL_INTERVAL_MS));
    }
    return { kind: 'missing' };
  }

  /**
   * 失败原子清理（D10）：复用 `sessionService.delete({ skipAckWait: true })` 统一收口——
   * 对 creating/connecting 也会下发 `acp:stop`（避免控制器侧孤儿运行时）、吊销 MCP endpoint 与
   * session 级 BillingApiKey、清理 Session/AcpMessage/SessionPlan/SessionQueuedPrompt/Interaction/
   * Terminal/Checkpoint；`worktreeBranch=null` 故不会触发 worktree 删除。随后补发 `removed` 通知。
   * 控制器已先删档时 delete 幂等返回 false，再做一次残留清扫兜底。
   */
  private async cleanupHandoff(sessionId: string, userId: string): Promise<void> {
    try {
      await sessionService.delete(sessionId, userId, { skipAckWait: true });
    } catch (err) {
      logger.warn({ event: 'handoff.cleanup-delete-failed', sessionId, err }, 'session delete failed during handoff cleanup');
    }
    await mcpEndpointService.revokeEndpoint(sessionId).catch(() => {});
    await Promise.allSettled([
      AcpMessage.deleteMany({ sessionId }),
      SessionPlan.deleteMany({ sessionId }),
      SessionQueuedPrompt.deleteMany({ sessionId }),
      Session.deleteOne({ _id: sessionId, ...actorFilter(userId) }),
    ]);
    await publish('session:status', { sessionId, status: 'removed' }).catch(() => {});
  }
}

export const sessionHandoffService = new SessionHandoffService();
