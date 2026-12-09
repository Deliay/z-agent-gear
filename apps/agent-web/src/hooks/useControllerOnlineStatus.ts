import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CONTROLLERS } from '@/graphql/queries';
import type { GetControllersQuery } from '@/graphql/types';

export const CONTROLLER_ONLINE_POLL_INTERVAL_MS = 3000;

export type ControllerOnlineState = 'waiting' | 'online';

interface UseControllerOnlineStatusOptions {
  /** 本次接入生成的 Key id（弹窗生命周期内按 keyId 匹配控制器） */
  keyId?: string | null;
  /** 仅在弹窗开启期间轮询 */
  enabled?: boolean;
}

/**
 * 接入引导弹窗作用域的控制器上线检测。
 *
 * 复用既有 `controllers` 查询（零契约增量），仅弹窗开启期间 3s 轮询：
 * - `status === 'online'` 且 `keyId` 匹配 → `online`（终态，停止轮询）；
 * - 其它（含加载中/无匹配）→ `waiting`。
 *
 * 注意：状态始终由最新查询结果派生，**不做 online 终态锁存**；`stopPolling`
 * 只负责命中后停表，并在弹窗重开 / keyId 变化时重置。配合 `network-only`
 * 首查可避免弹窗重开时读到 Apollo 规范化缓存里的旧 `online`（例如刚重置 Key
 * 但新 Key 尚未安装上线）。
 */
export function useControllerOnlineStatus({
  keyId,
  enabled = true,
}: UseControllerOnlineStatusOptions = {}): { state: ControllerOnlineState } {
  const skip = !enabled || !keyId;
  const [stopPolling, setStopPolling] = useState(false);

  const { data } = useQuery<GetControllersQuery>(GET_CONTROLLERS, {
    skip,
    // 无条件网络请求：缓存中的旧 online 不得作为本次引导的上线依据。
    fetchPolicy: 'network-only',
    notifyOnNetworkStatusChange: false,
    pollInterval: skip || stopPolling ? 0 : CONTROLLER_ONLINE_POLL_INTERVAL_MS,
  });

  const online = useMemo(
    () =>
      Boolean(
        enabled &&
          keyId &&
          data?.controllers?.some(
            (controller) => controller.keyId === keyId && controller.status === 'online',
          ),
      ),
    [data?.controllers, enabled, keyId],
  );

  // 命中 online 后停止轮询；重开弹窗或切换到新 Key 时重新等待。
  // 顺序很重要：先重置再判定，避免首帧 online 被同一轮 effect 重置覆盖。
  useEffect(() => {
    setStopPolling(false);
  }, [enabled, keyId]);

  useEffect(() => {
    if (online) setStopPolling(true);
  }, [online]);

  return { state: online ? 'online' : 'waiting' };
}
