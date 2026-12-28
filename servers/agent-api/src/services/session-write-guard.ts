import { sessionService } from './session.js';

/**
 * Chat 写路径统一守卫：优先使用 `assertSessionChatWritable`（PTY_CLI + 接管锁定），
 * 兼容旧单测 mock 仅提供 `assertSessionWritable` 的场景。
 */
export async function assertSessionChatWritable(sessionId: string, userId: string): Promise<void> {
  const svc = sessionService as unknown as {
    assertSessionChatWritable?: (id: string, uid: string) => Promise<void>;
    assertSessionWritable: (id: string, uid: string) => Promise<void>;
  };
  const fn = svc.assertSessionChatWritable ?? svc.assertSessionWritable;
  await fn.call(svc, sessionId, userId);
}
