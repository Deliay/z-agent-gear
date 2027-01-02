import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { Cloud } from 'lucide-react';
import { ADMIN_CLOUD_CONTAINERS, ADMIN_CLOUD_WORKLOADS } from '@/graphql/queries';
import {
  ADMIN_START_CLOUD_CONTAINER,
  ADMIN_DESTROY_CLOUD_CONTAINER,
} from '@/graphql/mutations';
import type {
  CloudContainerData,
  CloudContainerPurpose,
  CloudWorkloadSelectionData,
  GetAdminCloudContainersQuery,
  GetAdminCloudWorkloadsQuery,
} from '@/graphql/types';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { QueryError } from '@/components/ui/query-error';
import { LoadingSkeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatOnlineDuration } from '@/lib/format';
import { useDocumentHidden } from '@/hooks/useDocumentHidden';
import {
  deriveContainersPollInterval,
  getRefreshErrorMessage,
  isTerminalContainerStatus,
} from '@/lib/cloud-container-polling';
import ContainerStatusBadge from '@/components/cloud-containers/ContainerStatusBadge';
import ContainerBaseImageCell from '@/components/cloud-containers/ContainerBaseImageCell';
import StartContainerDialog from '@/components/cloud-containers/StartContainerDialog';
import DestroyConfirmDialog from '@/components/cloud-containers/DestroyConfirmDialog';
import WorkloadLogsDialog from '@/components/cloud-containers/WorkloadLogsDialog';
import { CONTAINER_PURPOSE_LABELS } from '@/components/cloud-containers/labels';
import { extractBaseImageCatalog } from '@/lib/workload-container';
import { mapWorkloadError } from '@/lib/workload-errors';
import * as T from '@/lib/table-styles'

