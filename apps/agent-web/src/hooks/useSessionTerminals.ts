import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { GET_SESSION_TERMINALS } from '../graphql/queries';
import { CANCEL_SESSION_TERMINAL } from '../graphql/mutations';
import type {
  CancelSessionTerminalMutation,
  GetSessionTerminalsQuery,
  SessionTerminalCancelErrorCodeValue,
  SessionTerminalData,
} from '../graphql/types';
import { logger } from '../lib/logger';
import { TerminalStreamBuffer } from '../lib/terminal-stream-buffer';

/** SSE `terminal:output` 批次（agent-api 100ms 合并窗口） */
export interface SessionTerminalOutputPayload {
  terminalId: string;
  seq: number;
  chunks: string[];
  droppedBytes?: number;
}

/** 渲染去抖：高频输出批次合并到 60ms 窗口内一次重读画面（与既有终端渲染节流同口径） */
const RENDER_DEBOUNCE_MS = 60;
/** 缺口触发快照重建的最小间隔（防止 flapping 连带重复请求） */
const GAP_REFETCH_INTERVAL_MS = 2000;

const CANCEL_ERROR_MESSAGES: Record<SessionTerminalCancelErrorCodeValue, string> = {
  TERMINAL_NOT_FOUND: '终端不存在或已结束。',
  TERMINAL_ALREADY_EXITED: '终端已结束，无需停止。',
  TERMINAL_NOT_CANCELLABLE: '该终端不支持中止。',
  TERMINAL_CANCEL_REJECTED: 'Agent 拒绝了中止请求，请稍后重试。',
  CANCEL_TIMEOUT: '取消请求超时，Agent 可能未响应，请稍后重试。',
  CONTROLLER_UNAVAILABLE: '控制器不可用，暂时无法中止终端。',
};

/** 取消失败 → 可理解中文文案（不透出服务端英文原文） */
export function cancelErrorMessage(errorCode?: string | null): string {
  if (errorCode && errorCode in CANCEL_ERROR_MESSAGES) {
    return CANCEL_ERROR_MESSAGES[errorCode as SessionTerminalCancelErrorCodeValue];
  }
  return '取消失败，请稍后重试。';
}

export interface SessionTerminalStream {
  terminals: Record<string, SessionTerminalData>;
  /** 增量渲染版本号（输出缓冲写入完成后自增） */
  version: number;
  getBuffer: (terminalId: string) => TerminalStreamBuffer | undefined;
  canceling: Record<string, boolean>;
  cancelErrors: Record<string, string | null>;
  /** SSE `terminal:update`：全量替换卡片状态（输出按 seq 水位决定是否重建） */
  applyTerminalUpdate: (terminal: SessionTerminalData) => Promise<void>;
  /** SSE `terminal:output`：按 seq 去重追加 */
  applyTerminalOutput: (payload: SessionTerminalOutputPayload) => Promise<void>;
  cancelTerminal: (terminalId: string) => Promise<void>;
}

/**
 * 会话只读终端流状态：
 * - `GET_SESSION_TERMINALS` 提供刷新/历史基线（含截断输出快照）
 * - SSE `terminal:update` / `terminal:output` 增量归并（seq 水位去重、缺口以快照重建）
 * - `cancelSessionTerminal` 交互式中止（仅会话可写时由调用方下发）
 */
