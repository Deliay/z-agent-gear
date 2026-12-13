/** 前端展示格式化助手（与 admin-web 的 lib/format 口径一致）。 */

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 紧凑易读时间（本地时区 `MM-DD HH:mm`）。
 * 缺失或非法值返回 `null`，由调用方决定不渲染占位噪点。
 */
export function formatShortDateTime(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * 面向中文文案的相对时间：`刚刚 / N 分钟前 / N 小时前 / 昨天 / N 天前 / 本地日期`。
 * 用于「最后活动于 X 分钟前」等完整语句（D15）；禁止写成「已空闲 X 分钟」。
 * 缺失或非法值返回 `null`，由调用方决定不渲染。
 */
export function formatRelativeTimeText(
  value: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!value) return null
  const ts = new Date(value).getTime()
  if (Number.isNaN(ts)) return null
  const diffSec = Math.max(0, Math.floor((now.getTime() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay === 1) return '昨天'
  if (diffDay < 30) return `${diffDay} 天前`
  return new Date(ts).toLocaleDateString('zh-CN')
}

/**
 * 侧边栏紧凑相对时间：`刚刚 / Nm / Nh / 昨天 / Nd / 本地日期`。
 * 原 `SessionsPanel` 私有实现迁移至此，保持行为逐字一致；注入 `now` 便于确定性测试。
 */
export function formatRelativeTime(
  value: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!value) return null
  const ts = new Date(value).getTime()
  if (Number.isNaN(ts)) return null
  const diffSec = Math.max(0, Math.floor((now.getTime() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay === 1) return '昨天'
  if (diffDay < 30) return `${diffDay}d`
  return new Date(ts).toLocaleDateString('zh-CN')
}
