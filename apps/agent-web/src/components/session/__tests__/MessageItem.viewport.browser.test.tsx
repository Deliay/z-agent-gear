import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import MessageItem from '../MessageItem';
import {
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

const message = {
  id: 'm1',
  sessionId: 's1',
  direction: 'input' as const,
  type: 'text' as const,
  content: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } },
  messageId: null,
  createdAt: '2026-11-05T12:00:00Z',
  metadata: JSON.stringify({
    parts: [
      { type: 'text', text: 'hello' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png', name: 'shot.png' },
    ],
  }),
};

describe('MessageItem 图片放大预览（手写浮层 · L2 real Chromium 有效视口帧）', () => {
  it('注入有效视口高度后图片 90% 等比限高并落于有效视口帧内，点击关闭', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 });
    const screen = await render(<MessageItem message={message} />);
    await screen.getByTestId('message-part-image').click();
    const zoom = screen.getByTestId('message-image-zoom');
    await expect.element(zoom).toBeVisible();
    const frame = zoom.element().querySelector('.app-overlay-frame') as HTMLElement;
    expect(frame).not.toBeNull();
    expect(getComputedStyle(frame).pointerEvents).toBe('none');
    const img = screen.getByAltText('preview').element() as HTMLElement;
    expect(getComputedStyle(img).pointerEvents).toBe('auto');
    expect(Number.parseFloat(getComputedStyle(img).maxHeight)).toBeCloseTo(432, 0);
    expectElementWithinAppViewport(img);
    expectNoHorizontalOverflow(document.documentElement);
    await page.getByAltText('preview').click();
    await expect.element(zoom).not.toBeInTheDocument();
  });

  it('窄视口托管模型错误对象载荷映射中文提示后无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const modelErrorMessage = {
      id: 'e1',
      sessionId: 's1',
      direction: 'output' as const,
      type: 'error' as const,
      content: { text: 'MODEL_NOT_FOUND' },
      metadata: null,
      createdAt: '2026-12-29T00:00:00Z',
    };
    const screen = await render(<MessageItem message={modelErrorMessage} />);
    await expect
      .element(screen.getByText('当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型'))
      .toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
