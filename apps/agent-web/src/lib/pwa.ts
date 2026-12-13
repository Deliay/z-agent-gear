import { logger } from './logger';

const SERVICE_WORKER_URL = '/sw.js';

/** 浏览器是否具备完整 Web Push 能力（Service Worker + PushManager + Notification）。 */
export function isPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/**
 * 注册 Service Worker（幂等、失败静默）。
 * 注册失败只影响推送能力，绝不阻断首屏与页面主流程。
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register(SERVICE_WORKER_URL);
  } catch (error) {
    logger.warn({ err: error }, '[pwa] service worker registration failed');
    return null;
  }
}

/** VAPID 公钥（base64url）→ Uint8Array（PushManager.applicationServerKey）。 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    output[index] = raw.charCodeAt(index);
  }
  return output;
}

export function permissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

/** 读取当前浏览器的推送订阅（无订阅/无能力返回 null）。 */
export async function getExistingSubscription(): Promise<PushSubscription | null> {
  const registration = await registerServiceWorker();
  if (!registration?.pushManager) return null;
  try {
    return await registration.pushManager.getSubscription();
  } catch (error) {
    logger.warn({ err: error }, '[pwa] read push subscription failed');
    return null;
  }
}

/**
 * 申请通知权限并订阅当前浏览器。
 * 返回可直接提交给 `registerPushSubscription` 的 JSON；失败/被拒返回 null。
 */
export async function subscribePush(
  vapidPublicKey: string,
): Promise<PushSubscriptionJSON | null> {
  if (!isPushSupported()) return null;

  try {
    const permission =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    if (permission !== 'granted') return null;

    const registration = await registerServiceWorker();
    if (!registration?.pushManager) return null;

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
    return subscription.toJSON();
  } catch (error) {
    logger.warn({ err: error }, '[pwa] subscribe push failed');
    return null;
  }
}

/** 注销当前浏览器订阅，并返回被注销的 endpoint（无订阅返回 null）。 */
export async function unsubscribePush(): Promise<string | null> {
  const subscription = await getExistingSubscription();
  if (!subscription) return null;
  const endpoint = subscription.endpoint;
  try {
    await subscription.unsubscribe();
    return endpoint;
  } catch (error) {
    logger.warn({ err: error }, '[pwa] unsubscribe push failed');
    return null;
  }
}
