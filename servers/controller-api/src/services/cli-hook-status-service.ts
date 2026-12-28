import { Session } from '../models/session.js';
import { Controller } from '../models/controller.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'cli-hook-status' });

export type CliHookStatus = 'running' | 'idle' | 'needs_attention';

export interface CliHookStatusPayload {
  sessionId: string;
  ptyId: string;
  status: CliHookStatus;
  message?: string;
  seq?: number;
  observedAt?: string;
}

export interface CliHookAcceptResult {
  accepted: boolean;
  reason?: string;
  statusSeq?: number;
}

export function sanitizeCliAttentionMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 500);
  return cleaned.length > 0 ? cleaned : null;
}

export class CliHookStatusService {
  private reject(reason: string, sessionId?: string): CliHookAcceptResult {
    logger.warn(
      { component: 'cli-hook-status', sessionId: sessionId ?? null, reason },
      'cli hook status rejected',
    );
    return { accepted: false, reason };
  }

  async handleStatus(
    controllerId: string,
    payload: CliHookStatusPayload,
    retryCount = 0,
  ): Promise<CliHookAcceptResult> {
    if (!payload || typeof payload !== 'object') return this.reject('invalid_payload');
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
    const ptyId = typeof payload.ptyId === 'string' ? payload.ptyId : '';
    if (!sessionId || !ptyId) return this.reject('invalid_payload', sessionId || undefined);
    if (payload.status !== 'running' && payload.status !== 'idle' && payload.status !== 'needs_attention') {
      return this.reject('invalid_status', sessionId);
    }
    if (typeof payload.seq !== 'number' || !Number.isInteger(payload.seq) || payload.seq < 0) {
      return this.reject('invalid_seq', sessionId);
    }

    const session = (await Session.findById(sessionId).lean()) as Record<string, unknown> | null;
    if (!session) return this.reject('session_not_found', sessionId);
    if (String(session.controllerId ?? '') !== String(controllerId)) {
      return this.reject('controller_mismatch', sessionId);
    }
    if (session.protocolMode !== 'PTY_CLI') {
      return this.reject('protocol_not_pty_cli', sessionId);
    }
    if (session.status === 'ended') {
      return this.reject('ended', sessionId);
    }
    if (!session.activePtyId || String(session.activePtyId) !== ptyId) {
      return this.reject('pty_mismatch', sessionId);
    }
    const controller = (await Controller.findById(controllerId).lean()) as
      | { ptyAvailable?: unknown; ptyFeatures?: { ptyCliHook?: unknown } }
      | null;
    if (!controller || controller.ptyAvailable !== true || controller.ptyFeatures?.ptyCliHook !== true) {
      return this.reject('capability_missing', sessionId);
    }
    const currentSeq =
      typeof session.cliAttentionSeq === 'number' && Number.isFinite(session.cliAttentionSeq)
        ? session.cliAttentionSeq
        : 0;
    if (payload.seq <= currentSeq) {
      return this.reject('stale_seq', sessionId);
    }
    const currentStatus = String(session.status ?? '');
    if (currentStatus === 'connecting' && payload.status !== 'idle') {
      return this.reject('illegal_transition_connecting', sessionId);
    }
    if (currentStatus === 'ended' || currentStatus === 'creating') {
      return this.reject('illegal_transition', sessionId);
    }

    const message = sanitizeCliAttentionMessage(payload.message);
    const currentAttention = session.cliAttentionActive === true;
    const currentMessage =
      typeof session.cliAttentionMessage === 'string' ? session.cliAttentionMessage : null;

    let targetStatus: 'running' | 'idling';
    let nextAttention: boolean;
    let nextMessage: string | null;
    let entered = false;
    let left = false;

    if (payload.status === 'running') {
      targetStatus = 'running';
      nextAttention = false;
      nextMessage = null;
      left = currentAttention;
    } else if (payload.status === 'idle') {
      targetStatus = 'idling';
      nextAttention = false;
      nextMessage = null;
      left = currentAttention;
    } else {
      targetStatus = 'running';
      nextAttention = true;
      nextMessage = message;
      entered = !currentAttention;
    }

    const stateChanged =
      targetStatus !== currentStatus ||
      nextAttention !== currentAttention ||
      nextMessage !== currentMessage;
    const sequenceGuard = {
      $or: [
        { cliAttentionSeq: { $exists: false } },
        { cliAttentionSeq: null },
        { cliAttentionSeq: { $lt: payload.seq } },
      ],
    };
    if (!stateChanged) {
      // 同态重复：状态前像纳入 CAS；若并发已改状态则重读重试，避免吞掉高 seq 状态迁移
      const result = (await Session.updateOne(
        {
          _id: sessionId,
          activePtyId: ptyId,
          status: currentStatus,
          cliAttentionActive: currentAttention,
          cliAttentionMessage: currentMessage,
          ...sequenceGuard,
        },
        { $set: { cliAttentionSeq: payload.seq } },
      )) as { matchedCount?: number; modifiedCount?: number } | null | undefined;
      const matched = typeof result?.matchedCount === 'number' ? result.matchedCount : result?.modifiedCount;
      if (!matched) {
        if (retryCount < 2) return this.handleStatus(controllerId, payload, retryCount + 1);
        return this.reject('cas_conflict', sessionId);
      }
      return { accepted: true, reason: 'duplicate_noop' };
    }

    const promptStarted = targetStatus === 'running' && currentStatus !== 'running';
    const promptCompleted =
      targetStatus === 'idling' && (currentStatus === 'running' || currentAttention);
    const requiresAction = payload.status === 'needs_attention';

    const filter: Record<string, unknown> = {
      _id: sessionId,
      activePtyId: ptyId,
      status: currentStatus,
      cliAttentionActive: currentAttention,
      ...sequenceGuard,
    };
    const updated = await Session.findOneAndUpdate(
      filter,
      {
        $set: {
          status: targetStatus,
          cliAttentionActive: nextAttention,
          cliAttentionMessage: nextAttention ? nextMessage : null,
          cliAttentionSeq: payload.seq,
        },
        $inc: { statusSeq: 1 },
      },
      { new: true },
    ).lean();
    if (!updated) {
      if (retryCount < 2) return this.handleStatus(controllerId, payload, retryCount + 1);
      return this.reject('cas_conflict', sessionId);
    }

    const statusSeq = typeof (updated as { statusSeq?: unknown }).statusSeq === 'number'
      ? (updated as { statusSeq: number }).statusSeq
      : undefined;
    await publish('session:status', {
      sessionId,
      status: targetStatus,
      ...(statusSeq !== undefined ? { statusSeq } : {}),
      protocolMode: 'PTY_CLI',
      requiresAction,
      ...(promptStarted ? { promptStarted: true } : {}),
      ...(promptCompleted ? { promptCompleted: true } : {}),
      cliAttention: nextAttention ? { seq: payload.seq, message: nextMessage } : null,
      ...(entered ? { cliAttentionEdge: 'entered' } : left ? { cliAttentionEdge: 'left' } : {}),
    });
    return { accepted: true, statusSeq };
  }

