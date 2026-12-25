import { afterEach, describe, expect, it, vi } from 'vitest';

const KEYS = [
  'HUMAN_NODE_NOTIFICATION_WINDOW_MS',
  'IM_WECHAT_CONTEXT_TOKEN_TTL_SECONDS',
  'IM_WECHAT_MAX_ACTIVE_POLLERS',
  'IM_HTTP_TIMEOUT_MS',
  'IM_ACTION_TOKEN_SECRET',
  'IM_SLACK_API_BASE_URL',
  'IM_FEISHU_API_BASE_URL',
  'IM_QQ_API_BASE_URL',
  'IM_WECHAT_API_BASE_URL',
  'IM_WECOM_API_BASE_URL',
  'NODE_ENV',
] as const;

const saved: Record<string, string | undefined> = {};
for (const key of KEYS) saved[key] = process.env[key];

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.resetModules();
});

describe('config IM additions', () => {
  it('applies defaults and reads strict positive integer overrides', async () => {
    for (const key of KEYS) delete process.env[key];
    vi.resetModules();
    let { config } = await import('./index.js');
    expect(config.humanNodeNotificationWindowMs).toBe(86_400_000);
    expect(config.imWechatContextTokenTtlSeconds).toBe(604_800);
    expect(config.imWechatMaxActivePollers).toBe(100);
    expect(config.imHttpTimeoutMs).toBe(10_000);
    expect(config.imActionTokenSecret).toBe('');

    process.env.HUMAN_NODE_NOTIFICATION_WINDOW_MS = '3600000';
    process.env.IM_WECHAT_CONTEXT_TOKEN_TTL_SECONDS = '60';
    process.env.IM_WECHAT_MAX_ACTIVE_POLLERS = '5';
    process.env.IM_HTTP_TIMEOUT_MS = '2000';
    process.env.IM_ACTION_TOKEN_SECRET = 'secret';
    vi.resetModules();
    ({ config } = await import('./index.js'));
    expect(config.humanNodeNotificationWindowMs).toBe(3_600_000);
    expect(config.imWechatContextTokenTtlSeconds).toBe(60);
    expect(config.imWechatMaxActivePollers).toBe(5);
    expect(config.imHttpTimeoutMs).toBe(2_000);
    expect(config.imActionTokenSecret).toBe('secret');
  });

  it('fails fast on invalid enum integer values', async () => {
    process.env.HUMAN_NODE_NOTIFICATION_WINDOW_MS = '0';
    vi.resetModules();
    await expect(import('./index.js')).rejects.toThrow('HUMAN_NODE_NOTIFICATION_WINDOW_MS');
  });

  it('uses non-production platform base URL overrides but forces official URLs in production', async () => {
    delete process.env.NODE_ENV;
    process.env.IM_SLACK_API_BASE_URL = 'http://127.0.0.1:19090/slack/';
    vi.resetModules();
    let { config } = await import('./index.js');
    expect(config.imSlackApiBaseUrl).toBe('http://127.0.0.1:19090/slack');

    process.env.NODE_ENV = 'production';
    vi.resetModules();
    ({ config } = await import('./index.js'));
    expect(config.imSlackApiBaseUrl).toBe('https://slack.com/api');
  });
});
