/**
 * 用户级 SSE 读取器（`GET /api/user/stream?token=…`）。
 *
 * 按 `\n\n` 分帧、`data:` 行 JSON.parse 后按到达顺序缓冲，供 Review / Harness 等
 * 「仅归属用户可见」事件断言复用（跨用户隔离用例需同时打开多条流）。
 */
export interface UserStreamEvent {
  type: string;
  data?: Record<string, unknown>;
}

export interface UserStream {
  next: (
    predicate?: (event: UserStreamEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<UserStreamEvent>;
  close: () => void;
}

export async function openUserStream(apiBase: string, token: string): Promise<UserStream> {
  const controller = new AbortController();
  const res = await fetch(`${apiBase}/api/user/stream?token=${encodeURIComponent(token)}`, {
    signal: controller.signal,
    headers: { Accept: 'text/event-stream' },
  });
  if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const buffered: UserStreamEvent[] = [];
  const waiters: Array<{
    predicate: (event: UserStreamEvent) => boolean;
    resolve: (event: UserStreamEvent) => void;
  }> = [];
  let closed = false;
  let buffer = '';

  const push = (event: UserStreamEvent) => {
    const index = waiters.findIndex((waiter) => waiter.predicate(event));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      waiter!.resolve(event);
      return;
    }
    buffered.push(event);
  };

  void (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('\n');
          if (data) {
            try {
              push(JSON.parse(data) as UserStreamEvent);
            } catch {
              /* 心跳/注释帧忽略 */
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch {
      /* 关闭时 abort 属预期 */
    }
  })();

  return {
    next(predicate = () => true, timeoutMs = 10_000) {
      const index = buffered.findIndex(predicate);
      if (index >= 0) return Promise.resolve(buffered.splice(index, 1)[0]!);
      return new Promise<UserStreamEvent>((resolve, reject) => {
        const waiter = {
          predicate,
          resolve: (event: UserStreamEvent) => {
            clearTimeout(timer);
            resolve(event);
          },
        };
        const timer = setTimeout(() => {
          const position = waiters.indexOf(waiter);
          if (position >= 0) waiters.splice(position, 1);
          reject(new Error('Timeout waiting for user SSE event'));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    close() {
      closed = true;
      controller.abort();
    },
  };
}
