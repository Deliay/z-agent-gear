import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import { CLOUD_STORAGES } from '@/graphql/queries'
import { useSettingsOverview } from '@/stores/settingsOverview'
import { useWorkspaceAccess } from '@/stores/workspace'
import {
  ARCHIVE_CLOUD_STORAGE,
  DESTROY_CLOUD_STORAGE,
  RESTORE_CLOUD_STORAGE_TO_ARCHIVE,
} from '@/graphql/mutations'
import type {
  ArchiveCloudStorageMutation,
  CloudStorageData,
  DestroyCloudStorageMutation,
  GetCloudStoragesQuery,
  RestoreCloudStorageToArchiveMutation,
} from '@/graphql/types'
import {
  ARCHIVE_FAILED_DESTROY_WARNING,
  CLOUD_STORAGE_POLL_INTERVAL_MS,
  RESTORE_DESTRUCTIVE_WARNING,
  RESTORE_FAILED_DESTROY_WARNING,
  canArchiveStorage,
  canDestroyCloudStorage,
  canForkStorage,
  canRestoreStorage,
  cloudStorageErrorMessage,
  cloudStorageStatusBadgeVariant,
  cloudStorageStatusLabel,
  formatStorageBytes,
  hasFailedArchive,
  hasFailedRestore,
  isDestroyedStorageStatus,
  isTransientCloudStorage,
} from '@/lib/cloud-storage'
import { formatDateTime } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import NewCloudStorageDialog from './NewCloudStorageDialog'
import CloudStorageDetailDialog from './CloudStorageDetailDialog'
import ForkCloudStorageDialog from './ForkCloudStorageDialog'


