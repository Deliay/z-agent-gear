import { act, renderHook } from '@testing-library/react';
import type { RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useComposerPresentation } from '../useComposerPresentation';

interface HookProps {
  sessionId?: string;
  disabled?: boolean;
  text?: string;
  parts?: Array<{ id: string; type?: string }>;
  commandSuggestOpen?: boolean;
  dictationActive?: boolean;
  onDismissOverlay?: () => void;
}

let container: HTMLDivElement;
let textarea: HTMLTextAreaElement;
let innerButton: HTMLButtonElement;
let outside: HTMLButtonElement;

function makeContainerRef(el: HTMLDivElement): RefObject<HTMLElement | null> {
  return { current: el } as RefObject<HTMLElement | null>;
}

function setupDom() {
  container = document.createElement('div');
  container.dataset.testid = 'composer-domain';
  textarea = document.createElement('textarea');
  innerButton = document.createElement('button');
  innerButton.type = 'button';
  innerButton.textContent = '内部按钮';
  container.appendChild(textarea);
  container.appendChild(innerButton);
  outside = document.createElement('button');
  outside.type = 'button';
  outside.textContent = '外部';
  document.body.appendChild(container);
  document.body.appendChild(outside);
}

function renderComposer(initial: HookProps = {}) {
  const onDismissOverlay = initial.onDismissOverlay ?? vi.fn();
  const props: Required<Omit<HookProps, 'sessionId'>> & { sessionId?: string } = {
    sessionId: initial.sessionId,
    disabled: initial.disabled ?? false,
    text: initial.text ?? '',
    parts: initial.parts ?? [],
    commandSuggestOpen: initial.commandSuggestOpen ?? false,
    dictationActive: initial.dictationActive ?? false,
    onDismissOverlay,
  };
  const hook = renderHook(
    (p: typeof props) =>
      useComposerPresentation({
        sessionId: p.sessionId,
        disabled: p.disabled,
        text: p.text,
        parts: p.parts,
        containerRef: makeContainerRef(container),
        commandSuggestOpen: p.commandSuggestOpen,
        dictationActive: p.dictationActive,
        onDismissOverlay: p.onDismissOverlay,
        getTextarea: () => textarea,
      }),
    { initialProps: props },
  );
  return { ...hook, onDismissOverlay, props };
}

beforeEach(() => {
  setupDom();
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true });
});

