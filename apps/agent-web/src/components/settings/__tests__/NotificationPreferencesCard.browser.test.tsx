import { describe, it, expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import type { NotificationPreferencesData } from '@/graphql/types';

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn(), { loading: false }],
}));

import NotificationPreferencesCard from '../NotificationPreferencesCard';

function makePreferences(): NotificationPreferencesData {
  return {
    categories: [
      { category: 'PERMISSION_REQUEST', enabled: true },
      { category: 'ELICITATION_REQUEST', enabled: true },
      { category: 'HARNESS_LOGIN_REQUEST', enabled: true },
      { category: 'WORKFLOW_INTERVENTION', enabled: true },
      { category: 'WORKGROUP_INTERVENTION', enabled: true },
      { category: 'SESSION_COMPLETED', enabled: true },
      { category: 'SESSION_FAILED', enabled: true },
      { category: 'SESSION_DISCONNECTED', enabled: true },
      { category: 'SESSION_REVIEW_REQUESTED', enabled: true },
      { category: 'AUTOMATION_FAILED', enabled: true },
      { category: 'CLI_ATTENTION_REQUEST', enabled: true },
    ],
    quietHours: {
      enabled: true,
      startTime: '22:00',
      endTime: '08:00',
      timezone: 'Asia/Shanghai',
    },
    webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 },
  };
}

function cardElement(): HTMLElement {
  const element = document.querySelector(
    '[data-testid="notification-preferences-card"]',
  ) as HTMLElement | null;
  if (!element) throw new Error('notification preferences card not found');
  return element;
}

function saveButton(): HTMLButtonElement {
  return page.getByRole('button', { name: '保存通知偏好' }).element() as HTMLButtonElement;
}

describe('T-NTFB1 通知偏好卡片真实交互', () => {
  it('320px 窄视口下可开关、校验延迟，编辑后重拉不丢输入且无横向溢出', async () => {
    await setViewport({ width: 320, height: 900 });
    const view = await renderWithProviders(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={vi.fn()} />,
    );

    await expect.element(page.getByTestId('notification-preferences-card')).toBeVisible();
    expectNoHorizontalOverflow(cardElement());
    expectNoHorizontalOverflow(document.documentElement);

    // 事件开关 + time 输入真实交互
    await page.getByRole('switch', { name: '权限审批' }).click();
    await page.getByLabelText('免打扰开始时间').fill('23:15');
    expect((page.getByLabelText('免打扰开始时间').element() as HTMLInputElement).value).toBe('23:15');

    // 延迟越界：中文提示 + 禁用保存
    await page.getByLabelText('延迟秒数').fill('5');
    await expect.element(page.getByText('延迟秒数需在 10~600 之间')).toBeVisible();
    expect(saveButton().disabled).toBe(true);

    await page.getByLabelText('延迟秒数').fill('120');
    expect(saveButton().disabled).toBe(false);

    // 模拟后台重拉（新对象、服务端旧值）：本地编辑不被覆盖
    view.rerender(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={vi.fn()} />,
    );
    await expect.element(page.getByText('权限审批')).toBeVisible();
    expect((page.getByLabelText('免打扰开始时间').element() as HTMLInputElement).value).toBe('23:15');
    expect(
      page.getByRole('switch', { name: '权限审批' }).element().getAttribute('aria-checked'),
    ).toBe('false');
    expectNoHorizontalOverflow(document.documentElement);
  });
});
