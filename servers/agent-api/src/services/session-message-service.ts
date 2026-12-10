import { checkpointService } from './checkpoint-service.js';
import { sessionService } from './session.js';

/**
 * 会话用户消息写入的**唯一共享链路**（D19）：GraphQL `sendSessionMessage` 与
 * 控制面 MCP `send_session_message` 共用，顺序与文案逐字一致：
 * 归属查询 → `assertSessionWritable`（只读六场景统一 `session is ended`）→
 * 回滚在途拦截（`revert in progress`）→ `addMessage`。
 *
 * 两套入口只做各自的鉴权/错误映射，不再各写一份编排（避免漂移）。
 */
export const SESSION_MESSAGE_ERRORS = {
  notFound: 'Session not found',
  ended: 'session is ended',
  revertInProgress: 'revert in progress',
} as const;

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
  async sendUserMessage(
    userId: string,
    sessionId: string,
    input: SendUserMessageInput,
  ): Promise<Record<string, unknown>> {
    const session = await sessionService.findById(sessionId, userId);
    if (!session) throw new Error(SESSION_MESSAGE_ERRORS.notFound);
    await sessionService.assertSessionWritable(sessionId, userId);
    if (await checkpointService.isRevertInProgress(sessionId)) {
      throw new Error(SESSION_MESSAGE_ERRORS.revertInProgress);
    }
    return sessionService.addMessage(sessionId, {
      direction: 'input',
      type: input.type,
      content: input.content,
      ...(input.parts && input.parts.length > 0 ? { parts: input.parts } : {}),
      ...(input.attachments && input.attachments.length > 0
        ? { attachments: input.attachments }
        : {}),
    });
  }
}

export const sessionMessageService = new SessionMessageService();