  /** cli:start:result 成功：原子连接 -> idling + activePtyId + statusSeq++ 并发状态事件。 */
  async onCliStartSuccess(input: {
    sessionId: string;
    ptyId: string;
    cwd?: string;
  }): Promise<void> {
    const updated = await Session.findOneAndUpdate(
      {
        _id: input.sessionId,
        protocolMode: 'PTY_CLI',
        status: { $in: ['connecting', 'creating'] },
      },
      {
        $set: {
          status: 'idling',
          activePtyId: input.ptyId,
          cliAttentionActive: false,
          cliAttentionMessage: null,
          cliAttentionSeq: 0,
        },
        $inc: { statusSeq: 1 },
      },
      { new: true },
    ).lean();
    if (!updated) return;
    const statusSeq = typeof (updated as { statusSeq?: unknown }).statusSeq === 'number'
      ? (updated as { statusSeq: number }).statusSeq
      : undefined;
    await publish('session:status', {
      sessionId: input.sessionId,
      status: 'idling',
      ...(statusSeq !== undefined ? { statusSeq } : {}),
      protocolMode: 'PTY_CLI',
      requiresAction: false,
    });
  }

  async onCliStartFailed(input: {
    sessionId: string;
    error?: string | null;
  }): Promise<void> {
    const updated = await Session.findOneAndUpdate(
      {
        _id: input.sessionId,
        protocolMode: 'PTY_CLI',
        status: { $in: ['connecting', 'creating'] },
      },
      {
        $set: {
          status: 'ended',
          endedAt: new Date(),
          activePtyId: null,
          cliAttentionActive: false,
          cliAttentionMessage: null,
        },
        $inc: { statusSeq: 1 },
      },
      { new: true },
    ).lean();
    if (!updated) return;
    const statusSeq = typeof (updated as { statusSeq?: unknown }).statusSeq === 'number'
      ? (updated as { statusSeq: number }).statusSeq
      : undefined;
    await publish('session:status', {
      sessionId: input.sessionId,
      status: 'ended',
      ...(statusSeq !== undefined ? { statusSeq } : {}),
      protocolMode: 'PTY_CLI',
      error: input.error || 'PTY_CLI_START_FAILED',
      requiresAction: false,
    });
  }

