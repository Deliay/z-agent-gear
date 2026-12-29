import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { page } from 'vitest/browser';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import InputBox from '../InputBox';

class FakeRecognition {
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onstart: ((event: Event) => void) | null = null;
  onend: ((event: Event) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null = null;
  start() {}
  stop() {}
  abort() {}
}

function installSpeechRecognition() {
  Object.defineProperty(window, 'SpeechRecognition', {
    value: FakeRecognition,
    configurable: true,
  });
}

function islandElement(): HTMLElement {
  const element = document.querySelector('[data-testid="input-island"]') as HTMLElement | null;
  if (!element) throw new Error('input island not found');
  return element;
}

async function expandInput() {
  const textarea = page.getByRole('textbox');
  await expect.element(textarea).toBeVisible();
  await textarea.click();
}

afterEach(() => {
  Reflect.deleteProperty(window, 'SpeechRecognition');
});

describe('T-DICT15 InputBox 语音入口（browser）', () => {
  beforeEach(() => {
    localStorage.clear();
    installSpeechRecognition();
  });

  it('窄视口下展开后麦克风与录音状态条可见且不横向溢出，字号不低于 12px', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);
    await expandInput();

    const mic = page.getByTestId('dictation-start');
    await expect.element(mic).toBeVisible();
    await mic.click();

    const bar = page.getByTestId('dictation-status-bar');
    await expect.element(bar).toBeVisible();

    expectNoHorizontalOverflow(islandElement());
    expectNoHorizontalOverflow(document.documentElement);

    const barElement = document.querySelector('[data-testid="dictation-status-bar"]') as HTMLElement;
    const fontSize = Number.parseFloat(window.getComputedStyle(barElement).fontSize);
    expect(fontSize).toBeGreaterThanOrEqual(12);
  });

  it('桌面视口展开后麦克风与既有操作并排展示且无溢出', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);
    await expandInput();

    await expect.element(page.getByTestId('dictation-start')).toBeVisible();
    await expect.element(page.getByTestId('input-send')).toBeVisible();
    expectNoHorizontalOverflow(islandElement());
    expectNoHorizontalOverflow(document.documentElement);
  });
});
