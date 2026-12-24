import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery } from '@apollo/client/react'
import { Clock, Info, ListOrdered, RefreshCw, Save } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { GET_CONTROLLER_WORKFLOW_CONCURRENCY } from '@/graphql/queries'
import { SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS } from '@/graphql/mutations'
import type {
  ControllerWorkflowConcurrencyData,
  GetControllerWorkflowConcurrencyQuery,
  SetControllerMaxConcurrentWorkflowsMutation,
  SetControllerMaxConcurrentWorkflowsVariables,
} from '@/graphql/types'
import { formatShortDateTime } from '@/lib/format'

/** 仅在组件挂载（页签可见）时按需轮询，且页面不可见时停表 */
export const CONTROLLER_CONCURRENCY_POLL_INTERVAL_MS = 5000

const DEFAULT_MAX_CONCURRENT_WORKFLOWS = 2
const INPUT_VALIDATION_MESSAGE = '请输入 1~100 的整数'

function normalizeMaxConcurrentWorkflows(raw: unknown): number {
  if (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= 100
  ) {
    return raw
  }
  return DEFAULT_MAX_CONCURRENT_WORKFLOWS
}

function validateInput(raw: string): { value?: number; error?: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || !/^\d+$/.test(trimmed)) {
    return { error: INPUT_VALIDATION_MESSAGE }
  }
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return { error: INPUT_VALIDATION_MESSAGE }
  }
  return { value }
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message
  return fallback
}

function controllerStatusLabel(status: string): string {
  switch (status) {
    case 'offline':
      return '离线'
    case 'registering':
      return '注册中'
    case 'unbound':
      return '未绑定'
    default:
      return status
  }
}

interface ControllerWorkflowConcurrencySectionProps {
  controllerId: string
  /** 来自控制器列表的连接态；与单控制器查询的 status 共同决定离线提示 */
  controllerStatus?: string | null
}

/**
 * 控制器工作流并发设置区（本地控制器与云容器共用）：
 * - 仅选中「工作流并发」页签时挂载，按需单控制器查询 controller(id)，不向共享 GET_CONTROLLERS 注入聚合字段；
 * - 默认上限 2、范围 1~100 整数校验；服务端错误原样透传；保存成功后立即刷新概览；
 * - 页面可见时轻量轮询 5s，轮询期间保留输入与焦点（loading && !data 才进入加载态）；
 * - 概览展示上限/活跃/排队/剩余槽位与有序队列列表；无排队展示空态，错误态保留最近数据并可重试。
 */
