import { describe, it, expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import type { WebhookEndpointData } from '@/graphql/types';

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn(), { loading: false }],
}));

import NotificationWebhookCard from '../NotificationWebhookCard';

const LONG_URL = `https://hooks.example.com/${'a'.repeat(200)}/notify?token=${'b'.repeat(80)}`;

const ENDPOINT: WebhookEndpointData = {
  id: 'wh-long',
  scope: 'WORKSPACE',
  name: `超长名称-${'很长的机器人名称'.repeat(6)}`,
  url: LONG_URL,
  eventCategories: ['PERMISSION_REQUEST', 'SESSION_FAILED'],
  enabled: true,
  createdAt: '2026-12-10T08:00:00.000Z',
  lastDeliveryAt: null,
  lastDeliveryStatus: null,
  secretSet: true,
};

function cardElement(): HTMLElement {
  const element = document.querySelector('[data-testid="notification-webhook-card"]') as HTMLElement | null;
  if (!element) throw new Error('notification webhook card not found');
  return element;
}

describe('T-NTFB2 通知 Webhook 卡片窄视口布局', () => {
  it('320px 窄视口下超长名称与地址无横向溢出，正文不小于 12px', async () => {
    await setViewport({ width: 320, height: 720 });
    await renderWithProviders(
      <NotificationWebhookCard webhooks={[ENDPOINT]} onRefresh={vi.fn()} />,
    );

    await expect.element(page.getByTestId('webhook-item-wh-long')).toBeVisible();
    expectNoHorizontalOverflow(cardElement());
    expectNoHorizontalOverflow(document.documentElement);

    const urlNode = page.getByText(LONG_URL);
    await expect.element(urlNode).toBeVisible();

    const fontSize = Number.parseFloat(getComputedStyle(urlNode.element()).fontSize);
    expect(fontSize).toBeGreaterThanOrEqual(12);
  });
});
