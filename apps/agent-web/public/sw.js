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

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    payload = {};
  }

  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'ZeroAsh Agent Gear';
  const body = typeof payload.body === 'string' && payload.body ? payload.body : '你有新的通知';
  const url = typeof payload.url === 'string' && payload.url ? payload.url : '/';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: typeof payload.eventId === 'string' ? payload.eventId : undefined,
      icon: '/pwa/icon-192.png',
      badge: '/pwa/icon-192.png',
      data: {
        url,
        eventId: payload.eventId,
        category: payload.category,
      },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = typeof data.url === 'string' && data.url ? data.url : '/';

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
          }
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
