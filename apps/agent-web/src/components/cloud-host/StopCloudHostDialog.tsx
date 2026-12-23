import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { CLOUD_HOST_STOP_IMPACT } from '../../graphql/queries'
import { STOP_CLOUD_HOST } from '../../graphql/mutations'
import type {
  CloudHostData,
  CloudHostStopImpactData,
  CloudHostStopImpactQuery,
  StopCloudHostMutation,
} from '../../graphql/types'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

interface StopCloudHostDialogProps {
  open: boolean
  cloudHost: Pick<CloudHostData, 'id' | 'name'>
  onClose: () => void
  onStopped: (cloudHost: CloudHostData) => void
}

const LOSS_WARNING = '停止云容器会导致所有会话永久丢失，是否继续'

/** 服务端契约错误 → 前台中文文案（与 NewCloudHostDialog 口径一致，R2-22） */
const SERVER_ERROR_MESSAGES: Record<string, string> = {
  'stopping this cloud host will permanently lose all active sessions': LOSS_WARNING,
  'control plane unavailable': '控制面暂时不可用，请稍后重试',
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return SERVER_ERROR_MESSAGES[error.message.trim()] ?? error.message
  }
  return '停止云容器失败，请稍后重试'
}

/**
 * 停止云容器：打开时查询停止影响。
 * - 有活动会话：展示逐字告警，确认后传 force=true；
 * - 无活动会话：不弹告警，直接 stopCloudHost(force=false)。
 */
