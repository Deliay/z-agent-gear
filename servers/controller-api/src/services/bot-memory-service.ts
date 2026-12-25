import type { Server as SocketIOServer } from 'socket.io';
import { getRedisClient } from '../middleware/redis.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

export const BOT_MEMORY_RESULT_TTL_SECONDS = 60;
const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ALLOWED_FILES = new Set(['SOUL.md', 'MEMORY.md']);

export class BotMemoryService {
  private io: SocketIOServer | null = null;
  private readonly logger: ObservationLogger;

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'bot-memory-service' })) {
    this.logger = logger;
  }

  start(io: SocketIOServer): void {
    this.io = io;
  }

  private async writeResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    if (!requestId) return;
    const redis = getRedisClient();
    await redis.set(
      `bot:memory:${requestId}`,
      JSON.stringify(result),
      'EX',
      BOT_MEMORY_RESULT_TTL_SECONDS,
    );
  }

  private validateTarget(slug: string, file: string): string | null {
    if (!SLUG_REGEX.test(slug)) return 'invalid slug';
    if (!ALLOWED_FILES.has(file)) return 'invalid file';
    return null;
  }

  async handleRead(params: {
    requestId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    file: string;
  }): Promise<void> {
    const pathLabel = `.zag/bots/${params.slug}/${params.file}`;
    const err = this.validateTarget(params.slug, params.file);
    if (err) {
      await this.writeResult(params.requestId, { success: false, error: err, path: pathLabel });
      return;
    }
    if (!this.io) {
      await this.writeResult(params.requestId, { success: false, error: 'controller offline', path: pathLabel });
      return;
    }
    const controller = await Controller.findById(params.controllerId).lean();
    if (!controller) {
      await this.writeResult(params.requestId, { success: false, error: 'not found', path: pathLabel });
      return;
    }
    const socketId = await sessionService.getSocketId(controller.keyId.toString());
    const socket = socketId ? this.io.sockets.sockets.get(socketId) : undefined;
    if (!socket) {
      await this.writeResult(params.requestId, { success: false, error: 'controller offline', path: pathLabel });
      return;
    }
    socket.emit(
      'bot:memory:read',
      withTraceMeta({
        requestId: params.requestId,
        controllerId: params.controllerId,
        workingDirectoryId: params.workingDirectoryId,
        workingDirectoryPath: params.workingDirectoryPath,
        slug: params.slug,
        file: params.file,
      }),
    );
    this.logger.info(
      { requestId: params.requestId, controllerId: params.controllerId, slug: params.slug, file: params.file },
      'bot_memory_command_dispatched',
    );
  }

  async handleWrite(params: {
    requestId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    file: string;
    content: string;
    expectedSha256?: string | null;
  }): Promise<void> {
    const pathLabel = `.zag/bots/${params.slug}/${params.file}`;
    const err = this.validateTarget(params.slug, params.file);
    if (err) {
      await this.writeResult(params.requestId, { success: false, error: err, path: pathLabel });
      return;
    }
    if (!this.io) {
      await this.writeResult(params.requestId, { success: false, error: 'controller offline', path: pathLabel });
      return;
    }
    const controller = await Controller.findById(params.controllerId).lean();
    if (!controller) {
      await this.writeResult(params.requestId, { success: false, error: 'not found', path: pathLabel });
      return;
    }
    const socketId = await sessionService.getSocketId(controller.keyId.toString());
    const socket = socketId ? this.io.sockets.sockets.get(socketId) : undefined;
    if (!socket) {
      await this.writeResult(params.requestId, { success: false, error: 'controller offline', path: pathLabel });
      return;
    }
    socket.emit(
      'bot:memory:write',
      withTraceMeta({
        requestId: params.requestId,
        controllerId: params.controllerId,
        workingDirectoryId: params.workingDirectoryId,
        workingDirectoryPath: params.workingDirectoryPath,
        slug: params.slug,
        file: params.file,
        content: params.content,
        ...(params.expectedSha256 ? { expectedSha256: params.expectedSha256 } : {}),
      }),
    );
    this.logger.info(
      { requestId: params.requestId, controllerId: params.controllerId, slug: params.slug, file: params.file },
      'bot_memory_command_dispatched',
    );
  }

  async handleResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    if (typeof requestId !== 'string' || !requestId.trim()) return;
    await this.writeResult(requestId, result);
    this.logger.info(
      { requestId, success: Boolean(result.success) },
      result.success ? 'bot_memory_result_written' : 'bot_memory_command_failed',
    );
  }
}

export const botMemoryService = new BotMemoryService();