export function useSessionTerminals(sessionId: string): SessionTerminalStream {
  const [terminals, setTerminals] = useState<Record<string, SessionTerminalData>>({});
  const terminalsRef = useRef<Record<string, SessionTerminalData>>({});
  const buffersRef = useRef<Map<string, TerminalStreamBuffer>>(new Map());
  const [version, setVersion] = useState(0);
  const [canceling, setCanceling] = useState<Record<string, boolean>>({});
  const [cancelErrors, setCancelErrors] = useState<Record<string, string | null>>({});
  const bumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastGapRefetchRef = useRef(0);

  const updateTerminals = useCallback((next: Record<string, SessionTerminalData>) => {
    terminalsRef.current = next;
    setTerminals(next);
  }, []);

  const bumpNow = useCallback(() => setVersion((value) => value + 1), []);

  const scheduleBump = useCallback(() => {
    if (bumpTimerRef.current) return;
    bumpTimerRef.current = setTimeout(() => {
      bumpTimerRef.current = null;
      setVersion((value) => value + 1);
    }, RENDER_DEBOUNCE_MS);
  }, []);

  const getBuffer = useCallback((terminalId: string): TerminalStreamBuffer | undefined => {
    let buffer = buffersRef.current.get(terminalId);
    if (!buffer) {
      buffer = new TerminalStreamBuffer();
      buffersRef.current.set(terminalId, buffer);
    }
    return buffer;
  }, []);

  const { data, refetch } = useQuery<GetSessionTerminalsQuery>(GET_SESSION_TERMINALS, {
    variables: { sessionId },
    fetchPolicy: 'cache-and-network',
    skip: !sessionId,
  });

  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);

  const [cancelMutation] = useMutation<CancelSessionTerminalMutation>(CANCEL_SESSION_TERMINAL);

  // 会话切换/卸载：清理终端状态与仿真器实例（零泄漏）
  useEffect(() => {
    const buffers = buffersRef.current;
    terminalsRef.current = {};
    setTerminals({});
    setCanceling({});
    setCancelErrors({});
    return () => {
      for (const buffer of buffers.values()) buffer.dispose();
      buffers.clear();
      if (bumpTimerRef.current) {
        clearTimeout(bumpTimerRef.current);
        bumpTimerRef.current = null;
      }
    };
  }, [sessionId]);

  /** 缺口语义：只在服务端水位领先本地时以快照重建，避免旧快照覆盖实时流 */
  const syncBufferFromSnapshot = useCallback(async (terminal: SessionTerminalData) => {
    const buffer = getBuffer(terminal.terminalId);
    if (!buffer) return;
    const shouldReplace =
      terminal.seq > buffer.lastSeq ||
      (buffer.sizeBytes === 0 && terminal.seq >= buffer.lastSeq);
    if (shouldReplace) {
      await buffer.replaceSnapshot(terminal.output ?? '', terminal.seq);
    }
  }, [getBuffer]);

  const applyTerminalUpdate = useCallback(async (terminal: SessionTerminalData) => {
    if (!terminal?.terminalId) return;
    updateTerminals({ ...terminalsRef.current, [terminal.terminalId]: terminal });
    await syncBufferFromSnapshot(terminal);
    bumpNow();
  }, [bumpNow, syncBufferFromSnapshot, updateTerminals]);

  const scheduleGapRefetch = useCallback(() => {
    const now = Date.now();
    if (now - lastGapRefetchRef.current < GAP_REFETCH_INTERVAL_MS) return;
    lastGapRefetchRef.current = now;
    void refetchRef.current?.().catch(() => undefined);
  }, []);

  const applyTerminalOutput = useCallback(async (payload: SessionTerminalOutputPayload) => {
    if (!payload?.terminalId) return;
    const buffer = getBuffer(payload.terminalId);
    if (!buffer) return;
    const result = await buffer.appendBatch({
      seq: payload.seq,
      chunks: Array.isArray(payload.chunks) ? payload.chunks : [],
      droppedBytes: payload.droppedBytes,
    });
    if (result.gap) scheduleGapRefetch();

    // 元数据水位随输出推进（终态仍以 terminal:update 为准）
    const current = terminalsRef.current[payload.terminalId];
    if (current && payload.seq > current.seq) {
      updateTerminals({
        ...terminalsRef.current,
        [payload.terminalId]: { ...current, seq: payload.seq },
      });
    }
    scheduleBump();
  }, [getBuffer, scheduleBump, scheduleGapRefetch, updateTerminals]);

  // 基线查询（刷新/历史/断线重连）：服务端水位领先时重建缓冲
  useEffect(() => {
    const baseline = data?.sessionTerminals;
    if (!baseline) return;
    let cancelled = false;
    void (async () => {
      const next = { ...terminalsRef.current };
      for (const terminal of baseline) {
        next[terminal.terminalId] = terminal;
        await syncBufferFromSnapshot(terminal);
      }
      if (cancelled) return;
      updateTerminals(next);
      bumpNow();
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.sessionTerminals, syncBufferFromSnapshot, updateTerminals, bumpNow]);

  const cancelTerminal = useCallback(async (terminalId: string) => {
    if (!sessionId || !terminalId) return;
    setCanceling((prev) => ({ ...prev, [terminalId]: true }));
    setCancelErrors((prev) => ({ ...prev, [terminalId]: null }));
    try {
      const { data: result } = await cancelMutation({
        variables: { sessionId, terminalId },
      });
      const payload = result?.cancelSessionTerminal;
      if (payload?.terminal) {
        await applyTerminalUpdate(payload.terminal);
      }
      if (!payload?.success) {
        setCancelErrors((prev) => ({
          ...prev,
          [terminalId]: cancelErrorMessage(payload?.errorCode),
        }));
      }
    } catch (err) {
      logger.error({ err }, 'cancel session terminal failed');
      setCancelErrors((prev) => ({ ...prev, [terminalId]: '取消失败，请稍后重试。' }));
    } finally {
      setCanceling((prev) => ({ ...prev, [terminalId]: false }));
    }
  }, [applyTerminalUpdate, cancelMutation, sessionId]);

  return {
    terminals,
    version,
    getBuffer,
    canceling,
    cancelErrors,
    applyTerminalUpdate,
    applyTerminalOutput,
    cancelTerminal,
  };
}
