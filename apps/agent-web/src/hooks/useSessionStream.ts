import { useEffect, useRef, useState } from 'react';
import { getApiBase } from '../lib/api-base';
import { logger } from '../lib/logger';

interface SSEMessage {
  type: string;
  data?: unknown;
}

interface UseSessionStreamOptions {
  sessionId: string;
  onMessage?: (message: unknown) => void;
  onHistory?: (messages: unknown[]) => void;
  onStatus?: (status: string) => void;
  onError?: (error: Event) => void;
}

const MAX_CONSECUTIVE_ERRORS = 3;

export function useSessionStream({
  sessionId,
  onMessage,
  onHistory,
  onStatus,
  onError,
}: UseSessionStreamOptions) {
  const [isConnected, setIsConnected] = useState(false);
  const [error, setError] = useState<Event | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const errorCountRef = useRef(0);

  useEffect(() => {
    if (!sessionId) return;

    errorCountRef.current = 0;

    const apiBase = getApiBase();
    const token = localStorage.getItem('auth_token') || '';
    const eventSource = new EventSource(`${apiBase}/api/session/${sessionId}/stream?token=${encodeURIComponent(token)}`);
    eventSourceRef.current = eventSource;

    eventSource.onopen = () => {
      setIsConnected(true);
      setError(null);
      errorCountRef.current = 0;
    };

    eventSource.onmessage = (event) => {
      try {
        const data: SSEMessage = JSON.parse(event.data);
        
        switch (data.type) {
          case 'history':
            onHistory?.(data.data as unknown[]);
            break;
          case 'message':
            onMessage?.(data.data);
            break;
          case 'status':
            onStatus?.((data.data as { status: string }).status);
            break;
          case 'terminal:update':
          case 'terminal:output':
            // 终端流由会话视图（SessionView 自建 EventSource + useSessionTerminals）消费；
            // 节点活动摘要不渲染终端画面，避免形成「已支持」的假象。
            break;
          case 'queue:changed':
          case 'queue:error':
            // 待发队列事件由会话视图（SessionView + stores/session-queue）消费；
            // 节点活动摘要不渲染队列条，避免形成「已支持」的假象。
            break;
          case 'checkpoint:changed':
            // 轮次快照/回滚事件由会话视图（SessionView）消费；节点活动摘要不渲染回滚区块。
            break;
          case 'heartbeat':
            // Keep-alive, no action needed
            break;
          default:
            logger.warn({ type: data.type }, 'Unknown SSE message type');
        }
      } catch (err) {
        logger.error({ err }, 'Failed to parse SSE message');
      }
    };

    eventSource.onerror = (event) => {
      setIsConnected(false);
      errorCountRef.current += 1;

      if (errorCountRef.current >= MAX_CONSECUTIVE_ERRORS && !localStorage.getItem('auth_token')) {
        eventSource.close();
        window.location.href = '/login';
        return;
      }

      setError(event);
      onError?.(event);
    };

    return () => {
      eventSource.close();
      eventSourceRef.current = null;
      setIsConnected(false);
    };
  }, [sessionId, onMessage, onHistory, onStatus, onError]);

  const disconnect = () => {
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    setIsConnected(false);
  };

  return {
    isConnected,
    error,
    disconnect,
  };
}