afterEach(() => {
  container.remove();
  outside.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('useComposerPresentation', () => {
  it('T-CSC-HOOK5 默认折叠、聚焦展开、显式收起；草稿摘要派生', () => {
    const { result, rerender, props } = renderComposer({
      text: '第一行草稿\n第二行',
      parts: [{ id: 'p1', type: 'text' }],
    });
    expect(result.current.mode).toBe('collapsed');
    expect(result.current.draftSummary.hasText).toBe(true);
    expect(result.current.draftSummary.textPreview).toBe('第一行草稿');
    expect(result.current.draftSummary.partCount).toBe(1);

    act(() => result.current.expand());
    expect(result.current.mode).toBe('expanded');

    act(() => result.current.collapse());
    expect(result.current.mode).toBe('collapsed');

    // 无草稿时显式收起释放焦点
    rerender({ ...props, text: '', parts: [] });
    act(() => result.current.expand());
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    act(() => result.current.collapse());
    expect(result.current.mode).toBe('collapsed');
    expect(document.activeElement).not.toBe(textarea);
  });

  it('T-CSC-HOOK6 disabled 固定折叠且拒绝展开；disabled=true 收敛并保留草稿摘要', () => {
    const { result, rerender, props } = renderComposer({ disabled: true });
    act(() => result.current.expand());
    expect(result.current.mode).toBe('collapsed');

    rerender({ ...props, disabled: false });
    act(() => result.current.expand());
    expect(result.current.mode).toBe('expanded');
    rerender({ ...props, disabled: true, text: '保留草稿' });
    expect(result.current.mode).toBe('collapsed');
    expect(result.current.draftSummary.hasText).toBe(true);
  });

  it('T-CSC-HOOK7 内部 pointerdown 不收起；外部 pointerdown 无草稿收起并释放焦点，有草稿保持展开', () => {
    const { result, rerender, props } = renderComposer();
    act(() => result.current.expand());
    textarea.focus();
    expect(result.current.mode).toBe('expanded');

    act(() => {
      innerButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(result.current.mode).toBe('expanded');

    act(() => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(result.current.mode).toBe('collapsed');
    expect(document.activeElement).not.toBe(textarea);

    rerender({ ...props, text: '有草稿' });
    act(() => result.current.expand());
    act(() => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(result.current.mode).toBe('expanded');
  });

  it('T-CSC-HOOK8 命令建议/模态弹窗浮层优先消费本次手势，不连带收起；下一次独立外部手势才按草稿规则', () => {
    const onDismissOverlay = vi.fn();
    const { result, rerender, props } = renderComposer({
      commandSuggestOpen: true,
      onDismissOverlay,
    });
    act(() => result.current.expand());

    act(() => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(onDismissOverlay).toHaveBeenCalledTimes(1);
    expect(result.current.mode).toBe('expanded');

    // 命令建议关闭后，下一次独立外部点击（无草稿）收起
    rerender({ ...props, commandSuggestOpen: false });
    act(() => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(result.current.mode).toBe('collapsed');

    // 注册内部模态弹窗（如模式/模型选择 Dialog）锁定展开
    act(() => result.current.setOverlayOpen('mode', true));
    act(() => result.current.expand());
    act(() => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(result.current.mode).toBe('expanded');
    expect(result.current.canCollapse).toBe(false);
    expect(result.current.collapseDisabledReason).toContain('选择弹窗');
    act(() => result.current.setOverlayOpen('mode', false));
    expect(result.current.canCollapse).toBe(true);
  });

  it('T-CSC-HOOK9 focusout 微任务稳定判定：内部焦点迁移不收起，有草稿不收起，无草稿 Tab 离开收起', async () => {
    const { result, rerender, props } = renderComposer();
    act(() => result.current.expand());
    textarea.focus();

    await act(async () => {
      innerButton.focus();
      await Promise.resolve();
    });
    expect(result.current.mode).toBe('expanded');

    await act(async () => {
      textarea.focus();
      textarea.blur();
      await Promise.resolve();
    });
    expect(result.current.mode).toBe('collapsed');

    rerender({ ...props, text: '键盘草稿' });
    act(() => result.current.expand());
    await act(async () => {
      textarea.focus();
      textarea.blur();
      await Promise.resolve();
    });
    expect(result.current.mode).toBe('expanded');
  });

  it('T-CSC-HOOK10 IME/语音/原生选择器锁阻止自动与显式收起，锁释放后可收起', () => {
    const { result, rerender, props } = renderComposer();
    act(() => result.current.expand());

    act(() => result.current.setComposing(true));
    act(() => result.current.collapse());
    expect(result.current.mode).toBe('expanded');
    act(() => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(result.current.mode).toBe('expanded');
    act(() => result.current.setComposing(false));

    act(() => result.current.setNativePickerActive(true));
    act(() => result.current.collapse());
    expect(result.current.mode).toBe('expanded');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(result.current.canCollapse).toBe(true);

    rerender({ ...props, dictationActive: true });
    act(() => result.current.collapse());
    expect(result.current.mode).toBe('expanded');
    expect(result.current.collapseDisabledReason).toContain('语音');
    rerender({ ...props, dictationActive: false });
    act(() => result.current.collapse());
    expect(result.current.mode).toBe('collapsed');
  });

  it('T-CSC-HOOK11 提交成功清空收敛、失败保持展开、回填/会话切换/禁用事件映射', () => {
    const { result, rerender, props } = renderComposer({ sessionId: 's1' });
    act(() => result.current.expand());
    act(() => result.current.notifySubmitSettled({ clearedSubmittedContent: true, hasNewDraft: true }));
    expect(result.current.mode).toBe('expanded');
    act(() => result.current.notifySubmitSettled({ clearedSubmittedContent: true, hasNewDraft: false }));
    expect(result.current.mode).toBe('collapsed');

    act(() => result.current.notifyRefillOrPartInjected());
    expect(result.current.mode).toBe('expanded');

    rerender({ ...props, sessionId: 's2' });
    expect(result.current.mode).toBe('collapsed');

    rerender({ ...props, sessionId: 's2', disabled: true });
    act(() => result.current.notifyRefillOrPartInjected());
    expect(result.current.mode).toBe('collapsed');
  });

  it('T-CSC-HOOK11b notifySubmitSettled 忽略同步关闭的命令建议锁但保留最新模态弹窗锁', () => {
    const { result } = renderComposer({ commandSuggestOpen: true });
    act(() => result.current.expand());
    act(() => result.current.setOverlayOpen('mode', true));
    act(() =>
      result.current.notifySubmitSettled(
        { clearedSubmittedContent: true, hasNewDraft: false },
        { commandSuggestClosedBySubmit: true },
      ),
    );
    expect(result.current.mode).toBe('expanded');

    act(() => result.current.setOverlayOpen('mode', false));
    act(() =>
      result.current.notifySubmitSettled(
        { clearedSubmittedContent: true, hasNewDraft: false },
        { commandSuggestClosedBySubmit: true },
      ),
    );
    expect(result.current.mode).toBe('collapsed');
  });

  it('T-CSC-HOOK12 显式收起时焦点已移到按钮仍保存 textarea 选区，摘要展开恢复焦点与选区；Esc 优先关闭浮层', () => {
    const onDismissOverlay = vi.fn();
    const { result, rerender, props } = renderComposer({
      onDismissOverlay,
      text: 'abcdef',
    });
    act(() => result.current.expandAndFocus());
    textarea.value = 'abcdef';
    textarea.setSelectionRange(2, 4);
    // 模拟点击「收起」按钮：焦点先移到内部按钮，activeElement 已不是 textarea
    innerButton.focus();
    expect(document.activeElement).toBe(innerButton);

    act(() => result.current.collapse());
    expect(result.current.mode).toBe('collapsed');

    // 摘要条展开：恢复焦点与选区
    act(() => result.current.expandAndFocus());
    expect(result.current.mode).toBe('expanded');
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(2);
    expect(textarea.selectionEnd).toBe(4);

    // Esc 无草稿路径：releaseFocus 也从 textarea 快照选区并恢复
    rerender({ ...props, text: '', commandSuggestOpen: false });
    textarea.value = 'abcdef';
    textarea.focus();
    textarea.setSelectionRange(1, 3);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(result.current.mode).toBe('collapsed');
    act(() => result.current.expandAndFocus());
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(1);
    expect(textarea.selectionEnd).toBe(3);

    // 浮层打开时 Esc 仅关闭浮层
    rerender({ ...props, commandSuggestOpen: true });
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onDismissOverlay).toHaveBeenCalledTimes(1);
    expect(result.current.mode).toBe('expanded');
  });
});
