import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { RefreshCw } from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingSkeleton } from '@/components/ui/skeleton';
import { ADMIN_CLOUD_WORKLOAD_LOGS } from '@/graphql/queries';
import type {
  CloudContainerStatus,
  CloudWorkloadLogData,
  GetAdminCloudContainerWorkloadLogsQuery,
} from '@/graphql/types';
import { formatDateTime } from '@/lib/format';
import { formatParams } from '@/lib/workload-params';
import { statusBadgeProps } from '@/lib/status-labels';
import { REQUIRED_LABEL, WORKLOAD_LOG_PHASE_LABELS } from './labels';
import { useDocumentHidden } from '@/hooks/useDocumentHidden';
import {
  deriveWorkloadLogsPollInterval,
  hasUnsettledWorkloadLogs,
  WORKLOAD_LOGS_POLL_INTERVAL_MS,
} from '@/lib/cloud-container-polling';

export { WORKLOAD_LOGS_POLL_INTERVAL_MS };

interface WorkloadLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  containerId: string;
  containerName: string;
  /** 当前容器最新状态（父级列表实时透传）；缺省时仅按日志收敛判断。 */
  containerStatus?: CloudContainerStatus;
}

export default function WorkloadLogsDialog({
  open,
  onOpenChange,
  containerId,
  containerName,
  containerStatus,
}: WorkloadLogsDialogProps) {
  const hidden = useDocumentHidden();
  // 用上一次查询结果派生轮询条件：首查先以 pollInterval=0 执行，数据返回后再决定是否开启 5s 轮询；
  // 快照按 containerId 隔离，切换容器重开时不会残留上一个容器的 5000ms 轮询。
  const [pollSnapshot, setPollSnapshot] = useState<{
    containerId: string;
    logs: CloudWorkloadLogData[];
  }>({ containerId: '', logs: [] });
  const pollLogs = pollSnapshot.containerId === containerId ? pollSnapshot.logs : [];

  // 独立查询：轮询刷新容器列表不打断本对话框（frontend-rules：对话框状态独立于列表）。
  // 仅在「标签页可见 && 容器非终态 && 存在未收敛记录」时以 5s 轮询自动推进。
  const { data, loading, error, refetch } = useQuery<GetAdminCloudContainerWorkloadLogsQuery>(
    ADMIN_CLOUD_WORKLOAD_LOGS,
    {
      variables: { containerId },
      skip: !open || !containerId,
      pollInterval: deriveWorkloadLogsPollInterval({
        hidden,
        containerStatus,
        logs: pollLogs,
      }),
    },
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) setSelectedId(null);
  }, [open]);

  const logs = useMemo(() => data?.adminCloudContainerWorkloadLogs ?? [], [data]);
  const logsUnsettled = useMemo(() => hasUnsettledWorkloadLogs(logs), [logs]);

  useEffect(() => {
    setPollSnapshot((prev) => {
      const prevUnsettled =
        prev.containerId === containerId && hasUnsettledWorkloadLogs(prev.logs);
      if (prev.containerId === containerId && prevUnsettled === logsUnsettled) return prev;
      return { containerId, logs };
    });
  }, [containerId, logs, logsUnsettled]);
  // 保留用户选中的记录：轮询刷新后仍按 id 定位，仅在记录消失时回退首条（不重置选择）
  const selected: CloudWorkloadLogData | null =
    logs.find((item) => item.id === selectedId) ?? logs[0] ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>工作负载执行日志</DialogTitle>
          <DialogDescription className="min-w-0 truncate">{containerName}</DialogDescription>
        </DialogHeader>

        {loading && !data ? (
          <LoadingSkeleton rows={3} />
        ) : error && !data ? (
          <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
            {error.message}
          </div>
        ) : logs.length === 0 ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            暂无执行记录
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-4 sm:flex-row">
            <div className="min-w-0 shrink-0 space-y-2 sm:w-60">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                aria-label="刷新工作负载日志"
                onClick={() => refetch()}
              >
                <RefreshCw className="mr-1 size-3.5" />
                刷新
              </Button>
              <ScrollArea className="min-w-0 rounded-md border">
                <ul className="divide-y">
                  {logs.map((item) => (
                    <li key={item.id} className="min-w-0">
                      <button
                        type="button"
                        aria-label={`查看 ${item.workloadName} ${WORKLOAD_LOG_PHASE_LABELS[item.phase]}`}
                        onClick={() => setSelectedId(item.id)}
                        className={`flex w-full min-w-0 flex-col gap-1 p-3 text-left transition-colors hover:bg-muted ${
                          selected?.id === item.id ? 'bg-muted' : ''
                        }`}
                      >
                        <span className="block max-w-full truncate text-sm font-medium text-foreground">
                          {item.workloadName}
                        </span>
                        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span>{WORKLOAD_LOG_PHASE_LABELS[item.phase]}</span>
                          {item.required && (
                            <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive-text">
                              {REQUIRED_LABEL}
                            </span>
                          )}
                          <Badge variant={statusBadgeProps(item.status).variant}>
                            {statusBadgeProps(item.status).label}
                          </Badge>
                        </span>
                        <span className="block max-w-full truncate text-xs tabular-nums text-muted-foreground">
                          {formatDateTime(item.startedAt)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            </div>

            {selected && (
              <div className="min-w-0 flex-1 space-y-3" data-testid="workload-log-detail">
                {selected.required && (
                  <span className="inline-block rounded bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive-text">
                    {REQUIRED_LABEL}
                  </span>
                )}
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">脚本快照</p>
                  <pre className="max-h-40 min-w-0 overflow-auto rounded-md border bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap break-all">
                    {selected.script}
                  </pre>
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">参数快照</p>
                  <pre className="max-h-32 min-w-0 overflow-auto rounded-md border bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap break-all">
                    {formatParams(selected.params)}
                  </pre>
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">输出日志</p>
                  <pre className="max-h-48 min-w-0 overflow-auto rounded-md border border-terminal-border bg-terminal p-3 font-mono text-xs whitespace-pre-wrap break-all text-terminal-foreground">
                    {selected.log || '(无输出)'}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