export default function CloudContainersPage() {
  const hidden = useDocumentHidden();
  const prevHiddenRef = useRef(hidden);
  // 10s 轮询，标签页隐藏时暂停（Apollo v4：加载分支必须 `loading && !data`，否则每次轮询卸载整页）
  const { data, loading, error, refetch } = useQuery<GetAdminCloudContainersQuery>(ADMIN_CLOUD_CONTAINERS, {
    pollInterval: deriveContainersPollInterval(hidden),
  });
  // 启动对话框可选的工作负载；独立查询，不影响容器轮询
  const {
    data: workloadsData,
    loading: workloadsLoading,
    error: workloadsError,
    refetch: refetchWorkloads,
  } = useQuery<GetAdminCloudWorkloadsQuery>(ADMIN_CLOUD_WORKLOADS);
  const [startContainer] = useMutation(ADMIN_START_CLOUD_CONTAINER);
  const [destroyContainer] = useMutation(ADMIN_DESTROY_CLOUD_CONTAINER);

  const [startOpen, setStartOpen] = useState(false);
  const [destroying, setDestroying] = useState<CloudContainerData | null>(null);
  const [destroyBusy, setDestroyBusy] = useState(false);
  const [logsFor, setLogsFor] = useState<CloudContainerData | null>(null);
  const lastRefreshErrorRef = useRef<string | null>(null);

  const containers = useMemo(() => data?.adminCloudContainers ?? [], [data]);
  const workloads = useMemo(
    () => workloadsData?.adminCloudWorkloads ?? [],
    [workloadsData],
  );
  const baseImageCatalog = useMemo(() => extractBaseImageCatalog(workloads), [workloads]);
  // 降级提示由契约字段承载（控制面在线标记），而非依赖 Apollo error
  const controlPlaneOffline = data?.adminCloudContainerControlPlane?.online === false;

  // 从隐藏切回可见时立即补拉一次最新数据（不引入第二个轮询源）
  useEffect(() => {
    if (prevHiddenRef.current && !hidden) {
      void refetch();
    }
    prevHiddenRef.current = hidden;
  }, [hidden, refetch]);

  // 初始加载失败走整页错误态；已有数据后的刷新失败保留列表并 toast 提示（同一错误不重复刷屏）
  useEffect(() => {
    if (error && data) {
      const message = mapWorkloadError(getRefreshErrorMessage(error));
      if (lastRefreshErrorRef.current !== message) {
        lastRefreshErrorRef.current = message;
        toast.error(message);
      }
    } else if (!error) {
      lastRefreshErrorRef.current = null;
    }
  }, [error, data]);

  // 确认框打开期间容器若经轮询进入终态，关闭确认框避免误提交
  useEffect(() => {
    if (!destroying) return;
    const latest = containers.find((item) => item.id === destroying.id) ?? destroying;
    if (isTerminalContainerStatus(latest.status)) {
      setDestroying(null);
    }
  }, [containers, destroying]);

  const liveLogsFor = logsFor
    ? containers.find((item) => item.id === logsFor.id) ?? logsFor
    : null;

  const handleStart = async (
    purpose: CloudContainerPurpose,
    workloadsSelection: CloudWorkloadSelectionData[],
    containerKey?: string,
  ) => {
    const trimmedKey = containerKey?.trim();
    await startContainer({
      variables: trimmedKey
        ? { purpose, workloads: workloadsSelection, containerKey: trimmedKey }
        : { purpose, workloads: workloadsSelection },
      refetchQueries: [ADMIN_CLOUD_CONTAINERS],
    });
  };

  const handleDestroyConfirm = async () => {
    if (!destroying) return;
    const latest = containers.find((item) => item.id === destroying.id) ?? destroying;
    if (isTerminalContainerStatus(latest.status)) {
      setDestroying(null);
      return;
    }
    setDestroyBusy(true);
    try {
      await destroyContainer({
        variables: { id: destroying.id },
        refetchQueries: [ADMIN_CLOUD_CONTAINERS],
      });
      setDestroying(null);
    } catch (err) {
      toast.error(
        err instanceof Error ? mapWorkloadError(err.message) : '强制销毁失败，请重试',
      );
    } finally {
      setDestroyBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-semibold text-foreground">容器运行时实例</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            查看 cloud-controller 管理的容器运行时实例状态、工作负载与执行日志。
          </p>
        </div>
        <Button size="sm" onClick={() => setStartOpen(true)}>
          启动
        </Button>
      </div>

      {controlPlaneOffline && (
        <div role="status" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
          {data?.adminCloudContainerControlPlane?.message || '控制面离线'}，展示最近一次落库状态。
        </div>
      )}

      {loading && !data ? (
        <LoadingSkeleton rows={4} />
      ) : error && !data ? (
        <QueryError message={mapWorkloadError(error.message)} onRetry={() => refetch()} />
      ) : containers.length === 0 ? (
        <div className="rounded-lg border border-dashed">
          <EmptyState
            icon={Cloud}
            title="暂无容器运行时实例"
            description="点击「启动」创建一个空闲测试容器运行时实例"
            action={
              <Button size="sm" onClick={() => setStartOpen(true)}>
                立即启动
              </Button>
            }
          />
        </div>
      ) : (
        <div className={T.TABLE_CONTAINER_CLASS}>
          <table className={T.TABLE_CLASS}>
            <thead>
              <tr className={T.TABLE_HEAD_CLASS}>
                <th className={T.TABLE_HEAD_CELL_CLASS}>名称</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>状态</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>用途</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>关联对象</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>工作负载</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>基础镜像</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>创建时间</th>
                <th className={T.TABLE_HEAD_CELL_CLASS}>在线时长</th>
                <th className={T.TABLE_HEAD_CELL_NUMERIC_CLASS}>操作</th>
              </tr>
            </thead>
            <tbody>
              {containers.map((container) => (
                <tr key={container.id} className={T.TABLE_ROW_CLASS}>
                  <td className={T.TABLE_CELL_STRONG_CLASS}>{container.name}</td>
                  <td className={T.TABLE_CELL_CLASS}>
                    <ContainerStatusBadge status={container.status} />
                    {container.status === 'INITIALIZING' && container.currentWorkloadName ? (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {container.currentWorkloadName}
                      </div>
                    ) : null}
                  </td>
                  <td className={T.TABLE_CELL_MUTED_CLASS}>
                    {CONTAINER_PURPOSE_LABELS[container.purpose]}
                  </td>
                  <td className={T.TABLE_CELL_MUTED_CLASS}>{container.refId ?? '-'}</td>
                  <td className={T.TABLE_CELL_MUTED_CLASS}>
                    {container.workloads?.length ? (
                      <span className="flex flex-wrap gap-1">
                        {container.workloads.map((workload) => (
                          <span
                            key={workload.id}
                            className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground"
                          >
                            {workload.name}
                          </span>
                        ))}
                      </span>
                    ) : (
                      '-'
                    )}
                  </td>
                  <td className={T.TABLE_CELL_MUTED_CLASS}>
                    <ContainerBaseImageCell
                      containerKey={container.containerKey}
                      image={container.image}
                      catalog={baseImageCatalog}
                    />
                  </td>
                  <td className={`${T.TABLE_CELL_MUTED_CLASS} tabular-nums`}>
                    {formatDateTime(container.createdAt)}
                  </td>
                  <td className={`${T.TABLE_CELL_MUTED_CLASS} tabular-nums`}>
                    {formatOnlineDuration(container)}
                    {container.exitReason ? (
                      <span className="ml-2 text-xs text-destructive-text">{container.exitReason}</span>
                    ) : null}
                  </td>
                  <td className={T.TABLE_CELL_CLASS}>
                    <div className={T.TABLE_ACTION_CLASS}>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`工作负载日志 ${container.name}`}
                        onClick={() => setLogsFor(container)}
                      >
                        工作负载日志
                      </Button>
                      <Button
                        variant="ghost-danger"
                        size="sm"
                        aria-label={`强制销毁 ${container.name}`}
                        disabled={isTerminalContainerStatus(container.status)}
                        onClick={() => {
                          if (isTerminalContainerStatus(container.status)) return;
                          setDestroying(container);
                        }}
                      >
                        强制销毁
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <StartContainerDialog
        open={startOpen}
        onOpenChange={setStartOpen}
        workloads={workloads}
        workloadsLoading={workloadsLoading && !workloadsData}
        workloadsError={
          workloadsError && !workloadsData ? mapWorkloadError(workloadsError.message) : null
        }
        onRetryWorkloads={() => refetchWorkloads()}
        onStart={handleStart}
      />

      <DestroyConfirmDialog
        open={destroying !== null}
        onOpenChange={(open) => {
          if (!open) setDestroying(null);
        }}
        containerName={destroying?.name ?? ''}
        onConfirm={handleDestroyConfirm}
        loading={destroyBusy}
      />

      <WorkloadLogsDialog
        open={logsFor !== null}
        onOpenChange={(open) => {
          if (!open) setLogsFor(null);
        }}
        containerId={logsFor?.id ?? ''}
        containerName={logsFor?.name ?? ''}
        containerStatus={liveLogsFor?.status}
      />
    </div>
  );
}
