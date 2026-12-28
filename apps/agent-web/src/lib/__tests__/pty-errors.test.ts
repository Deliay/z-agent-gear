import { describe, expect, it } from 'vitest';
import {
  PTY_ERROR_MESSAGES,
  ptyErrorMessage,
  ptyExitLabel,
  ptyExitReasonMessage,
  ptyTokenErrorMessage,
  takeoverBeginErrorMessage,
  takeoverEndErrorMessage,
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
    expect(ptyExitReasonMessage('user_close')).toBe('已返回对话');
    expect(ptyExitReasonMessage('client_disconnected')).toContain('会话已自动恢复');
    expect(ptyExitReasonMessage('cli_exit')).toBe('终端 CLI 已退出');
    expect(ptyExitReasonMessage('takeover_cancelled')).toBe('终端接管已结束');
    expect(ptyExitReasonMessage(undefined)).toBeNull();
  });

  it('轨道 B 新错误码映射中文文案', () => {
    expect(ptyErrorMessage('LAUNCH_MODE_MISMATCH')).toBe('启动模式不匹配，请重新开启');
    expect(ptyErrorMessage('COMMAND_INVALID')).toBe('终端命令配置无效，请联系管理员');
    expect(ptyErrorMessage('TAKEOVER_NOT_ACTIVE')).toBe('接管已结束，已返回对话');
    expect(ptyErrorMessage('ATTACH_REPLACED')).toContain('其他页面');
    expect(ptyErrorMessage('CLI_SESSION_NOT_RUNNING')).toBe('终端会话未运行或已结束');
    expect(ptyErrorMessage('HOOK_UNAVAILABLE')).toContain('状态钩子不可用');
  });

  it('令牌签发 GraphQL 错误逐字映射（白名单外遮蔽）', () => {
    expect(ptyTokenErrorMessage(new Error('session is ended'))).toBe('会话已结束，无法开启终端');
    expect(ptyTokenErrorMessage(new Error('pty is not available'))).toBe('当前控制器不支持交互式终端');
    expect(ptyTokenErrorMessage(new Error('pty endpoint is not configured'))).toBe('终端服务未配置，请联系管理员');
    expect(ptyTokenErrorMessage(new Error('Session not found'))).toBe('会话不存在或无权访问');
    expect(ptyTokenErrorMessage(new Error('boom'))).toBe('终端开启失败，请重试');
    expect(ptyTokenErrorMessage(new Error('session takeover is active'))).toBe('会话正在终端接管中');
    expect(ptyTokenErrorMessage(new Error('cli session is not running'))).toBe('终端会话尚未就绪，请稍后重试');
    expect(ptyTokenErrorMessage(new Error('pty cli hook is not supported by controller'))).toContain('不支持终端 CLI 托管');
    expect(ptyTokenErrorMessage(new Error('session takeover is not available'))).toBe('当前会话暂不可终端接管');
    expect(ptyTokenErrorMessage(undefined)).toBe('终端开启失败，请重试');
  });

  it('轨道 A 开始/结束接管错误映射', () => {
    expect(takeoverBeginErrorMessage(new Error('session takeover is active'))).toBe('会话正在终端接管中');
    expect(takeoverBeginErrorMessage(new Error('session takeover is not available'))).toBe('当前会话暂不可终端接管');
    expect(takeoverBeginErrorMessage(new Error('session is ended'))).toBe('会话已结束，无法开启终端接管');
    expect(takeoverBeginErrorMessage(new Error('Session not found'))).toBe('会话不存在或无权访问');
    expect(takeoverBeginErrorMessage(new Error('acp suspend failed'))).toContain('挂起失败');
    expect(takeoverBeginErrorMessage(new Error('weird'))).toBe('开启终端接管失败，请重试');
    expect(takeoverEndErrorMessage(new Error('TAKEOVER_CLEANUP_TIMEOUT'))).toBe('终端清理超时，请稍后重试返回 Chat');
    expect(takeoverEndErrorMessage(new Error('boom'))).toBe('返回对话失败，请重试');
  });

  it('退出展示优先退出码、其次信号、最后「已退出」', () => {
    expect(ptyExitLabel(130, null)).toBe('退出码 130');
    expect(ptyExitLabel(0, 'SIGTERM')).toBe('退出码 0');
    expect(ptyExitLabel(null, 'SIGTERM')).toBe('信号 SIGTERM');
    expect(ptyExitLabel(null, null)).toBe('已退出');
  });
});
