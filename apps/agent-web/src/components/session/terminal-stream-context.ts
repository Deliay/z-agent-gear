import { createContext, useContext } from 'react';
import type { SessionTerminalData } from '../../graphql/types';
import type { TerminalStreamBuffer } from '../../lib/terminal-stream-buffer';

/**
 * 会话只读终端流上下文：会话视图持有终端状态 / 增量缓冲 / 取消动作，
 * 消息时间线与工具调用卡片内的 `<SessionTerminalCard>` 就近消费，
 * 避免把终端数据逐层透传进深层组件。
 *
 * 画面重绘不经过 React state：卡片直接订阅自己那份 `TerminalStreamBuffer`
 * 的 per-terminal 版本号（`subscribeRepaint`），高频输出不会引发全树重渲染。
 */
export interface TerminalStreamContextValue {
  terminals: Record<string, SessionTerminalData>;
  getBuffer: (
    terminalId: string,
    dimensions?: { cols?: number | null; rows?: number | null },
  ) => TerminalStreamBuffer | undefined;
  /** 缺失 = 无写权限（只读/归档会话不提供「停止」） */
  onCancel?: (terminalId: string) => void;
  canceling: Record<string, boolean>;
  cancelErrors: Record<string, string | null>;
}

export const TerminalStreamContext = createContext<TerminalStreamContextValue | null>(null);

/** 无 Provider（孤立使用工具卡片等场景）时返回 null，按占位降级渲染 */
export function useTerminalStream(): TerminalStreamContextValue | null {
  return useContext(TerminalStreamContext);
}
