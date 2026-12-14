// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { HtmlPreview } from '../HtmlPreview';
import { logger } from '../../../../lib/logger';
import type { ReviewComment } from '../../../../lib/preview/types';

function parseToken(srcDoc: string): string {
  const match = /var TOKEN = ("(?:\\.|[^"\\])*");/.exec(srcDoc);
  return match ? JSON.parse(match[1]) as string : '';
}

function setupMessageCapture() {
  const handlers: Array<(event: MessageEvent) => void> = [];
  const originalAdd = window.addEventListener.bind(window);
  const originalRemove = window.removeEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === 'message') {
      handlers.push(listener as (event: MessageEvent) => void);
      return;
    }
    originalAdd(type, listener, options);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    if (type === 'message') {
      const index = handlers.indexOf(listener as (event: MessageEvent) => void);
      if (index >= 0) handlers.splice(index, 1);
      return;
    }
    originalRemove(type, listener, options);
  });
  return { handlers };
}

function attachFrame() {
  const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
  const postMessage = vi.fn();
  const fakeWindow = { postMessage } as unknown as Window;
  Object.defineProperty(frame, 'contentWindow', { value: fakeWindow, configurable: true });
  const srcDoc = frame.getAttribute('srcdoc') ?? '';
  return { frame, fakeWindow, postMessage, token: parseToken(srcDoc), srcDoc };
}

function sendEnvelope(
  handlers: Array<(event: MessageEvent) => void>,
  source: Window,
  token: string,
  type: string,
  payload?: unknown,
  extra: Record<string, unknown> = {},
) {
  const handler = handlers[handlers.length - 1];
  expect(handler).toBeTruthy();
  act(() => {
    handler({
      source,
      data: { zagPreview: true, v: 1, token, type, ...(payload !== undefined ? { payload } : {}), ...extra },
    } as MessageEvent);
  });
}

function ready(handlers: Array<(event: MessageEvent) => void>, source: Window, token: string) {
  sendEnvelope(handlers, source, token, 'zag:ready', {
    capabilities: { annotate: true, locate: true, highlight: false },
  });
}