export default function ControllerWorkflowConcurrencySection({
  controllerId,
  controllerStatus,
}: ControllerWorkflowConcurrencySectionProps) {
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  )
  useEffect(() => {
    const handleVisibility = () => {
      setPageVisible(document.visibilityState !== 'hidden')
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  const { data, loading, error, refetch } = useQuery<GetControllerWorkflowConcurrencyQuery>(
    GET_CONTROLLER_WORKFLOW_CONCURRENCY,
    {
      variables: { controllerId },
      fetchPolicy: 'cache-and-network',
      notifyOnNetworkStatusChange: false,
      pollInterval: pageVisible ? CONTROLLER_CONCURRENCY_POLL_INTERVAL_MS : 0,
    },
  )

  const controller = data?.controller ?? null
  // 单控制器轮询结果优先（5s 刷新连接态）；父级列表状态仅作首次加载/无查询结果时兜底
  const effectiveStatus = controller?.status ?? controllerStatus ?? null
  const controllerOnline = effectiveStatus === 'online'
  const controllerNonOnline = effectiveStatus != null && !controllerOnline
  const controllerOffline = effectiveStatus === 'offline'
  const concurrency: ControllerWorkflowConcurrencyData | null =
    controller?.workflowConcurrency ?? null
  const serverMax = normalizeMaxConcurrentWorkflows(
    controller?.maxConcurrentWorkflows ?? concurrency?.maxConcurrentWorkflows,
  )
  const activeCount = concurrency?.activeWorkflowCount ?? 0
  const queuedCount = concurrency?.queuedWorkflowCount ?? 0
  const slotsAvailable = concurrency?.slotsAvailable ?? Math.max(0, serverMax - activeCount)
  const queue = concurrency?.queue ?? []

  const [input, setInput] = useState(() => String(serverMax))
  const [validationError, setValidationError] = useState<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const dirtyRef = useRef(false)
  const serverMaxRef = useRef(serverMax)

  useEffect(() => {
    const previous = serverMaxRef.current
    serverMaxRef.current = serverMax
    if (!dirtyRef.current && serverMax !== previous) {
      setInput(String(serverMax))
    }
  }, [serverMax])

  const [saveSettings, saveState] = useMutation<
    SetControllerMaxConcurrentWorkflowsMutation,
    SetControllerMaxConcurrentWorkflowsVariables
  >(SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS)
  const saving = submitting || Boolean(saveState?.loading)

  const handleRetry = () => {
    void refetch?.()
  }

  const handleSave = async () => {
    if (saving) return
    const result = validateInput(input)
    if (result.error != null || result.value == null) {
      setValidationError(result.error ?? INPUT_VALIDATION_MESSAGE)
      return
    }
    setValidationError(null)
    setServerError(null)
    setSubmitting(true)
    try {
      const response = await saveSettings({
        variables: { controllerId, maxConcurrentWorkflows: result.value },
      })
      const savedRaw =
        response?.data?.setControllerMaxConcurrentWorkflows?.maxConcurrentWorkflows
      const saved = normalizeMaxConcurrentWorkflows(savedRaw ?? result.value)
      dirtyRef.current = false
      setInput(String(saved))
      toast.success('工作流并发上限已保存')
      try {
        await refetch?.()
      } catch {
        // 保存已成功；概览刷新失败由轮询/内联重试兜底，不误报保存失败
      }
    } catch (err) {
      const message = errorMessage(err, '保存失败，请重试')
      setServerError(message)
      toast.error(message)
    } finally {
      setSubmitting(false)
    }
  }

  const heading = (
    <div className="min-w-0">
      <h2 className="text-base font-semibold text-foreground">工作流并发</h2>
      <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">
        按控制器限制同时执行的受控工作流数量，默认 {DEFAULT_MAX_CONCURRENT_WORKFLOWS}，超出上限的
        AI 节点将按先进先出顺序排队等待。
      </p>
    </div>
  )

  const offlineNotice = controllerNonOnline ? (
    <div
      role="status"
      aria-live="polite"
      data-testid="workflow-concurrency-offline-notice"
      data-controller-status={effectiveStatus ?? undefined}
      className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning-text"
    >
      <Info className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {controllerOffline
          ? '控制器离线，排队项暂停调度，恢复在线后自动唤醒；配置与概览保留最近展示。'
          : `控制器当前非在线（${controllerStatusLabel(effectiveStatus ?? '')}），排队项暂停调度，恢复在线后自动唤醒；配置与概览保留最近展示。`}
      </span>
    </div>
  ) : null

  const errorText = validationError ?? serverError

  if (loading && !data) {
    return (
      <div className="min-w-0 space-y-4" data-testid="controller-workflow-concurrency-section">
        {heading}
        {offlineNotice}
        <div
          className="flex items-center gap-2 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground"
          role="status"
          aria-live="polite"
          data-testid="workflow-concurrency-loading"
        >
          <RefreshCw className="size-4 shrink-0 animate-spin" />
          <span>加载中...</span>
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="min-w-0 space-y-4" data-testid="controller-workflow-concurrency-section">
        {heading}
        {offlineNotice}
        <div
          role="alert"
          data-testid="workflow-concurrency-error"
          className="min-w-0 space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive-text"
        >
          <p className="wrap-anywhere font-medium">并发配置加载失败</p>
          <p className="wrap-anywhere text-xs text-muted-foreground">
            {errorMessage(error, '请检查网络或服务状态后重试')}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={handleRetry}>
            <RefreshCw className="size-3.5" />
            重试
          </Button>
        </div>
      </div>
    )
  }

  if (data && !controller) {
    return (
      <div className="min-w-0 space-y-4" data-testid="controller-workflow-concurrency-section">
        {heading}
        <div
          role="alert"
          data-testid="workflow-concurrency-controller-not-found"
          className="min-w-0 space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive-text"
        >
          <p className="wrap-anywhere font-medium">
            控制器不存在或不可见（Controller not found）
          </p>
          <p className="wrap-anywhere text-xs text-muted-foreground">
            无法读取或修改工作流并发配置；请返回控制器列表确认该控制器是否存在或已被删除。
          </p>
          <Button type="button" size="sm" variant="outline" onClick={handleRetry}>
            <RefreshCw className="size-3.5" />
            重试
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-w-0 space-y-4" data-testid="controller-workflow-concurrency-section">
      {heading}
      {offlineNotice}

      {error && (
        <div
          role="alert"
          data-testid="workflow-concurrency-refresh-error"
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive-text"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">
            并发概览刷新失败：{errorMessage(error, '请稍后重试')}
          </span>
          <Button type="button" size="xs" variant="outline" onClick={handleRetry}>
            <RefreshCw className="size-3" />
            重试
          </Button>
        </div>
      )}

      <section className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">
              单个控制器最大同时执行工作流数
            </div>
            <p className="mt-0.5 text-xs wrap-anywhere text-muted-foreground">
              仅接受 1~100 的整数；调大后立即唤醒排队项，调小后不中断执行中工作流（温和缩容）。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <label htmlFor="controller-max-concurrent-workflows" className="sr-only">
              单个控制器最大同时执行工作流数
            </label>
            <Input
              id="controller-max-concurrent-workflows"
              data-testid="workflow-concurrency-input"
              type="number" min={1} max={100} step={1}
              inputMode="numeric"
              value={input}
              aria-invalid={validationError != null}
              aria-describedby={
                validationError
                  ? 'workflow-concurrency-range-hint workflow-concurrency-error-message'
                  : 'workflow-concurrency-range-hint'
              }
              disabled={saving}
              onChange={(event) => {
                dirtyRef.current = true
                setInput(event.target.value)
                setValidationError(null)
                setServerError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !saving) void handleSave()
              }}
              className="w-24 tabular-nums"
            />
            <Button
              type="button"
              size="sm"
              data-testid="workflow-concurrency-save"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              <Save className="size-3.5" />
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
        <p id="workflow-concurrency-range-hint" className="text-xs text-muted-foreground">
          取值范围 1~100；未配置过的存量控制器默认按 2 展示与生效。
        </p>
        {errorText && (
          <p
            id="workflow-concurrency-error-message"
            role="alert"
            data-testid={
              validationError ? 'workflow-concurrency-validation-error' : 'workflow-concurrency-save-error'
            }
            className="wrap-anywhere text-xs text-destructive-text"
          >
            {errorText}
          </p>
        )}
      </section>

      <section className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <Info className="size-4 shrink-0 text-info-text" />
          <span>并发概览</span>
        </div>
        <dl className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="min-w-0 rounded-md border border-border bg-background p-3">
            <dt className="text-xs text-muted-foreground">并发上限</dt>
            <dd
              data-testid="workflow-concurrency-max"
              className="mt-1 text-lg font-semibold tabular-nums text-foreground"
            >
              {concurrency?.maxConcurrentWorkflows ?? serverMax}
            </dd>
          </div>
          <div className="min-w-0 rounded-md border border-border bg-background p-3">
            <dt className="text-xs text-muted-foreground">活跃工作流</dt>
            <dd
              data-testid="workflow-concurrency-active"
              className="mt-1 text-lg font-semibold tabular-nums text-foreground"
            >
              {activeCount}
            </dd>
          </div>
          <div className="min-w-0 rounded-md border border-border bg-background p-3">
            <dt className="text-xs text-muted-foreground">排队中工作流</dt>
            <dd
              data-testid="workflow-concurrency-queued"
              className="mt-1 text-lg font-semibold tabular-nums text-foreground"
            >
              {queuedCount}
            </dd>
          </div>
          <div className="min-w-0 rounded-md border border-border bg-background p-3">
            <dt className="text-xs text-muted-foreground">剩余可用槽位</dt>
            <dd
              data-testid="workflow-concurrency-slots"
              className="mt-1 text-lg font-semibold tabular-nums text-foreground"
            >
              {slotsAvailable}
            </dd>
          </div>
        </dl>

        <div className="min-w-0 space-y-2 border-t border-border pt-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ListOrdered className="size-3.5 shrink-0" />
            <span>有序排队队列</span>
          </div>
          {queue.length === 0 ? (
            <p
              data-testid="workflow-concurrency-queue-empty"
              className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground"
            >
              暂无排队工作流
            </p>
          ) : (
            <ol
              data-testid="workflow-concurrency-queue"
              className="min-w-0 divide-y divide-border rounded-md border border-border"
            >
              {queue.map((entry) => (
                <li
                  key={`${entry.workflowInstanceId}-${entry.position}`}
                  data-testid={`workflow-concurrency-queue-item-${entry.workflowInstanceId}`}
                  className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 p-2.5 text-xs"
                >
                  <span className="shrink-0 rounded bg-info/10 px-1.5 py-0.5 font-medium tabular-nums text-info-text">
                    第 {entry.position} 位
                  </span>
                  <Link
                    to={`/workflows/${entry.workflowInstanceId}`}
                    className="min-w-0 max-w-full flex-1 break-all text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    title={entry.workflowInstanceName}
                  >
                    {entry.workflowInstanceName}
                  </Link>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground"
                    title={entry.queuedAt}
                  >
                    <Clock className="size-3 shrink-0" />
                    {formatShortDateTime(entry.queuedAt) ?? '—'}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
    </div>
  )
}
