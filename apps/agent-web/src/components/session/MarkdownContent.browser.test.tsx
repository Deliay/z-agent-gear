import { describe, it, expect } from 'vitest';
import MarkdownContent from './MarkdownContent';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

const UNBREAKABLE_TOKEN = 'A'.repeat(180);
const SUPER_LONG_URL = `https://example.com/${'very-long-unbroken-segment-'.repeat(10)}endpoint`;
const LONG_INLINE_CODE = 'super_long_identifier_without_any_whitespace_'.repeat(5);

const WIDE_MARKDOWN = `
# 溢出守卫验证

${UNBREAKABLE_TOKEN}

长链接：${SUPER_LONG_URL}

行内代码：\`${LONG_INLINE_CODE}\`

| 列一 | 列二 | 列三 | 列四 | 列五 | 列六 |
| --- | --- | --- | --- | --- | --- |
| value_1_long_cell | value_2_long_cell | value_3_long_cell | value_4_long_cell | value_5_long_cell | value_6_long_cell |
`;

describe('MarkdownContent layout overflow guard (real Chromium browser)', () => {
  it('在 320px 超窄移动端视口下，超长无空格文本/长链接/行内代码/宽表格不会撑破页面与气泡容器', async () => {
    await setViewport('MOBILE_NARROW');

    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <article
          data-testid="message-panel"
          className="w-full min-w-0 rounded-xl border border-border bg-card p-3 text-sm"
        >
          <MarkdownContent content={WIDE_MARKDOWN} />
        </article>
      </div>,
      { withToaster: false },
    );

    const panel = screen.getByTestId('message-panel').element() as HTMLElement;
    await expect.element(screen.getByText('溢出守卫验证')).toBeVisible();

    // 真实浏览器 CSS 断言：整页与消息容器均不得产生横向溢出
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(panel);

    // 宽表格由自身 overflow-x-auto 容器承接滚动，而不撑破外层气泡
    const tableWrapper = panel.querySelector('table')?.parentElement as HTMLElement | null;
    expect(tableWrapper).not.toBeNull();
    expect(getComputedStyle(tableWrapper!).overflowX).toBe('auto');

    // 超长段落实际换行（scrollHeight 明显大于单行行高）
    const paragraphs = panel.querySelectorAll('p');
    const longParagraph = Array.from(paragraphs).find((p) =>
      p.textContent?.includes(UNBREAKABLE_TOKEN),
    );
    expect(longParagraph).not.toBeUndefined();
    expect(longParagraph!.getBoundingClientRect().height).toBeGreaterThan(40);
  });

  it('在桌面端窄侧栏（280px）内渲染复杂 Markdown 同样无横向溢出', async () => {
    await setViewport('DESKTOP');

    const screen = await renderWithProviders(
      <div className="flex min-h-dvh bg-background p-4">
        <aside
          data-testid="narrow-sidebar"
          className="w-[280px] min-w-0 shrink-0 rounded-lg border border-border bg-card p-3 text-sm"
        >
          <MarkdownContent content={WIDE_MARKDOWN} />
        </aside>
      </div>,
      { withToaster: false },
    );

    const sidebar = screen.getByTestId('narrow-sidebar').element() as HTMLElement;
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(sidebar);
  });
});
