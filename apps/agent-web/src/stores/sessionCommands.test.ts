import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSessionCommands,
  executeSessionCommand,
  getSessionCommandState,
  registerSessionCommands,
} from './sessionCommands';

describe('sessionCommands 当前会话命令注册表（F13）', () => {
  beforeEach(() => {
    clearSessionCommands();
  });

  it('注册后可按命令执行；disabledReason 阻止执行', () => {
    const terminal = vi.fn();
    const app = vi.fn();
    registerSessionCommands('s1', {
      openTerminal: { execute: terminal },
      openAppPreview: { execute: app, disabledReason: '控制器离线' },
    });
    expect(getSessionCommandState().sessionId).toBe('s1');
    expect(executeSessionCommand('open-terminal')).toBe(true);
    expect(terminal).toHaveBeenCalledTimes(1);
    expect(executeSessionCommand('open-app-preview')).toBe(false);
    expect(app).not.toHaveBeenCalled();
  });

  it('未在会话页或无注册时不可执行；清理仅匹配 sessionId', () => {
    expect(executeSessionCommand('open-terminal')).toBe(false);
    registerSessionCommands('s1', { openTerminal: { execute: vi.fn() } });
    clearSessionCommands('other');
    expect(getSessionCommandState().sessionId).toBe('s1');
    clearSessionCommands('s1');
    expect(getSessionCommandState().sessionId).toBeNull();
  });
});
