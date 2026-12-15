import crypto from 'node:crypto';
import { getRedisClient } from '../../middleware/redis.js';
import { publish } from '../../middleware/publish.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { isValidScopeId } from './state-machine.js';

const log = rootLogger.child({ component: 'resource-scope-command' });

export const SCOPE_INIT_TIMEOUT_MS = 30_000;
export const SCOPE_RELEASE_TIMEOUT_MS = 60_000;
export const SCOPE_RESULT_POLL_INTERVAL_MS = 100;

export interface ScopeCommandPayload {
  type: 'scope:init' | 'scope:release' | 'scope:reconcile';
  requestId: string;
  controllerId: string;
  scopeId?: string;
  generation?: number;
  desired?: Array<{ scopeId: string; generation: number; action: 'KEEP' | 'RELEASE' }>;
}

export interface ScopeCommandResult {
  success: boolean;
  error?: string;
  runtime?: { cgroupV2?: boolean; dockerProxy?: boolean; tmpPath?: string; proxySocket?: string };
  details?: Record<string, unknown>;
}

export interface WaitScopeResultOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export function newScopeRequestId(prefix = 'scope'): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

export function scopeResultKey(requestId: string): string {
  return `scope:result:${requestId}`;
}

const SCOPE_COMMAND_WHITELIST = new Set(['scope:init', 'scope:release', 'scope:reconcile']);

export async function publishScopeCommand(command: ScopeCommandPayload): Promise<void> {
  if (!SCOPE_COMMAND_WHITELIST.has(command.type)) {
    throw new Error(`unsupported scope command: ${command.type}`);
  }
  const payload: Record<string, unknown> = {
    type: command.type,
    requestId: command.requestId,
    controllerId: command.controllerId,
  };
  if (command.scopeId !== undefined) {
    if (!isValidScopeId(command.scopeId)) {
      throw new Error('invalid scopeId');
    }
    payload.scopeId = command.scopeId;
  }
  if (command.generation !== undefined) payload.generation = command.generation;
  if (command.desired !== undefined) payload.desired = command.desired;
  await publish('session:command', payload);
  log.debug(
    {
      type: command.type,
      requestId: command.requestId,
      controllerId: command.controllerId,
      scopeId: command.scopeId,
      generation: command.generation,
    },
    'scope command published',
  );
}

function parseResult(raw: string): ScopeCommandResult | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.success !== 'boolean') return null;
    const result: ScopeCommandResult = { success: parsed.success };
    if (typeof parsed.error === 'string') result.error = parsed.error;
    if (parsed.runtime && typeof parsed.runtime === 'object') {
      const rt = parsed.runtime as Record<string, unknown>;
      result.runtime = {
        cgroupV2: rt.cgroupV2 === true,
        dockerProxy: rt.dockerProxy === true,
        ...(typeof rt.tmpPath === 'string' ? { tmpPath: rt.tmpPath } : {}),
        ...(typeof rt.proxySocket === 'string' ? { proxySocket: rt.proxySocket } : {}),
      };
    }
    if (parsed.details && typeof parsed.details === 'object') {
      result.details = parsed.details as Record<string, unknown>;
    }
    return result;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitScopeResult(
  requestId: string,
  timeoutMs: number,
  options: WaitScopeResultOptions = {},
): Promise<ScopeCommandResult> {
  const pollIntervalMs = options.pollIntervalMs ?? SCOPE_RESULT_POLL_INTERVAL_MS;
  const key = scopeResultKey(requestId);
  const deadline = Date.now() + timeoutMs;
  let lastInvalid = false;
  while (Date.now() <= deadline) {
    const raw = await getRedisClient().get(key);
    if (raw) {
      const parsed = parseResult(raw);
      if (parsed) return parsed;
      lastInvalid = true;
    }
    if (Date.now() + pollIntervalMs > deadline) break;
    await sleep(pollIntervalMs);
  }
  log.warn({ requestId, timeoutMs, invalidResult: lastInvalid }, 'scope command result timeout');
  return {
    success: false,
    error: lastInvalid
      ? 'INVALID_RESULT: malformed scope result'
      : 'TIMEOUT: controller scope command timed out',
  };
}

export async function sendScopeCommandAndWait(
  command: Omit<ScopeCommandPayload, 'requestId'>,
  timeoutMs: number,
  options?: WaitScopeResultOptions,
): Promise<ScopeCommandResult & { requestId: string }> {
  const requestId = newScopeRequestId(command.type.replace(':', '_'));
  await publishScopeCommand({ ...command, requestId });
  const result = await waitScopeResult(requestId, timeoutMs, options);
  return { ...result, requestId };
}
