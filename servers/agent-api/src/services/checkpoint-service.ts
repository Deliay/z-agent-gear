import mongoose from 'mongoose';
import { resolve as resolvePath, sep } from 'path';
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionCheckpoint } from '../models/session-checkpoint.js';
import { sessionService } from './session.js';
import { mcpEndpointService } from './mcp-endpoint.js';
import { gatewayProviderAssemblyService } from './gateway-provider-assembly.js';
import { config } from '../config/index.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { assembleCheckpointContext, extractMessageText } from './checkpoint-context.js';
import { actorFilter } from './workspace-context.js';

const logger = rootLogger.child({ component: 'git-checkpoint' });

const REVERT_LOCK_TTL_SECONDS = 120;
const RPC_POLL_INTERVAL_MS = 1_000;
const RPC_POLL_ATTEMPTS = 30;
const SKIPPED_DISPLAY_LIMIT = 100;
const GIT_ROOT_MEMO_TTL_SECONDS = 3_600;

export type CheckpointRevertMode = 'CODE_ONLY' | 'CODE_AND_CONVERSATION';

export class CheckpointError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'CheckpointError';
  }
}

interface SessionDoc {
  _id: mongoose.Types.ObjectId;
  controllerId: mongoose.Types.ObjectId | string;
  userId?: mongoose.Types.ObjectId | string;
  status?: string;
  cwd?: string;
  worktreePath?: string;
  acpServerType?: string;
  externalSessionId?: string;
  systemPrompt?: string | null;
  currentModeId?: string | null;
  currentModelId?: string | null;
  additionalDirectories?: string[];
  tenantId?: mongoose.Types.ObjectId | string;
  workspaceId?: mongoose.Types.ObjectId | string | null;
}

interface RevertRpcResult {
  success?: boolean;
  error?: string;
  preRevert?: {
    turnSeq: number;
    commitSha: string;
    treeSha: string;
    baseHeadSha?: string | null;
    changedFilesCount?: number;
    partial?: boolean;
  };
  revertedFileCount?: number;
}

interface PreviewRpcResult {
  success?: boolean;
  files?: Array<{ path: string; changeType: 'modified' | 'added' | 'deleted' }>;
  modifiedCount?: number;
  addedCount?: number;
  deletedCount?: number;
  partial?: boolean;
  skippedPaths?: string[];
  headAdvanced?: boolean;
  commitsSince?: number;
  error?: string;
}

/**
 * 轮次快照与回滚编排（agent-api 唯一入口）。
 *
 * 守卫矩阵 G1~G7：归属 / 只读六场景 / 仅 idling / 共享仓库（前缀 + Git top-level 双通道）/
 * 目标合法 / Redis 分布式回滚锁 / 在途写拦截。
 */
export class CheckpointService {
  private readonly log = logger;
  /** 回滚锁持有者续期定时器（锁 TTL 120s，持锁期间每 60s 续期） */
  private readonly lockRenewals = new Map<string, NodeJS.Timeout>();

  lockKey(sessionId: string): string {
    return `session:revert-lock:${sessionId}`;
  }

  async isRevertInProgress(sessionId: string): Promise<boolean> {
    const redis = getRedisClient();
    const value = await redis.get(this.lockKey(sessionId));
    return value !== null && value !== undefined;
  }

  async listCheckpoints(sessionId: string, userId: string): Promise<Record<string, unknown>[]> {
    await this.requireSession(sessionId, userId);
    const rows = await SessionCheckpoint.find({ sessionId }).sort({ turnSeq: 1 }).lean();
    return rows.map((row) => this.mapCheckpoint(row as unknown as Record<string, unknown>));
  }

