import { checkpointService } from './checkpoint-service.js';
import { sessionService } from './session.js';
import { assertSessionChatWritable } from './session-write-guard.js';
import { normalizeSessionRuntimeKind } from '../models/session.js';
import { hostedRunner } from './bot/hosted-runner.js';

/**
 * 会话用户消息写入的**唯一共享链路**（D19）：GraphQL `sendSessionMessage` 与
 * 控制面 MCP `send_session_message` 共用，精确顺序：
 * 归属查询（Bot 个人归属）→ ended → 控制器 Bot `ensureControllerReady`（先于 assertSessionWritable）→
 * `assertSessionWritable` → 回滚在途拦截 → `addMessage`（HOSTED 触发 HostedRunner）。
 */
export const SESSION_MESSAGE_ERRORS = {
  notFound: 'Session not found',
  ended: 'session is ended',
  revertInProgress: 'revert in progress',
  controllerOffline: 'CONTROLLER_OFFLINE',
  cloudHostWakeInProgress: 'CLOUD_HOST_WAKE_IN_PROGRESS',
  cloudHostWakeFailed: 'CLOUD_HOST_WAKE_FAILED',
} as const;

export type ControllerReadyChecker = (botId: string, userId: string) => Promise<void>;

export interface SendUserMessageInput {
  type: string;
  content: unknown;
  parts?: Array<{ type: string; text?: string; data?: string; mimeType?: string; name?: string }>;
  attachments?: Array<{
    type: string;
    data?: string | null;
    mimeType?: string | null;
    uri?: string | null;
    text?: string | null;
    name?: string | null;
    description?: string | null;
    size?: number | null;
    title?: string | null;
  }>;
}

export class SessionMessageService {
  private ensureControllerReadyFn: ControllerReadyChecker | null = null;

  setControllerReadyChecker(fn: ControllerReadyChecker | null): void {
    this.ensureControllerReadyFn = fn;
  }

  async sendUserMessage(
    userId: string,
    sessionId: string,
    input: SendUserMessageInput,
  ): Promise<Record<string, unknown>> {
    const session = await sessionService.findById(sessionId, userId);
    if (!session) throw new Error(SESSION_MESSAGE_ERRORS.notFound);
    if (session.status === 'ended') {
      throw new Error(SESSION_MESSAGE_ERRORS.ended);
    }

    const runtimeKind = normalizeSessionRuntimeKind(session.runtimeKind);
    const botId = session.botId ? String(session.botId) : null;

    // 控制器 Bot 会话先检查控制器就绪/云电脑按需唤醒，避免被 assertSessionWritable 的 CLOUD_HOST_DESTROYED 误转为 session is ended
    if (runtimeKind === 'ACP_CONTROLLER' && botId && this.ensureControllerReadyFn) {
      await this.ensureControllerReadyFn(botId, userId);
    }

    await assertSessionChatWritable(sessionId, userId);
    if (await checkpointService.isRevertInProgress(sessionId)) {
      throw new Error(SESSION_MESSAGE_ERRORS.revertInProgress);
    }

    const saved = await sessionService.addMessage(sessionId, {
      direction: 'input',
      type: input.type,
      content: input.content,
      ...(input.parts && input.parts.length > 0 ? { parts: input.parts } : {}),
      ...(input.attachments && input.attachments.length > 0
        ? { attachments: input.attachments }
        : {}),
    }, {
      workspaceId: session.workspaceId ? String(session.workspaceId) : null,
      runtimeKind,
    });

    if (runtimeKind === 'HOSTED_TOOL_LOOP') {
      const msgId = String((saved as { id?: unknown; _id?: unknown }).id ?? (saved as { _id?: unknown })._id ?? '');
      void hostedRunner.enqueueTurn(sessionId, msgId, { initiatorUserId: userId }).catch(() => undefined);
    }

    return saved;
  }
}

export const sessionMessageService = new SessionMessageService();
