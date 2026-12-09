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
 */
export function useControllerOnlineStatus({
  keyId,
  enabled = true,
}: UseControllerOnlineStatusOptions = {}): { state: ControllerOnlineState } {
  const skip = !enabled || !keyId;
  const [reachedOnline, setReachedOnline] = useState(false);

  // 切换 Key/重新打开弹窗时重置终态，保证新一轮引导重新等待上线。
  useEffect(() => {
    setReachedOnline(false);
  }, [keyId]);

  const { data } = useQuery<GetControllersQuery>(GET_CONTROLLERS, {
    skip,
    pollInterval: reachedOnline || skip ? 0 : CONTROLLER_ONLINE_POLL_INTERVAL_MS,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  });

  const online = useMemo(
    () =>
      Boolean(
        keyId &&
          data?.controllers?.some(
            (controller) => controller.keyId === keyId && controller.status === 'online',
          ),
      ),
    [data?.controllers, keyId],
  );

  useEffect(() => {
    if (online) setReachedOnline(true);
  }, [online]);

  return { state: online || reachedOnline ? 'online' : 'waiting' };
}