  async preview(sessionId: string, checkpointId: string, userId: string): Promise<Record<string, unknown>> {
    const session = await this.requireSession(sessionId, userId);
    const target = await this.requireRevertTarget(sessionId, checkpointId);
    const path = this.sessionPath(session);
    const requestId = this.requestId('ckpreview');
    await publish('session:command', {
      type: 'git:checkpoint:preview',
      requestId,
      controllerId: String(session.controllerId),
      sessionId,
      path,
      treeSha: target.treeSha,
      commitSha: target.commitSha,
      baseHeadSha: target.baseHeadSha ?? null,
    });
    const result = await this.waitForResult<PreviewRpcResult>(`git:checkpoint:preview:${requestId}`);
    if (!result || result.success === false) {
      throw new CheckpointError('checkpoint preview unavailable', 'CHECKPOINT_PREVIEW_UNAVAILABLE');
    }
    const files = Array.isArray(result.files) ? result.files : [];
    return {
      files,
      modifiedCount: Number(result.modifiedCount ?? files.filter((file) => file.changeType === 'modified').length),
      addedCount: Number(result.addedCount ?? files.filter((file) => file.changeType === 'added').length),
      deletedCount: Number(result.deletedCount ?? files.filter((file) => file.changeType === 'deleted').length),
      partial: result.partial === true,
      skippedPaths: (result.skippedPaths ?? []).slice(0, SKIPPED_DISPLAY_LIMIT),
      headAdvanced: result.headAdvanced === true,
      commitsSince: Number(result.commitsSince ?? 0),
    };
  }

