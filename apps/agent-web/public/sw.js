/* ZeroAsh Agent Gear Service Worker
 *
 * 仅承担 Web Push 展示与点击直达，不做 fetch 缓存劫持（零离线缓存语义，
 * 避免与 Vite 产物指纹缓存冲突）。
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function sameOriginUrl(candidate) {
  if (typeof candidate !== 'string' || !candidate) return null;
  try {
    const parsed = new URL(candidate, self.location.origin);
    if (parsed.origin !== self.location.origin) return null;
    return parsed.href;
  } catch (error) {
    return null;
  }
}

function needsYouUrl(needsYouKey, workspaceId) {
  if (typeof needsYouKey !== 'string' || !needsYouKey) return null;
  let url = `/needs-you?focus=${encodeURIComponent(needsYouKey)}`;
  if (typeof workspaceId === 'string' && workspaceId) {
    url += `&workspaceId=${encodeURIComponent(workspaceId)}`;
  }
  return url;
}

function resolveClickUrl(data) {
  const serverUrl = sameOriginUrl(data && data.url);
  const keyUrl = sameOriginUrl(
    needsYouUrl(data && data.needsYouKey, data && data.workspaceId),
  );
  const rootUrl = sameOriginUrl('/');
  // 显式非首页同源 url 优先；缺失 url 或仅有默认首页时优先 needsYouKey 深链兜底
  if (serverUrl && serverUrl !== rootUrl) return serverUrl;
  if (keyUrl) return keyUrl;
  if (serverUrl) return serverUrl;
  return rootUrl;
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    payload = {};
  }

  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'ZeroAsh Agent Gear';
  const body = typeof payload.body === 'string' && payload.body ? payload.body : '你有新的通知';
  const url = typeof payload.url === 'string' && payload.url ? payload.url : null;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: typeof payload.eventId === 'string' ? payload.eventId : undefined,
      icon: '/pwa/icon-192.png',
      badge: '/pwa/icon-192.png',
      data: {
        url,
        needsYouKey: typeof payload.needsYouKey === 'string' ? payload.needsYouKey : null,
        workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : null,
        eventId: payload.eventId,
        category: payload.category,
      },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = resolveClickUrl(data);

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        try {
          const sameOrigin = new URL(client.url).origin === self.location.origin;
          if (!sameOrigin) continue;
          await client.focus();
          if (typeof client.navigate === 'function') {
            await client.navigate(url);
            return;
          }
          // 旧客户端无 navigate：回退 openWindow 导航，避免只聚焦旧页不跳转
          await self.clients.openWindow(url);
          return;
        } catch (error) {
          // 单个窗口聚焦/导航失败时继续尝试其他窗口
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener('notificationclose', () => {
  // 关闭通知无需额外处理
});
