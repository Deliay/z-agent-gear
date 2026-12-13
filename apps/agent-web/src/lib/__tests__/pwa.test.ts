import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getExistingSubscription,
  isPushSupported,
  permissionState,
  registerServiceWorker,
  subscribePush,
  unsubscribePush,
  urlBase64ToUint8Array,
} from '../pwa';

const registered: Array<{ register: ReturnType<typeof vi.fn> }> = [];

function installServiceWorker(register: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register },
  });
  registered.push({ register });
}

function installPushManager() {
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    value: class PushManager {},
  });
}

function installNotification(
  permission: NotificationPermission,
  requestPermission = vi.fn(async () => permission),
) {
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission, requestPermission },
  });
  Object.defineProperty(navigator, 'Notification', {
    configurable: true,
    value: window.Notification,
  });
  return requestPermission;
}

function clearPwaGlobals() {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  Reflect.deleteProperty(navigator, 'Notification');
  Reflect.deleteProperty(window, 'Notification');
  Reflect.deleteProperty(window, 'PushManager');
}

describe('T-NTF1 pwa 工具函数', () => {
  beforeEach(() => {
    clearPwaGlobals();
    registered.length = 0;
  });

  afterEach(() => {
    clearPwaGlobals();
  });

  it('isPushSupported 在缺少 Service Worker / PushManager / Notification 时均为 false', () => {
    expect(isPushSupported()).toBe(false);

    installServiceWorker(vi.fn());
    expect(isPushSupported()).toBe(false);

    installPushManager();
    expect(isPushSupported()).toBe(false);

    installNotification('default');
    expect(isPushSupported()).toBe(true);
  });

  it('registerServiceWorker 不支持时静默返回 null', async () => {
    await expect(registerServiceWorker()).resolves.toBeNull();
  });

  it('registerServiceWorker 注册失败时静默返回 null（不抛错）', async () => {
    const register = vi.fn().mockRejectedValue(new Error('denied'));
    installServiceWorker(register);

    await expect(registerServiceWorker()).resolves.toBeNull();
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('registerServiceWorker 成功时返回注册对象', async () => {
    const registration = { scope: '/' } as unknown as ServiceWorkerRegistration;
    installServiceWorker(vi.fn().mockResolvedValue(registration));

    await expect(registerServiceWorker()).resolves.toBe(registration);
  });

  it('urlBase64ToUint8Array 正确解码 base64url（含 - _ 与补位）', () => {
    expect(Array.from(urlBase64ToUint8Array('AQID'))).toEqual([1, 2, 3]);
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([251, 255]);
    expect(Array.from(urlBase64ToUint8Array('AQAB'))).toEqual([1, 0, 1]);
  });

  it('permissionState 在能力缺失时返回 unsupported', () => {
    expect(permissionState()).toBe('unsupported');

    installNotification('denied');
    expect(permissionState()).toBe('denied');
  });

  it('getExistingSubscription 无注册或无订阅时返回 null', async () => {
    installServiceWorker(vi.fn().mockResolvedValue({ pushManager: null }));
    expect(await getExistingSubscription()).toBeNull();

    const subscription = { endpoint: 'https://push.example/1' };
    installServiceWorker(
      vi.fn().mockResolvedValue({
        pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) },
      }),
    );
    await expect(getExistingSubscription()).resolves.toBe(subscription);
  });

  it('subscribePush 授权被拒时返回 null 且不订阅', async () => {
    const requestPermission = installNotification('default', vi.fn(async () => 'denied'));
    installPushManager();
    const subscribe = vi.fn();
    installServiceWorker(
      vi.fn().mockResolvedValue({ pushManager: { subscribe } }),
    );

    await expect(subscribePush('BAbc')).resolves.toBeNull();
    expect(requestPermission).toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('subscribePush 授权通过后以 applicationServerKey 订阅并返回 JSON', async () => {
    installNotification('default', vi.fn(async () => 'granted'));
    installPushManager();
    const json = {
      endpoint: 'https://push.example/1',
      expirationTime: null,
      keys: { p256dh: 'p', auth: 'a' },
    };
    const subscribe = vi.fn().mockResolvedValue({ toJSON: () => json });
    const register = vi.fn().mockResolvedValue({ pushManager: { subscribe } });
    installServiceWorker(register);

    await expect(subscribePush('AQID')).resolves.toEqual(json);
    expect(register).toHaveBeenCalledWith('/sw.js');
    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array([1, 2, 3]),
    });
  });

  it('unsubscribePush 注销既有订阅并返回 endpoint，无订阅返回 null', async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    installServiceWorker(
      vi.fn().mockResolvedValue({
        pushManager: {
          getSubscription: vi
            .fn()
            .mockResolvedValue({ endpoint: 'https://push.example/1', unsubscribe }),
        },
      }),
    );
    await expect(unsubscribePush()).resolves.toBe('https://push.example/1');
    expect(unsubscribe).toHaveBeenCalled();

    installServiceWorker(
      vi.fn().mockResolvedValue({
        pushManager: { getSubscription: vi.fn().mockResolvedValue(null) },
      }),
    );
    await expect(unsubscribePush()).resolves.toBeNull();
  });
});