  async onCliStopped(input: {
    sessionId: string;
    expectedPtyId?: string | null;
    error?: string | null;
    exitCode?: number | null;
    signal?: string | null;
  }): Promise<void> {
    const updated = await Session.findOneAndUpdate(
      {
        _id: input.sessionId,
        protocolMode: 'PTY_CLI',
        status: { $in: ['connecting', 'creating', 'idling', 'running'] },
        ...(input.expectedPtyId ? { activePtyId: input.expectedPtyId } : {}),
      },
      {
        $set: {
          status: 'ended',
          endedAt: new Date(),
          activePtyId: null,
          cliAttentionActive: false,
          cliAttentionMessage: null,
        },
        $inc: { statusSeq: 1 },
      },
      { new: true },
    ).lean();
    if (!updated) return;
    const statusSeq = typeof (updated as { statusSeq?: unknown }).statusSeq === 'number'
      ? (updated as { statusSeq: number }).statusSeq
      : undefined;
    await publish('session:status', {
      sessionId: input.sessionId,
      status: 'ended',
      ...(statusSeq !== undefined ? { statusSeq } : {}),
      protocolMode: 'PTY_CLI',
      ...(input.error ? { error: input.error } : {}),
      requiresAction: false,
    });
  }

  async onControllerOffline(controllerId: string): Promise<number> {
    const rows = (await Session.find({ controllerId, protocolMode: 'PTY_CLI', status: { $ne: 'ended' } })
      .select('_id activePtyId')
      .lean()) as Array<{ _id: unknown; activePtyId?: unknown }>;
    let count = 0;
    for (const row of rows) {
      const updated = (await Session.findOneAndUpdate(
        { _id: row._id, controllerId, protocolMode: 'PTY_CLI', status: { $ne: 'ended' } },
        {
          $set: {
            status: 'ended',
            endedAt: new Date(),
            activePtyId: null,
            cliAttentionActive: false,
            cliAttentionMessage: null,
          },
          $inc: { statusSeq: 1 },
        },
        { new: true },
      ).lean()) as Record<string, unknown> | null;
      if (!updated) continue;
      count += 1;
      if (row.activePtyId) {
        await getRedisClient().del(`pty:bind:${String(row.activePtyId)}`).catch(() => undefined);
      }
      const statusSeq = typeof updated.statusSeq === 'number' ? updated.statusSeq : undefined;
      await publish('session:status', {
        sessionId: String(row._id),
        status: 'ended',
        ...(statusSeq !== undefined ? { statusSeq } : {}),
        protocolMode: 'PTY_CLI',
        error: 'CONTROLLER_OFFLINE',
        requiresAction: false,
      });
    }
    return count;
  }

  async onPtyTerminated(input: {
    sessionId: string;
    ptyId: string;
    reason?: string | null;
    error?: string | null;
  }): Promise<void> {
    const updated = await Session.findOneAndUpdate(
      {
        _id: input.sessionId,
        protocolMode: 'PTY_CLI',
        activePtyId: input.ptyId,
        status: { $ne: 'ended' },
      },
      {
        $set: {
          status: 'ended',
          endedAt: new Date(),
          activePtyId: null,
          cliAttentionActive: false,
          cliAttentionMessage: null,
        },
        $inc: { statusSeq: 1 },
      },
      { new: true },
    ).lean();
    if (!updated) return;
    const statusSeq = typeof (updated as { statusSeq?: unknown }).statusSeq === 'number'
      ? (updated as { statusSeq: number }).statusSeq
      : undefined;
    await publish('session:status', {
      sessionId: input.sessionId,
      status: 'ended',
      ...(statusSeq !== undefined ? { statusSeq } : {}),
      protocolMode: 'PTY_CLI',
      ...(input.error ? { error: input.error } : input.reason ? { reason: input.reason } : {}),
      requiresAction: false,
    });
  }
}

export const cliHookStatusService = new CliHookStatusService();
