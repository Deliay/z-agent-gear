import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/webhook-endpoint.js', () => ({
  WebhookEndpoint: {
    find: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    create: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock('../crypto.js', () => ({
  encrypt: vi.fn(() => ({ iv: 'iv', ciphertext: 'ct', tag: 'tag' })),
}));

vi.mock('./webhook-security.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./webhook-security.js')>();
  return { ...actual, assertSafeWebhookUrl: vi.fn() };
});

vi.mock('./webhook-adapter.js', () => ({
  webhookChannelAdapter: { send: vi.fn() },
}));

vi.mock('../workspace-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-context.js')>();
  return { ...actual, getWorkspaceContext: vi.fn(() => undefined) };
});

import { WebhookEndpoint } from '../../models/webhook-endpoint.js';
import { getWorkspaceContext, runWithWorkspace } from '../workspace-context.js';
import { assertSafeWebhookUrl } from './webhook-security.js';
import { WebhookEndpointService } from './webhook-service.js';

const normalContext = {
  id: 'ws-1',
  tenantId: 'tenant-1',
  type: 'normal' as const,
  role: 'developer' as const,
  readOnly: false,
  globalWorkspaceId: 'ws-global',
};
const readOnlyContext = { ...normalContext, type: 'global' as const, role: 'developer' as const, readOnly: true };

function createdDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'wh-1',
    scope: 'USER',
    userId: 'u1',
    workspaceId: null,
    tenantId: 'u1',
    name: 'hook',
    url: 'https://hook.example/path',
    eventCategories: ['PERMISSION_REQUEST'],
    enabled: true,
    secretEncrypted: { iv: 'iv', ciphertext: 'ct', tag: 'tag' },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    lastDeliveryAt: null,
    lastDeliveryStatus: null,
    toObject() {
      return { ...this };
    },
    ...overrides,
  };
}

function queryReturning(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

describe('WebhookEndpointService（T-NTG2 / API-NT19）', () => {
  const service = new WebhookEndpointService();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWorkspaceContext).mockReturnValue(undefined);
    vi.mocked(assertSafeWebhookUrl).mockResolvedValue({
      url: new URL('https://hook.example/path'),
      addresses: [{ address: '93.184.216.34', family: 4 }],
    });
  });

  it('USER 级列表仅按 userId 归属；无工作区上下文不查 WORKSPACE', async () => {
    vi.mocked(WebhookEndpoint.find).mockReturnValue(queryReturning([createdDoc()]));
    const list = await service.list('u1');
    expect(list).toHaveLength(1);
    expect(WebhookEndpoint.find).toHaveBeenCalledWith({ scope: 'USER', userId: 'u1' });
    expect(WebhookEndpoint.find).toHaveBeenCalledTimes(1);
  });

  it('工作区上下文：USER 分支带当前租户 + 追加 WORKSPACE 可见集', async () => {
    vi.mocked(getWorkspaceContext).mockReturnValue(normalContext);
    vi.mocked(WebhookEndpoint.find).mockReturnValueOnce(queryReturning([])).mockReturnValueOnce(queryReturning([]));
    await runWithWorkspace(normalContext, () => service.list('u1'));
    expect(WebhookEndpoint.find).toHaveBeenNthCalledWith(1, {
      scope: 'USER',
      userId: 'u1',
      tenantId: 'tenant-1',
    });
    expect(WebhookEndpoint.find).toHaveBeenNthCalledWith(2, {
      scope: 'WORKSPACE',
      workspaceId: 'ws-1',
      tenantId: 'tenant-1',
    });
  });

  it('创建 USER 级：URL 校验 + secret 加密 + 归属字段', async () => {
    vi.mocked(WebhookEndpoint.create).mockResolvedValue(createdDoc() as never);
    const view = await service.create('u1', {
      scope: 'USER',
      name: 'hook',
      url: 'https://hook.example/path',
      secret: 'secret-123',
      eventCategories: ['PERMISSION_REQUEST'],
    });
    expect(view).toMatchObject({ id: 'wh-1', scope: 'USER', secretSet: true });
    expect(WebhookEndpoint.create).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'USER',
        userId: 'u1',
        workspaceId: null,
        tenantId: 'u1',
        secretEncrypted: { iv: 'iv', ciphertext: 'ct', tag: 'tag' },
      }),
    );
  });

  it('创建 WORKSPACE 级：只读全局工作区拒绝（WEBHOOK_WRITE_FORBIDDEN）', async () => {
    vi.mocked(getWorkspaceContext).mockReturnValue(readOnlyContext);
    await expect(
      service.create('u1', {
        scope: 'WORKSPACE',
        name: 'hook',
        url: 'https://hook.example/path',
        secret: 'secret-123',
        eventCategories: ['PERMISSION_REQUEST'],
      }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_WRITE_FORBIDDEN' });
    expect(WebhookEndpoint.create).not.toHaveBeenCalled();
  });

  it('创建 WORKSPACE 级：无工作区上下文拒绝', async () => {
    await expect(
      service.create('u1', {
        scope: 'WORKSPACE',
        name: 'hook',
        url: 'https://hook.example/path',
        secret: 'secret-123',
        eventCategories: ['PERMISSION_REQUEST'],
      }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_WRITE_FORBIDDEN' });
  });

  it('SSRF 拦截：写入期错误码映射为 WEBHOOK_URL_FORBIDDEN', async () => {
    const forbidden = Object.assign(new Error('WEBHOOK_URL_FORBIDDEN'), {
      code: 'WEBHOOK_URL_FORBIDDEN',
    });
    vi.mocked(assertSafeWebhookUrl).mockRejectedValueOnce(forbidden);
    await expect(
      service.create('u1', {
        scope: 'USER',
        name: 'hook',
        url: 'http://10.0.0.1/p',
        secret: 'secret-123',
        eventCategories: ['PERMISSION_REQUEST'],
      }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
  });

  it('可见性不命中：update / delete 统一 WEBHOOK_ENDPOINT_NOT_FOUND（不泄露存在性）', async () => {
    vi.mocked(WebhookEndpoint.findOne).mockReturnValue(queryReturning(null));
    await expect(service.update('u1', 'wh-other', { name: 'x' })).rejects.toMatchObject({
      code: 'WEBHOOK_ENDPOINT_NOT_FOUND',
    });
    await expect(service.delete('u1', 'wh-other')).rejects.toMatchObject({
      code: 'WEBHOOK_ENDPOINT_NOT_FOUND',
    });
  });

  it('参数校验：secret 长度 / eventCategories 非空', async () => {
    await expect(
      service.create('u1', {
        scope: 'USER',
        name: 'hook',
        url: 'https://hook.example/path',
        secret: 'short',
        eventCategories: ['PERMISSION_REQUEST'],
      }),
    ).rejects.toMatchObject({ code: 'BAD_USER_INPUT' });

    await expect(
      service.create('u1', {
        scope: 'USER',
        name: 'hook',
        url: 'https://hook.example/path',
        secret: 'secret-123',
        eventCategories: [],
      }),
    ).rejects.toMatchObject({ code: 'BAD_USER_INPUT' });
  });
});
