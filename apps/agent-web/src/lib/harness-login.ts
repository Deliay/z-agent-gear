import type { HarnessType } from '@/graphql/types'

/**
 * Harness（Agent 工具）登录主动发起的版本判定与候选控制器筛选。
 * agent-gear 2.26.0 起支持设置项主动发起 `harness:login:start` / `harness:logout` / `harness:login:status`。
 * （仅前端用于隐藏入口，权威判定在服务端。）
 */
export const HARNESS_LOGIN_MIN_AGENT_GEAR_VERSION = '2.26.0'

/** ACP ServerType（小写 slug）：会话/命令载荷与 `kimi login` 口径。 */
export const HARNESS_SERVER_TYPE = 'kimi_code'

/**
 * HarnessType（云电脑 harnessTypes 契约枚举，大写）——**与 ACP ServerType 大小写不同**，
 * 云电脑候选判定必须按此枚举比较（`harnessTypes` 落库为 `KIMI_CODE`）。
 */
export const HARNESS_TYPE_FOR_SERVER: Record<string, HarnessType> = {
  [HARNESS_SERVER_TYPE]: 'KIMI_CODE',
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const pb = b.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(pa.length, pb.length)
  for (let i = 0; i < length; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** 控制器版本是否支持设置页主动登录（缺失/非法/低版本均为 false） */
export function isHarnessLoginSupported(version?: string | null): boolean {
  if (typeof version !== 'string' || version.trim() === '') return false
  return compareVersions(version, HARNESS_LOGIN_MIN_AGENT_GEAR_VERSION) >= 0
}

export interface HarnessLoginCandidateController {
  status: string
  type: string
  version: string
  cloudHost?: {
    deletedAt?: string | null
    harnessTypes?: HarnessType[] | null
  } | null
}

/** 可主动登录的控制器：在线 ∧（云电脑须包含 KIMI_CODE 且未软删）∧ agent-gear ≥ 2.26.0。 */
export function isHarnessLoginCandidate(controller: HarnessLoginCandidateController): boolean {
  if (controller.status !== 'online') return false
  if (controller.type === 'cloud') {
    const host = controller.cloudHost
    if (!host || host.deletedAt) return false
    if (!(host.harnessTypes ?? []).includes(HARNESS_TYPE_FOR_SERVER[HARNESS_SERVER_TYPE])) return false
  }
  return isHarnessLoginSupported(controller.version)
}

/** 设置页是否存在可主动登录的控制器（决定导航项是否出现）。 */
export function hasHarnessLoginCandidate(
  controllers: HarnessLoginCandidateController[] | null | undefined,
): boolean {
  return (controllers ?? []).some(isHarnessLoginCandidate)
}

export interface HarnessLoginStatusLabel {
  label: string
  tone: 'success' | 'muted' | 'warning'
}

/** 契约错误文案 → 中文提示（未命中回退原文，含「控制器上报的脱敏错误摘要」逐字透传；契约见 contracts/agent-session.graphql 新字段注释）。 */
export const HARNESS_LOGIN_ERROR_MESSAGES: Record<string, string> = {
  'controller not found': '控制器不存在或已被删除',
  'controller offline': '控制器离线，请稍后重试',
  'login already in progress': '登录进行中，请完成当前登录或取消后再试',
  'controller agent-gear version too old': '控制器工作组件版本过低（需 ≥ 2.26.0），请先升级',
  'harness login timed out': '登录发起超时，请重试',
  'harness login cancelled': '登录已取消',
  'harness login expired': '登录已过期，请重新发起',
  'harness login failed': '登录失败，请重试',
  'harness logout timed out': '登出超时，请重试',
  'unsupported harness server type': '不支持的 Harness 类型',
}

export function mapHarnessLoginError(message: string | null | undefined): string {
  if (!message) return '操作失败，请重试'
  return HARNESS_LOGIN_ERROR_MESSAGES[message] ?? message
}

/** 登录态展示文案：`UNKNOWN` 展示「未知」；会话温和提示只在 `LOGGED_OUT` 渲染（UNKNOWN 不引导，避免旧版控制器虚假入口）。 */
export function harnessLoginStatusLabel(
  status: string | null | undefined,
): HarnessLoginStatusLabel {
  switch (status) {
    case 'LOGGED_IN':
      return { label: '已登录', tone: 'success' }
    case 'LOGGED_OUT':
      return { label: '未登录', tone: 'muted' }
    default:
      return { label: '未知', tone: 'warning' }
  }
}
