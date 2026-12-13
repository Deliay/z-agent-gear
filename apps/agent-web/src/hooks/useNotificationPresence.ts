import { useEffect, useRef } from 'react';
import { useMutation } from '@apollo/client/react';
import { TOUCH_NOTIFICATION_ACTIVITY } from '@/graphql/mutations';
import { logger } from '@/lib/logger';

/** 在线活跃心跳周期（服务端 presence 键 60s 过期，30s 续约留足余量）。 */
export const NOTIFICATION_PRESENCE_HEARTBEAT_MS = 30_000;

export interface UseNotificationPresenceOptions {
  /** 用户级 SSE 是否处于已连接状态 */
  connected: boolean
  /** 是否登录并允许上报（未登录时静默） */
  enabled: boolean
}

/**
 * 在线活跃心跳：页面可见且 SSE 连接活跃时上报 `touchNotificationActivity(visible: true)`，
 * 隐藏/离开页面立即上报 false；断连后停止心跳，服务端 presence 键按 TTL 自然过期。
 *
 * 失败静默：通知可用性不得影响页面主流程（提案 §4.2 / PR #738 评审项 4）。
 */
export function useNotificationPresence({ connected, enabled }: UseNotificationPresenceOptions): void {
  const [touchActivity] = useMutation(TOUCH_NOTIFICATION_ACTIVITY);
  const mutationRef = useRef(touchActivity);
  useEffect(() => {
    mutationRef.current = touchActivity;
  });

  useEffect(() => {
    if (!connected || !enabled || typeof document === 'undefined') return;

    let disposed = false;

    const report = (visible: boolean) => {
      if (disposed) return;
      try {
        void Promise.resolve(
          mutationRef.current({ variables: { visible } }),
        ).catch((error: unknown) => {
          logger.warn({ err: error }, '[notification-presence] touch activity failed');
        });
      } catch (error) {
        logger.warn({ err: error }, '[notification-presence] touch activity failed');
      }
    };

    const isVisible = () => document.visibilityState === 'visible';

    if (isVisible()) report(true);

    const timer = window.setInterval(() => {
      if (isVisible()) report(true);
    }, NOTIFICATION_PRESENCE_HEARTBEAT_MS);

    const onVisibilityChange = () => {
      report(isVisible());
    };
    const onPageHide = () => {
      report(false);
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [connected, enabled]);
}
