import { describe, it, expect } from 'vitest';
import { ImReplyService } from './im-reply-service.js';

describe('ImReplyService 脱敏兜底', () => {
  it('redact=true 仅保留阶段摘要/深链，不透出工具正文/报文', () => {
    const service = new ImReplyService(() => ({}) as never);
    const sanitize = (service as unknown as {
      sanitizeProgressOutbound: (target: unknown, text: string) => string;
    }).sanitizeProgressOutbound.bind(service);
    const out = sanitize(
      { redactSensitiveContent: true, isFinal: false },
      '工具执行完成\n代码正文：secret-token-value\n查看详情：http://localhost:5173/sessions/s1',
    );
    expect(out).toContain('http://localhost:5173/sessions/s1');
    expect(out).not.toContain('secret-token-value');
    const stripped = sanitize({ redactSensitiveContent: true, isFinal: true }, 'secret body');
    expect(stripped).not.toContain('secret body');
    expect(stripped).toBe('任务已结束');
  });

  it('redact=false 保留调用方文本（投影层仍确保仅摘要）', () => {
    const service = new ImReplyService(() => ({}) as never);
    const sanitize = (service as unknown as {
      sanitizeProgressOutbound: (target: unknown, text: string) => string;
    }).sanitizeProgressOutbound.bind(service);
    expect(sanitize({ redactSensitiveContent: false }, '正在执行工具\n查看详情：http://x')).toContain('正在执行工具');
  });
});
