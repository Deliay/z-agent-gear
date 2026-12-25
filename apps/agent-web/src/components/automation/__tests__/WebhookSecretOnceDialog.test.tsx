import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WebhookSecretOnceDialog from '../WebhookSecretOnceDialog';

const clipboardWriteText = vi.fn().mockResolvedValue(undefined);

const TRIGGER = {
  name: '告警自动分诊',
  webhookUrl: 'https://example.com/api/webhooks/inbound/webhook-1',
  authMode: 'BEARER_TOKEN',
  signatureHeader: 'Authorization',
};

describe('WebhookSecretOnceDialog 一次性密钥展示弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWriteText },
      configurable: true,
    });
  });

  it('展示入站地址、一次性明文密钥、安全提示与 Bearer 调用示例', () => {
    render(
      <WebhookSecretOnceDialog
        open
        onOpenChange={vi.fn()}
        trigger={TRIGGER}
        webhookSecret="zag_whsec_once_secret"
      />,
    );

    expect(screen.getByTestId('webhook-secret-url')).toHaveTextContent(TRIGGER.webhookUrl);
    expect(screen.getByTestId('webhook-secret-value')).toHaveTextContent('zag_whsec_once_secret');
    expect(screen.getByTestId('webhook-secret-warning')).toHaveTextContent('密钥仅展示本次');
    expect(screen.getByTestId('webhook-secret-warning')).toHaveTextContent('关闭后将无法再次查看');
    expect(screen.getByTestId('webhook-secret-curl')).toHaveTextContent('Authorization: Bearer <密钥>');
  });

  it('HMAC 模式展示对应签名请求头与 sha256=<hex> 调用示例', () => {
    render(
      <WebhookSecretOnceDialog
        open
        onOpenChange={vi.fn()}
        trigger={{
          ...TRIGGER,
          authMode: 'HMAC_SHA256',
          signatureHeader: 'X-Hub-Signature-256',
        }}
        webhookSecret="zag_whsec_hmac"
        mode="rotate"
      />,
    );

    expect(screen.getByRole('heading', { name: 'Webhook 密钥已轮换' })).toBeInTheDocument();
    expect(screen.getByTestId('webhook-secret-curl')).toHaveTextContent(
      'X-Hub-Signature-256: sha256=<HMAC-SHA256 签名>',
    );
    expect(screen.getByTestId('webhook-secret-curl')).toHaveTextContent('curl -X POST');
  });

  it('一键复制地址与密钥分别写入剪贴板且文案切换为已复制', async () => {
    render(
      <WebhookSecretOnceDialog
        open
        onOpenChange={vi.fn()}
        trigger={TRIGGER}
        webhookSecret="zag_whsec_copy"
      />,
    );

    fireEvent.click(screen.getByTestId('webhook-secret-copy-url'));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith(TRIGGER.webhookUrl));
    expect(screen.getByTestId('webhook-secret-copy-url')).toHaveTextContent('已复制');

    fireEvent.click(screen.getByTestId('webhook-secret-copy-secret'));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith('zag_whsec_copy'));
    expect(screen.getByTestId('webhook-secret-copy-secret')).toHaveTextContent('已复制');
  });

  it('点击「我已妥善保存」关闭并通知父级清理一次性密钥', () => {
    const onOpenChange = vi.fn();
    const onAcknowledged = vi.fn();
    render(
      <WebhookSecretOnceDialog
        open
        onOpenChange={onOpenChange}
        trigger={TRIGGER}
        webhookSecret="zag_whsec_ack"
        onAcknowledged={onAcknowledged}
      />,
    );

    fireEvent.click(screen.getByTestId('webhook-secret-acknowledge'));

    expect(onAcknowledged).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
