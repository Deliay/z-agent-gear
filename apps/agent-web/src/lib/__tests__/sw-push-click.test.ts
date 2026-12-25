import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const swPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../public/sw.js',
);

interface SwHarness {
  listeners: Map<string, (event: Record<string, unknown>) => void>;
  showNotification: ReturnType<typeof vi.fn>;
  matchAll: ReturnType<typeof vi.fn>;
  openWindow: ReturnType<typeof vi.fn>;
  run: (type: string, event: Record<string, unknown>) => Promise<unknown>;
}

function loadSw(): SwHarness {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  const showNotification = vi.fn(async () => undefined);
  const matchAll = vi.fn(async () => [] as Array<Record<string, unknown>>);
  const openWindow = vi.fn(async () => undefined);
  const self = {
    location: { origin: 'https://agent.example' },
    addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
      listeners.set(type, listener);
    },
    registration: { showNotification },
    clients: { matchAll, openWindow },
    skipWaiting: vi.fn(),
  };
  const context = vm.createContext({
    self,
    URL,
    encodeURIComponent,
    Promise,
  });
  vm.runInContext(readFileSync(swPath, 'utf8'), context);
  return {
    listeners,
    showNotification,
    matchAll,
    openWindow,
    async run(type, event) {
      const listener = listeners.get(type);
      if (!listener) throw new Error(`missing listener ${type}`);
      let waitPromise: Promise<unknown> | undefined;
      listener({
        ...event,
        waitUntil: (promise: Promise<unknown>) => {
          waitPromise = promise;
        },
      });
      return waitPromise;
    },
  };
}

describe('sw.js Web Push 点击与 needsYouKey 深链（F26/F27）', () => {
  it('push 保存 url/needsYouKey/workspaceId/eventId/category 到 notification.data', async () => {
    const sw = loadSw();
    await sw.run('push', {
      data: {
        json: () => ({
          title: '待审批',
          body: '有新的权限审批',
          url: 'https://agent.example/needs-you?focus=permission%3Ap1&workspaceId=w1',
          needsYouKey: 'permission:p1',
          workspaceId: 'w1',
          eventId: 'evt-1',
          category: 'permission_request',
        }),
      },
    });
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
    const [title, options] = sw.showNotification.mock.calls[0];
    expect(title).toBe('待审批');
    expect(options.data).toEqual({
      url: 'https://agent.example/needs-you?focus=permission%3Ap1&workspaceId=w1',
      needsYouKey: 'permission:p1',
      workspaceId: 'w1',
      eventId: 'evt-1',
      category: 'permission_request',
    });
  });

  it('notificationclick 优先同源 url，已有窗口 focus+navigate，无窗口 openWindow', async () => {
    const sw = loadSw();
    const client = { url: 'https://agent.example/sessions/s1', focus: vi.fn(async () => undefined), navigate: vi.fn(async () => undefined) };
    sw.matchAll.mockResolvedValue([client]);
    await sw.run('notificationclick', {
      notification: {
        close: vi.fn(),
        data: { url: 'https://agent.example/needs-you?focus=permission%3Ap1' },
      },
    });
    expect(client.focus).toHaveBeenCalled();
    expect(client.navigate).toHaveBeenCalledWith('https://agent.example/needs-you?focus=permission%3Ap1');
    expect(sw.openWindow).not.toHaveBeenCalled();

    const sw2 = loadSw();
    sw2.matchAll.mockResolvedValue([]);
    await sw2.run('notificationclick', {
      notification: { close: vi.fn(), data: { url: '/needs-you?focus=review%3Ar1' } },
    });
    expect(sw2.openWindow).toHaveBeenCalledWith('https://agent.example/needs-you?focus=review%3Ar1');
  });

  it('拒绝跨域/javascript: URL，按 needsYouKey/workspaceId 同源兜底构造；均无效回退 /', async () => {
    const sw = loadSw();
    sw.matchAll.mockResolvedValue([]);
    await sw.run('notificationclick', {
      notification: {
        close: vi.fn(),
        data: {
          url: 'https://evil.example/phish',
          needsYouKey: 'workflow:w1:n1',
          workspaceId: 'workspace/1',
        },
      },
    });
    expect(sw.openWindow).toHaveBeenCalledWith(
      'https://agent.example/needs-you?focus=workflow%3Aw1%3An1&workspaceId=workspace%2F1',
    );

    const sw2 = loadSw();
    sw2.matchAll.mockResolvedValue([]);
    await sw2.run('notificationclick', {
      notification: {
        close: vi.fn(),
        data: { url: 'javascript:alert(1)', needsYouKey: 'review:r1' },
      },
    });
    expect(sw2.openWindow).toHaveBeenCalledWith('https://agent.example/needs-you?focus=review%3Ar1');

    const sw3 = loadSw();
    sw3.matchAll.mockResolvedValue([]);
    await sw3.run('notificationclick', {
      notification: {
        close: vi.fn(),
        data: { url: 'javascript:alert(1)' },
      },
    });
    expect(sw3.openWindow).toHaveBeenCalledWith('https://agent.example/');
  });

  it('已有同源窗口 focus/navigate 失败时继续尝试其他窗口', async () => {
    const sw = loadSw();
    const failing = {
      url: 'https://agent.example/',
      focus: vi.fn(async () => undefined),
      navigate: vi.fn(async () => {
        throw new Error('navigate failed');
      }),
    };
    const working = {
      url: 'https://agent.example/sessions/s1',
      focus: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
    };
    sw.matchAll.mockResolvedValue([failing, working]);
    await sw.run('notificationclick', {
      notification: { close: vi.fn(), data: { url: 'https://agent.example/needs-you' } },
    });
    expect(working.focus).toHaveBeenCalled();
    expect(working.navigate).toHaveBeenCalledWith('https://agent.example/needs-you');
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it('push 缺 url 存 null，notificationclick 优先 needsYouKey 兜底；无 navigate 的旧窗口回退 openWindow', async () => {
    const sw = loadSw();
    await sw.run('push', {
      data: {
        json: () => ({
          title: '待审批',
          body: '无 url 推送',
          needsYouKey: 'permission:p-missing',
          workspaceId: 'w9',
        }),
      },
    });
    expect(sw.showNotification.mock.calls[0][1].data.url).toBeNull();
    const legacyClientNoNavigate = {
      url: 'https://agent.example/sessions/s1',
      focus: vi.fn(async () => undefined),
    };
    sw.matchAll.mockResolvedValue([legacyClientNoNavigate]);
    await sw.run('notificationclick', {
      notification: {
        close: vi.fn(),
        data: { url: null, needsYouKey: 'permission:p-missing', workspaceId: 'w9' },
      },
    });
    expect(legacyClientNoNavigate.focus).toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(
      'https://agent.example/needs-you?focus=permission%3Ap-missing&workspaceId=w9',
    );

    // 仅有默认首页同源 url 仍优先 needsYouKey 深链兜底
    const sw2 = loadSw();
    sw2.matchAll.mockResolvedValue([]);
    await sw2.run('notificationclick', {
      notification: {
        close: vi.fn(),
        data: { url: 'https://agent.example/', needsYouKey: 'review:r9' },
      },
    });
    expect(sw2.openWindow).toHaveBeenCalledWith('https://agent.example/needs-you?focus=review%3Ar9');
  });

});
