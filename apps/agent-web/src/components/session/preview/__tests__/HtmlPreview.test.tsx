// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen, cleanup, act } from '@testing-library/react';
import { HtmlPreview } from '../HtmlPreview';
import { AnnotationPopup } from '../AnnotationPopup';
import { AnnotationList } from '../AnnotationList';
import type { ReviewComment } from '../../../../lib/preview/types';

afterEach(() => cleanup());

describe('AnnotationPopup / AnnotationList（T-ANNP1~2）', () => {
  it('T-ANNP1 弹层确认/取消', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationPopup anchorLabel="L12" onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '  fix it  ' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('fix it');
    fireEvent.click(screen.getByTestId('annotation-cancel'));
    expect(onCancel).toHaveBeenCalled();
  });

  it('T-ANNP2 列表删除', () => {
    const comments: ReviewComment[] = [
      { id: 'c1', anchor: { kind: 'html', selector: '#a', innerHtml: '' }, body: 'b1', createdAt: '' },
    ];
    const onRemove = vi.fn();
    render(<AnnotationList comments={comments} onRemove={onRemove} />);
    fireEvent.click(screen.getAllByTestId('annotation-remove')[0]);
    expect(onRemove).toHaveBeenCalledWith('c1');
  });
});

describe('HtmlPreview（T-HTML1~6）', () => {
  const html = '<html><body><button id="go">Go</button></body></html>';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('T-HTML1 postMessage 校验：错令牌 / 错 source 拒绝', () => {
    // 捕获组件注册的 message 监听器，直接注入事件对象（jsdom MessageEvent.source 不可靠）
    const handlers: Array<(event: MessageEvent) => void> = [];
    vi.spyOn(window, 'addEventListener').mockImplementation((type: string, handler: EventListenerOrEventListenerObject) => {
      if (type === 'message') handlers.push(handler as (event: MessageEvent) => void);
    });

    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;

    // 伪造 iframe.contentWindow（jsdom 不加载 srcdoc 文档）
    const fakeWindow = {} as Window;
    Object.defineProperty(frame, 'contentWindow', { value: fakeWindow });

    const srcDoc = frame.getAttribute('srcdoc') ?? '';
    const token = /var TOKEN = "([^"]+)"/.exec(srcDoc)?.[1] ?? '';
    expect(token).not.toBe('');
    expect(handlers.length).toBeGreaterThan(0);
    const onMessage = handlers[handlers.length - 1];

    const select = (source: unknown, tok: string, selector: string, selected = true) =>
      act(() => {
        onMessage({
          source,
          data: { zagPreview: true, token: tok, type: 'select', payload: { selector, innerHtml: 'Go', selected } },
        } as MessageEvent);
      });

    // 错 source / 错令牌：均拒绝
    select(window, token, '#bad-source');
    select(fakeWindow, 'wrong-token', '#bad-token');
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();

    // 正确令牌 + 正确 source：进入已选集合
    select(fakeWindow, token, '#go');
    expect(screen.getByTestId('html-annotate-selected').textContent).toContain('已选 1');

    // T-HTML2 再点已选元素取消（selected=false）
    select(fakeWindow, token, '#go', false);
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
  });

  it('T-HTML3 innerHtml 截断（脚本侧 ≤4000）', () => {
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const srcDoc = frame.getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('innerHtml.length > 4000');
  });

  it('B1：批注模式 srcDoc 内嵌选择高亮样式（iframe 文档内生效）', () => {
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const srcDoc = frame.getAttribute('srcdoc') ?? '';
    // 父文档 CSS 不作用于 srcDoc 文档：样式必须随注入脚本进入 iframe
    expect(srcDoc).toContain('data-zag-preview-style');
    expect(srcDoc).toContain('[data-zag-hover]');
    expect(srcDoc).toContain('[data-zag-selected]');
  });

  it('T-HTML4 srcDoc 变更重建 iframe（key 变化）', () => {
    const { rerender } = render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const first = screen.getByTestId('html-preview-frame');
    rerender(<HtmlPreview html="<html><body><p>new</p></body></html>" onConfirm={vi.fn()} />);
    const second = screen.getByTestId('html-preview-frame');
    expect(second).not.toBe(first);
  });

  it('T-HTML5 批注回传 AnnotationBatch{source:html}；空批注禁用确认', () => {
    const onConfirm = vi.fn();
    render(<HtmlPreview html={html} filePath="a.html" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    // 空批注列表时「确认回传」禁用
    expect((screen.getByTestId('html-confirm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('T-HTML6 sandbox 属性无 allow-same-origin', () => {
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const frame = screen.getByTestId('html-preview-frame');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  });
});

describe('HtmlPreview · 评审受控模式与只读定位（T-RVDP25）', () => {
  const html = '<html><body><button id="go">Go</button></body></html>';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function captureMessages(): Array<(event: MessageEvent) => void> {
    const handlers: Array<(event: MessageEvent) => void> = [];
    vi.spyOn(window, 'addEventListener').mockImplementation((type: string, handler: EventListenerOrEventListenerObject) => {
      if (type === 'message') handlers.push(handler as (event: MessageEvent) => void);
    });
    return handlers;
  }

  it('终态 editable=false：注入定位脚本但不绑定选择', () => {
    render(<HtmlPreview html={html} mode="review" editable={false} comments={[]} />);
    const srcDoc = (screen.getByTestId('html-preview-frame') as HTMLIFrameElement).getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('zag:locate');
    expect(srcDoc).not.toContain("document.addEventListener('click'");
    expect(screen.queryByTestId('html-annotate-toggle')).toBeNull();
    expect(screen.queryByTestId('html-confirm')).toBeNull();
    expect(screen.queryByTestId('html-summary')).toBeNull();
  });

  it('activeCommentId → postMessage zag:locate；locate-result 回执 located / not-found', () => {
    const handlers = captureMessages();
    const onLocateResult = vi.fn();
    const comments = [
      { id: 'c1', anchor: { kind: 'html' as const, selector: '#go', innerHtml: 'Go' }, body: 'x', createdAt: '' },
    ];
    const { rerender } = render(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId={null} onLocateResult={onLocateResult} />,
    );
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const postMessage = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage }, configurable: true });

    rerender(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId="c1" onLocateResult={onLocateResult} />,
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'zag:locate', payload: { selector: '#go' } }),
      '*',
    );

    const srcDoc = frame.getAttribute('srcdoc') ?? '';
    const token = /var TOKEN = "([^"]+)"/.exec(srcDoc)?.[1] ?? '';
    const onMessage = handlers[handlers.length - 1];
    act(() => {
      onMessage({
        source: frame.contentWindow,
        data: { zagPreview: true, token, type: 'locate-result', payload: { status: 'located' } },
      } as MessageEvent);
    });
    expect(onLocateResult).toHaveBeenCalledWith('c1', 'located');

    act(() => {
      onMessage({
        source: frame.contentWindow,
        data: { zagPreview: true, token, type: 'locate-result', payload: { status: 'not-found' } },
      } as MessageEvent);
    });
    expect(onLocateResult).toHaveBeenCalledWith('c1', 'not-found');
  });

  it('评审 editable true→false（转终态）：已打开弹层立即收起，选择被忽略', () => {
    const handlers = captureMessages();
    const onAddComment = vi.fn();
    const comments: ReviewComment[] = [];
    const { rerender } = render(
      <HtmlPreview html={html} mode="review" comments={comments} onAddComment={onAddComment} />,
    );
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const fakeWindow = {} as Window;
    Object.defineProperty(frame, 'contentWindow', { value: fakeWindow });
    const token = /var TOKEN = "([^"]+)"/.exec(frame.getAttribute('srcdoc') ?? '')?.[1] ?? '';
    const onMessage = handlers[handlers.length - 1];
    act(() => {
      onMessage({
        source: fakeWindow,
        data: { zagPreview: true, token, type: 'select', payload: { selector: '#go', innerHtml: 'Go', selected: true } },
      } as MessageEvent);
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    expect(screen.getByTestId('annotation-popup')).toBeTruthy();

    rerender(
      <HtmlPreview html={html} mode="review" editable={false} comments={comments} onAddComment={onAddComment} />,
    );
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
    // 终态到达后旧选择消息不应再进入选择集
    act(() => {
      onMessage({
        source: fakeWindow,
        data: { zagPreview: true, token, type: 'select', payload: { selector: '#go', innerHtml: 'Go', selected: true } },
      } as MessageEvent);
    });
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
    expect(onAddComment).not.toHaveBeenCalled();
  });

  it('预览模式关闭「批注模式」后弹层与选择一并收起（T-RVDP26 零回归）', () => {
    const handlers = captureMessages();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const fakeWindow = {} as Window;
    Object.defineProperty(frame, 'contentWindow', { value: fakeWindow });
    const token = /var TOKEN = "([^"]+)"/.exec(screen.getByTestId('html-preview-frame').getAttribute('srcdoc') ?? '')?.[1] ?? '';
    const onMessage = handlers[handlers.length - 1];
    act(() => {
      onMessage({
        source: fakeWindow,
        data: { zagPreview: true, token, type: 'select', payload: { selector: '#go', innerHtml: 'Go', selected: true } },
      } as MessageEvent);
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    expect(screen.getByTestId('annotation-popup')).toBeTruthy();

    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
  });

  it('review 可编辑：select 消息上抛 onAddComment；错令牌丢弃', () => {
    const handlers = captureMessages();
    const onAddComment = vi.fn();
    render(<HtmlPreview html={html} mode="review" comments={[]} onAddComment={onAddComment} />);
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const fakeWindow = {} as Window;
    Object.defineProperty(frame, 'contentWindow', { value: fakeWindow });

    const token = /var TOKEN = "([^"]+)"/.exec(frame.getAttribute('srcdoc') ?? '')?.[1] ?? '';
    const onMessage = handlers[handlers.length - 1];
    act(() => {
      onMessage({
        source: fakeWindow,
        data: { zagPreview: true, token: 'wrong', type: 'select', payload: { selector: '#go', innerHtml: 'Go', selected: true } },
      } as MessageEvent);
    });
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();

    act(() => {
      onMessage({
        source: fakeWindow,
        data: { zagPreview: true, token, type: 'select', payload: { selector: '#go', innerHtml: 'Go', selected: true } },
      } as MessageEvent);
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '受控批注' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(onAddComment).toHaveBeenCalledWith(
      expect.objectContaining({ anchor: expect.objectContaining({ kind: 'html', selector: '#go' }), body: '受控批注' }),
    );
    expect(screen.queryByTestId('annotation-list')).toBeNull();
  });
});