const html = '<html><body><button id="go">Go</button></body></html>';

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HtmlPreview · 协议 v1 预览链路（T-HTML1~6 / T-HTP1~8）', () => {
  it('T-HTML1/T-HTML2 来源与令牌校验；重复点击由父级权威 toggle，忽略子侧 selected', () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();
    const selectPayload = (selected: boolean) => ({
      selector: '#go', innerHtml: 'Go', truncated: false, selected, rect: { x: 0, y: 0, width: 10, height: 10 },
    });

    sendEnvelope(handlers, window, token, 'zag:select', selectPayload(true));
    sendEnvelope(handlers, fakeWindow, 'wrong-token', 'zag:select', selectPayload(true));
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', selectPayload(true));
    expect(screen.getByTestId('html-annotate-selected').textContent).toContain('已选 1');

    // 子侧仍乐观上报 selected=true，父级按自身集合 toggle 取消
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', selectPayload(true));
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
  });

  it('T-HTML3/B1/T-HTML6 始终注入空闲样式与运行时；sandbox 无 allow-same-origin', () => {
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const frame = screen.getByTestId('html-preview-frame') as HTMLIFrameElement;
    const srcDoc = frame.getAttribute('srcdoc') ?? '';
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(srcDoc).toContain('data-zag-preview-style');
    expect(srcDoc).toContain('[data-zag-selected]');
    expect(srcDoc).toContain('[data-zag-annotated]');
    expect(srcDoc).toContain('var MODE = { annotate: false, locate: false }');
  });

  it('T-HTML4/T-HTP2 html 变更换新 token/key，旧 token 消息被丢弃', () => {
    const { handlers } = setupMessageCapture();
    const { rerender } = render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const first = attachFrame();
    rerender(<HtmlPreview html="<html><body><p>new</p></body></html>" onConfirm={vi.fn()} />);
    const second = attachFrame();
    expect(second.frame).not.toBe(first.frame);
    expect(second.token).not.toBe(first.token);

    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    sendEnvelope(handlers, second.fakeWindow, first.token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
  });

  it('T-HTML5 批注回传 AnnotationBatch{source:html}；空批注禁用确认', async () => {
    const { handlers } = setupMessageCapture();
    const onConfirm = vi.fn();
    render(<HtmlPreview html={html} filePath="a.html" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();
    expect((screen.getByTestId('html-confirm') as HTMLButtonElement).disabled).toBe(true);

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '改按钮' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    fireEvent.click(screen.getByTestId('html-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({
      target: { source: 'html', filePath: 'a.html' },
      comments: [expect.objectContaining({
        anchor: { kind: 'html', selector: '#go', innerHtml: 'Go' },
        body: '改按钮',
      })],
    });
  });

  it('T-HTP1 切换批注模式不重建 iframe、不改变 srcDoc，仅发送 zag:setMode', () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const first = attachFrame();
    ready(handlers, first.fakeWindow, first.token);
    const beforeSrc = first.frame.getAttribute('srcdoc');
    const callsBefore = first.postMessage.mock.calls.length;

    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const after = attachFrame();
    expect(after.frame).toBe(first.frame);
    expect(after.frame.getAttribute('srcdoc')).toBe(beforeSrc);
    const newCalls = first.postMessage.mock.calls.slice(callsBefore).map((call) => call[0] as { type: string; payload?: Record<string, unknown> });
    expect(newCalls.some((call) => call.type === 'zag:setMode' && call.payload?.annotate === true)).toBe(true);
  });

  it('T-HTP3 ready 前命令入队，ready 后按序冲刷', () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const { fakeWindow, token, postMessage } = attachFrame();
    expect(postMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    expect(postMessage).not.toHaveBeenCalled();

    ready(handlers, fakeWindow, token);
    expect(postMessage.mock.calls.length).toBeGreaterThan(0);
    const types = postMessage.mock.calls.map((call) => (call[0] as { type: string }).type);
    expect(types).toContain('zag:setMode');
    expect(types).toContain('zag:syncHighlights');
  });

  it('T-HTP4 已批注元素再次选中只影响本次选择，不改 annotated 高亮', () => {
    const { handlers } = setupMessageCapture();
    const comments: ReviewComment[] = [
      { id: 'c1', anchor: { kind: 'html', selector: '#go', innerHtml: 'Go' }, body: 'x', createdAt: '' },
    ];
    render(<HtmlPreview html={html} mode="review" comments={comments} onAddComment={vi.fn()} />);
    const { fakeWindow, token, postMessage } = attachFrame();
    ready(handlers, fakeWindow, token);
    postMessage.mockClear();

    const payload = {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    };
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', payload);
    expect(screen.getByTestId('html-annotate-selected').textContent).toContain('已选 1');
    const sync1 = postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: { selected: string[]; annotated: string[] } })
      .filter((env) => env.type === 'zag:syncHighlights')
      .at(-1);
    expect(sync1?.payload).toEqual({ selected: ['#go'], annotated: ['#go'] });

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', { ...payload, selected: false });
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
    const sync2 = postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: { selected: string[]; annotated: string[] } })
      .filter((env) => env.type === 'zag:syncHighlights')
      .at(-1);
    expect(sync2?.payload).toEqual({ selected: [], annotated: ['#go'] });
  });

  it('T-PROTO2/码点：非法 rect 仍接受选择；4000 个 emoji innerHtml 合法，4001 拒绝', async () => {
    const { handlers } = setupMessageCapture();
    const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go',
      innerHtml: '😀'.repeat(4000),
      truncated: true,
      selected: true,
      rect: { x: 'bad', y: NaN, width: -1, height: 10 },
    });
    expect(toastSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('html-annotate-selected').textContent).toContain('已选 1');

    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: 'emoji 批注' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(screen.getByTestId('annotation-item')).toBeTruthy();

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go',
      innerHtml: '😀'.repeat(4001),
      truncated: false,
      selected: true,
      rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    expect(toastSpy).toHaveBeenCalledWith('该元素暂不支持批注');
  });

  it('T-HTP5 selector-invalid 与超限 select → toast + warn，不入选中集', () => {
    const { handlers } = setupMessageCapture();
    const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();

    sendEnvelope(handlers, fakeWindow, token, 'zag:selector-invalid', { reason: 'round-trip-mismatch' });
    expect(toastSpy).toHaveBeenCalledWith('该元素暂不支持批注');
    expect(warnSpy).toHaveBeenCalled();

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'a'.repeat(4001), truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
    expect(toastSpy).toHaveBeenCalledTimes(2);
  });

  it('T-HTP6 确认追加/取消/删除发送 clearSelection + syncHighlights 且集合一致', async () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token, postMessage } = attachFrame();
    ready(handlers, fakeWindow, token);
    postMessage.mockClear();

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '条目' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    const envelopes = postMessage.mock.calls.map((call) => call[0] as { type: string; payload?: unknown });
    expect(envelopes.some((env) => env.type === 'zag:clearSelection')).toBe(true);
    expect(envelopes.filter((env) => env.type === 'zag:syncHighlights').at(-1)?.payload)
      .toEqual({ selected: [], annotated: ['#go'] });

    fireEvent.click(screen.getByTestId('annotation-remove'));
    const afterRemove = postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: unknown })
      .filter((env) => env.type === 'zag:syncHighlights')
      .at(-1);
    expect(afterRemove?.payload).toEqual({ selected: [], annotated: [] });
  });

  it('T-HTP 内容变化后 ready 前点击列表定位：先 setMode 再冲刷队列，最终 located', async () => {
    const { handlers } = setupMessageCapture();
    const { rerender } = render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const first = attachFrame();
    ready(handlers, first.fakeWindow, first.token);
    sendEnvelope(handlers, first.fakeWindow, first.token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '待定位' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    rerender(<HtmlPreview html={'<html><body><button id="go">Go2</button></body></html>'} onConfirm={vi.fn()} />);
    const second = attachFrame();
    second.postMessage.mockClear();
    // 新 iframe 尚未 ready 时点击列表定位 → 命令入队
    fireEvent.click(screen.getByTestId('annotation-locate'));
    expect(second.postMessage).not.toHaveBeenCalled();

    ready(handlers, second.fakeWindow, second.token);
    const envelopes = second.postMessage.mock.calls.map((call) => call[0] as {
      type: string;
      payload?: { selector?: string; requestId?: string; locate?: boolean; annotate?: boolean };
    });
    const setModeIndex = envelopes.findIndex((env) => env.type === 'zag:setMode' && env.payload?.locate === true);
    const locateIndex = envelopes.findIndex((env) => env.type === 'zag:locate');
    expect(setModeIndex).toBeGreaterThanOrEqual(0);
    expect(locateIndex).toBeGreaterThan(setModeIndex);
    const locate = envelopes[locateIndex];
    expect(locate.payload?.selector).toBe('#go');

    sendEnvelope(handlers, second.fakeWindow, second.token, 'zag:locate-result', {
      requestId: locate.payload!.requestId!,
      status: 'located',
    });
    await waitFor(() => expect(screen.queryByTestId('annotation-locate-failed')).toBeNull());
  });

  it('T-HTP 弹层锚定使用最近选中元素矩形；iframe 内滚动事件后失效回退', async () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { frame, fakeWindow, token } = attachFrame();
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 50, right: 500, bottom: 350, width: 400, height: 300, x: 100, y: 50, toJSON: () => ({}),
    } as DOMRect);
    Object.defineProperty(frame, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(frame, 'clientHeight', { value: 300, configurable: true });
    ready(handlers, fakeWindow, token);

    const rect = (left: number, top: number, width: number, height: number) => ({
      left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}),
    }) as DOMRect;
    const toggleButton = screen.getByTestId('html-annotate-toggle');
    vi.spyOn(toggleButton, 'getBoundingClientRect').mockReturnValue(rect(10, 10, 50, 20));

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go',
      innerHtml: 'Go',
      truncated: false,
      selected: true,
      rect: { x: 20, y: 30, width: 100, height: 20 },
    });
    const selectedButton = screen.getByTestId('html-annotate-selected');
    const selectedRectSpy = vi.spyOn(selectedButton, 'getBoundingClientRect').mockReturnValue(rect(300, 200, 80, 30));
    // 优先级 1：触发按钮（批注已选 N）矩形，而非 toggle 按钮
    fireEvent.click(selectedButton);
    const firstPopup = await screen.findByTestId('annotation-popup');
    expect(firstPopup.style.left).toBe('300px');
    expect(firstPopup.style.top).toBe('238px');
    fireEvent.click(screen.getByTestId('annotation-cancel'));

    // 优先级 2：触发按钮矩形不可用时使用最近有效选中元素矩形
    selectedRectSpy.mockReturnValue(rect(0, 0, 0, 0));
    fireEvent.click(selectedButton);
    const secondPopup = await screen.findByTestId('annotation-popup');
    expect(secondPopup.style.left).toBe('120px');
    expect(secondPopup.style.top).toBe('108px');
    fireEvent.click(screen.getByTestId('annotation-cancel'));

    // 子文档内滚动 → 过期矩形失效，回退 toggle 缺省矩形
    sendEnvelope(handlers, fakeWindow, token, 'zag:scroll', {});
    fireEvent.click(selectedButton);
    const thirdPopup = await screen.findByTestId('annotation-popup');
    expect(thirdPopup.style.left).toBe('10px');
    expect(thirdPopup.style.top).toBe('38px');
    fireEvent.click(screen.getByTestId('annotation-cancel'));
  });

  it('T-HTP8 就绪超时仅交互需求启动；超时提示并禁用批注，迟到 ready 自动恢复', () => {
    vi.useFakeTimers();
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const { frame, fakeWindow, token, postMessage } = attachFrame();

    fireEvent.load(frame);
    // 纯只读预览 load 不发送 ping，也不启动超时
    expect(postMessage.mock.calls.map((call) => (call[0] as { type: string }).type)).not.toContain('zag:ping');
    act(() => { vi.advanceTimersByTime(1600); });
    expect(screen.queryByTestId('html-not-ready')).toBeNull();

    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    // 用户尝试进入批注模式：直接绕过队列发出 zag:ping（不是只入队）
    expect(postMessage.mock.calls.map((call) => (call[0] as { type: string }).type)).toContain('zag:ping');
    act(() => { vi.advanceTimersByTime(1600); });
    expect(screen.getByTestId('html-not-ready').textContent).toContain('预览未就绪');
    expect((screen.getByTestId('html-annotate-toggle') as HTMLButtonElement).disabled).toBe(true);

    ready(handlers, fakeWindow, token);
    expect(screen.queryByTestId('html-not-ready')).toBeNull();
    expect((screen.getByTestId('html-annotate-toggle') as HTMLButtonElement).disabled).toBe(false);
  });

  it('T-HTP8b load/toggle 立即直发 zag:ping；ready 回执清除超时并先 setMode 再冲刷队列', () => {
    vi.useFakeTimers();
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const { frame, fakeWindow, token, postMessage } = attachFrame();

    fireEvent.load(frame);
    expect(postMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    expect(postMessage.mock.calls.map((call) => (call[0] as { type: string }).type)).toContain('zag:ping');

    ready(handlers, fakeWindow, token);
    const envelopes = postMessage.mock.calls.map((call) => call[0] as {
      type: string;
      payload?: { annotate?: boolean };
    });
    const pingIndex = envelopes.findIndex((env) => env.type === 'zag:ping');
    const setModeIndex = envelopes.findIndex((env) => env.type === 'zag:setMode' && env.payload?.annotate === true);
    expect(pingIndex).toBeGreaterThanOrEqual(0);
    expect(setModeIndex).toBeGreaterThan(pingIndex);
    expect(envelopes.some((env) => env.type === 'zag:syncHighlights')).toBe(true);

    act(() => { vi.advanceTimersByTime(1600); });
    expect(screen.queryByTestId('html-not-ready')).toBeNull();
    expect(screen.getByTestId('html-confirm')).toBeTruthy();
  });

  it('T-HTP8c 评审态首帧 load 即直发 zag:ping；ready 回执后清除超时', () => {
    vi.useFakeTimers();
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} mode="review" editable={false} comments={[]} />);
    const { frame, fakeWindow, token, postMessage } = attachFrame();

    fireEvent.load(frame);
    expect(postMessage.mock.calls.map((call) => (call[0] as { type: string }).type)).toContain('zag:ping');

    ready(handlers, fakeWindow, token);
    const envelopes = postMessage.mock.calls.map((call) => call[0] as {
      type: string;
      payload?: { locate?: boolean };
    });
    expect(envelopes.some((env) => env.type === 'zag:setMode' && env.payload?.locate === true)).toBe(true);

    act(() => { vi.advanceTimersByTime(1600); });
    expect(screen.queryByTestId('html-not-ready')).toBeNull();
  });

  it('T-HTP 弹层打开期间取消末次选中 → 弹层立即收起无残留', async () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();
    ready(handlers, fakeWindow, token);
    const payload = {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    };
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', payload);
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', { ...payload, selected: false });
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
  });

  it('T-HTP 弹层取消/确认追加/关闭批注模式后焦点回到预览容器', async () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    const root = screen.getByTestId('html-preview');
    expect(root.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();
    ready(handlers, fakeWindow, token);
    const payload = {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    };
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', payload);
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.click(screen.getByTestId('annotation-cancel'));
    expect(document.activeElement).toBe(root);

    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '焦点归还' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(document.activeElement).toBe(root);

    // 关闭批注模式（弹层打开时）焦点回到预览容器
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', payload);
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    expect(document.activeElement).toBe(root);
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
  });

  it('T-HTP7/T-HTP9 预览批注模式列表定位：发 zag:locate 带 requestId，回执 located 成功', async () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token, postMessage } = attachFrame();
    ready(handlers, fakeWindow, token);

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '定位' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    postMessage.mockClear();
    fireEvent.click(screen.getByTestId('annotation-locate'));
    const locateCall = postMessage.mock.calls
      .map((call) => call[0] as { type: string; requestId?: string; payload?: { selector: string; requestId: string } })
      .find((env) => env.type === 'zag:locate');
    expect(locateCall?.payload?.selector).toBe('#go');
    expect(locateCall?.payload?.requestId).toBeTruthy();

    sendEnvelope(handlers, fakeWindow, token, 'zag:locate-result', {
      requestId: locateCall!.payload!.requestId,
      status: 'located',
    });
    await waitFor(() => expect(screen.queryByTestId('annotation-locate-failed')).toBeNull());
  });

  it('T-HTP10 在途定位在内容变化时被解析为 not-found，不永久挂起', async () => {
    const { handlers } = setupMessageCapture();
    const view = render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const first = attachFrame();
    ready(handlers, first.fakeWindow, first.token);
    sendEnvelope(handlers, first.fakeWindow, first.token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '在途' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    fireEvent.click(screen.getByTestId('annotation-locate'));
    expect(screen.queryByTestId('annotation-locate-failed')).toBeNull();

    view.rerender(<HtmlPreview html={'<html><body><button id="go">Go2</button></body></html>'} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化'));
  });

  it('T-HTP10 定位回执 not-found / 超时 → 条目标记「位置已变化」，删除后清理', async () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token, postMessage } = attachFrame();
    ready(handlers, fakeWindow, token);
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '失败定位' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    postMessage.mockClear();
    fireEvent.click(screen.getByTestId('annotation-locate'));
    const locateCall = postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: { requestId: string } })
      .find((env) => env.type === 'zag:locate');
    sendEnvelope(handlers, fakeWindow, token, 'zag:locate-result', {
      requestId: locateCall!.payload!.requestId,
      status: 'not-found',
    });
    await waitFor(() => expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化'));
    fireEvent.click(screen.getByTestId('annotation-remove'));
    expect(screen.queryByTestId('annotation-locate-failed')).toBeNull();
  });
});

