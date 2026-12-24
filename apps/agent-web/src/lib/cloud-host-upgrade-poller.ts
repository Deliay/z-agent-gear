import type { CloudHostData } from '../graphql/types'
import {
  AGENT_GEAR_UPGRADE_POLL_INTERVAL_MS,
  AGENT_GEAR_UPGRADE_TIMEOUT_MS,
} from './cloud-host-agent-gear'

export type CloudHostUpgradePollResult =
  | { outcome: 'success'; currentVersion: string }
  | { outcome: 'timeout' }

export interface CloudHostUpgradePollerOptions {
  /** 读取当前云容器版本（通常为 network-only 的 CLOUD_HOST 查询）；抛错按本轮未收敛重试 */
  fetchHost: () => Promise<Pick<CloudHostData, 'agentGearVersion'> | null | undefined>
  onSettled?: (result: CloudHostUpgradePollResult) => void
  now?: () => number
  setTimeout?: (handler: () => void, timeout: number) => ReturnType<typeof setTimeout>
  clearTimeout?: (handle: ReturnType<typeof setTimeout>) => void
  intervalMs?: number
  timeoutMs?: number
}

export interface CloudHostUpgradePoller {
  /** 立即开始一次查询；后续查询在上一次结束后按 intervalMs 串行调度（在途 ≤1） */
  start: (startedAt?: number) => void
  /** 取消调度与截止定时器，忽略在途结果且不触发 onSettled */
  cancel: () => void
}

/**
 * 云容器工作组件升级结果串行调度器：
 * - 同一时刻最多一个在途查询，下一次仅在上一次结束后调度；
 * - 独立截止定时器保证超时不被慢查询阻塞，成功/超时仅结算一次；
 * - cancel 后清理全部定时器，任何在途响应不再结算。
 */
export function createCloudHostUpgradePoller(
  options: CloudHostUpgradePollerOptions,
): CloudHostUpgradePoller {
  const {
    fetchHost,
    onSettled,
    now = Date.now,
    setTimeout: scheduleTimeout = (handler, timeout) => globalThis.setTimeout(handler, timeout),
    clearTimeout: cancelTimeout = (handle) => globalThis.clearTimeout(handle),
    intervalMs = AGENT_GEAR_UPGRADE_POLL_INTERVAL_MS,
    timeoutMs = AGENT_GEAR_UPGRADE_TIMEOUT_MS,
  } = options

  let active = false
  let settled = false
  let nextTimer: ReturnType<typeof setTimeout> | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  let deadlineAt = 0

  const clearTimers = () => {
    if (nextTimer !== null) {
      cancelTimeout(nextTimer)
      nextTimer = null
    }
    if (deadlineTimer !== null) {
      cancelTimeout(deadlineTimer)
      deadlineTimer = null
    }
  }

  const settle = (result: CloudHostUpgradePollResult) => {
    if (!active || settled) return
    settled = true
    active = false
    clearTimers()
    onSettled?.(result)
  }

  const tick = async () => {
    if (!active || settled) return
    nextTimer = null
    if (now() >= deadlineAt) {
      settle({ outcome: 'timeout' })
      return
    }
    try {
      const host = await fetchHost()
      if (!active || settled) return
      const version = host?.agentGearVersion
      if (
        version?.currentVersion &&
        version.latestVersion &&
        version.currentVersion === version.latestVersion
      ) {
        settle({ outcome: 'success', currentVersion: version.currentVersion })
        return
      }
    } catch {
      // 单次查询失败按未收敛处理，继续串行重试直至成功/超时/取消
    }
    if (!active || settled) return
    nextTimer = scheduleTimeout(() => {
      void tick()
    }, intervalMs)
  }

  const cancel = () => {
    active = false
    settled = true
    clearTimers()
  }

  const start = (startedAt = now()) => {
    cancel()
    active = true
    settled = false
    deadlineAt = startedAt + timeoutMs
    deadlineTimer = scheduleTimeout(() => {
      deadlineTimer = null
      settle({ outcome: 'timeout' })
    }, Math.max(0, deadlineAt - now()))
    void tick()
  }

  return { start, cancel }
}
