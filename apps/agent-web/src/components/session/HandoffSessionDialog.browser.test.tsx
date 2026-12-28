import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import HandoffSessionDialog from './HandoffSessionDialog';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import { GET_ACP_CAPABILITIES, GET_ACP_SERVER_OPTIONS } from '../../graphql/queries';

const LONG_HARNESS = 'extremely-long-harness-name-without-any-breakpoints-for-overflow-guard';

const mocks = [
  {
    request: { query: GET_ACP_CAPABILITIES, variables: { controllerId: 'ctrl-1' } },
    result: {
      data: {
        acpCapabilities: [
          { type: 'opencode', available: true, version: '1.0.0', checkedAt: null },
          { type: LONG_HARNESS, available: true, version: '2026.12.10', checkedAt: null },
        ],
      },
    },
  },
  {
    request: {
      query: GET_ACP_SERVER_OPTIONS,
      variables: { controllerId: 'ctrl-1', acpServerType: LONG_HARNESS },
    },
    result: {
      data: {
        acpServerOptions: {
          modes: [{ id: 'very-long-mode-id-without-breakpoints', name: '非常长的模式名称用于横向溢出守卫', description: null }],
          models: [{ id: 'very-long-model-id-without-breakpoints', name: '非常长的模型名称用于横向溢出守卫', provider: 'provider' }],
          currentModeId: null,
          currentModelId: null,
          probedAt: null,
        },
      },
    },
  },
];

describe('HandoffSessionDialog（L2 real Chromium 布局守卫 T-HOFWB1）', () => {
  it('窄视口 + 超长 Harness 名 + 满额无空格备注无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const screen = await renderWithProviders(
      <HandoffSessionDialog
        controllerId="ctrl-1"
        sourceSessionId="session-1"
        sourceAcpServerType="opencode"
        onClose={vi.fn()}
        onHandoff={vi.fn().mockResolvedValue(undefined)}
      />,
      { mocks },
    );

    await expect.element(screen.getByTestId('handoff-dialog')).toBeVisible();
    await expect.element(screen.getByTestId('handoff-target')).toBeVisible();

    await page.getByTestId('handoff-note').fill('x'.repeat(2000));
    await expect.element(screen.getByTestId('handoff-note-counter')).toHaveTextContent('2000 / 2,000');

    expectNoHorizontalOverflow(document.documentElement);

    const card = screen.getByTestId('handoff-dialog').element() as HTMLElement;
    expect(card.className).toContain('max-h-app-viewport-inset');
    expect(getComputedStyle(card).overflowY).toBe('auto');
    expect(card.getBoundingClientRect().height).toBeLessThanOrEqual(window.innerHeight);
  });
  it('注入软键盘覆盖帧与 offsetTop 时抽屉式弹窗落于有效视口帧内且关闭/取消可点', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const onClose = vi.fn();
    const screen = await renderWithProviders(
      <HandoffSessionDialog
        controllerId="ctrl-1"
        sourceSessionId="session-1"
        sourceAcpServerType="opencode"
        onClose={onClose}
        onHandoff={vi.fn().mockResolvedValue(undefined)}
      />,
      { mocks },
    );
    const dialog = screen.getByTestId('handoff-dialog');
    await expect.element(dialog).toBeVisible();
    const card = dialog.element() as HTMLElement;
    expect(card.className).toContain('max-h-app-viewport-inset');
    expectElementWithinAppViewport(card);
    expect(card.scrollHeight).toBeGreaterThanOrEqual(card.clientHeight);
    expectNoHorizontalOverflow(document.documentElement);
    const closeButton = screen.getByRole('button', { name: '关闭' });
    expectElementWithinAppViewport(closeButton.element() as HTMLElement);
    await closeButton.click();
    expect(onClose).toHaveBeenCalled();
  });
});