  async revert(
    sessionId: string,
    checkpointId: string,
    mode: CheckpointRevertMode,
    userId: string,
  ): Promise<{
    success: boolean;
    preRevertCheckpointId: string | null;
    restoredPromptText: string | null;
    error: string | null;
  }> {
    const session = await this.requireSession(sessionId, userId);
    await sessionService.assertSessionWritable(sessionId, userId);
    if (session.status !== 'idling') {
      throw new CheckpointError('session is not idling', 'SESSION_NOT_IDLING');
    }
    await this.assertSharedRepoFree(session);
    const target = await this.requireRevertTarget(sessionId, checkpointId);
    const targetMessage = target.turnMessageId
      ? await AcpMessage.findOne({ _id: target.turnMessageId, sessionId }).lean()
      : null;
    const restoredPromptText = targetMessage ? extractMessageText(targetMessage.content) || null : null;
    if (mode === 'CODE_AND_CONVERSATION' && !targetMessage) {
      // 无目标轮次消息时不能正确界定折叠范围/装配上下文：明确拒绝而非全会话折叠
      throw new CheckpointError('checkpoint has no turn message', 'BAD_USER_INPUT');
    }
    const token = await this.acquireLock(sessionId);
    if (!token) throw new CheckpointError('revert in progress', 'REVERT_IN_PROGRESS');

    try {
      this.log.info({ sessionId, checkpointId, mode }, 'checkpoint revert started');
      const path = this.sessionPath(session);
      const revertResult = await this.callRevertRpc(session, {
        sessionId,
        path,
        treeSha: target.treeSha,
        commitSha: target.commitSha,
        baseHeadSha: target.baseHeadSha ?? null,
        skippedPaths: target.skippedPaths ?? [],
      });
      if (!revertResult?.success) {
        this.log.error({ sessionId, err: revertResult?.error }, 'checkpoint revert failed');
        return {
          success: false,
          preRevertCheckpointId: null,
          restoredPromptText,
          error: revertResult?.error ?? 'checkpoint revert failed',
        };
      }

      const preRevert = revertResult.preRevert
        ? await this.persistPreRevert(sessionId, mode, revertResult.preRevert)
        : null;
      const preRevertCheckpointId = preRevert ? String(preRevert._id) : null;

      if (mode === 'CODE_ONLY') {
        await this.insertNotice(
          sessionId,
          '已回滚代码',
          `已回滚到第 ${target.turnSeq} 轮（仅代码），可通过「撤销回滚」恢复。`,
        );
        await this.publishCheckpointEvent(sessionId, 'reverted', {
          preRevertCheckpointId,
        });
        this.log.info({ sessionId, checkpointId, preRevertCheckpointId }, 'checkpoint revert completed');
        return { success: true, preRevertCheckpointId, restoredPromptText, error: null };
      }

      // CODE_AND_CONVERSATION：上下文装配 → acp:rebuild 热重建
      const context = await this.assembleContext(sessionId, targetMessage);
      const rebuild = await this.rebuildRuntime(session, context.text);
      if (!rebuild.success) {
        // 零分裂兜底：磁盘回退（pre-revert + skipPreRevert）→ reverted 幂等复位 → acp:resume
        const fallback = revertResult.preRevert
          ? await this.callRevertRpc(session, {
              sessionId,
              path,
              treeSha: revertResult.preRevert.treeSha,
              commitSha: revertResult.preRevert.commitSha,
              baseHeadSha: revertResult.preRevert.baseHeadSha ?? null,
              skippedPaths: target.skippedPaths ?? [],
              skipPreRevert: true,
            }).catch((err: unknown) => {
              this.log.error({ sessionId, err }, 'checkpoint fallback restore failed');
              return null;
            })
          : null;
        const fallbackOk = fallback?.success === true;
        if (!fallbackOk) {
          // 磁盘未回退：不得宣称已恢复，也不以「已回退」语义 resume（避免掩盖分裂现场）
          if (targetMessage) {
            await AcpMessage.updateMany(
              { sessionId, createdAt: { $gte: targetMessage.createdAt } },
              { $set: { reverted: false } },
            ).catch(() => {});
          }
          const error = '代码回退失败，请手动检查工作区后再恢复会话';
          await this.publishCheckpointEvent(sessionId, 'rebuild-failed', {
            preRevertCheckpointId,
            error,
          });
          this.log.error(
            { sessionId, checkpointId, rebuildError: rebuild.error, fallbackError: fallback?.error },
            'checkpoint rebuild and fallback restore both failed',
          );
          return { success: false, preRevertCheckpointId, restoredPromptText, error };
        }

        if (targetMessage) {
          await AcpMessage.updateMany(
            { sessionId, createdAt: { $gte: targetMessage.createdAt } },
            { $set: { reverted: false } },
          ).catch(() => {});
        }
        const resume = await sessionService.resume(sessionId, userId).catch((err: unknown) => {
          this.log.warn({ sessionId, err }, 'checkpoint fallback resume failed');
          return { success: false as const, status: 'ended' as const };
        });
        const settled = resume.success ? await this.waitForResumeSettled(sessionId) : 'ended';
        const error = settled === 'idling'
          ? '会话运行环境重建失败，代码与消息已回退到回滚前状态，可重试回滚'
          : '代码已回滚还原，会话运行环境未能恢复，请手动恢复会话';
        await this.publishCheckpointEvent(sessionId, 'rebuild-failed', {
          preRevertCheckpointId,
          error,
        });
        this.log.error({ sessionId, checkpointId, err: rebuild.error }, 'checkpoint rebuild failed');
        return { success: false, preRevertCheckpointId, restoredPromptText, error };
      }

      // 仅重建成功后批量标记（含目标轮次 input；targetMessage 已在上方强制存在）
      const filter = { sessionId, createdAt: { $gte: targetMessage!.createdAt } };
      const marked = await AcpMessage.find(filter).select('_id').lean();
      const revertedMessageIds = marked.map((row) => String(row._id));
      await AcpMessage.updateMany(filter, { $set: { reverted: true } });
      await this.insertNotice(
        sessionId,
        '已回滚代码与对话',
        `${context.truncated
          ? `已回滚到第 ${target.turnSeq} 轮（代码与对话）：该轮及其之后的消息已折叠，历史上下文超出预算已按最近轮次截断。`
          : `已回滚到第 ${target.turnSeq} 轮（代码与对话）：该轮及其之后的消息已折叠，原消息已回填输入框，可修改后重新发送。`}`,
      );
      await this.publishCheckpointEvent(sessionId, 'reverted', {
        preRevertCheckpointId,
        revertedMessageIds,
      });
      this.log.info({ sessionId, checkpointId, revertedCount: revertedMessageIds.length }, 'checkpoint conversation revert completed');
      return { success: true, preRevertCheckpointId, restoredPromptText, error: null };
    } finally {
      await this.releaseLock(sessionId, token);
    }
  }

