import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

export interface TerminalBufferDimensions {
  cols?: number | null;
  rows?: number | null;
}

export interface SessionTerminalStream {
  terminals: Record<string, SessionTerminalData>;
  getBuffer: (terminalId: string, dimensions?: TerminalBufferDimensions) => TerminalStreamBuffer | undefined;
  canceling: Record<string, boolean>;
  cancelErrors: Record<string, string | null>;
  /** SSE `terminal:update`：全量替换卡片状态（输出按 seq 水位决定是否重建） */
  applyTerminalUpdate: (terminal: SessionTerminalData) => Promise<void>;
  /** SSE `terminal:output`：按 seq 去重追加（仅推进缓冲水位，不触发列表重渲染） */
  applyTerminalOutput: (payload: SessionTerminalOutputPayload) => Promise<void>;
  cancelTerminal: (terminalId: string) => Promise<void>;
  /** 断线重连/切回前台：以服务端快照重新对齐终端基线与状态（不倒退覆盖实时流） */
  refreshTerminals: () => Promise<void>;
}

/** 快照去重标识：同 `seq` 下 `outputBytes` 变化视为权威快照更新（可自我纠错） */
interface SnapshotMeta {
  seq: number;
  outputBytes: number;
}

/**
 * 基线合并的单调性判定：仅当基线快照不落后于实时增量时才覆盖元数据。
 * - `seq` 更小 = 一定是旧快照（SSE 已推进输出水位）
 * - `seq` 相同 = 以 `updatedAt` 侧较新者为准（覆盖「断线期间静默结束、seq 不变」的场景）
 */
function shouldApplyBaseline(
  baseline: SessionTerminalData,
  current: SessionTerminalData | undefined,
): boolean {
  if (!current) return true;
  if (baseline.seq !== current.seq) return baseline.seq > current.seq;
  return baseline.updatedAt >= current.updatedAt;
}

/**
 * 会话只读终端流状态：
 * - `GET_SESSION_TERMINALS` 提供刷新/历史基线（含截断输出快照）
 * - SSE `terminal:update` / `terminal:output` 增量归并（seq 水位去重、缺口以快照重建）
 * - `cancelSessionTerminal` 交互式中止（仅会话可写时由调用方下发）
 *
 * 渲染模型：输出批次只推进 `TerminalStreamBuffer` 内部水位，60ms 去抖后由缓冲
 * 触发 per-terminal 重绘信号；`terminals` state 仅在状态快照更新时变化，
 * 避免高频输出导致消息列表全树重渲染（NFR 4.1）。
 */
