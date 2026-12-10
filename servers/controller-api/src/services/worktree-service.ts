import { getRedisClient } from '../middleware/redis.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import type { Server as SocketIOServer } from 'socket.io';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

export class WorktreeService {
  private io: SocketIOServer | null = null;
  private readonly logger: ObservationLogger;

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'worktree-service' })) {
    this.logger = logger;
  }

  start(io: SocketIOServer): void {
    this.io = io;
  }

  private async emitToController(controllerId: string, event: string, payload: Record<string, unknown>): Promise<void> {
    if (!this.io) return;
    const controller = await Controller.findById(controllerId).lean();
    if (!controller) { this.logger.error({ controllerId, event }, 'controller not found'); return; }
    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) { this.logger.error({ controllerId, event }, 'controller offline'); return; }
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) { this.logger.error({ controllerId, socketId, event }, 'socket not found'); return; }
    socket.emit(event, withTraceMeta(payload));
  }

  async handleAdd(
    requestId: string,
    controllerId: string,
    repoPath: string,
    worktreePath: string,
    branch: string,
    committer?: {
      name: string;
      email: string;
      coAuthorName?: string;
      coAuthorEmail?: string;
    },
  ): Promise<void> {
    await this.emitToController(controllerId, 'git:worktree:add', {
      requestId,
      repoPath,
      worktreePath,
      branch,
      ...(committer ? { committer } : {}),
    });
  }

  /**
   * 同步已有 Worktree 的共同作者配置（不改变作者身份）。
   * `coAuthor` 缺省 = 关闭共同作者：worker 仅清理本平台写入的受管 hooksPath / zag.* 配置。
   */
  async handleCoAuthor(
    requestId: string,
    controllerId: string,
    worktreePath: string,
    coAuthor?: { name: string; email: string },
  ): Promise<void> {
    await this.emitToController(controllerId, 'git:worktree:coauthor', {
      requestId,
      worktreePath,
      ...(coAuthor ? { coAuthor } : {}),
    });
  }

  async handleCoAuthorResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:worktree:coauthor:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleRemove(requestId: string, controllerId: string, repoPath: string, worktreePath: string, force?: boolean): Promise<void> {
    await this.emitToController(controllerId, 'git:worktree:remove', { requestId, repoPath, worktreePath, ...(force ? { force: true } : {}) });
  }

  async handleList(requestId: string, controllerId: string, workspacePath: string): Promise<void> {
    await this.emitToController(controllerId, 'git:worktree:list', { requestId, workspacePath });
  }

  async handleRemoveDir(requestId: string, controllerId: string, path: string): Promise<void> {
    await this.emitToController(controllerId, 'fs:remove-dir', { requestId, path });
  }

  async handleStatus(requestId: string, controllerId: string, path: string, baseBranch?: string): Promise<void> {
    await this.emitToController(controllerId, 'git:status', {
      requestId,
      path,
      ...(baseBranch ? { baseBranch } : {}),
    });
  }

  async handleCommit(
    requestId: string,
    controllerId: string,
    path: string,
    message: string,
    options: {
      stageAll?: boolean;
      committer?: { name: string; email: string; coAuthorName?: string; coAuthorEmail?: string };
    } = {},
  ): Promise<void> {
    await this.emitToController(controllerId, 'git:commit', {
      requestId,
      path,
      message,
      ...(options.stageAll !== undefined ? { stageAll: options.stageAll } : {}),
      ...(options.committer ? { committer: options.committer } : {}),
    });
  }

  async handleDiff(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:diff', { requestId, ...payload });
  }

  async handleStage(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:stage', { requestId, ...payload });
  }

  async handlePush(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:push', { requestId, ...payload });
  }

  async handlePr(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:pr', { requestId, ...payload });
  }

  async handleAddResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:worktree:add:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleRemoveResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:worktree:remove:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleStatusResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:status:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleCommitResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:commit:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleDiffResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:diff:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleStageResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:stage:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handlePushResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:push:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handlePrResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:pr:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleListResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:worktree:list:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleRemoveDirResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`fs:remove-dir:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  // ---------- 轮次快照与回滚（agent-session-websocket.md §3.27） ----------

  async handleCheckpointPreview(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:checkpoint:preview', { requestId, ...payload });
  }

  async handleCheckpointRevert(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:checkpoint:revert', { requestId, ...payload });
  }

  async handleCheckpointPrune(requestId: string, controllerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.emitToController(controllerId, 'git:checkpoint:prune', { requestId, ...payload });
  }

  async handleCheckpointPreviewResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:checkpoint:preview:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleCheckpointRevertResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:checkpoint:revert:${requestId}`, JSON.stringify(result), 'EX', 60);
  }

  async handleCheckpointPruneResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`git:checkpoint:prune:${requestId}`, JSON.stringify(result), 'EX', 60);
  }
}

export const worktreeService = new WorktreeService();