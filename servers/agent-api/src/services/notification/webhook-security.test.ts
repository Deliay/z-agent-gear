import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import dns from 'node:dns';
import { config } from '../../config/index.js';
import { assertSafeWebhookUrl, getSsrfAllowlist } from './webhook-security.js';

/** T-NTH4/5：SSRF 六类地址 + 精确 host:port 白名单（PR #738 返工阻塞 2） */
describe('webhook-security', () => {
  const originalEnv = process.env.WEBHOOK_SSRF_ALLOWLIST;
  const originalNodeEnv = config.nodeEnv;

  beforeEach(() => {
    process.env.WEBHOOK_SSRF_ALLOWLIST = '127.0.0.1:18080,127.0.0.1:18081';
    config.nodeEnv = 'test';
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.WEBHOOK_SSRF_ALLOWLIST;
    else process.env.WEBHOOK_SSRF_ALLOWLIST = originalEnv;
    config.nodeEnv = originalNodeEnv;
    vi.restoreAllMocks();
  });

  it('精确白名单命中：127.0.0.1:18080 放行并返回已校验地址', async () => {
    const target = await assertSafeWebhookUrl('http://127.0.0.1:18080/p');
    expect(target.url.hostname).toBe('127.0.0.1');
    expect(target.addresses.map((entry) => entry.address)).toContain('127.0.0.1');
  });

  it('同主机未放行端口仍拒绝：127.0.0.1:18099', async () => {
    await expect(assertSafeWebhookUrl('http://127.0.0.1:18099/p')).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
  });

  it('默认端口（127.0.0.1:80）与 localhost 仍拒绝', async () => {
    await expect(assertSafeWebhookUrl('http://127.0.0.1/p')).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
    await expect(assertSafeWebhookUrl('http://localhost:18080/p')).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
  });

  it('生产环境恒忽略白名单', async () => {
    config.nodeEnv = 'production';
    await expect(assertSafeWebhookUrl('http://127.0.0.1:18080/p')).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
  });

  it.each([
    'http://10.0.0.1/p',
    'http://192.168.1.10/p',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/p',
    // IPv4-mapped / compatible / NAT64 / 6to4 绕过（PR 返工 Blocking 1）
    'http://[::ffff:127.0.0.1]/p',
    'http://[::ffff:7f00:1]/p',
    'http://[::ffff:a00:1]/p',
    'http://[::ffff:a9fe:a9fe]/latest',
    'http://[::ffff:c0a8:101]/p',
    'http://[::127.0.0.1]/p',
    'http://[::7f00:1]/p',
    'http://[64:ff9b::7f00:1]/p',
    'http://[2002:7f00:1::]/p',
    'ftp://example.com/p',
    'http://user:pass@example.com/p',
    'http://foo.internal/p',
  ])('拒绝危险地址：%s', async (url) => {
    await expect(assertSafeWebhookUrl(url)).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
  });

  it('公网 IPv6 地址放行（不误伤合法目标）', async () => {
    const target = await assertSafeWebhookUrl('http://[2606:2800:220:1:248:1893:25c8:1946]/p');
    expect(target.addresses[0]?.address).toBe('2606:2800:220:1:248:1893:25c8:1946');
  });

  it('域名解析到私网地址时拒绝（防 DNS rebinding 前置）', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '10.1.2.3', family: 4 },
    ] as never);
    await expect(assertSafeWebhookUrl('https://evil.example.com/hook')).rejects.toMatchObject({
      code: 'WEBHOOK_URL_FORBIDDEN',
    });
  });

  it('域名解析到公网地址时放行', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);
    const target = await assertSafeWebhookUrl('https://example.com/hook');
    expect(target.addresses[0]?.address).toBe('93.184.216.34');
  });

  it('白名单解析：逗号分隔 + trim + 小写', () => {
    process.env.WEBHOOK_SSRF_ALLOWLIST = ' 127.0.0.1:18080 , Example.COM:443 ';
    const set = getSsrfAllowlist();
    expect(set.has('127.0.0.1:18080')).toBe(true);
    expect(set.has('example.com:443')).toBe(true);
  });

  it('空白名单 → 无放行项', async () => {
    delete process.env.WEBHOOK_SSRF_ALLOWLIST;
    config.webhookSsrfAllowlist = '';
    await expect(assertSafeWebhookUrl('http://127.0.0.1:18080/p')).rejects.toMatchObject({ code: 'WEBHOOK_URL_FORBIDDEN' });
  });
});
