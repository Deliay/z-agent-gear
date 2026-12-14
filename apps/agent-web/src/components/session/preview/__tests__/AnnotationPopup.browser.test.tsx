import { beforeEach, describe, expect, it } from 'vitest';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
  expectElementWithinViewport,
} from '@/test/browser';
import { AnnotationPopup } from '../AnnotationPopup';

describe('AnnotationPopup · 真实浏览器视口避让（T-POP-B1/B2）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE');
  });

  it('T-POP-B1 视口 390×844 锚点贴近底部时向上避让且完整可见', async () => {
    const screen = await renderWithProviders(
      <AnnotationPopup
        anchorLabel="贴近底部的选区"
        anchorRect={{ left: 100, top: 780, right: 200, bottom: 810, width: 100, height: 30 }}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
    const popup = screen.getByTestId('annotation-popup').element() as HTMLElement;
    const rect = popup.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
    expectElementWithinViewport(popup);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-POP-B2 长内容 + 窄视口：弹层内部滚动、按钮可达且无横向溢出', async () => {
    const screen = await renderWithProviders(
      <AnnotationPopup
        anchorLabel={'很长的锚点摘要'.repeat(20)}
        anchorRect={{ left: 280, top: 300, right: 360, bottom: 330, width: 80, height: 30 }}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
    const popup = screen.getByTestId('annotation-popup').element() as HTMLElement;
    const input = screen.getByTestId('annotation-input').element() as HTMLTextAreaElement;
    input.value = '很长的批注内容'.repeat(200);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expectElementWithinViewport(popup);
    await expect.element(screen.getByTestId('annotation-confirm')).toBeVisible();
    await expect.element(screen.getByTestId('annotation-cancel')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
