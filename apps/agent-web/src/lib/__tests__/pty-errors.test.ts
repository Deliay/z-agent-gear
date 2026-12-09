import { describe, expect, it } from 'vitest';
import {
  PTY_ERROR_MESSAGES,
  ptyErrorMessage,
  ptyExitLabel,
  ptyExitReasonMessage,
  ptyTokenErrorMessage,
} from '../pty-errors';

describe('pty-errors 文案单一出处', () => {
  it('契约错误码逐码映射，未知码回落通用文案', () => {
    for (const code of Object.keys(PTY_ERROR_MESSAGES)) {
      expect(ptyErrorMessage(code)).toBe(PTY_ERROR_MESSAGES[code as keyof typeof PTY_ERROR_MESSAGES]);
    }
    expect(ptyErrorMessage('UNKNOWN_CODE')).toBe('终端连接异常，请重试');
    expect(ptyErrorMessage(null)).toBe('终端连接异常，请重试');
  });

  it('退出原因映射：idle/session/controller，自然退出返回 null', () => {
    expect(ptyExitReasonMessage('idle_timeout')).toContain('长时间无输入');
    expect(ptyExitReasonMessage('session_ended')).toContain('会话已结束');
    expect(ptyExitReasonMessage('controller_disconnected')).toContain('控制器连接已断开');
    expect(ptyExitReasonMessage(undefined)).toBeNull();
  });

  it('令牌签发 GraphQL 错误逐字映射（白名单外遮蔽）', () => {
    expect(ptyTokenErrorMessage(new Error('session is ended'))).toBe('会话已结束，无法开启终端');
    expect(ptyTokenErrorMessage(new Error('pty is not available'))).toBe('当前控制器不支持交互式终端');
    expect(ptyTokenErrorMessage(new Error('pty endpoint is not configured'))).toBe('终端服务未配置，请联系管理员');
    expect(ptyTokenErrorMessage(new Error('Session not found'))).toBe('会话不存在或无权访问');
    expect(ptyTokenErrorMessage(new Error('boom'))).toBe('终端开启失败，请重试');
    expect(ptyTokenErrorMessage(undefined)).toBe('终端开启失败，请重试');
  });

  it('退出展示优先退出码、其次信号、最后「已退出」', () => {
    expect(ptyExitLabel(130, null)).toBe('退出码 130');
    expect(ptyExitLabel(0, 'SIGTERM')).toBe('退出码 0');
    expect(ptyExitLabel(null, 'SIGTERM')).toBe('信号 SIGTERM');
    expect(ptyExitLabel(null, null)).toBe('已退出');
  });
});
