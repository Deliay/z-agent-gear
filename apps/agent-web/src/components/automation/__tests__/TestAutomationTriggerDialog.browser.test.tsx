import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import { DEFAULT_PRESETS, makeWebhookTrigger } from './fixtures';

const { h } = vi.hoisted(() => ({
  h: {
    useMutation: vi.fn(),
  },
}));

vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>();
  return {
    ...actual,
    useMutation: (...args: unknown[]) => h.useMutation(...args),
  };
});

import TestAutomationTriggerDialog from '../TestAutomationTriggerDialog';

describe('TestAutomationTriggerDialog 375px 真实浏览器布局', () => {
  const TEST = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    h.useMutation.mockReturnValue([TEST, { loading: false }]);
  });

  it('长样例 JSON / 长 renderedPrompt / 长去重键在 375px 下无横向溢出并展示截断提示', async () => {
    await setViewport({ width: 375, height: 900 });
    const longPrompt = `超长渲染结果${'x'.repeat(900)}\n换行片段 {{payload.title}}`;
    const longDedupeKey = `alert:${'k'.repeat(320)}`;
    TEST.mockResolvedValue({
      data: {
        testAutomationTrigger: {
          dryRun: true,
          renderedPrompt: longPrompt,
          truncated: true,
          extractedDedupeKey: longDedupeKey,
          run: null,
        },
      },
    });
    const screen = await renderWithProviders(
      <TestAutomationTriggerDialog
        open
        onOpenChange={() => undefined}
        trigger={makeWebhookTrigger()}
        presets={DEFAULT_PRESETS}
      />,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('test-automation-trigger-dialog')).toBeVisible();
    const longJson = `{"payload":"${'j'.repeat(400)}"}`;
    await screen.getByTestId('automation-test-sample-payload').fill(longJson);
    await screen.getByTestId('automation-test-preview-button').click();

    await expect
      .element(screen.getByTestId('automation-test-rendered-prompt'))
      .toHaveTextContent('超长渲染结果');
    await expect.element(screen.getByTestId('automation-test-truncated')).toBeVisible();
    expect(screen.getByTestId('automation-test-dedupe-key').element().textContent).toBe(
      longDedupeKey,
    );
    expect(TEST).toHaveBeenCalledWith({
      variables: {
        id: 'webhook-1',
        input: {
          dryRun: true,
          samplePayloadJson: longJson,
          sampleHeaders: null,
        },
      },
    });
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('test-automation-trigger-dialog').element() as HTMLElement,
    );
  });
});
