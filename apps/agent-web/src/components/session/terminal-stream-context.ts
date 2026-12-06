import { createContext, useContext } from 'react';
import type { SessionTerminalData } from '../../graphql/types';
import type { TerminalStreamBuffer } from '../../lib/terminal-stream-buffer';

/**
 * 会话只读终端流上下文：会话视图持有终端状态 / 增量缓冲 / 取消动作，
 * 消息时间线与工具调用卡片内的 `<SessionTerminalCard>` 就近消费，
 * 避免把终端数据逐层透传进深层组件。
 */
export interface TerminalStreamContextValue {
  terminals: Record<string, SessionTerminalData>;
  /** 增量渲染版本号（缓冲写入完成后自增，触发卡片重读画面） */
  version: number;
  getBuffer: (terminalId: string) => TerminalStreamBuffer | undefined;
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
