import { useEffect, useState } from 'react';

/**
 * 相对时间本地心跳（#761 返工 P1）：
 * Apollo v4 对 deep-equal 的轮询结果会跳过重渲染，静止页面（成员持续空闲、无新消息）
 * 不能依赖 5s 查询驱动「最后活动于 X 分钟前」刷新，必须由本地 tick 推进。
 *
 * - 默认 30s 一次，量级与「分钟级」文案匹配；
 * - 页面重新可见时立即取最新时间，避免切回后短暂显示旧文案；
 * - 返回 `Date.now()` 毫秒值，调用方自行构造 Date / 格式化。
 */
export const RELATIVE_TIME_TICK_MS = 30_000;

export function useNowTick(
  intervalMs: number = RELATIVE_TIME_TICK_MS,
  enabled = true,
): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);

    const onVisibilityChange = () => setNow(Date.now());
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [intervalMs, enabled]);

  return now;
}
