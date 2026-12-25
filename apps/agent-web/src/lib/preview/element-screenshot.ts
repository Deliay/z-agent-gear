import type { AppElementScreenshot, AppScreenshotStatus } from './types';

/**
 * 应用预览元素局部截图服务（提案 TD4 / 裁决 C2、C9）。
 *
 * - 父窗口按需动态 `import('html-to-image')`，严禁进入首屏主 bundle；
 * - 先 PNG（pixelRatio=1）；超 1MB 转 JPEG（质量 0.8 → 0.65），必要时降 pixelRatio 0.75；
 * - 跨域/tainted/超限一律优雅降级为纯文本，不抛错阻断拾取与批注。
 */

export const MAX_SCREENSHOT_BYTES = 1024 * 1024;

export interface ElementScreenshotRenderer {
  toPng: (node: HTMLElement, options?: Record<string, unknown>) => Promise<string>;
  toJpeg: (node: HTMLElement, options?: Record<string, unknown>) => Promise<string>;
}

export interface CaptureElementScreenshotOptions {
  maxBytes?: number;
  /** 测试注入 seam（缺省动态 import html-to-image） */
  renderer?: ElementScreenshotRenderer;
}

export interface ElementScreenshotResult {
  screenshot: AppElementScreenshot | null;
  status: AppScreenshotStatus;
}

function estimateBase64Bytes(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (clean.length === 0) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function parseDataUrl(dataUrl: string, fallbackMime: 'image/png' | 'image/jpeg'): AppElementScreenshot {
  const comma = dataUrl.indexOf(',');
  const header = comma >= 0 ? dataUrl.slice(0, comma) : '';
  const encoded = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
  const mimeType = (mimeMatch?.[1]?.toLowerCase() === 'image/jpeg' ? 'image/jpeg' : mimeMatch ? 'image/png' : fallbackMime) as
    | 'image/png'
    | 'image/jpeg';
  return {
    data: encoded,
    mimeType,
    byteLength: estimateBase64Bytes(encoded),
  };
}

function isTaintedError(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    name === 'SecurityError'
    || name === 'ResourceFetchError'
    || /tainted|securityerror|security error|cross-origin|insecure|failed to fetch|networkerror|network error|resource request failed|resourcefetch|load error|fetch.*fail/i.test(
      message,
    )
  );
}

async function loadRenderer(custom?: ElementScreenshotRenderer): Promise<ElementScreenshotRenderer> {
  if (custom) return custom;
  // 动态 import 独立分包：仅用户确认收藏元素批注时按需加载
  const module = await import('html-to-image');
  return {
    toPng: (node, options) => module.toPng(node, options),
    toJpeg: (node, options) => module.toJpeg(node, options),
  };
}

function toResult(screenshot: AppElementScreenshot, maxBytes: number): ElementScreenshotResult {
  if (screenshot.byteLength > maxBytes) return { screenshot: null, status: 'too-large' };
  return { screenshot, status: 'attached' };
}

export async function captureElementScreenshot(
  doc: Document | null | undefined,
  selector: string,
  options: CaptureElementScreenshotOptions = {},
): Promise<ElementScreenshotResult> {
  const maxBytes = options.maxBytes ?? MAX_SCREENSHOT_BYTES;
  if (!doc || !selector) return { screenshot: null, status: 'unsupported' };

  let element: Element | null;
  try {
    element = doc.querySelector(selector);
  } catch {
    return { screenshot: null, status: 'unsupported' };
  }
  if (!element || element.nodeType !== 1) return { screenshot: null, status: 'unsupported' };
  // 跨 realm 安全：同源 iframe 的节点属于 iframe realm，`instanceof Element` 会误判为 false
  const node = element as HTMLElement;

  let renderer: ElementScreenshotRenderer;
  try {
    renderer = await loadRenderer(options.renderer);
  } catch {
    return { screenshot: null, status: 'unsupported' };
  }

  const attempts: Array<() => Promise<{ dataUrl: string; mime: 'image/png' | 'image/jpeg' }>> = [
    async () => ({ dataUrl: await renderer.toPng(node, { pixelRatio: 1 }), mime: 'image/png' }),
    async () => ({ dataUrl: await renderer.toJpeg(node, { quality: 0.8, pixelRatio: 1 }), mime: 'image/jpeg' }),
    async () => ({ dataUrl: await renderer.toJpeg(node, { quality: 0.65, pixelRatio: 1 }), mime: 'image/jpeg' }),
    async () => ({
      dataUrl: await renderer.toJpeg(node, { quality: 0.65, pixelRatio: 0.75 }),
      mime: 'image/jpeg',
    }),
  ];

  let last: AppElementScreenshot | null = null;
  try {
    for (const attempt of attempts) {
      const { dataUrl, mime } = await attempt();
      const parsed = parseDataUrl(dataUrl, mime);
      last = parsed;
      if (parsed.byteLength <= maxBytes) {
        return toResult(parsed, maxBytes);
      }
    }
  } catch (error) {
    if (isTaintedError(error)) return { screenshot: null, status: 'tainted' };
    return { screenshot: null, status: 'unsupported' };
  }
  return { screenshot: null, status: last ? 'too-large' : 'unsupported' };
}
