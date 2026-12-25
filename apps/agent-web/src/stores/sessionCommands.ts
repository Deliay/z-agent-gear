import { useSyncExternalStore } from 'react';

/**
 * 当前会话命令注册表（提案 §2.3 / 实现方案 F13）。
 *
 * SessionView 注册「打开终端 / 打开应用预览」的可用性与执行器；
 * 全局命令面板只读取状态，不复制 PTY 令牌/网关选择逻辑。
 */

export interface SessionCommandEntry {
  execute: () => void;
  disabledReason?: string | null;
}

export interface SessionCommandRegistration {
  openTerminal?: SessionCommandEntry;
  openAppPreview?: SessionCommandEntry;
}

export interface SessionCommandState {
  sessionId: string | null;
  openTerminal?: SessionCommandEntry;
  openAppPreview?: SessionCommandEntry;
}

const EMPTY_STATE: SessionCommandState = { sessionId: null };

let state: SessionCommandState = EMPTY_STATE;
const listeners = new Set<() => void>();

function emit(next: SessionCommandState): void {
  state = next;
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // 单个监听器异常不阻断其他订阅
    }
  }
}

export function registerSessionCommands(
  sessionId: string,
  registration: SessionCommandRegistration,
): void {
  emit({
    sessionId,
    openTerminal: registration.openTerminal,
    openAppPreview: registration.openAppPreview,
  });
}

export function clearSessionCommands(sessionId?: string): void {
  if (sessionId && state.sessionId !== sessionId) return;
  if (state.sessionId === null) return;
  emit(EMPTY_STATE);
}

export function getSessionCommandState(): SessionCommandState {
  return state;
}

export function executeSessionCommand(command: 'open-terminal' | 'open-app-preview'): boolean {
  const entry = command === 'open-terminal' ? state.openTerminal : state.openAppPreview;
  if (!entry || entry.disabledReason) return false;
  entry.execute();
  return true;
}

export function useSessionCommandState(): SessionCommandState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSessionCommandState,
    () => EMPTY_STATE,
  );
}
