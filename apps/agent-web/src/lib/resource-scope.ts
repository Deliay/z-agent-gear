import type { ControllerResourceScopeCapabilitiesData } from '@/graphql/types'
import type {
  InstantiateSource,
  ResourceScopeData,
  ResourceScopeIsolationMode,
  ResourceScopeRootKind,
  ResourceScopeStaleBindingData,
  ResourceScopeStatus,
  WorkflowIsolationPreference,
} from '@/graphql/workflow'
import {
  RESOURCE_SCOPE_STATUS_MATRIX,
  resourceScopeStatusVisual,
  type StatusVisual,
} from './status-matrix'

/**
 * 资源进程域（Workflow Resource Scope）前端展示唯一口径：
 * 状态文案/语义色、执行模式标签、降级提示、旧控制器残留标签、轮询与未释放标识判定。
 * 组件不得自行拼接第二套状态/颜色映射或自行推断按钮可用性（按钮口径取服务端派生布尔）。
 */

export { RESOURCE_SCOPE_STATUS_MATRIX, resourceScopeStatusVisual }

export const degradeHint =
  '当前控制器不支持进程域隔离，仅回收平台侧资源（会话 / 端口映射）'

/** 仅 PROVISIONING / RELEASING 需要短间隔轮询收敛 */
export const RESOURCE_SCOPE_POLL_INTERVAL_FAST = 2000
export const RESOURCE_SCOPE_POLL_INTERVAL_NORMAL = 5000

export function resourceScopeStatusLabel(status?: ResourceScopeStatus | string | null): string {
  if (!status) return ''
  return (RESOURCE_SCOPE_STATUS_MATRIX[status as ResourceScopeStatus] ?? { label: status }).label
}

export function resourceScopeStatusBadge(status?: ResourceScopeStatus | string | null): StatusVisual {
  return resourceScopeStatusVisual(status)
}

/** 执行模式中文标签 */
export function isolationModeLabel(mode?: ResourceScopeIsolationMode | string | null): string {
  if (mode === 'SUB_WORKER') return '子工作隔离模式'
  if (mode === 'SHARED') return '普通共享模式'
  return ''
}

/** 执行模式前端展示说明 */
export function isolationModeDescription(mode?: ResourceScopeIsolationMode | string | null): string {
  if (mode === 'SUB_WORKER') {
    return '为流程建立独立进程域：沿途会话、后台服务、容器与端口映射统一受管，流程结束统一回收。'
  }
  if (mode === 'SHARED') {
    return '不建立进程域，沿用既有会话/Worktree 回收行为，不额外展示隔离状态。'
  }
  return ''
}

/** 已配置工作流优先执行模式中文标签（缺失/未知归一 SUB_WORKER_PREFERRED） */
export function workflowIsolationPreferenceLabel(
  preference?: WorkflowIsolationPreference | string | null,
): string {
  return preference === 'SHARED' ? '普通共享模式' : '子工作隔离模式优先'
}

/**
 * 默认执行模式：云容器默认子工作隔离；本地/非云容器默认普通共享。
 * 与后端 resolveDefaultIsolationMode 同口径；未知控制器按保守的 SHARED 处理。
 */
export function resolveDefaultIsolationMode(
  controller?: { type?: string | null } | null,
): ResourceScopeIsolationMode {
  return controller?.type === 'cloud' ? 'SUB_WORKER' : 'SHARED'
}

export function controllerSupportsResourceScope(controller?: {
  resourceScopeCapabilities?: ControllerResourceScopeCapabilitiesData | null
} | null): boolean {
  return controller?.resourceScopeCapabilities?.supported === true
}

/** 能力缺失/不支持时展示降级提示（不阻断提交）；仅当前实际选中子工作隔离模式时展示 */
export function shouldShowResourceScopeDegradeHint(
  controller?: {
    resourceScopeCapabilities?: ControllerResourceScopeCapabilitiesData | null
  } | null,
  isolationMode: ResourceScopeIsolationMode = 'SUB_WORKER',
): boolean {
  if (!controller) return false
  if (isolationMode !== 'SUB_WORKER') return false
  return !controllerSupportsResourceScope(controller)
}

export interface ResolveInstantiateIsolationModeInput {
  source: InstantiateSource
  preference?: WorkflowIsolationPreference | null
  controller?: {
    type?: string | null
    resourceScopeCapabilities?: ControllerResourceScopeCapabilitiesData | null
  } | null
}

export interface InstantiateIsolationModeResolution {
  mode: ResourceScopeIsolationMode
  explanation: string | null
}

/**
 * 实例化弹窗执行模式自动预选唯一口径：
 * - 已配置工作流：按配置优先执行模式 + 目标控制器当前能力解析并给出说明；
 * - 模板 / 空白：维持既有默认规则，无自动解析说明。
 */