  async undo(sessionId: string, preRevertCheckpointId: string, userId: string): Promise<boolean> {
    const session = await this.requireSession(sessionId, userId);
    await sessionService.assertSessionWritable(sessionId, userId);
    if (session.status !== 'idling') {
      throw new CheckpointError('session is not idling', 'SESSION_NOT_IDLING');
    }
    await this.assertSharedRepoFree(session);
    const token = await this.acquireLock(sessionId);
    if (!token) throw new CheckpointError('revert in progress', 'REVERT_IN_PROGRESS');
    try {
      // 锁内二次读取目标：并发 undo 由 `undoneAt: null` CAS 收口，避免双撤销
      const target = await SessionCheckpoint.findOne({
        _id: preRevertCheckpointId,
        sessionId,
        isPreRevert: true,
      }).lean();
      if (!target) throw new CheckpointError('checkpoint is not revertible', 'BAD_USER_INPUT');
      if (target.revertMode !== 'CODE_ONLY') {
        throw new CheckpointError('undo is only available for code-only revert', 'UNDO_NOT_SUPPORTED');
      }
      if (target.undoneAt) throw new CheckpointError('checkpoint not found', 'BAD_USER_INPUT');

      const result = await this.callRevertRpc(session, {
        sessionId,
        path: this.sessionPath(session),
        treeSha: target.treeSha,
        commitSha: target.commitSha,
        baseHeadSha: target.baseHeadSha ?? null,
        skippedPaths: target.skippedPaths ?? [],
        skipPreRevert: true,
      });
      if (!result?.success) {
        return false;
      }
      const undone = await SessionCheckpoint.updateOne(
        { _id: target._id, sessionId, undoneAt: null },
        { $set: { undoneAt: new Date() } },
      );
      if (undone.modifiedCount === 0) {
        // 并发窗口内已被另一请求消费：不再插入重复 notice / 事件
        return false;
      }
      await this.insertNotice(sessionId, '已撤销回滚', '代码已恢复到回滚前状态。');
      await this.publishCheckpointEvent(sessionId, 'undone', {
        preRevertCheckpointId: String(target._id),
      });
      return true;
    } finally {
      await this.releaseLock(sessionId, token);
    }
  }

  /**
   * `git:checkpoint:created` 幂等落库：`{sessionId, turnSeq}` 唯一键冲突忽略；
   * 仅首插者回写 `AcpMessage.checkpointId` 并二次发布含 `checkpoint.id` 的 SSE 信封。
   */
  async recordCreated(payload: {
    sessionId: string;
    checkpoint: {
      turnSeq: number;
      commitSha: string;
      treeSha: string;
      baseHeadSha?: string | null;
      changedFilesCount?: number;
      partial?: boolean;
      skippedPaths?: string[];
      turnMessageId?: string;
    };
  }): Promise<boolean> {
    const { sessionId, checkpoint } = payload;
    let created: unknown;
    try {
      created = await SessionCheckpoint.create({
        sessionId,
        turnSeq: checkpoint.turnSeq,
        commitSha: checkpoint.commitSha,
        treeSha: checkpoint.treeSha,
        baseHeadSha: checkpoint.baseHeadSha ?? null,
        changedFilesCount: Number(checkpoint.changedFilesCount ?? 0),
        partial: checkpoint.partial === true,
        skippedPaths: (checkpoint.skippedPaths ?? []).slice(0, SKIPPED_DISPLAY_LIMIT),
        ...(checkpoint.turnMessageId ? { turnMessageId: checkpoint.turnMessageId } : {}),
      });
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 11000) return false;
      throw err;
    }

