import { describe, it, expect, vi, afterEach } from 'vitest';
import QRCode from 'qrcode';
import { renderWechatQrImageDataUrl } from './wechat-qr-renderer.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

afterEach(() => vi.restoreAllMocks());

describe('renderWechatQrImageDataUrl', () => {
  it('URL 字符串本地编码为 PNG data URL 且不调用网络', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const dataUrl = await renderWechatQrImageDataUrl('https://liteapp.weixin.qq.com/q/test?token=qr');
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);
    const buffer = Buffer.from(dataUrl!.split(',')[1]!, 'base64');
    expect(buffer.subarray(0, 8)).toEqual(PNG_MAGIC);
    expect(buffer.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('data:image/*;base64 透传（不重新编码）', async () => {
    const spy = vi.spyOn(QRCode, 'toDataURL');
    const passthrough = 'data:image/png;base64,AA';
    await expect(renderWechatQrImageDataUrl(passthrough)).resolves.toBe(passthrough);
    await expect(renderWechatQrImageDataUrl('  data:image/jpeg;base64,BB  ')).resolves.toBe(
      'data:image/jpeg;base64,BB',
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('空/纯空白/非字符串返回 null', async () => {
    await expect(renderWechatQrImageDataUrl('')).resolves.toBeNull();
    await expect(renderWechatQrImageDataUrl('   ')).resolves.toBeNull();
    await expect(renderWechatQrImageDataUrl(null)).resolves.toBeNull();
    await expect(renderWechatQrImageDataUrl(undefined)).resolves.toBeNull();
  });

  it('编码器抛错返回 null 不泄漏细节', async () => {
    vi.spyOn(QRCode, 'toDataURL').mockRejectedValueOnce(new Error('encoder exploded'));
    await expect(renderWechatQrImageDataUrl('https://liteapp.weixin.qq.com/q/x')).resolves.toBeNull();
  });

  it('编码参数固定 PNG/纠错等级 M/320px', async () => {
    const spy = vi.spyOn(QRCode, 'toDataURL').mockImplementation((() =>
      Promise.resolve('data:image/png;base64,CC')) as never);
    await expect(renderWechatQrImageDataUrl('qr-payload')).resolves.toBe('data:image/png;base64,CC');
    expect(spy).toHaveBeenCalledWith('qr-payload', {
      type: 'image/png',
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
    });
  });
});