export function resolveInstantiateIsolationMode({
  source,
  preference,
  controller,
}: ResolveInstantiateIsolationModeInput): InstantiateIsolationModeResolution {
  if (source !== 'CONFIGURED') {
    return { mode: resolveDefaultIsolationMode(controller), explanation: null }
  }
  if (preference === 'SHARED') {
    return { mode: 'SHARED', explanation: '该已配置工作流优先使用普通共享模式' }
  }
  if (controllerSupportsResourceScope(controller)) {
    return {
      mode: 'SUB_WORKER',
      explanation: '当前控制器支持子工作隔离，已按优先执行模式自动选择子工作隔离模式',
    }
  }
  return {
    mode: 'SHARED',
    explanation: '当前控制器不支持子工作隔离，已按优先执行模式自动使用普通共享模式',
  }
}

export interface ResourceScopeSummary {
  activeSessionCount: number
  childCount: number
  gatewayCount: number
}

/** 活跃资源摘要计数（服务端返回值直接展示，不做二次过滤） */
export function resourceScopeSummary(scope?: ResourceScopeData | null): ResourceScopeSummary {
  return {
    activeSessionCount: scope?.activeSessionCount ?? 0,
    childCount: scope?.children.length ?? 0,
    gatewayCount: scope?.gateways.length ?? 0,
  }
}

export function childKindLabel(kind: ResourceScopeRootKind): string {
  return kind === 'WORKGROUP' ? '工作组' : '工作流'
}

export function rootPathForScope(rootKind: ResourceScopeRootKind, rootId: string): string {
  return rootKind === 'WORKGROUP' ? `/workgroups/${rootId}` : `/workflows/${rootId}`
}

export function staleBindingControllerLabel(binding: ResourceScopeStaleBindingData): string {
  const name = binding.controllerName?.trim()
  return name ? name : binding.controllerId
}

export function staleBindingLabel(binding: ResourceScopeStaleBindingData): string {
  return `旧控制器残留进程域（${staleBindingControllerLabel(binding)}）`
}

export function staleBindingStatusLabel(status: ResourceScopeStaleBindingData['status']): string {
  return status === 'RELEASE_FAILED' ? '清理失败' : '已清理'
}

export function failedStaleBindings(scope?: ResourceScopeData | null): ResourceScopeStaleBindingData[] {
  return (scope?.staleBindings ?? []).filter((binding) => binding.status === 'RELEASE_FAILED')
}

export function releasedStaleBindings(scope?: ResourceScopeData | null): ResourceScopeStaleBindingData[] {
  return (scope?.staleBindings ?? []).filter((binding) => binding.status === 'RELEASED')
}

/** 是否展示「资源未释放」标识：只认服务端派生布尔，不自行推断 */
export function shouldShowUnreleasedBadge(resourceUnreleased?: boolean | null): boolean {
  return resourceUnreleased === true
}

/** 仅创建中/释放中需要短间隔轮询，其余状态按页面常规轮询 */
export function shouldPollScope(status?: ResourceScopeStatus | string | null): boolean {
  return status === 'PROVISIONING' || status === 'RELEASING'
}

export function scopePollInterval(status?: ResourceScopeStatus | string | null): number {
  return shouldPollScope(status)
    ? RESOURCE_SCOPE_POLL_INTERVAL_FAST
    : RESOURCE_SCOPE_POLL_INTERVAL_NORMAL
}

/**
 * ACTIVE / DEGRADED 且存在失败旧绑定：按钮「重试清理旧控制器残留」（仅重试旧绑定，不销毁当前域）。
 * 严格依赖服务端 canRetryRelease 与 failed staleBindings，不在前端自行拼接状态公式。
 */
export function canRetryStaleBindingsOnly(scope?: ResourceScopeData | null): boolean {
  if (!scope) return false
  return (
    (scope.status === 'ACTIVE' || scope.status === 'DEGRADED') &&
    scope.canRetryRelease &&
    failedStaleBindings(scope).length > 0
  )
}

/** 释放失败态的重试入口：服务端 canRetryRelease 且 status=RELEASE_FAILED */
export function shouldShowRetryRelease(scope?: ResourceScopeData | null): boolean {
  return Boolean(scope && scope.status === 'RELEASE_FAILED' && scope.canRetryRelease)
}

/** 立即释放入口：严格按服务端 canRelease */
export function shouldShowReleaseResource(scope?: ResourceScopeData | null): boolean {
  return Boolean(scope?.canRelease)
}

/** 控制器/进程域降级提示文案（按 scope 状态） */
export function scopeDegradeReasonText(scope?: ResourceScopeData | null): string {
  if (!scope || scope.status !== 'DEGRADED') return ''
  const reason = scope.degradeReason?.trim()
  return reason ? `${degradeHint}（原因：${reason}）` : degradeHint
}

export function scopeReleaseErrorText(scope?: ResourceScopeData | null): string {
  if (!scope || scope.status !== 'RELEASE_FAILED') return ''
  return scope.releaseError?.trim() || '资源释放失败，请稍后重试'
}
