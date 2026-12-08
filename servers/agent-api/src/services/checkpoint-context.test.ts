import { describe, it, expect } from 'vitest';
import { assembleCheckpointContext, extractMessageText, CHECKPOINT_CONTEXT_MAX_CHARS } from './checkpoint-context.js';

function msg(id: string, direction: 'input' | 'output', text: string) {
  return {
    id,
    direction,
    type: 'text',
    content: { sessionUpdate: direction === 'input' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text } },
    createdAt: new Date(),
  };
}

describe('checkpoint-context 前序轮次上下文装配（T-CKS7~8）', () => {
  it('T-CKS7 按时间升序装配 user/assistant 文本', () => {
    const result = assembleCheckpointContext([
      msg('1', 'input', 'first question'),
      msg('2', 'output', 'first answer'),
      msg('3', 'input', 'second question'),
    ]);
    expect(result.text).toBe('User: first question\nAssistant: first answer\nUser: second question');
    expect(result.truncated).toBe(false);
    expect(result.includedMessageIds).toEqual(['1', '2', '3']);
  });

  it('T-CKS7b 空内容/非文本消息跳过', () => {
    const result = assembleCheckpointContext([
      { id: '1', direction: 'input', content: { sessionUpdate: 'tool_call' } },
      { id: '2', direction: 'input', content: '' },
      msg('3', 'output', 'answer'),
    ]);
    expect(result.text).toBe('Assistant: answer');
    expect(result.includedMessageIds).toEqual(['3']);
  });

  it('T-CKS8 超限从最旧轮次截断（保留最近轮次）', () => {
    const big = 'x'.repeat(40_000);
    const result = assembleCheckpointContext([
      msg('old', 'input', big),
      msg('mid', 'output', 'middle'),
      msg('new', 'input', 'latest'),
    ]);
    expect(result.truncated).toBe(true);
    expect(result.text.endsWith('latest')).toBe(true);
    expect(result.includedMessageIds).not.toContain('old');
    expect(result.text.length).toBeLessThanOrEqual(CHECKPOINT_CONTEXT_MAX_CHARS);
  });

  it('extractMessageText 兼容纯字符串与嵌套 content', () => {
    expect(extractMessageText('plain')).toBe('plain');
    expect(extractMessageText({ content: 'flat' })).toBe('flat');
    expect(extractMessageText({ content: { type: 'text', text: 'nested' } })).toBe('nested');
    expect(extractMessageText({ content: { type: 'image', data: 'x' } })).toBe('');
  });
});
