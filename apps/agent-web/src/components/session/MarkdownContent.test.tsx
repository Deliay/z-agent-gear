import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import MarkdownContent from './MarkdownContent';

const renderMock = vi.fn();

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: (...args: unknown[]) => renderMock(...args),
  },
}));

describe('MarkdownContent 窄面板溢出防护', () => {
  beforeEach(() => {
    renderMock.mockResolvedValue({ svg: '<svg data-testid="mermaid-svg"></svg>' });
  });

  it('GFM 表格包裹横向滚动容器，单元格可断词', () => {
    const { container } = render(
      <MarkdownContent content={'| 列A | 列B |\n| --- | --- |\n| 很长的值'.repeat(1) + 'x'.repeat(200) + ' | y |'} />,
    );
    const wrapper = container.querySelector('div.overflow-x-auto');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.querySelector('table')).toBeTruthy();
    const td = container.querySelector('td')!;
    expect(td.className).toContain('break-words');
  });

  it('行内 code 可断行（长路径/URL/token 不撑破容器）', () => {
    const { container } = render(<MarkdownContent content={`see \`${'a'.repeat(200)}\``} />);
    const code = container.querySelector('code')!;
    expect(code.className).toContain('break-all');
    // 行内代码不属于代码块工具栏
    expect(container.querySelector('[data-testid="code-block"]')).toBeNull();
  });

  it('链接可断行且新窗口打开', () => {
    const { container } = render(
      <MarkdownContent content={`[link](https://example.com/${'p'.repeat(200)})`} />,
    );
    const a = container.querySelector('a')!;
    expect(a.className).toContain('break-all');
    expect(a.getAttribute('target')).toBe('_blank');
  });

  it('带语言围栏代码块渲染 CodeBlock 工具栏与语言标签', () => {
    render(<MarkdownContent content={'```typescript\nconst a = 1;\n```'} />);

    expect(screen.getByTestId('code-block')).toBeDefined();
    expect(screen.getByTestId('code-block-language').textContent).toBe('typescript');
    expect(screen.getByRole('button', { name: '复制代码' })).toBeDefined();
  });

  it('无语言围栏代码块同样有工具栏，语言显示 text', () => {
    render(<MarkdownContent content={'```\nplain code\n```'} />);

    expect(screen.getByTestId('code-block')).toBeDefined();
    expect(screen.getByTestId('code-block-language').textContent).toBe('text');
    expect(screen.getByRole('button', { name: '复制代码' })).toBeDefined();
  });

  it('mermaid 围栏代码块分流到 MermaidBlock', async () => {
    render(<MarkdownContent content={'```mermaid\ngraph TD; A-->B;\n```'} />);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-block').querySelector('svg')).toBeTruthy();
    });
    expect(screen.queryByTestId('code-block')).toBeNull();
  });

  it('mermaid 语言名大小写不敏感 (M-4)', async () => {
    render(<MarkdownContent content={'```Mermaid\ngraph TD; A-->B;\n```'} />);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-block')).toBeDefined();
    });
    expect(screen.queryByTestId('code-block')).toBeNull();
  });

  it('c++ 语言名不被正则截断 (M-4)', () => {
    render(<MarkdownContent content={'```c++\nint main();\n```'} />);

    expect(screen.getByTestId('code-block-language').textContent).toBe('c++');
  });

  it('T-MDC1/T-MDC5 annotate 段落注入 data-sourcepos，预览模式零输出且无 node 泄漏', () => {
    const { container, rerender } = render(<MarkdownContent content={'Hello **world**'} annotate />);
    const p = container.querySelector('p[data-sourcepos]');
    expect(p).toBeTruthy();
    expect(container.querySelector('[node]')).toBeNull();
    expect(container.querySelector('strong[data-sourcepos]')).toBeTruthy();

    rerender(<MarkdownContent content={'Hello **world**'} />);
    expect(container.querySelector('[data-sourcepos]')).toBeNull();
    expect(container.querySelector('[node]')).toBeNull();
  });

  it('T-MDC2/T-MDC3 围栏代码块（有/无语言）外层包装带 data-sourcepos', () => {
    const { container, rerender } = render(
      <MarkdownContent content={'```typescript\nconst a = 1;\n```'} annotate />,
    );
    const wrapper = container.querySelector('div[data-sourcepos]');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.querySelector('[data-testid="code-block"]')).toBeTruthy();
    expect(screen.queryByText('typescript')).toBeTruthy();
    expect(container.querySelector('[node]')).toBeNull();

    rerender(<MarkdownContent content={'```\nplain code\n```'} annotate />);
    expect(container.querySelector('div[data-sourcepos] [data-testid="code-block"]')).toBeTruthy();
    expect(screen.getByTestId('code-block-language').textContent).toBe('text');
  });

  it('T-MDC4 mermaid 源码块外层带 data-sourcepos', async () => {
    render(<MarkdownContent content={'```mermaid\ngraph TD; A-->B;\n```'} annotate />);
    await waitFor(() => expect(screen.getByTestId('mermaid-block')).toBeDefined());
    const wrapper = screen.getByTestId('mermaid-block').closest('[data-sourcepos]');
    expect(wrapper).toBeTruthy();
  });

  it('渲染编辑级 Markdown 元素（h1-h6、blockquote、hr、del、GFM checkbox）', () => {
    const md = [
      '# 一级标题',
      '## 二级标题',
      '### 三级标题',
      '> 引用段落',
      '---',
      '~~删除线~~',
      '- [x] 已完成任务',
      '- [ ] 待办任务',
    ].join('\n\n');
    const { container } = render(<MarkdownContent content={md} />);

    expect(container.querySelector('h1')?.className).toContain('text-xl');
    expect(container.querySelector('h2')?.className).toContain('text-lg');
    expect(container.querySelector('h3')?.className).toContain('text-base');
    expect(container.querySelector('blockquote')?.className).toContain('border-primary');
    expect(container.querySelector('hr')).toBeTruthy();
    expect(container.querySelector('del')?.className).toContain('text-muted-foreground');
    const checkboxes = container.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(false);
  });
});