    const doc = created as Record<string, unknown>;
    const mapped = this.mapCheckpoint(doc);
    if (checkpoint.turnMessageId) {
      await AcpMessage.updateOne(
        { _id: checkpoint.turnMessageId, sessionId },
        { $set: { checkpointId: doc._id } },
      ).catch(() => {});
    }
    await this.publishCheckpointEvent(sessionId, 'created', { checkpoint: mapped });
    return true;
  }

  private async rebuildRuntime(
    session: SessionDoc,
    contextText: string,
  ): Promise<{ success: boolean; error?: string; acpSessionId?: string }> {
    const sessionId = String(session._id);
    let mcpEndpoint: { token: string; serverNames: string[] } | undefined;
    try {
      mcpEndpoint = (await mcpEndpointService.reissueEndpoint(sessionId, String(session.userId))) ?? undefined;
    } catch (err) {
      this.log.warn({ sessionId, err }, 'rebuild mcp endpoint reissue failed');
    }
    let providersSync: { enabled: boolean; spec?: unknown } | undefined;
    if (config.providersSyncEnabled) {
      try {
        const spec = await gatewayProviderAssemblyService.buildSpec({
          sessionId,
          userId: String(session.userId),
          tenantId: String(session.tenantId ?? ''),
          workspaceId: session.workspaceId ? String(session.workspaceId) : null,
        });
        providersSync = spec ? { enabled: true, spec } : { enabled: false };
      } catch (err) {
        this.log.warn({ sessionId, err }, 'rebuild providers spec assembly failed');
        providersSync = { enabled: false };
      }
    }
    const requestId = this.requestId('ckrebuild');
    const originalSystemPrompt = session.systemPrompt
      ? { mode: 'append' as const, content: [{ type: 'text' as const, text: session.systemPrompt }] }
      : undefined;
    const contextSystemPrompt = contextText
      ? { mode: 'append' as const, content: [{ type: 'text' as const, text: contextText }] }
      : undefined;
    await publish('session:command', {
      type: 'acp:rebuild',
      requestId,
      sessionId,
      controllerId: String(session.controllerId),
      serverType: session.acpServerType ?? 'opencode',
      cwd: session.worktreePath ?? session.cwd ?? '',
      ...(mcpEndpoint ? { mcpEndpoint } : {}),
      ...(providersSync ? { providersSync } : {}),
      ...(session.currentModeId ? { modeId: session.currentModeId } : {}),
      ...(session.currentModelId ? { modelId: session.currentModelId } : {}),
      ...(session.additionalDirectories && session.additionalDirectories.length > 0
        ? { additionalDirectories: session.additionalDirectories }
        : {}),
      ...(originalSystemPrompt ? { systemPrompt: originalSystemPrompt } : {}),
      ...(contextText
        ? {
            context: {
              ...(contextSystemPrompt ? { systemPrompt: contextSystemPrompt } : {}),
              prependBlocks: [{ type: 'text' as const, text: contextText }],
            },
          }
        : {}),
    });
    // 控制器侧 30s 超时：调用方多留 10s 余量，避免两侧同值丢结果
    const result = await this.waitForResult<{ success?: boolean; error?: string; acpSessionId?: string }>(
      `acp:rebuild:${requestId}`,
      40,
    );
    if (!result || result.success !== true) {
      return { success: false, error: result?.error ?? 'ACP rebuild unavailable' };
    }
    return { success: true, ...(result.acpSessionId ? { acpSessionId: result.acpSessionId } : {}) };
  }

  /** 兜底 resume 为异步受理：短轮询会话状态以选择用户提示口径。 */
  private async waitForResumeSettled(sessionId: string): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const session = await Session.findById(sessionId).select('status').lean().catch(() => null);
      const status = (session as { status?: string } | null)?.status;
      if (status === 'idling' || status === 'ended' || status === 'removed') {
        return status;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return 'disconnected';
  }

  private async assembleContext(
    sessionId: string,
    targetMessage: Record<string, unknown> | null,
  ): Promise<{ text: string; truncated: boolean; includedMessageIds: string[] }> {
    if (!targetMessage) return { text: '', truncated: false, includedMessageIds: [] };
    const createdAt = targetMessage.createdAt as Date;
    const targetId = targetMessage._id as mongoose.Types.ObjectId;
    const rows = await AcpMessage.find({
      sessionId,
      reverted: { $ne: true },
      direction: { $in: ['input', 'output'] },
      $or: [
        { createdAt: { $lt: createdAt } },
        { createdAt, _id: { $lt: targetId } },
      ],
    })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    return assembleCheckpointContext(
      rows.map((row) => ({
        id: String(row._id),
        direction: String(row.direction),
        type: String(row.type),
        content: row.content,
        createdAt: row.createdAt as Date,
      })),
    );
  }

  private async callRevertRpc(
    session: SessionDoc,
    payload: {
      sessionId: string;
      path: string;
      treeSha: string;
      commitSha: string;
      baseHeadSha?: string | null;
      skippedPaths?: string[];
      skipPreRevert?: boolean;
    },
  ): Promise<RevertRpcResult | null> {
    const requestId = this.requestId('ckrevert');
    await publish('session:command', {
      type: 'git:checkpoint:revert',
      requestId,
      controllerId: String(session.controllerId),
      sessionId: payload.sessionId,
      path: payload.path,
      treeSha: payload.treeSha,
      commitSha: payload.commitSha,
      baseHeadSha: payload.baseHeadSha ?? null,
      ...(payload.skippedPaths && payload.skippedPaths.length > 0 ? { skippedPaths: payload.skippedPaths } : {}),
      ...(payload.skipPreRevert ? { skipPreRevert: true } : {}),
    });
    return this.waitForResult<RevertRpcResult>(`git:checkpoint:revert:${requestId}`);
  }

  private async persistPreRevert(
    sessionId: string,
    mode: CheckpointRevertMode,
    preRevert: NonNullable<RevertRpcResult['preRevert']>,
  ): Promise<Record<string, unknown>> {
    const doc = await SessionCheckpoint.create({
      sessionId,
      turnSeq: preRevert.turnSeq,
      commitSha: preRevert.commitSha,
      treeSha: preRevert.treeSha,
      baseHeadSha: preRevert.baseHeadSha ?? null,
      changedFilesCount: Number(preRevert.changedFilesCount ?? 0),
      partial: preRevert.partial === true,
      isPreRevert: true,
      revertMode: mode,
    });
    return doc.toObject() as unknown as Record<string, unknown>;
  }

  private async insertNotice(sessionId: string, title: string, description: string): Promise<void> {
    const content = {
      sessionUpdate: 'notice',
      severity: 'info',
      title,
      description,
    };
    const message = await AcpMessage.create({
      sessionId,
      direction: 'output',
      type: 'notice',
      content,
    });
    await publish('session:message', {
      sessionId,
      message: {
        id: String(message._id),
        sessionId,
        direction: 'output',
        type: 'notice',
        content,
        metadata: null,
        messageId: null,
        subagentId: null,
        subagentPath: [],
        checkpointId: null,
        reverted: false,
        createdAt: (message.createdAt as Date).toISOString(),
      },
    });
  }

  private async publishCheckpointEvent(
    sessionId: string,
    event: 'created' | 'reverted' | 'undone' | 'rebuild-failed',
    extra: Record<string, unknown>,
  ): Promise<void> {
    await publish('session:checkpoint', { sessionId, event, ...extra });
  }

  private async requireSession(sessionId: string, userId: string): Promise<SessionDoc> {
    const session = (await Session.findOne({
      _id: sessionId,
      ...actorFilter(userId),
    }).lean()) as SessionDoc | null;
    if (!session) throw new CheckpointError('Session not found', 'NOT_FOUND');
    // 读路径不要求可写；写路径在调用方单独做 assertSessionWritable
    return session;
  }

  private async requireRevertTarget(
    sessionId: string,
    checkpointId: string,
  ): Promise<Record<string, unknown> & { treeSha: string; commitSha: string; baseHeadSha?: string | null; skippedPaths?: string[]; turnMessageId?: string | null }> {
    const target = await SessionCheckpoint.findOne({ _id: checkpointId, sessionId }).lean();
    if (!target) throw new CheckpointError('checkpoint not found', 'BAD_USER_INPUT');
    if (target.isPreRevert) throw new CheckpointError('checkpoint is not revertible', 'BAD_USER_INPUT');
    return target as unknown as Record<string, unknown> & {
      treeSha: string;
      commitSha: string;
      baseHeadSha?: string | null;
      skippedPaths?: string[];
      turnMessageId?: string | null;
    };
  }

  private sessionPath(session: SessionDoc): string {
    return session.worktreePath || session.cwd || '';
  }

  private async assertSharedRepoFree(session: SessionDoc): Promise<void> {
    if (session.worktreePath) return;
    const basePath = this.normalizePath(session.cwd ?? '');
    if (!basePath) return;
    const candidates = (await Session.find({
      _id: { $ne: session._id },
      controllerId: session.controllerId,
      status: { $in: ['running', 'idling'] },
      $or: [{ worktreePath: null }, { worktreePath: '' }, { worktreePath: { $exists: false } }],
    }).lean()) as unknown as SessionDoc[];
    if (candidates.length === 0) return;

    const baseRoot = await this.resolveGitRoot(String(session.controllerId), basePath);
    for (const candidate of candidates) {
      const candidatePath = this.normalizePath(candidate.cwd ?? '');
      if (candidatePath && this.pathsOverlap(basePath, candidatePath)) {
        throw new CheckpointError('workspace is shared by other active sessions', 'REVERT_BLOCKED_SHARED_PATH');
      }
      if (!baseRoot) continue;
      const candidateRoot = await this.resolveGitRoot(String(session.controllerId), candidatePath);
      if (candidateRoot && candidateRoot === baseRoot) {
        throw new CheckpointError('workspace is shared by other active sessions', 'REVERT_BLOCKED_SHARED_PATH');
      }
    }
  }

  private normalizePath(path: string): string {
    if (!path) return '';
    try {
      return resolvePath(path);
    } catch {
      return path;
    }
  }

  private pathsOverlap(a: string, b: string): boolean {
    if (!a || !b) return false;
    return a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`);
  }

  private async resolveGitRoot(controllerId: string, path: string): Promise<string | null> {
    if (!path) return null;
    const redis = getRedisClient();
    const key = `git:root:${controllerId}:${path}`;
    const cached = await redis.get(key);
    if (cached) return cached === '-' ? null : cached;
    const requestId = this.requestId('gitroot');
    await publish('session:command', {
      type: 'git:check',
      requestId,
      controllerId,
      path,
    });
    const result = await this.waitForResult<{ isGitRepo?: boolean; topLevel?: string }>(`git:check:${requestId}`);
    const topLevel = result?.isGitRepo && result.topLevel ? this.normalizePath(result.topLevel) : null;
    await redis.set(key, topLevel ?? '-', 'EX', GIT_ROOT_MEMO_TTL_SECONDS);
    return topLevel;
  }

  private async acquireLock(sessionId: string): Promise<string | null> {
    const redis = getRedisClient();
    const token = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const result = await redis.set(this.lockKey(sessionId), token, 'EX', REVERT_LOCK_TTL_SECONDS, 'NX');
    if (result !== 'OK') return null;
    const previous = this.lockRenewals.get(sessionId);
    if (previous) clearInterval(previous);
    const timer = setInterval(() => {
      void redis.expire(this.lockKey(sessionId), REVERT_LOCK_TTL_SECONDS).catch(() => {});
    }, (REVERT_LOCK_TTL_SECONDS / 2) * 1000);
    timer.unref?.();
    this.lockRenewals.set(sessionId, timer);
    return token;
  }

  private async releaseLock(sessionId: string, token: string): Promise<void> {
    const timer = this.lockRenewals.get(sessionId);
    if (timer) {
      clearInterval(timer);
      this.lockRenewals.delete(sessionId);
    }
    const redis = getRedisClient();
    const script = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
    try {
      await redis.eval(script, 1, this.lockKey(sessionId), token);
    } catch {
      /* 锁 TTL 兜底 */
    }
  }

  private async waitForResult<T>(key: string, attempts = RPC_POLL_ATTEMPTS): Promise<T | null> {
    const redis = getRedisClient();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const raw = await redis.get(key);
      if (raw) {
        await redis.del(key).catch(() => {});
        try {
          return JSON.parse(raw) as T;
        } catch {
          return null;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, RPC_POLL_INTERVAL_MS));
    }
    return null;
  }

  private mapCheckpoint(row: Record<string, unknown>): Record<string, unknown> {
    const toIso = (value: unknown): string | null => {
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'string') {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
      }
      return null;
    };
    return {
      id: String(row._id ?? ''),
      sessionId: String(row.sessionId ?? ''),
      turnMessageId: row.turnMessageId ? String(row.turnMessageId) : null,
      turnSeq: Number(row.turnSeq ?? 0),
      commitSha: String(row.commitSha ?? ''),
      treeSha: String(row.treeSha ?? ''),
      baseHeadSha: (row.baseHeadSha as string | null | undefined) ?? null,
      changedFilesCount: Number(row.changedFilesCount ?? 0),
      partial: row.partial === true,
      skippedPaths: Array.isArray(row.skippedPaths) ? row.skippedPaths : [],
      isPreRevert: row.isPreRevert === true,
      revertMode: (row.revertMode as string | null | undefined) ?? null,
      undoneAt: toIso(row.undoneAt),
      createdAt: toIso(row.createdAt) ?? new Date(0).toISOString(),
    };
  }

  private requestId(prefix: string): string {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }
}

export const checkpointService = new CheckpointService();
