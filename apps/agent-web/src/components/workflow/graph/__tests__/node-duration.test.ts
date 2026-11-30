import { describe, expect, it } from 'vitest'
import { formatElapsed, nodeDurationText } from '../node-duration'

describe('节点耗时格式化（D-08）', () => {
  it('按 m/s 与 h/m 分档，秒级补零到 2 位', () => {
    expect(formatElapsed(0)).toBe('0s')
    expect(formatElapsed(1_000)).toBe('1s')
    expect(formatElapsed(45_000)).toBe('45s')
    expect(formatElapsed(134_000)).toBe('2m 14s')
    expect(formatElapsed(60_000)).toBe('1m')
    expect(formatElapsed(3_600_000)).toBe('1h')
    expect(formatElapsed(3_661_000)).toBe('1h 1m')
  })

  it('非法/负值降级为 null', () => {
    expect(formatElapsed(-1)).toBeNull()
    expect(formatElapsed(Number.NaN)).toBeNull()
  })

  it('仅执行中节点展示耗时（startedAt 派生）；完成态无结束时间则降级', () => {
    const now = new Date('2026-11-30T10:02:14Z')
    expect(nodeDurationText('RUNNING', '2026-11-30T10:00:00Z', now)).toBe('2m 14s')
    expect(nodeDurationText('REWORK', '2026-11-30T10:00:00Z', now)).toBe('2m 14s')
    // 缺少 startedAt / 已结束但无完成时间：不造假
    expect(nodeDurationText('RUNNING', null, now)).toBeNull()
    expect(nodeDurationText('DONE', '2026-11-30T10:00:00Z', now)).toBeNull()
    expect(nodeDurationText('READY', '2026-11-30T10:00:00Z', now)).toBeNull()
  })
})
