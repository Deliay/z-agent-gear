import { describe, expect, it } from 'vitest'
import { formatRelativeTime, formatRelativeTimeText, formatShortDateTime } from '../format'

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

describe('formatShortDateTime（T-WFUX2）', () => {
  it('输出本地时区 MM-DD HH:mm', () => {
    const iso = '2026-11-27T05:04:00Z'
    const date = new Date(iso)
    const expected = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`

    expect(formatShortDateTime(iso)).toBe(expected)
    expect(formatShortDateTime(iso)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('缺失或非法时间返回 null（调用方不渲染占位噪点）', () => {
    expect(formatShortDateTime(null)).toBeNull()
    expect(formatShortDateTime(undefined)).toBeNull()
    expect(formatShortDateTime('')).toBeNull()
    expect(formatShortDateTime('not-a-date')).toBeNull()
  })
})

describe('formatRelativeTime（T-WFUX2）', () => {
  const now = new Date('2026-11-27T12:00:00Z')

  it('刚刚 / 分钟 / 小时', () => {
    expect(formatRelativeTime(new Date(now.getTime() - 30_000).toISOString(), now)).toBe('刚刚')
    expect(formatRelativeTime(new Date(now.getTime() - 5 * 60_000).toISOString(), now)).toBe('5m')
    expect(formatRelativeTime(new Date(now.getTime() - 3 * 3_600_000).toISOString(), now)).toBe('3h')
  })

  it('昨天 / N 天 / 本地日期', () => {
    expect(formatRelativeTime(new Date(now.getTime() - 24 * 3_600_000).toISOString(), now)).toBe('昨天')
    expect(formatRelativeTime(new Date(now.getTime() - 5 * 24 * 3_600_000).toISOString(), now)).toBe('5d')
    expect(formatRelativeTime(new Date(now.getTime() - 45 * 24 * 3_600_000).toISOString(), now)).toBe(
      new Date(now.getTime() - 45 * 24 * 3_600_000).toLocaleDateString('zh-CN'),
    )
  })

  it('未来时间按刚刚处理，非法/缺失返回 null', () => {
    expect(formatRelativeTime(new Date(now.getTime() + 60_000).toISOString(), now)).toBe('刚刚')
    expect(formatRelativeTime(null, now)).toBeNull()
    expect(formatRelativeTime('nope', now)).toBeNull()
  })
})

describe('formatRelativeTimeText（T-WGWEB2，D15）', () => {
  const now = new Date('2026-11-27T12:00:00Z')

  it('输出中文完整相对时间，供「最后活动于 X」使用', () => {
    expect(formatRelativeTimeText(new Date(now.getTime() - 30_000).toISOString(), now)).toBe('刚刚')
    expect(formatRelativeTimeText(new Date(now.getTime() - 5 * 60_000).toISOString(), now)).toBe(
      '5 分钟前',
    )
    expect(formatRelativeTimeText(new Date(now.getTime() - 3 * 3_600_000).toISOString(), now)).toBe(
      '3 小时前',
    )
    expect(
      formatRelativeTimeText(new Date(now.getTime() - 24 * 3_600_000).toISOString(), now),
    ).toBe('昨天')
    expect(
      formatRelativeTimeText(new Date(now.getTime() - 5 * 24 * 3_600_000).toISOString(), now),
    ).toBe('5 天前')
    expect(
      formatRelativeTimeText(new Date(now.getTime() - 45 * 24 * 3_600_000).toISOString(), now),
    ).toBe(new Date(now.getTime() - 45 * 24 * 3_600_000).toLocaleDateString('zh-CN'))
  })

  it('未来时间按刚刚处理，非法/缺失返回 null', () => {
    expect(formatRelativeTimeText(new Date(now.getTime() + 60_000).toISOString(), now)).toBe('刚刚')
    expect(formatRelativeTimeText(null, now)).toBeNull()
    expect(formatRelativeTimeText(undefined, now)).toBeNull()
    expect(formatRelativeTimeText('', now)).toBeNull()
    expect(formatRelativeTimeText('not-a-date', now)).toBeNull()
  })
})
