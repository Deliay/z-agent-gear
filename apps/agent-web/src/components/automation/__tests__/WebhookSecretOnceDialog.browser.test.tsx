import { describe, expect, it } from 'vitest';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import WebhookSecretOnceDialog from '../WebhookSecretOnceDialog';

describe('WebhookSecretOnceDialog 375px 真实浏览器布局', () => {
  it('长 URL / 长 curl / 长密钥在 375px 下无横向溢出且一次性展示', async () => {
    await setViewport({ width: 375, height: 900 });
    const longUrl = `https://example.com/api/webhooks/inbound/${'a'.repeat(160)}?token=${'b'.repeat(60)}`;
    const longHeader = `X-${'LongHeaderSegment'.repeat(10)}`;
    const longSecret = `zag_whsec_${'s'.repeat(180)}`;
    const screen = await renderWithProviders(
      <WebhookSecretOnceDialog
        open
        onOpenChange={() => undefined}
        trigger={{
          name: `超长触发器名称${'n'.repeat(80)}`,
          webhookUrl: longUrl,
          authMode: 'BEARER_TOKEN',
          signatureHeader: longHeader,
        }}
        webhookSecret={longSecret}
      />,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('webhook-secret-once-dialog')).toBeVisible();
    expect(screen.getByTestId('webhook-secret-url').element().textContent).toBe(longUrl);
    expect(screen.getByTestId('webhook-secret-value').element().textContent).toBe(longSecret);
    expect(screen.getByTestId('webhook-secret-warning').element().textContent).toContain(
      '密钥仅展示本次',
    );
    expect(screen.getByTestId('webhook-secret-curl').element().textContent).toContain(
      longHeader,
    );
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('webhook-secret-once-dialog').element() as HTMLElement,
    );
  });
});
