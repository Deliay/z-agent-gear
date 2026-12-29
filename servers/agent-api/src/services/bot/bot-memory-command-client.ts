import crypto from 'node:crypto';
import { getRedisClient } from '../../middleware/redis.js';
import { publish } from '../../middleware/publish.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { BOT_ERRORS, createBotError } from './bot-errors.js';

const log = rootLogger.child({ component: 'bot-memory-file' });

const POLL_INTERVAL_MS = 500;
const POLL_ATTEMPTS = 30;
const RESULT_KEY_PREFIX = 'bot:memory:';

export type BotMemoryFileName = 'SOUL.md' | 'MEMORY.md';

export interface BotMemoryCommandResult {
  success: boolean;
  path: string;
  content?: string;
  sha256?: string;
  error?: string;
}

const ALLOWED_FILE_ERRORS = new Set([
  'not found',
  'sha256_mismatch',
  'path out of bounds',
  'permission denied',
  'file too large',
  'invalid slug',
  'invalid file',
  'controller offline',
]);

async function pollBotMemoryResult(requestId: string): Promise<BotMemoryCommandResult> {
  const redis = getRedisClient();
  const key = `${RESULT_KEY_PREFIX}${requestId}`;
  for (let i = 0; i < POLL_ATTEMPTS; i += 1) {
    const raw = await redis.get(key);
    if (raw) {
      await redis.del(key).catch(() => undefined);
      try {
        return JSON.parse(raw) as BotMemoryCommandResult;
      } catch {
        return { success: false, path: '', error: 'unsupported controller version' };
      }
    }
    if (i < POLL_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }
  return { success: false, path: '', error: 'unsupported controller version' };
}

function mapCommandError(error?: string): Error {
  if (!error) return createBotError(BOT_ERRORS.controllerOffline);
  if (error === 'sha256_mismatch') {
    return createBotError(BOT_ERRORS.memoryVersionConflict);
  }
  if (error === 'controller offline') {
    return createBotError(BOT_ERRORS.controllerOffline);
  }
  if (error === 'file too large') {
    return createBotError(BOT_ERRORS.memoryContentTooLarge);
  }
  if (ALLOWED_FILE_ERRORS.has(error)) {
    return createBotError(error);
  }
  return createBotError('unsupported controller version');
}

export class BotMemoryCommandClient {
  async readBotFile(params: {
    userId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    file: BotMemoryFileName;
  }): Promise<{ content: string; sha256: string; path: string }> {
    const requestId = `bmr_${crypto.randomUUID()}`;
    await publish('session:command', {
      type: 'bot:memory:read',
      requestId,
      controllerId: params.controllerId,
      workingDirectoryId: params.workingDirectoryId,
      workingDirectoryPath: params.workingDirectoryPath,
      slug: params.slug,
      file: params.file,
    });
    const res = await pollBotMemoryResult(requestId);
    if (!res.success) {
      log.warn({ requestId, controllerId: params.controllerId, file: params.file, error: res.error }, 'memory.file.error');
      throw mapCommandError(res.error);
    }
    log.info({ requestId, controllerId: params.controllerId, file: params.file }, 'memory.file.read');
    return {
      content: res.content ?? '',
      sha256: res.sha256 ?? '',
      path: res.path,
    };
  }

  async writeBotFile(params: {
    userId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    file: BotMemoryFileName;
    content: string;
    expectedSha256?: string | null;
  }): Promise<{ sha256: string; path: string }> {
    const requestId = `bmw_${crypto.randomUUID()}`;
    await publish('session:command', {
      type: 'bot:memory:write',
      requestId,
      controllerId: params.controllerId,
      workingDirectoryId: params.workingDirectoryId,
      workingDirectoryPath: params.workingDirectoryPath,
      slug: params.slug,
      file: params.file,
      content: params.content,
      ...(params.expectedSha256 ? { expectedSha256: params.expectedSha256 } : {}),
    });
    const res = await pollBotMemoryResult(requestId);
    if (!res.success) {
      log.warn({ requestId, controllerId: params.controllerId, file: params.file, error: res.error }, 'memory.file.error');
      throw mapCommandError(res.error);
    }
    log.info({ requestId, controllerId: params.controllerId, file: params.file }, 'memory.file.write');
    return {
      sha256: res.sha256 ?? '',
      path: res.path,
    };
  }
}

export const botMemoryCommandClient = new BotMemoryCommandClient();
