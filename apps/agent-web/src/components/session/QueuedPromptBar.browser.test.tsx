import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { page } from 'vitest/browser';
import QueuedPromptBar from './QueuedPromptBar';
import type { QueuedPromptData } from '../../graphql/types';

function makePrompt(overrides: Partial<QueuedPromptData> = {}): QueuedPromptData {
  return {
    id: 'qp-1',
    sessionId: 'session-1',
    content: '补充一条约束说明',
    parts: [{ type: 'text', text: '补充一条约束说明' }],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('QueuedPromptBar（browser）', () => {
  it('T-PQWB2: 窄视口下超长文本 / 长文件名 / 图片占位不横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(
      <div className="w-full">
        <QueuedPromptBar
          prompts={[
            makePrompt({
              content: 'A'.repeat(600),
              parts: [
                { type: 'text', text: 'A'.repeat(600) },
                {
                  type: 'image',
                  data: null,
                  mimeType: 'image/png',
                  name: `very-long-file-name-${'x'.repeat(200)}.png`,
                  size: 482133,
                },
              ],
            }),
          ]}
        />
      </div>,
    );

    await page.getByTestId('queued-prompt-toggle').click();
    await expect.element(page.getByTestId('queued-prompt-list')).toBeVisible();

    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(page.getByTestId('queued-prompt-bar').element() as HTMLElement);
  });

  it('T-PQWB1: 展开 / 折叠真实交互闭环', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(
      <QueuedPromptBar
        prompts={[makePrompt({ id: 'a', content: '第一条' }), makePrompt({ id: 'b', content: '第二条' })]}
      />,
    );

    await expect.element(page.getByText('待发 2 条')).toBeVisible();
    await expect.element(page.getByTestId('queued-prompt-list')).not.toBeInTheDocument();

    await page.getByTestId('queued-prompt-toggle').click();
    await expect.element(page.getByTestId('queued-prompt-list')).toBeVisible();
    expect(page.getByTestId('queued-prompt-item').elements()).toHaveLength(2);

    await page.getByTestId('queued-prompt-toggle').click();
    await expect.element(page.getByTestId('queued-prompt-list')).not.toBeInTheDocument();
  });

  it('T-PQWB4: 空态不占位，恢复提示态高亮并触发操作', async () => {
    const onContinue = vi.fn();
    await setViewport('MOBILE');
    const empty = await renderWithProviders(<QueuedPromptBar prompts={[]} />);
    expect(empty.container.querySelector('[data-testid="queued-prompt-bar"]')).toBeNull();

    await renderWithProviders(
      <QueuedPromptBar
        prompts={[makePrompt()]}
        resumeHint
        onContinue={onContinue}
        onClear={vi.fn()}
      />,
    );
    const hint = page.getByTestId('queued-prompt-resume-hint');
    await expect.element(hint).toBeVisible();
    expect((hint.element() as HTMLElement).className).toContain('bg-warning/10');

    await page.getByTestId('queued-prompt-continue').click();
    expect(onContinue).toHaveBeenCalledOnce();
  });
});
