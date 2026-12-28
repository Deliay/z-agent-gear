import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { QuickPromptBar } from '../QuickPromptBar';

describe('QuickPromptBar 真实浏览器布局（browser）', () => {
  it('320px 窄视口发送快捷提示词追加回车且无横向溢出', async () => {
    await setViewport({ width: 320, height: 640 });
    const onSend = vi.fn(() => true);
    const screen = await renderWithProviders(
      <div className="w-full min-w-0 bg-background">
        <QuickPromptBar onSend={onSend} connected sessionId="s1" />
      </div>,
      { withToaster: false },
    );
    await expect.element(screen.getByTestId('quick-prompt-bar')).toBeVisible();
    await screen.getByTestId('quick-prompt-input').fill('多行\n提示词');
    expectNoHorizontalOverflow(document.documentElement);
    await screen.getByTestId('quick-prompt-send').click();
    expect(onSend).toHaveBeenCalledWith('多行\n提示词\r');
  });

  it('禁用态展示超长原因可换行且无横向溢出', async () => {
    await setViewport({ width: 320, height: 640 });
    const screen = await renderWithProviders(
      <div className="w-full min-w-0 bg-background">
        <QuickPromptBar
          onSend={vi.fn()}
          connected={false}
          disabledReason={'当前控制器不支持终端 CLI 托管，请升级控制器 ' + 'x'.repeat(300)}
        />
      </div>,
      { withToaster: false },
    );
    await expect.element(screen.getByTestId('quick-prompt-disabled-reason')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
