import { describe, expect, it } from 'vitest';
import { renderWithProviders, setViewport } from '@/test/browser';
import { MarkdownPreview } from '../MarkdownPreview';

const SOURCE = '# Title\n\nHello **world**\n';

describe('MarkdownPreview · 真实高亮注册（T-MDP-B1）', () => {
  it('CSS.highlights 仅 3 个固定名称；pending/comment 命中且无 mark 注入', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(
      <MarkdownPreview source={SOURCE} filePath="a.md" onConfirm={() => {}} />,
    );
    await screen.getByTestId('md-annotate-toggle').click();
    await expect.element(screen.getByTestId('md-content')).toBeVisible();

    expect(Array.from(CSS.highlights.keys()).sort()).toEqual([
      'zag-md-comment',
      'zag-md-locate',
      'zag-md-pending',
    ]);

    const content = screen.getByTestId('md-content').element() as HTMLElement;
    const strongText = content.querySelector('strong')!.firstChild!;
    const range = document.createRange();
    range.setStart(strongText, 0);
    range.setEnd(strongText, 5);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    content.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

    await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
    expect(CSS.highlights.get('zag-md-pending')!.size).toBe(1);

    const input = screen.getByTestId('annotation-input');
    await input.fill('高亮测试');
    await screen.getByTestId('annotation-confirm').click();
    await expect.element(screen.getByText('高亮测试')).toBeVisible();
    expect(CSS.highlights.get('zag-md-comment')!.size).toBe(1);
    expect(CSS.highlights.get('zag-md-pending')!.size).toBe(0);
    expect(content.querySelector('mark')).toBeNull();
  });
});
