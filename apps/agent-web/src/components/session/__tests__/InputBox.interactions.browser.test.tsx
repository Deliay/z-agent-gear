import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport } from '@/test/browser';
import InputBox from '../InputBox';

async function presentationMode(): Promise<string | null> {
  return document.querySelector('[data-testid="input-box"]')?.getAttribute('data-presentation') ?? null;
}

async function expandInput() {
  const textarea = page.getByRole('textbox');
  await textarea.click();
  await expect.poll(() => presentationMode()).toBe('expanded');
}

function pointerOutside() {
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
}

async function clickOutside() {
  pointerOutside();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

describe('InputBox 内部交互守卫（browser）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T-CSC-B6 模式/模型选择 Dialog 打开与取消/确认只结束弹窗，不连带收起编辑器（无草稿也不在同手势收起）', async () => {
    await setViewport('DESKTOP');
    const onSetMode = vi.fn().mockResolvedValue(undefined);
    const onSetModel = vi.fn().mockResolvedValue(undefined);
    await renderWithProviders(
      <InputBox
        onSend={vi.fn()}
        disabled={false}
        status="idling"
        modes={[
          { id: 'code', name: 'Code' },
          { id: 'architect', name: 'Architect' },
        ]}
        currentModeId="code"
        onSetMode={onSetMode}
        availableModels={[
          { id: 'gpt-4', name: 'GPT-4', provider: 'OpenAI' },
          { id: 'claude-3', name: 'Claude 3', provider: 'Anthropic' },
        ] as never}
        currentModelId="gpt-4"
        onSetModel={onSetModel}
      />,
    );
    await expandInput();

    await page.getByRole('button', { name: /Code/ }).click();
    await expect.element(page.getByRole('heading', { name: '切换模式' })).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    await expect.element(page.getByRole('heading', { name: '切换模式' })).not.toBeInTheDocument();
    expect(await presentationMode()).toBe('expanded');

    await page.getByRole('button', { name: /Code/ }).click();
    await expect.element(page.getByRole('heading', { name: '切换模式' })).toBeVisible();
    await page.getByRole('button', { name: 'Architect' }).click();
    await page.getByRole('button', { name: '确认' }).click();
    expect(onSetMode).toHaveBeenCalledWith('architect');
    await expect.element(page.getByRole('heading', { name: '切换模式' })).not.toBeInTheDocument();
    expect(await presentationMode()).toBe('expanded');

    await page.getByRole('button', { name: /GPT-4/ }).click();
    await expect.element(page.getByRole('heading', { name: '切换模型' })).toBeVisible();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
    expect(overlay).not.toBeNull();
    overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    overlay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    overlay.click();
    await expect.element(page.getByRole('heading', { name: '切换模型' })).not.toBeInTheDocument();
    expect(await presentationMode(), 'after-overlay-close').toBe('expanded');

    await page.getByRole('button', { name: /GPT-4/ }).click();
    await expect.element(page.getByRole('heading', { name: '切换模型' })).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    expect(await presentationMode()).toBe('expanded');

    // 弹窗关闭后，下一次独立外部点击才按无草稿规则收起
    await clickOutside();
    expect(await presentationMode()).toBe('collapsed');
  });

  it('T-CSC-B7 配置项 switch 与原生 select 选择器打开/返回不误收起', async () => {
    await setViewport('DESKTOP');
    const onSetConfigOption = vi.fn().mockResolvedValue(undefined);
    await renderWithProviders(
      <InputBox
        onSend={vi.fn()}
        disabled={false}
        status="idling"
        onSetConfigOption={onSetConfigOption}
        configOptions={[
          { id: 'auto_save', name: 'Autosave', type: 'boolean', currentValue: 'false' },
          {
            id: 'thought_level',
            name: 'Thought',
            type: 'select',
            currentValue: 'low',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' },
            ],
          },
        ]}
      />,
    );
    await expandInput();

    await page.getByRole('switch').click();
    expect(onSetConfigOption).toHaveBeenCalledWith('auto_save', 'true');
    expect(await presentationMode(), 'after-switch').toBe('expanded');

    const select = page.getByRole('combobox').element() as HTMLSelectElement;
    select.focus();
    select.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await expect.poll(() => presentationMode()).toBe('expanded');
    // 原生选择器活动锁存续期间显式收起禁用
    const collapse = page.getByTestId('composer-collapse');
    await expect.element(collapse).toBeDisabled();
    const reason = page.getByTestId('composer-collapse-reason');
    await expect.element(reason).toBeVisible();
    expect(reason.element().textContent).toContain('系统选择器');
    expect(reason.element().getAttribute('role')).toBe('status');
    expect(collapse.element().getAttribute('aria-describedby')).toBe('composer-collapse-reason');
    await clickOutside();
    expect(await presentationMode(), 'after-outside-with-native-picker').toBe('expanded');

    select.value = 'high';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await expect.poll(() => onSetConfigOption).toHaveBeenCalledWith('thought_level', 'high');
    window.dispatchEvent(new Event('focus'));
    await expect.poll(() => presentationMode()).toBe('expanded');
    await clickOutside();
    await expect.poll(() => presentationMode()).toBe('collapsed');
  });

  it('T-CSC-B8 内联命令建议首次外部点击仅关闭建议且保留 / 文本，草稿存在不自动收起；Esc 优先关建议', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(
      <InputBox
        onSend={vi.fn()}
        disabled={false}
        availableCommands={[{ name: 'clear', description: 'Clear session' }]}
      />,
    );
    await expandInput();
    const textarea = page.getByRole('textbox');
    await textarea.fill('/cl');
    await expect.element(page.getByTestId('command-suggest')).toBeVisible();

    await clickOutside();
    await expect.element(page.getByTestId('command-suggest')).not.toBeInTheDocument();
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('/cl');
    expect(await presentationMode()).toBe('expanded');

    // 草稿存在：再次外部点击仍不收起
    await clickOutside();
    expect(await presentationMode()).toBe('expanded');

    // 重新输入命令以再次打开建议浮层（先清空避免同值 fill 不触发变更）
    await textarea.fill('');
    await textarea.fill('/cl');
    await expect.element(page.getByTestId('command-suggest')).toBeVisible();
    const el = textarea.element() as HTMLTextAreaElement;
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect.element(page.getByTestId('command-suggest')).not.toBeInTheDocument();
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('/cl');
    expect(await presentationMode()).toBe('expanded');
  });

  it('T-CSC-B9 图片文件选择器锁覆盖取消/返回，IME 组合输入、草稿外部点击均不误收起', async () => {
    await setViewport('DESKTOP');
    const inputClickSpy = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);
    await expandInput();

    // 文件选择器打开期间锁定展开
    await page.getByTestId('prompt-image-add').click();
    expect(inputClickSpy).toHaveBeenCalled();
    await clickOutside();
    expect(await presentationMode()).toBe('expanded');
    // 窗口重新聚焦返回后释放锁
    window.dispatchEvent(new Event('focus'));
    await expect.poll(() => presentationMode()).toBe('expanded');
    await clickOutside();
    await expect.poll(() => presentationMode()).toBe('collapsed');

    // IME 组合输入期间不收起
    await expandInput();
    const textarea = page.getByRole('textbox');
    const el = textarea.element() as HTMLTextAreaElement;
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await clickOutside();
    expect(await presentationMode()).toBe('expanded');
    await expect.element(page.getByTestId('composer-collapse')).toBeDisabled();
    const imeReason = page.getByTestId('composer-collapse-reason');
    await expect.element(imeReason).toBeVisible();
    expect(imeReason.element().textContent).toContain('输入法');
    expect(imeReason.element().getAttribute('role')).toBe('status');
    expect(document.querySelector('[data-testid="composer-collapse"]')?.getAttribute('aria-describedby')).toBe(
      'composer-collapse-reason',
    );
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await expect.element(page.getByTestId('composer-collapse')).not.toBeDisabled();
    await expect.poll(() => page.getByTestId('composer-collapse-reason').query()).toBeNull();

    // 草稿存在：外部点击不收起；Esc 有草稿保持展开
    await textarea.fill('草稿内容');
    await clickOutside();
    expect(await presentationMode()).toBe('expanded');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await presentationMode()).toBe('expanded');
  });

  it('T-CSC-B29 提交 pending 期间打开模式弹窗，成功回包不收起；关闭弹窗后外部点击才收起', async () => {
    await setViewport('DESKTOP');
    let resolveSend: (value: void) => void = () => {};
    const onSend = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    await renderWithProviders(
      <InputBox
        onSend={onSend}
        disabled={false}
        status="idling"
        modes={[{ id: 'code', name: 'Code' }]}
        currentModeId="code"
        onSetMode={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await expandInput();
    const textarea = page.getByRole('textbox');
    await textarea.fill('pending send');
    await page.getByTestId('input-send').click();
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('');

    await page.getByRole('button', { name: /Code/ }).click();
    await expect.element(page.getByRole('heading', { name: '切换模式' })).toBeVisible();
    resolveSend();
    await expect.poll(() => presentationMode()).toBe('expanded');
    await expect.element(page.getByRole('heading', { name: '切换模式' })).toBeVisible();

    await page.getByRole('button', { name: '取消' }).click();
    await expect.element(page.getByRole('heading', { name: '切换模式' })).not.toBeInTheDocument();
    expect(await presentationMode()).toBe('expanded');
    await clickOutside();
    await expect.poll(() => presentationMode()).toBe('collapsed');
  });

  it('T-CSC-B28 提交 pending 期间点击外部折叠后返回失败，回填文本并恢复展开', async () => {
    await setViewport('DESKTOP');
    let resolveSend: (value: boolean) => void = () => {};
    const onSend = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSend = resolve;
        }),
    );
    await renderWithProviders(<InputBox onSend={onSend} disabled={false} sessionId="s1" />);
    await expandInput();
    const textarea = page.getByRole('textbox');
    await textarea.fill('失败保留文本');
    await page.getByTestId('input-send').click();
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('');

    // pending 期间无草稿，点击外部折叠
    await clickOutside();
    await expect.poll(() => presentationMode()).toBe('collapsed');

    resolveSend(false);
    await expect
      .poll(() => (textarea.element() as HTMLTextAreaElement).value)
      .toBe('失败保留文本');
    await expect.poll(() => presentationMode()).toBe('expanded');
    expect(page.getByTestId('composer-draft-summary').query()).toBeNull();
    await expect.element(textarea).toBeVisible();
  });
});