export default function StopCloudHostDialog({
  open,
  cloudHost,
  onClose,
  onStopped,
}: StopCloudHostDialogProps) {
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [autoStopFailed, setAutoStopFailed] = useState(false)
  const [archiveStorage, setArchiveStorage] = useState(true)
  const [impactRefreshing, setImpactRefreshing] = useState(false)
  const [impactRefreshError, setImpactRefreshError] = useState<string | null>(null)
  const autoStopRef = useRef(false)
  const generationRef = useRef(0)
  const mountedRef = useRef(true)
  const [stopCloudHost] = useMutation<StopCloudHostMutation>(STOP_CLOUD_HOST)

  const { data, loading, error: impactError, refetch } = useQuery<CloudHostStopImpactQuery>(
    CLOUD_HOST_STOP_IMPACT,
    {
      variables: { id: cloudHost.id },
      skip: !open,
      fetchPolicy: 'network-only',
    },
  )

  const impact: CloudHostStopImpactData | undefined = data?.cloudHostStopImpact
  const storage = impact?.storage ?? null
  const storageId = storage?.id ?? null
  const storageStatus = storage?.status ?? null
  // 仅「已挂载」的存储可归档；未挂载完成时不渲染可选值、不下发该字段。
  const canArchiveStorage = storageStatus === 'ATTACHED'

  const isStaleGeneration = (generation: number) =>
    !mountedRef.current || generation !== generationRef.current

  useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      generationRef.current += 1
    }
  }, [])

  useLayoutEffect(() => {
    generationRef.current += 1
    autoStopRef.current = false
    setStopping(false)
    setError(null)
    setAutoStopFailed(false)
    setArchiveStorage(true)
    setImpactRefreshing(false)
    setImpactRefreshError(null)
  }, [open, cloudHost.id])

  // 默认勾选归档；存储尚未挂载完成时关闭勾选且不下发（服务端按原状态回滚）。
  useEffect(() => {
    if (storageStatus) setArchiveStorage(storageStatus === 'ATTACHED')
    else setArchiveStorage(true)
  }, [storageId, storageStatus])

  /** 受控重拉影响范围：失败记录本地错误并保持确认禁用；过期代际结果丢弃 */
  const refreshImpact = useCallback(async () => {
    if (!mountedRef.current) return
    const generation = generationRef.current
    setImpactRefreshing(true)
    setImpactRefreshError(null)
    try {
      const result = await refetch()
      if (isStaleGeneration(generation)) return
      const resultError = (result as unknown as { error?: unknown } | undefined)?.error
      if (resultError) throw resultError
    } catch (err) {
      if (isStaleGeneration(generation)) return
      setImpactRefreshError(getErrorMessage(err))
    } finally {
      if (!isStaleGeneration(generation)) setImpactRefreshing(false)
    }
  }, [refetch])

  const handleStop = useCallback(async (force: boolean) => {
    if (!mountedRef.current) return
    const generation = generationRef.current
    setStopping(true)
    setError(null)
    try {
      const { data: result } = await stopCloudHost({
        variables: {
          id: cloudHost.id,
          force,
          ...(storage && canArchiveStorage ? { archiveStorage } : {}),
        },
      })
      if (isStaleGeneration(generation)) return
      const stopped = result?.stopCloudHost
      if (!stopped) {
        // 契约返回空值：不能停留在「停止中」，回到可重试状态并刷新影响数据
        setError('停止云容器失败，请重试')
        if (!force) {
          setAutoStopFailed(true)
          void refreshImpact()
        }
        return
      }
      onStopped(stopped)
    } catch (err) {
      if (isStaleGeneration(generation)) return
      setError(getErrorMessage(err))
      // 自动停止在「impact 查询 → stop」之间出现了新会话：允许用户确认强制停止，
      // 并重新拉取 impact 以展示最新活动会话数。
      if (!force) {
        setAutoStopFailed(true)
        void refreshImpact()
      }
    } finally {
      if (!isStaleGeneration(generation)) setStopping(false)
    }
  }, [cloudHost.id, onStopped, stopCloudHost, refreshImpact, storage, canArchiveStorage, archiveStorage])

  // 无活动会话且未挂载云存储：直接停止，不展示告警。
  // 挂载云存储时必须展示确认区（含归档勾选项），不自动跳过（D1）。
  useEffect(() => {
    if (!open || loading || impactRefreshing || impactRefreshError || impactError) return
    if (!impact) return
    if (impact.activeSessionCount > 0) return
    if (impact.storage) return
    if (autoStopRef.current || autoStopFailed) return
    autoStopRef.current = true
    void handleStop(false)
  }, [
    open,
    loading,
    impact,
    handleStop,
    autoStopFailed,
    impactRefreshing,
    impactRefreshError,
    impactError,
  ])

  const hasActiveSessions = (impact?.activeSessionCount ?? 0) > 0
  const sessions = impact?.sessions ?? []
  const needsConfirm = hasActiveSessions || Boolean(storage) || autoStopFailed
  const stopDisabled =
    stopping || loading || impactRefreshing || Boolean(impactError || impactRefreshError)

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>停止云容器</DialogTitle>
          <DialogDescription>
            {cloudHost.name}
          </DialogDescription>
        </DialogHeader>

        {needsConfirm && !loading && !impactError && !impactRefreshing && !impactRefreshError && (
          <h3 className="text-sm font-semibold text-foreground" data-testid="cloud-host-stop-impact-title">
            影响范围
          </h3>
        )}

        {loading || impactRefreshing ? (
          <p className="text-sm text-muted-foreground">正在检查活动会话...</p>
        ) : impactError || impactRefreshError ? (
          <div className="space-y-2">
            <p role="alert" className="break-words text-sm text-destructive-text">
              {impactError ? getErrorMessage(impactError) : impactRefreshError}
            </p>
            <Button type="button" variant="outline" onClick={() => { void refreshImpact() }}>
              重试
            </Button>
          </div>
        ) : hasActiveSessions ? (
          <div className="space-y-2">
            <p className="text-sm font-medium text-destructive-text">{LOSS_WARNING}</p>
            <p className="text-sm text-muted-foreground">
              当前有 {impact?.activeSessionCount} 个活动会话。
            </p>
            {sessions.length > 0 ? (
              <ul
                className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2"
                data-testid="cloud-host-stop-sessions"
              >
                {sessions.map((session) => (
                  <li key={session.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate" title={session.title}>
                      {session.title || '未命名会话'}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{session.status}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="cloud-host-stop-sessions-empty">
                暂无会话明细
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {storage ? '请确认停止选项后继续' : '正在停止云容器...'}
          </p>
        )}

        {storage && (
          <div className="space-y-2 rounded-md border border-border p-3">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                aria-label="归档云存储"
                checked={canArchiveStorage && archiveStorage}
                disabled={!canArchiveStorage || stopping}
                onChange={(event) => setArchiveStorage(event.target.checked)}
              />
              <span className="min-w-0 break-words">
                停止时归档云存储（{storage.name}）
              </span>
            </label>
            <p className="text-xs text-muted-foreground">
              勾选：归档后按半价计费；不勾选：存储回到待挂载并继续全价计费，数据原样保留
            </p>
            <p className="text-xs text-muted-foreground" data-testid="cloud-host-stop-storage-impact">
              存储影响：{canArchiveStorage && archiveStorage ? '停止后归档（半价计费）' : '不归档（保持全价计费）'}
            </p>
            {!canArchiveStorage && (
              <p className="text-xs text-muted-foreground">
                存储尚未挂载完成，停止后按原状态回滚（不归档）
              </p>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="break-words text-sm text-destructive-text">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={stopping}>
            取消
          </Button>
          {(needsConfirm ||
            Boolean((impactError || impactRefreshError) && !loading && !impactRefreshing)) && (
            <Button
              type="button"
              variant="destructive"
              disabled={stopDisabled}
              onClick={() => {
                if (stopDisabled || !impact) return
                void handleStop(hasActiveSessions)
              }}
            >
              {stopping ? '停止中...' : '继续停止'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
