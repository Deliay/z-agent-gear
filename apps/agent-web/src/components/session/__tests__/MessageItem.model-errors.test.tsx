import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import MessageItem from '../MessageItem';

const MODEL_ERROR_CASES = [
  ['MODEL_NOT_FOUND', '当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型'],
  ['MODEL_NOT_PRICED', '当前模型尚未配置完整定价，请联系管理员补全后重试'],
  ['INSUFFICIENT_BALANCE', '账户余额不足或账户不可用，请充值或联系管理员后重试'],
  ['MODEL_UNAVAILABLE', '模型不可用，请检查模型配置后重试'],
] as const;

function errorMessage(content: string | Record<string, unknown>, type = 'error') {
  return {
    id: 'm-1',
    sessionId: 's-1',
    direction: 'output' as const,
    type,
    content,
    metadata: null,
    createdAt: '2026-12-29T00:00:00Z',
  };
}

afterEach(() => cleanup());

describe('MessageItem 托管模型错误消息中文映射（模型错误四类 × 三种载荷形态）', () => {
  it.each(MODEL_ERROR_CASES)('%s 在 HostedRunner 真实对象载荷 { text } 下映射中文提示且不改写原文', (code, expected) => {
    const content = { text: code };
    const original = JSON.stringify(content);
    const message = errorMessage(content);
    render(<MessageItem message={message} />);

    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(message.content).toEqual({ text: code });
    expect(screen.getByTestId('message-bubble')).toHaveAttribute('data-raw-content', original);
  });

  it.each(MODEL_ERROR_CASES)('%s 在 JSON 字符串载荷下映射中文提示且保留原字符串', (code, expected) => {
    const raw = JSON.stringify({ text: code });
    const message = errorMessage(raw);
    render(<MessageItem message={message} />);

    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(message.content).toBe(raw);
    expect(screen.getByTestId('message-bubble')).toHaveAttribute('data-raw-content', raw);
  });

  it.each(MODEL_ERROR_CASES)('%s 在存量纯字符串载荷下映射中文提示', (code, expected) => {
    const message = errorMessage(code);
    render(<MessageItem message={message} />);

    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(message.content).toBe(code);
    expect(screen.getByTestId('message-bubble')).toHaveAttribute('data-raw-content', code);
  });

  it('非四类错误（Bot not found/未知英文/中文错误）原样展示不套用兜底', () => {
    for (const raw of ['Bot not found', 'Something failed', '模型调用失败']) {
      const plain = render(<MessageItem message={errorMessage(raw)} />);
      expect(screen.getByText(raw)).toBeInTheDocument();
      plain.unmount();

      const asObject = render(<MessageItem message={errorMessage({ text: raw })} />);
      expect(screen.getByText(raw)).toBeInTheDocument();
      asObject.unmount();

      const asJson = render(<MessageItem message={errorMessage(JSON.stringify({ text: raw }))} />);
      expect(screen.getByText(raw)).toBeInTheDocument();
      asJson.unmount();
    }
  });

  it('原始 message.content 对象引用在渲染前后保持不变', () => {
    const content = { text: 'MODEL_NOT_FOUND' };
    const message = errorMessage(content);
    render(<MessageItem message={message} />);
    expect(message.content).toBe(content);
    expect(content).toEqual({ text: 'MODEL_NOT_FOUND' });
  });

  it('仅 error 类型消息应用模型错误映射，非 error 消息渲染路径不受影响', () => {
    const textMessage = errorMessage({ text: 'MODEL_NOT_FOUND' }, 'text');
    render(<MessageItem message={textMessage} />);
    expect(screen.getByText('MODEL_NOT_FOUND')).toBeInTheDocument();
    expect(
      screen.queryByText('当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型'),
    ).toBeNull();
    cleanup();

    const chunk = errorMessage(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '普通助手消息' },
      },
      'text',
    );
    render(<MessageItem message={chunk} />);
    expect(screen.getByText('普通助手消息')).toBeInTheDocument();
  });
});
