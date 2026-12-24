import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudHostUpgradePoller } from '../cloud-host-upgrade-poller'
import type { CloudHostData } from '../../graphql/types'

function host(currentVersion?: string | null, latestVersion?: string | null): Pick<CloudHostData, 'agentGearVersion'> {
  return {
    agentGearVersion: {
      currentVersion: currentVersion ?? null,
      latestVersion: latestVersion ?? null,
      upgradeAvailable: false,
      autoUpdateIntervalMinutes: 10,
    },
  }
}

describe('cloud-host-upgrade-poller', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T00:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('T-UIR-POLLER1 慢查询下推进多个间隔不产生并发（在途始终 ≤1）', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const resolvers: Array<(value: ReturnType<typeof host>) => void> = []
    const fetchHost = vi.fn(
      () =>
        new Promise<ReturnType<typeof host>>((resolve) => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          resolvers.push((value) => {
            inFlight -= 1
            resolve(value)
          })
        }),
    )
    const onSettled = vi.fn()
    const poller = createCloudHostUpgradePoller({ fetchHost, onSettled })

    poller.start()
    expect(fetchHost).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetchHost).toHaveBeenCalledTimes(1)
    expect(maxInFlight).toBe(1)

    resolvers.shift()?.(host('2.20.0', '2.21.0'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchHost).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchHost).toHaveBeenCalledTimes(2)
    expect(maxInFlight).toBe(1)

    resolvers.shift()?.(host('2.21.0', '2.21.0'))
    await vi.advanceTimersByTimeAsync(0)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledWith({ outcome: 'success', currentVersion: '2.21.0' })
    poller.cancel()
  })

  it('T-UIR-POLLER2 版本相等立即成功且仅回调一次，后续返回不重复', async () => {
    const fetchHost = vi.fn().mockResolvedValue(host('2.21.0', '2.21.0'))
    const onSettled = vi.fn()
    const poller = createCloudHostUpgradePoller({ fetchHost, onSettled })

    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledWith({ outcome: 'success', currentVersion: '2.21.0' })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchHost).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('T-UIR-POLLER3 空版本继续等待直至超时，仅超时结算一次且取消后不结算', async () => {
    const fetchHost = vi.fn().mockResolvedValue(host(null, '2.21.0'))
    const onSettled = vi.fn()
    const poller = createCloudHostUpgradePoller({ fetchHost, onSettled })

    poller.start()
    await vi.advanceTimersByTimeAsync(3000)
    expect(fetchHost).toHaveBeenCalledTimes(2)
    expect(onSettled).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledWith({ outcome: 'timeout' })

    const callsAfterSettle = fetchHost.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchHost.mock.calls.length).toBe(callsAfterSettle)
    expect(onSettled).toHaveBeenCalledTimes(1)

    // 取消后不再结算超时
    const onSettled2 = vi.fn()
    const poller2 = createCloudHostUpgradePoller({
      fetchHost: vi.fn().mockResolvedValue(host('1.0.0', '2.0.0')),
      onSettled: onSettled2,
    })
    poller2.start()
    await vi.advanceTimersByTimeAsync(0)
    poller2.cancel()
    await vi.advanceTimersByTimeAsync(3 * 60 * 1000)
    expect(onSettled2).not.toHaveBeenCalled()
  })

  it('T-UIR-POLLER4 慢请求期间到达 3 分钟截止，超时仅结算一次并忽略在途结果', async () => {
    let resolveFetch: ((value: ReturnType<typeof host>) => void) | undefined
    const fetchHost = vi.fn(
      () =>
        new Promise<ReturnType<typeof host>>((resolve) => {
          resolveFetch = resolve
        }),
    )
    const onSettled = vi.fn()
    const poller = createCloudHostUpgradePoller({ fetchHost, onSettled })

    poller.start()
    await vi.advanceTimersByTimeAsync(3 * 60 * 1000)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledWith({ outcome: 'timeout' })

    resolveFetch?.(host('2.21.0', '2.21.0'))
    await vi.advanceTimersByTimeAsync(0)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('T-UIR-POLLER5 查询失败按重试处理且仍串行推进，取消清理定时器', async () => {
    const fetchHost = vi
      .fn()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(host('2.21.0', '2.21.0'))
    const onSettled = vi.fn()
    const poller = createCloudHostUpgradePoller({ fetchHost, onSettled })

    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchHost).toHaveBeenCalledTimes(1)
    expect(onSettled).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchHost).toHaveBeenCalledTimes(2)
    expect(onSettled).toHaveBeenCalledWith({ outcome: 'success', currentVersion: '2.21.0' })

    // cancel 清理定时器：截止时间到达也不再结算
    const onSettled2 = vi.fn()
    const poller2 = createCloudHostUpgradePoller({
      fetchHost: vi.fn().mockResolvedValue(host('1.0.0', '2.0.0')),
      onSettled: onSettled2,
    })
    poller2.start()
    await vi.advanceTimersByTimeAsync(0)
    poller2.cancel()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(400_000)
    expect(onSettled2).not.toHaveBeenCalled()
  })
})
