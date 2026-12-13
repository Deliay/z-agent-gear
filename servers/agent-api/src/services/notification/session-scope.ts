import mongoose from 'mongoose';
import { Session } from '../../models/session.js';

export interface SessionNotificationScope {
  tenantId: string | null;
  workspaceId: string | null;
  title: string | null;
  userId: string | null;
}

/**
 * 通知入站所需的会话归属快照（引擎 / 订阅链路无 ALS 上下文，必须显式读库）。
 *
 * 只读 `tenantId workspaceId title`：标题用于摘要素材，**不读取任何对话内容**。
 */
export async function resolveSessionScope(sessionId?: string | null): Promise<SessionNotificationScope> {
  if (!sessionId || !mongoose.isValidObjectId(sessionId)) {
    return { tenantId: null, workspaceId: null, title: null, userId: null };
  }
  const session = (await Session.findById(sessionId)
    .select('tenantId workspaceId title userId')
    .lean()) as { tenantId?: unknown; workspaceId?: unknown; title?: unknown; userId?: unknown } | null;
  return {
    tenantId: session?.tenantId ? String(session.tenantId) : null,
    workspaceId: session?.workspaceId ? String(session.workspaceId) : null,
    title: typeof session?.title === 'string' ? session.title : null,
    userId: session?.userId ? String(session.userId) : null,
  };
}