function StorageRow({ storage, onDetail, onDestroy, onArchive, onRestore, onFork }: {
  storage: CloudStorageData
  onDetail: () => void
  onDestroy: () => void
  onArchive: () => void
  onRestore: () => void
  onFork: () => void
}) {
  const destroyable = canDestroyCloudStorage(storage)
  const archivable = canArchiveStorage(storage)
  const restorable = canRestoreStorage(storage)
  return (
    <li
      className="min-w-0 rounded-lg border border-border p-3"
      data-testid={`cloud-storage-item-${storage.id}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-sm font-medium">{storage.name}</span>
        <Badge variant={cloudStorageStatusBadgeVariant(storage.status)} className="shrink-0">
          {cloudStorageStatusLabel(storage.status)}
        </Badge>
        <span className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`查看 ${storage.name} 详情`}
            onClick={onDetail}
          >
            详情
          </Button>
          {archivable && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`归档 ${storage.name}`}
              onClick={onArchive}
            >
              归档
            </Button>
          )}
          {restorable && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`复原到归档 ${storage.name}`}
              onClick={onRestore}
            >
              {hasFailedRestore(storage) ? '重试复原' : '复原到归档'}
            </Button>
          )}
          {canForkStorage(storage) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`fork ${storage.name}`}
              onClick={onFork}
            >
              fork
            </Button>
          )}
          {destroyable && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              aria-label={`销毁 ${storage.name}`}
              onClick={onDestroy}
            >
              销毁
            </Button>
          )}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
        <div>容量：<span className="text-foreground">{storage.sizeGi}Gi</span></div>
        <div>
          实际占用：
          <span className="text-foreground">{formatStorageBytes(storage.usageBytes)}</span>
          {storage.usageUpdatedAt ? `（${formatDateTime(storage.usageUpdatedAt)} 更新）` : ''}
        </div>
        <div>
          每小时费用：<span className="text-foreground">{storage.hourlyCredits} credits</span>
        </div>
        <div>创建人：<span className="text-foreground">{storage.createdBy.name}</span></div>
        <div>创建时间：<span className="text-foreground">{formatDateTime(storage.createdAt)}</span></div>
        <div>
          挂载的云容器：
          <span className="text-foreground">{storage.attachedCloudHostName ?? '无'}</span>
        </div>
      </dl>
    </li>
  )
}

function DestroyedStorageRow({ storage }: { storage: CloudStorageData }) {
  const failed = storage.status === 'CREATE_FAILED'
  return (
    <div
      className="min-w-0 rounded-lg border border-border p-3 text-xs text-muted-foreground"
      data-testid={`destroyed-cloud-storage-${storage.id}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-sm font-medium text-foreground">
          {storage.name}
        </span>
        <Badge variant={cloudStorageStatusBadgeVariant(storage.status)} className="shrink-0">
          {cloudStorageStatusLabel(storage.status)}
        </Badge>
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
        <div>容量：{storage.sizeGi}Gi</div>
        <div>创建人：{storage.createdBy.name}</div>
        <div>
          {failed ? '失败时间' : '销毁时间'}：
          {formatDateTime(storage.destroyedAt)}
        </div>
        {failed && storage.failureReason && (
          <div className="min-w-0 break-words text-destructive-text">
            失败原因：{storage.failureReason}
          </div>
        )}
      </dl>
    </div>
  )
}

/**
 * 设置页「云存储」区块：主列表 + 「已销毁」折叠区（默认折叠、无操作入口）。
 * 工作区隔离由服务端 `x-workspace-id` 上下文保证，前端只查询当前工作区数据。
 */
export default function CloudStorageSection() {
  const [showDestroyed, setShowDestroyed] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [destroyTarget, setDestroyTarget] = useState<CloudStorageData | null>(null)
  const [destroying, setDestroying] = useState(false)
  const [destroyError, setDestroyError] = useState<string | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<CloudStorageData | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<CloudStorageData | null>(null)
  const [forkTarget, setForkTarget] = useState<CloudStorageData | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [convergedStorages, setConvergedStorages] = useState<CloudStorageData[] | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)

  const { workspace } = useWorkspaceAccess()
  const workspaceId = workspace?.id ?? null
  const convergenceTokenRef = useRef(0)
  const contextHasTransientRef = useRef(false)
  const previousQueryTransientRef = useRef(false)
  const pendingClearOverrideRef = useRef(false)

  const {
    data: settingsData,
    loading: settingsLoading,
    error: settingsError,
    refetch: refetchSettings,
  } = useSettingsOverview()
  const contextStorages = settingsData?.cloudStorages ?? []
  const mainQuery = {
    data: settingsData ? { cloudStorages: settingsData.cloudStorages } : undefined,
    loading: settingsLoading,
    error: settingsError,
    refetch: refetchSettings,
  }

  // 仅已挂载且当前聚合快照存在瞬态云存储时激活轻量条件查询；无瞬态/移动端折叠卸载时 skip
  const contextHasTransient = contextStorages.some(isTransientCloudStorage)
  useEffect(() => {
    contextHasTransientRef.current = contextHasTransient
  }, [contextHasTransient])
  const shouldPollStorages = !convergedStorages && contextHasTransient
  const storagesQuery = useQuery<GetCloudStoragesQuery>(CLOUD_STORAGES, {
    variables: { onlyAttachable: false, includeDestroyed: false },
    skip: !shouldPollStorages,
    pollInterval: CLOUD_STORAGE_POLL_INTERVAL_MS,
    fetchPolicy: 'cache-and-network',
  })
  const destroyedQuery = useQuery<GetCloudStoragesQuery>(CLOUD_STORAGES, {
    variables: { onlyAttachable: false, includeDestroyed: true },
    skip: !showDestroyed,
    fetchPolicy: 'cache-and-network',
  })
  const [destroyStorage] = useMutation<DestroyCloudStorageMutation>(DESTROY_CLOUD_STORAGE)
  const [archiveStorage] = useMutation<ArchiveCloudStorageMutation>(ARCHIVE_CLOUD_STORAGE)
  const [restoreStorage] = useMutation<RestoreCloudStorageToArchiveMutation>(
    RESTORE_CLOUD_STORAGE_TO_ARCHIVE,
  )

  // 展示优先级：收敛本地覆盖 > 条件查询最新结果 > 设置聚合上下文
  const queryStorages =
    shouldPollStorages || convergedStorages
      ? storagesQuery.data?.cloudStorages
      : undefined
  const storages = convergedStorages ?? queryStorages ?? contextStorages
  const destroyedStorages = (destroyedQuery.data?.cloudStorages ?? []).filter((storage) =>
    isDestroyedStorageStatus(storage.status),
  )
  const loading = mainQuery.loading && !mainQuery.data

  const refetchAll = async () => {
    await mainQuery.refetch()
    if (showDestroyed) await destroyedQuery.refetch()
  }

  const clearConvergedOverride = () => {
    convergenceTokenRef.current += 1
    pendingClearOverrideRef.current = false
    previousQueryTransientRef.current = false
    setConvergedStorages(null)
    setSyncError(null)
  }

  /** 显式操作/刷新后清理收敛覆盖并刷新设置聚合（与已销毁折叠区） */
  const refreshAfterExplicitAction = async () => {
    clearConvergedOverride()
    await refetchAll()
  }

  const syncConvergedStorages = async (token: number, includeDestroyed: boolean) => {
    setSyncError(null)
    try {
      if (includeDestroyed) {
        await refetchAll()
      } else {
        await refetchSettings()
      }
    } catch (err) {
      if (convergenceTokenRef.current !== token) return
      setSyncError(cloudStorageErrorMessage(err, '同步云存储状态失败，请稍后重试'))
      return
    }
    if (convergenceTokenRef.current !== token) return
    if (!contextHasTransientRef.current) {
      pendingClearOverrideRef.current = false
      setConvergedStorages(null)
    } else {
      // Context 尚未更新时保留收敛结果，等待设置聚合上下文同步完成后再清除覆盖
      pendingClearOverrideRef.current = true
    }
  }

  // 条件查询返回稳定列表（无瞬态）时收敛：保留最新结果、停止轮询并单次同步设置聚合
  useEffect(() => {
    const list = storagesQuery.data?.cloudStorages
    if (!list || convergedStorages) return
    if (storagesQuery.loading || storagesQuery.error) return
    const listHasTransient = list.some(isTransientCloudStorage)
    if (!contextHasTransient) {
      // Context 已由显式操作同步为稳定态：无需再建立收敛覆盖
      previousQueryTransientRef.current = listHasTransient
      return
    }
    const previousHadTransient =
      previousQueryTransientRef.current || contextHasTransient
    previousQueryTransientRef.current = listHasTransient
    if (listHasTransient || !previousHadTransient) return
    const token = convergenceTokenRef.current + 1
    convergenceTokenRef.current = token
    pendingClearOverrideRef.current = false
    setConvergedStorages(list)
    setSyncError(null)
    void syncConvergedStorages(token, showDestroyed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    storagesQuery.data,
    storagesQuery.loading,
    storagesQuery.error,
    convergedStorages,
    contextHasTransient,
    showDestroyed,
  ])

  // 设置聚合上下文已收敛后清除本地覆盖（避免陈旧快照重新激活轮询/回退旧状态）
  useEffect(() => {
    if (!pendingClearOverrideRef.current) return
    if (contextHasTransient) return
    pendingClearOverrideRef.current = false
    setConvergedStorages(null)
  }, [contextHasTransient])

  // 工作区切换：清理本地覆盖与同步错误，避免旧工作区收敛结果滞留
  useEffect(() => {
    convergenceTokenRef.current += 1
    pendingClearOverrideRef.current = false
    previousQueryTransientRef.current = false
    setConvergedStorages(null)
    setSyncError(null)
  }, [workspaceId])

  const handleRetrySync = () => {
    if (!convergedStorages) return
    const token = convergenceTokenRef.current + 1
    convergenceTokenRef.current = token
    void syncConvergedStorages(token, showDestroyed)
  }

  const handleDestroy = async () => {
    const target = destroyTarget
    if (!target || destroying) return
    setDestroying(true)
    setDestroyError(null)
    try {
      await destroyStorage({ variables: { id: target.id } })
      setDestroyTarget(null)
      toast.success('云存储已销毁')
      await refreshAfterExplicitAction()
    } catch (err) {
      setDestroyError(cloudStorageErrorMessage(err))
    } finally {
      setDestroying(false)
    }
  }

  const archiveFailedDestroy = hasFailedArchive(destroyTarget)
  const restoreFailedDestroy = hasFailedRestore(destroyTarget)

  const handleArchive = async () => {
    const target = archiveTarget
    if (!target || actionBusy) return
    setActionBusy(true)
    setActionError(null)
    try {
      await archiveStorage({ variables: { id: target.id } })
      setArchiveTarget(null)
      toast.success('已发起归档，完成后将按半价计费')
      await refreshAfterExplicitAction()
    } catch (err) {
      setActionError(cloudStorageErrorMessage(err))
    } finally {
      setActionBusy(false)
    }
  }

  const handleRestore = async () => {
    const target = restoreTarget
    if (!target || actionBusy) return
    setActionBusy(true)
    setActionError(null)
    try {
      await restoreStorage({ variables: { id: target.id } })
      setRestoreTarget(null)
      toast.success('已发起复原，完成后回到待挂载')
      await refreshAfterExplicitAction()
    } catch (err) {
      setActionError(cloudStorageErrorMessage(err))
    } finally {
      setActionBusy(false)
    }
  }

  return (
    <section className="min-w-0 space-y-4 border-t pt-6" data-testid="cloud-storage-section">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-lg font-medium text-foreground">云存储</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            云存储归属当前工作区，创建成功即开始按小时计费；停止云容器时可选归档（归档后按半价计费）。
          </p>
        </div>
        <Button type="button" onClick={() => setCreateOpen(true)}>
          新建云存储
        </Button>
      </div>

      {loading && !settingsData ? (
        <p className="text-sm text-muted-foreground">正在加载云存储...</p>
      ) : mainQuery.error && !mainQuery.data ? (
        <div className="space-y-2">
          <p role="alert" className="break-words text-sm text-destructive-text">
            云存储加载失败：{cloudStorageErrorMessage(mainQuery.error)}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => { void mainQuery.refetch() }}>
            重试
          </Button>
        </div>
      ) : storages.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center">
          <p className="text-sm font-medium text-foreground">暂无云存储</p>
          <p className="mt-1 text-xs text-muted-foreground">
            创建云存储后可在新建云容器时挂载为 /home/worker 主目录。
          </p>
          <Button type="button" className="mt-3" onClick={() => setCreateOpen(true)}>
            新建云存储
          </Button>
        </div>
      ) : (
        <ul className="min-w-0 space-y-2">
          {storages.map((storage) => (
            <StorageRow
              key={storage.id}
              storage={storage}
              onDetail={() => setDetailId(storage.id)}
              onDestroy={() => {
                setDestroyError(null)
                setDestroyTarget(storage)
              }}
              onArchive={() => {
                setActionError(null)
                setArchiveTarget(storage)
              }}
              onRestore={() => {
                setActionError(null)
                setRestoreTarget(storage)
              }}
              onFork={() => {
                setActionError(null)
                setForkTarget(storage)
              }}
            />
          ))}
        </ul>
      )}

      <div className="border-t pt-3">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={showDestroyed}
          onClick={() => setShowDestroyed((prev) => !prev)}
        >
          {showDestroyed ? '收起已销毁' : '已销毁'}
          {showDestroyed && destroyedStorages.length > 0 ? `（${destroyedStorages.length}）` : ''}
        </Button>
        {showDestroyed && (
          <div
            role="region"
            aria-label="已销毁的云存储"
            data-testid="destroyed-cloud-storages"
            className="mt-2 space-y-2"
          >
            {destroyedQuery.loading && !destroyedQuery.data ? (
              <p className="text-sm text-muted-foreground">正在加载已销毁记录...</p>
            ) : destroyedStorages.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无已销毁的云存储</p>
            ) : (
              destroyedStorages.map((storage) => (
                <DestroyedStorageRow key={storage.id} storage={storage} />
              ))
            )}
          </div>
        )}
      </div>

      {syncError && (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-destructive/40 p-3"
          data-testid="cloud-storage-sync-error"
        >
          <p className="break-words text-sm text-destructive-text">
            云存储状态同步失败：{syncError}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={handleRetrySync}>
            重试同步
          </Button>
        </div>
      )}

      {storagesQuery.error && !loading && storages.length > 0 && (
        <div role="alert" className="space-y-2" data-testid="cloud-storage-refresh-error">
          <p className="break-words text-sm text-destructive-text">
            云存储状态刷新失败：{cloudStorageErrorMessage(storagesQuery.error)}
          </p>
          {typeof storagesQuery.refetch === 'function' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => { void storagesQuery.refetch() }}
            >
              重试刷新
            </Button>
          )}
        </div>
      )}

      {destroyError && (
        <p role="alert" className="break-words text-sm text-destructive-text">
          {destroyError}
        </p>
      )}
      {actionError && (
        <p role="alert" className="break-words text-sm text-destructive-text">
          {actionError}
        </p>
      )}

      <NewCloudStorageDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false)
          void refreshAfterExplicitAction()
        }}
      />

      <CloudStorageDetailDialog
        open={detailId !== null}
        storageId={detailId}
        onClose={() => setDetailId(null)}
        onChanged={() => { void refreshAfterExplicitAction() }}
      />

      <ConfirmDialog
        open={destroyTarget !== null}
        onOpenChange={(open) => !open && setDestroyTarget(null)}
        title="销毁云存储"
        description={
          restoreFailedDestroy
            ? `${RESTORE_FAILED_DESTROY_WARNING}。销毁云存储会删除全部数据与当前归档，且不可恢复，确认销毁？`
            : archiveFailedDestroy
              ? `${ARCHIVE_FAILED_DESTROY_WARNING}。销毁云存储会删除全部数据与当前归档，且不可恢复，确认销毁？`
              : '销毁云存储会删除全部数据与当前归档，且不可恢复，确认销毁？'
        }
        confirmLabel="确认销毁"
        loading={destroying}
        onConfirm={handleDestroy}
      />

      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => !open && setArchiveTarget(null)}
        title="归档云存储"
        description="归档后将释放数据卷并转为半价计费；归档期间存储不可挂载。确认归档？"
        confirmLabel="确认归档"
        loading={actionBusy}
        onConfirm={handleArchive}
      />

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(open) => !open && setRestoreTarget(null)}
        title="复原到归档"
        description={`${RESTORE_DESTRUCTIVE_WARNING}。确认从归档重建当前云存储？`}
        confirmLabel="确认复原"
        loading={actionBusy}
        onConfirm={handleRestore}
      />

      <ForkCloudStorageDialog
        open={forkTarget !== null}
        source={forkTarget}
        onClose={() => setForkTarget(null)}
        onForked={() => { void refreshAfterExplicitAction() }}
      />
    </section>
  )
}
