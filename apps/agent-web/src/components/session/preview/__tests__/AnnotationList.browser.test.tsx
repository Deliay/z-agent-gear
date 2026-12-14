import { beforeEach, describe, expect, it } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { AnnotationList } from '../AnnotationList';
import type { ReviewComment } from '../../../../lib/preview/types';

function makeComments(count: number): ReviewComment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index}`,
    anchor: {
      kind: 'markdown',
      text: `超长锚点${index}-${'x'.repeat(120)}`,
      startOffset: 0,
      endOffset: 10,
    },
    body: `批注正文${index}-${'y'.repeat(160)}`,
    createdAt: '',
  }));
}

describe('AnnotationList · 限高内部滚动与溢出（T-LST-B1/B2）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE');
  });

  it('T-LST-B1 30 条批注 + 超长锚点：限高内部滚动且无横向溢出', async () => {
    const screen = await renderWithProviders(
      <AnnotationList comments={makeComments(30)} onRemove={() => {}} onUpdate={() => {}} />,
    );
    await expect.element(screen.getByTestId('annotation-list')).toBeVisible();
    const scroll = screen.getByTestId('annotation-list-scroll').element() as HTMLElement;
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    expect(scroll.clientHeight).toBeLessThanOrEqual(193);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-LST-B2 折叠/展开不撑破面板', async () => {
    const screen = await renderWithProviders(
      <AnnotationList comments={makeComments(10)} onRemove={() => {}} />,
    );
    await expect.element(screen.getByTestId('annotation-list-toggle')).toBeVisible();
    const expandedHeight = screen.getByTestId('annotation-list-section').element().getBoundingClientRect().height;
    await screen.getByTestId('annotation-list-toggle').click();
    await expect.element(screen.getByTestId('annotation-count')).toBeVisible();
    const collapsedHeight = screen.getByTestId('annotation-list-section').element().getBoundingClientRect().height;
    expect(collapsedHeight).toBeLessThan(expandedHeight);
    expectNoHorizontalOverflow(document.documentElement);
  });
});
