import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monacoThemeName, resetMonacoThemeSync, syncMonacoTheme } from '../monaco-theme';

function fakeMonaco() {
  const setTheme = vi.fn();
  return {
    setTheme,
    monaco: { editor: { setTheme } } as unknown as Parameters<typeof syncMonacoTheme>[0],
  };
}

async function flushMutations(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('monaco-theme (T-MIA4)', () => {
  beforeEach(() => {
    resetMonacoThemeSync();
    document.documentElement.classList.remove('dark');
  });
  afterEach(() => {
    resetMonacoThemeSync();
    document.documentElement.classList.remove('dark');
  });

  it('初始主题按 html.dark 计算', () => {
    expect(monacoThemeName()).toBe('vs');
    document.documentElement.classList.add('dark');
    expect(monacoThemeName()).toBe('vs-dark');
  });

  it('订阅时立即应用，class 变化后调用 setTheme', async () => {
    const { setTheme, monaco } = fakeMonaco();
    const unsubscribe = syncMonacoTheme(monaco);
    expect(setTheme).toHaveBeenCalledWith('vs');
    setTheme.mockClear();
    document.documentElement.classList.add('dark');
    await flushMutations();
    expect(setTheme).toHaveBeenCalledWith('vs-dark');
    setTheme.mockClear();
    document.documentElement.classList.remove('dark');
    await flushMutations();
    expect(setTheme).toHaveBeenCalledWith('vs');
    unsubscribe();
  });

  it('多订阅互不影响；最后一个解除后 observer 断开', async () => {
    const a = fakeMonaco();
    const b = fakeMonaco();
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const unsubA = syncMonacoTheme(a.monaco);
    const unsubB = syncMonacoTheme(b.monaco);
    expect(a.setTheme).toHaveBeenCalledWith('vs');
    expect(b.setTheme).toHaveBeenCalledWith('vs');
    a.setTheme.mockClear();
    b.setTheme.mockClear();
    document.documentElement.classList.add('dark');
    await flushMutations();
    expect(a.setTheme).toHaveBeenCalledWith('vs-dark');
    expect(b.setTheme).toHaveBeenCalledWith('vs-dark');

    unsubA();
    expect(disconnect).not.toHaveBeenCalled();
    a.setTheme.mockClear();
    b.setTheme.mockClear();
    document.documentElement.classList.remove('dark');
    await flushMutations();
    expect(a.setTheme).not.toHaveBeenCalled();
    expect(b.setTheme).toHaveBeenCalledWith('vs');

    unsubB();
    expect(disconnect).toHaveBeenCalledTimes(1);
    b.setTheme.mockClear();
    document.documentElement.classList.add('dark');
    await flushMutations();
    expect(b.setTheme).not.toHaveBeenCalled();
  });
});
