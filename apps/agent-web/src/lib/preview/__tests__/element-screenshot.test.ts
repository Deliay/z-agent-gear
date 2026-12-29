// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SCREENSHOT_BYTES,
  captureElementScreenshot,
  type ElementScreenshotRenderer,
} from '../element-screenshot';

/** 生成解码后精确为 `bytes` 字节的 base64（不含 data: 前缀） */
function base64OfBytes(bytes: number): string {
  const fullGroups = Math.floor(bytes / 3);
  const remainder = bytes % 3;
  const base = 'A'.repeat(fullGroups * 4);
  if (remainder === 0) return base;
  if (remainder === 1) return `${base}AA==`;
  return `${base}AAA=`;
}

function dataUrl(mime: string, bytes: number): string {
  return `data:${mime};base64,${base64OfBytes(bytes)}`;
}

function makeDoc(): Document {
  document.body.innerHTML = '<main><button id="save" class="btn-primary">保存</button></main>';
  return document;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('element-screenshot（T-APV-SHOT1~4）', () => {
  it('T-APV-SHOT1 默认单图上限 1MB；PNG 成功且体积合规直接附带', async () => {
    expect(MAX_SCREENSHOT_BYTES).toBe(1024 * 1024);
    const doc = makeDoc();
    const renderer: ElementScreenshotRenderer = {
      toPng: vi.fn().mockResolvedValue(dataUrl('image/png', 32)),
      toJpeg: vi.fn(),
    };
    const result = await captureElementScreenshot(doc, '#save', { maxBytes: 64, renderer });
    expect(result.status).toBe('attached');
    expect(result.screenshot).toEqual({
      data: base64OfBytes(32),
      mimeType: 'image/png',
      byteLength: 32,
    });
    expect(renderer.toPng).toHaveBeenCalledWith(doc.querySelector('#save'), { pixelRatio: 1 });
    expect(renderer.toJpeg).not.toHaveBeenCalled();
  });

  it('T-APV-SHOT2 PNG 超限自动转 JPEG（0.8 → 0.65 → pixelRatio 0.75），命中即返回', async () => {
    const doc = makeDoc();
    const toJpeg = vi.fn()
      .mockResolvedValueOnce(dataUrl('image/jpeg', 80))
      .mockResolvedValueOnce(dataUrl('image/jpeg', 24));
    const renderer: ElementScreenshotRenderer = {
      toPng: vi.fn().mockResolvedValue(dataUrl('image/png', 80)),
      toJpeg,
    };
    const result = await captureElementScreenshot(doc, '#save', { maxBytes: 64, renderer });
    expect(result.status).toBe('attached');
    expect(result.screenshot).toMatchObject({ mimeType: 'image/jpeg', byteLength: 24 });
    expect(toJpeg).toHaveBeenCalledTimes(2);
    expect(toJpeg.mock.calls[0][1]).toMatchObject({ quality: 0.8, pixelRatio: 1 });
    expect(toJpeg.mock.calls[1][1]).toMatchObject({ quality: 0.65, pixelRatio: 1 });
  });

  it('T-APV-SHOT3 多轮压缩仍超 1MB 返回 too-large 且不抛错', async () => {
    const doc = makeDoc();
    const toJpeg = vi.fn().mockResolvedValue(dataUrl('image/jpeg', 80));
    const renderer: ElementScreenshotRenderer = {
      toPng: vi.fn().mockResolvedValue(dataUrl('image/png', 80)),
      toJpeg,
    };
    const result = await captureElementScreenshot(doc, '#save', { maxBytes: 64, renderer });
    expect(result).toEqual({ screenshot: null, status: 'too-large' });
    expect(toJpeg).toHaveBeenCalledTimes(3);
    expect(toJpeg.mock.calls[2][1]).toMatchObject({ quality: 0.65, pixelRatio: 0.75 });
  });

  it('T-APV-SHOT4 跨域/tainted SecurityError 优雅降级为纯文本，不抛出未捕获异常', async () => {
    const doc = makeDoc();
    const securityError = Object.assign(new Error('Failed to execute toPng'), { name: 'SecurityError' });
    const taintedRenderer: ElementScreenshotRenderer = {
      toPng: vi.fn().mockRejectedValue(securityError),
      toJpeg: vi.fn(),
    };
    await expect(captureElementScreenshot(doc, '#save', { renderer: taintedRenderer }))
      .resolves.toEqual({ screenshot: null, status: 'tainted' });

    const taintedRenderer2: ElementScreenshotRenderer = {
      toPng: vi.fn().mockRejectedValue(new Error('Canvas tainted by cross-origin data')),
      toJpeg: vi.fn(),
    };
    await expect(captureElementScreenshot(doc, '#save', { renderer: taintedRenderer2 }))
      .resolves.toEqual({ screenshot: null, status: 'tainted' });

    // html-to-image 对外链图片/字体抓取失败：元素存在但资源受限，同样归类为 tainted 降级
    const resourceRenderer: ElementScreenshotRenderer = {
      toPng: vi.fn().mockRejectedValue(new Error('Failed to fetch')),
      toJpeg: vi.fn(),
    };
    await expect(captureElementScreenshot(doc, '#save', { renderer: resourceRenderer }))
      .resolves.toEqual({ screenshot: null, status: 'tainted' });

    const resourceNamedRenderer: ElementScreenshotRenderer = {
      toPng: vi.fn().mockRejectedValue(Object.assign(new Error('Resource request failed'), { name: 'ResourceFetchError' })),
      toJpeg: vi.fn(),
    };
    await expect(captureElementScreenshot(doc, '#save', { renderer: resourceNamedRenderer }))
      .resolves.toEqual({ screenshot: null, status: 'tainted' });
  });

  it('元素不存在 / 非法 selector / 空文档安全返回 unsupported', async () => {
    const renderer: ElementScreenshotRenderer = {
      toPng: vi.fn(),
      toJpeg: vi.fn(),
    };
    await expect(captureElementScreenshot(makeDoc(), '#missing', { renderer }))
      .resolves.toEqual({ screenshot: null, status: 'unsupported' });
    await expect(captureElementScreenshot(makeDoc(), '#[[[', { renderer }))
      .resolves.toEqual({ screenshot: null, status: 'unsupported' });
    await expect(captureElementScreenshot(null, '#save', { renderer }))
      .resolves.toEqual({ screenshot: null, status: 'unsupported' });
    expect(renderer.toPng).not.toHaveBeenCalled();
  });
});