describe('HtmlPreview · 评审受控模式与只读定位（T-RVDP25 回归）', () => {
  it('终态 editable=false：注入定位运行时，不绑定选择事件，无开关/确认/总体意见', () => {
    render(<HtmlPreview html={html} mode="review" editable={false} comments={[]} />);
    const srcDoc = (screen.getByTestId('html-preview-frame') as HTMLIFrameElement).getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('zag:locate');
    expect(srcDoc).not.toContain("document.addEventListener('click'");
    expect(screen.queryByTestId('html-annotate-toggle')).toBeNull();
    expect(screen.queryByTestId('html-confirm')).toBeNull();
    expect(screen.queryByTestId('html-summary')).toBeNull();
  });

  it('受控 activeCommentId 在内容刷新后自动重放定位，并在新回执后收敛', async () => {
    const { handlers } = setupMessageCapture();
    const onLocateResult = vi.fn();
    const comments = [
      { id: 'c1', anchor: { kind: 'html' as const, selector: '#go', innerHtml: 'Go' }, body: 'x', createdAt: '' },
    ];
    const { rerender } = render(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId="c1" onLocateResult={onLocateResult} />,
    );
    const first = attachFrame();
    ready(handlers, first.fakeWindow, first.token);
    const firstLocate = first.postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: { requestId: string } })
      .find((env) => env.type === 'zag:locate');
    expect(firstLocate).toBeTruthy();
    sendEnvelope(handlers, first.fakeWindow, first.token, 'zag:locate-result', {
      requestId: firstLocate!.payload!.requestId,
      status: 'located',
    });
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));

    rerender(
      <HtmlPreview
        html={'<html><body><button id="go">Go2</button></body></html>'}
        mode="review"
        comments={comments}
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    const second = attachFrame();
    ready(handlers, second.fakeWindow, second.token);
    const secondLocate = second.postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: { requestId: string; selector: string } })
      .find((env) => env.type === 'zag:locate');
    expect(secondLocate?.payload?.selector).toBe('#go');
    sendEnvelope(handlers, second.fakeWindow, second.token, 'zag:locate-result', {
      requestId: secondLocate!.payload!.requestId,
      status: 'located',
    });
    await waitFor(() => expect(onLocateResult).toHaveBeenLastCalledWith('c1', 'located'));
  });

  it('activeCommentId → postMessage zag:locate；locate-result 回执 located / not-found', async () => {
    const { handlers } = setupMessageCapture();
    const onLocateResult = vi.fn();
    const comments = [
      { id: 'c1', anchor: { kind: 'html' as const, selector: '#go', innerHtml: 'Go' }, body: 'x', createdAt: '' },
    ];
    const { rerender } = render(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId={null} onLocateResult={onLocateResult} />,
    );
    const { fakeWindow, token, postMessage } = attachFrame();
    ready(handlers, fakeWindow, token);
    postMessage.mockClear();

    rerender(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId="c1" onLocateResult={onLocateResult} />,
    );
    const locateCall = postMessage.mock.calls
      .map((call) => call[0] as { type: string; requestId?: string; payload?: { selector: string; requestId: string } })
      .find((env) => env.type === 'zag:locate');
    expect(locateCall?.payload?.selector).toBe('#go');

    sendEnvelope(handlers, fakeWindow, token, 'zag:locate-result', {
      requestId: locateCall!.payload!.requestId,
      status: 'located',
    });
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));

    rerender(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId={null} onLocateResult={onLocateResult} />,
    );
    postMessage.mockClear();
    rerender(
      <HtmlPreview html={html} mode="review" comments={comments} activeCommentId="c1" onLocateResult={onLocateResult} />,
    );
    const secondCall = postMessage.mock.calls
      .map((call) => call[0] as { type: string; payload?: { requestId: string } })
      .find((env) => env.type === 'zag:locate');
    sendEnvelope(handlers, fakeWindow, token, 'zag:locate-result', {
      requestId: secondCall!.payload!.requestId,
      status: 'not-found',
    });
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'not-found'));
  });

  it('评审 editable true→false（转终态）：已打开弹层立即收起，选择被忽略并发送清理命令', () => {
    const { handlers } = setupMessageCapture();
    const onAddComment = vi.fn();
    const view = render(<HtmlPreview html={html} mode="review" comments={[]} onAddComment={onAddComment} />);
    const { fakeWindow, token, postMessage } = attachFrame();
    ready(handlers, fakeWindow, token);
    const selectPayload = {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    };
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', selectPayload);
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    expect(screen.getByTestId('annotation-popup')).toBeTruthy();
    postMessage.mockClear();

    view.rerender(<HtmlPreview html={html} mode="review" editable={false} comments={[]} onAddComment={onAddComment} />);
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('html-preview'));
    const commands = postMessage.mock.calls.map((call) => (call[0] as { type: string }).type);
    expect(commands).toContain('zag:clearSelection');
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', selectPayload);
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
    expect(onAddComment).not.toHaveBeenCalled();
  });

  it('预览模式关闭「批注模式」后弹层与选择一并收起', () => {
    const { handlers } = setupMessageCapture();
    render(<HtmlPreview html={html} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    const { fakeWindow, token } = attachFrame();
    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    expect(screen.getByTestId('annotation-popup')).toBeTruthy();
    fireEvent.click(screen.getByTestId('html-annotate-toggle'));
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();
  });

  it('review 可编辑：select 消息上抛 onAddComment；错令牌丢弃', async () => {
    const { handlers } = setupMessageCapture();
    const onAddComment = vi.fn();
    render(<HtmlPreview html={html} mode="review" comments={[]} onAddComment={onAddComment} />);
    const { fakeWindow, token } = attachFrame();
    ready(handlers, fakeWindow, token);

    sendEnvelope(handlers, fakeWindow, 'wrong', 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    expect(screen.queryByTestId('html-annotate-selected')).toBeNull();

    sendEnvelope(handlers, fakeWindow, token, 'zag:select', {
      selector: '#go', innerHtml: 'Go', truncated: false, selected: true, rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    fireEvent.click(screen.getByTestId('html-annotate-selected'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '受控批注' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(onAddComment).toHaveBeenCalledWith(
      expect.objectContaining({ anchor: expect.objectContaining({ kind: 'html', selector: '#go' }), body: '受控批注' }),
    );
    expect(screen.queryByTestId('annotation-list')).toBeNull();
  });
});