export function useSessionTerminals(sessionId: string): SessionTerminalStream {
  const [terminals, setTerminals] = useState<Record<string, SessionTerminalData>>({});
  const terminalsRef = useRef<Record<string, SessionTerminalData>>({});
  const buffersRef = useRef<Map<string, TerminalStreamBuffer>>(new Map());
  const [canceling, setCanceling] = useState<Record<string, boolean>>({});
  const [cancelErrors, setCancelErrors] = useState<Record<string, string | null>>({});
  const repaintTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const lastGapRefetchRef = useRef(0);
  const snapshotMetaRef = useRef<Map<string, SnapshotMeta>>(new Map());

  const updateTerminals = useCallback((next: Record<string, SessionTerminalData>) => {
    terminalsRef.current = next;
    setTerminals(next);
  }, []);

  const getBuffer = useCallback((
    terminalId: string,
    dimensions?: TerminalBufferDimensions,
  ): TerminalStreamBuffer | undefined => {
    let buffer = buffersRef.current.get(terminalId);
    if (!buffer) {
      buffer = new TerminalStreamBuffer({
        cols: dimensions?.cols ?? undefined,
        rows: dimensions?.rows ?? undefined,
      });
      buffersRef.current.set(terminalId, buffer);
    }
    return buffer;
  }, []);

  /** 60ms 去抖：同一终端一个窗口内只重读一次画面 */
  const scheduleRepaint = useCallback((terminalId: string) => {
    const timers = repaintTimersRef.current;
    if (timers.has(terminalId)) return;
    const timer = setTimeout(() => {
      timers.delete(terminalId);
      buffersRef.current.get(terminalId)?.requestRepaint();
    }, RENDER_DEBOUNCE_MS);
    timers.set(terminalId, timer);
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
    const timers = repaintTimersRef.current;
    terminalsRef.current = {};
    snapshotMetaRef.current.clear();
    setTerminals({});
    setCanceling({});
    setCancelErrors({});
    return () => {
      for (const buffer of buffers.values()) buffer.dispose();
      buffers.clear();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [sessionId]);

  /**
   * 快照对齐：仅当服务端水位领先本地 / 本地为空 / 同 seq 权威快照内容变化时替换，
   * 避免旧快照覆盖实时流，同时支持 Agent 同 seq 快照纠错（D-4 快照重建口径）。
   */
  const syncBufferFromSnapshot = useCallback(async (terminal: SessionTerminalData) => {
    const buffer = getBuffer(terminal.terminalId);
    if (!buffer) return;
    const meta = snapshotMetaRef.current.get(terminal.terminalId);
    const hasContent = buffer.sizeBytes > 0;
    const shouldReplace =
      !hasContent ||
      terminal.seq > buffer.lastSeq ||
      (terminal.seq === buffer.lastSeq &&
        meta != null &&
        meta.outputBytes !== terminal.outputBytes);
    if (!shouldReplace) return;
    await buffer.replaceSnapshot(terminal.output ?? '', terminal.seq, { skipIfAhead: true });
    // 排队期间被更新的实时批次越过：本次快照已放弃，不记录快照标识
    if (buffer.lastSeq > terminal.seq) return;
    snapshotMetaRef.current.set(terminal.terminalId, {
      seq: terminal.seq,
      outputBytes: terminal.outputBytes,
    });
  }, [getBuffer]);

  const applyTerminalUpdate = useCallback(async (terminal: SessionTerminalData) => {
    if (!terminal?.terminalId) return;
    // 状态先落库（徽标/可取消性即时生效），但拒绝旧快照回退（取消回执与 SSE 竞态）
    const current = terminalsRef.current[terminal.terminalId];
    if (!current || shouldApplyBaseline(terminal, current)) {
      updateTerminals({ ...terminalsRef.current, [terminal.terminalId]: terminal });
    }
    await syncBufferFromSnapshot(terminal);
    getBuffer(terminal.terminalId, terminal)?.requestRepaint();
  }, [getBuffer, syncBufferFromSnapshot, updateTerminals]);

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
    // 不写 `terminals` state：seq 水位只服务续流去重，避免每条批次触发列表重渲染
    if (result.applied) scheduleRepaint(payload.terminalId);
  }, [getBuffer, scheduleGapRefetch, scheduleRepaint]);

  /** 基线合并（逐终端、await 之后以最新 ref 为基底，避免覆盖期间到达的实时更新） */
  const mergeBaselineTerminal = useCallback((terminal: SessionTerminalData) => {
    const current = terminalsRef.current[terminal.terminalId];
    if (!shouldApplyBaseline(terminal, current)) return;
    updateTerminals({ ...terminalsRef.current, [terminal.terminalId]: terminal });
  }, [updateTerminals]);

  // 基线查询（刷新/历史/断线重连）：服务端水位领先时重建缓冲
  useEffect(() => {
    const baseline = data?.sessionTerminals;
    if (!baseline) return;
    let cancelled = false;
    void (async () => {
      for (const terminal of baseline) {
        await syncBufferFromSnapshot(terminal);
        if (cancelled) return;
        mergeBaselineTerminal(terminal);
        getBuffer(terminal.terminalId, terminal)?.requestRepaint();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.sessionTerminals, syncBufferFromSnapshot, mergeBaselineTerminal, getBuffer]);

  const refreshTerminals = useCallback(async () => {
    try {
      await refetchRef.current?.();
    } catch (err) {
      logger.warn({ err }, 'refresh session terminals failed');
    }
  }, []);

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

  return useMemo(() => ({
    terminals,
    getBuffer,
    canceling,
    cancelErrors,
    applyTerminalUpdate,
    applyTerminalOutput,
    cancelTerminal,
    refreshTerminals,
  }), [
    terminals,
    getBuffer,
    canceling,
    cancelErrors,
    applyTerminalUpdate,
    applyTerminalOutput,
    cancelTerminal,
    refreshTerminals,
  ]);
}
