import { useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectIcon,
  SelectPopup,
  SelectItem,
  SelectItemText,
} from '@/components/ui/select';
import type {
  CloudContainerPurpose,
  CloudWorkloadData,
  CloudWorkloadSelectionData,
} from '@/graphql/types';
import { CONTAINER_PURPOSE_LABELS, REQUIRED_HINT, REQUIRED_LABEL } from './labels';
import WorkloadParamsForm from './WorkloadParamsForm';
import {
  buildDefaultParams,
  validateParamValues,
  type ParamValueError,
  type WorkloadParamValues,
} from '@/lib/workload-params';
import {
  isContainerWorkloadKind,
  MAX_PLAN_ITEMS,
  previewWorkloadPlan,
  type WorkloadPlanDefinition,
} from '@/lib/workload-plan';
import {
  extractBaseImageCatalog,
  filterExecutableWorkloads,
  resolveDefaultContainerKey,
} from '@/lib/workload-container';
import { mapWorkloadError } from '@/lib/workload-errors';

// 本期仅提供 idle 任务（裁决 10 / PRD 3.4）
const PURPOSE_OPTIONS: CloudContainerPurpose[] = ['IDLE'];

interface StartContainerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workloads: CloudWorkloadData[];
  onStart: (
    purpose: CloudContainerPurpose,
    workloads: CloudWorkloadSelectionData[],
    containerKey?: string,
  ) => Promise<void>;
  /** 工作负载列表是否处于首次加载中（`loading && !data`）。 */
  workloadsLoading?: boolean;
  /** 工作负载列表首次加载失败的文案（有缓存数据时不透传，避免误导）。 */
  workloadsError?: string | null;
  /** 重试加载工作负载列表。 */
  onRetryWorkloads?: () => void;
}

/** 单次启动可显式勾选的工作负载上限（契约裁决 12）。 */
export const MAX_WORKLOADS_PER_START = 10;

export default function StartContainerDialog({
  open,
  onOpenChange,
  workloads,
  onStart,
  workloadsLoading = false,
  workloadsError = null,
  onRetryWorkloads,
}: StartContainerDialogProps) {
  const [purpose, setPurpose] = useState<CloudContainerPurpose>('IDLE');
  // 保持勾选顺序：数组顺序即提交顺序
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [paramsByWorkload, setParamsByWorkload] = useState<Record<string, WorkloadParamValues>>({});
  // 本次启动标记为「必须」的工作负载（缺省空 = 全部非必须）
  const [requiredByWorkload, setRequiredByWorkload] = useState<Record<string, boolean>>({});
  // 所选基础镜像（目录为空/未选时为 null；默认值由有效 key 推导）
  const [selectedContainerKey, setSelectedContainerKey] = useState<string | null>(null);
  const [compatNotice, setCompatNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPurpose('IDLE');
      setSelectedIds([]);
      setParamsByWorkload({});
      setRequiredByWorkload({});
      setSelectedContainerKey(null);
      setCompatNotice(null);
      setError(null);
    }
  }, [open]);

  const catalog = useMemo(() => extractBaseImageCatalog(workloads), [workloads]);
  const defaultContainerKey = useMemo(() => resolveDefaultContainerKey(catalog), [catalog]);
  const selectedKeyExists =
    selectedContainerKey !== null && catalog.some((item) => item.key === selectedContainerKey);
  const effectiveContainerKey = selectedKeyExists ? selectedContainerKey : defaultContainerKey;
  const selectedBaseImage =
    catalog.find((item) => item.key === effectiveContainerKey) ?? null;

  // 异步数据就绪/目录刷新后自动写入默认基础镜像：不触发清理与提示（用户切换走独立路径）
  useEffect(() => {
    if (!open || workloadsLoading) return;
    if (catalog.length === 0) {
      if (selectedContainerKey !== null) setSelectedContainerKey(null);
      return;
    }
    if (selectedContainerKey === null) {
      // 首次打开/数据就绪：自动写入默认镜像，不清理已选、不提示
      setSelectedContainerKey(defaultContainerKey);
      return;
    }
    if (!catalog.some((item) => item.key === selectedContainerKey)) {
      // 目录刷新后原选择已不存在：回退默认镜像，静默清理不再兼容的已选项（不误提示）
      const allowedIds = new Set(
        filterExecutableWorkloads(workloads, defaultContainerKey).map((workload) => workload.id),
      );
      setSelectedIds((prev) => {
        const next = prev.filter((id) => allowedIds.has(id));
        return next.length === prev.length ? prev : next;
      });
      setParamsByWorkload((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const id of Object.keys(next)) {
          if (!allowedIds.has(id)) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setRequiredByWorkload((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const id of Object.keys(next)) {
          if (!allowedIds.has(id)) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setSelectedContainerKey(defaultContainerKey);
    }
  }, [open, workloadsLoading, workloads, catalog, defaultContainerKey, selectedContainerKey]);

  const workloadById = new Map(workloads.map((workload) => [workload.id, workload]));
  const selectedWorkloads = selectedIds
    .map((id) => workloadById.get(id))
    .filter((workload): workload is CloudWorkloadData => Boolean(workload));

  const definitions: WorkloadPlanDefinition[] = workloads.map((workload) => ({
    id: workload.id,
    name: workload.name,
    dependsOnWorkloadIds: workload.dependsOnWorkloadIds ?? [],
    workloadKind: workload.workloadKind,
  }));

  // 仅 STANDARD/HARNESS 可执行负载进入勾选列表；有基础镜像目录时按所选镜像过滤兼容性
  const executableWorkloads = useMemo(
    () => filterExecutableWorkloads(workloads, effectiveContainerKey),
    [workloads, effectiveContainerKey],
  );

  // 按 workloadKind 分组展示（不改勾选/参数/计划逻辑）；空组不渲染标题
  const workloadGroups = [
    {
      key: 'STANDARD',
      title: '运行环境（standard）',
      items: executableWorkloads.filter(
        (workload) => (workload.workloadKind ?? 'STANDARD') === 'STANDARD',
      ),
    },
    {
      key: 'HARNESS',
      title: 'Harness（harness）',
      items: executableWorkloads.filter((workload) => workload.workloadKind === 'HARNESS'),
    },
  ].filter((group) => group.items.length > 0);
  // 顺序预览与隐式依赖（前端镜像，最终以服务端计划为准）
  const preview = previewWorkloadPlan(selectedIds, definitions);
  const overLimit = preview.items.length > MAX_PLAN_ITEMS;

  const toggleWorkload = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        if (prev.includes(id)) return prev;
        // 契约上限：最多挂载 10 个（超限由服务端 400，前端先行拦截）
        if (prev.length >= MAX_WORKLOADS_PER_START) return prev;
        return [...prev, id];
      }
      return prev.filter((value) => value !== id);
    });
    setParamsByWorkload((prev) => {
      if (checked) {
        const workload = workloadById.get(id);
        return { ...prev, [id]: buildDefaultParams(workload?.paramSchema ?? []) };
      }
      const next = { ...prev };
      delete next[id];
      return next;
    });
    // 取消勾选时清除其「必须」设置（重新勾选回到默认非必须）
    setRequiredByWorkload((prev) => {
      if (checked || !prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  /** 仅含初始化脚本（trim 后非空）的工作负载可标记「必须」，避免「设置了却无效」的误导。 */
  const canBeRequired = (workload: CloudWorkloadData): boolean =>
    (workload.initScript ?? '').trim().length > 0;

  const toggleRequired = (id: string, checked: boolean) => {
    setRequiredByWorkload((prev) => {
      if (checked) return { ...prev, [id]: true };
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleContainerKeyChange = (nextKey: string | null | undefined): void => {
    if (!nextKey || nextKey === effectiveContainerKey) return;
    const nextExecutable = filterExecutableWorkloads(workloads, nextKey);
    const allowedIds = new Set(nextExecutable.map((workload) => workload.id));
    const removedIds = selectedIds.filter((id) => !allowedIds.has(id));
    setSelectedContainerKey(nextKey);
    if (removedIds.length === 0) {
      setCompatNotice(null);
      return;
    }
    setSelectedIds((prev) => prev.filter((id) => allowedIds.has(id)));
    setParamsByWorkload((prev) => {
      const next = { ...prev };
      for (const id of removedIds) delete next[id];
      return next;
    });
    setRequiredByWorkload((prev) => {
      const next = { ...prev };
      for (const id of removedIds) delete next[id];
      return next;
    });
    const removedNames = removedIds.map((id) => workloadById.get(id)?.name ?? id);
    setCompatNotice(`已取消与所选基础镜像不兼容的工作负载：${removedNames.join('、')}`);
  };

  const atLimit = selectedIds.length >= MAX_WORKLOADS_PER_START;

  // 参数预校验：按工作负载定位（服务端仍强制）
  const paramErrorsByWorkload: Record<string, ParamValueError[]> = {};
  for (const workload of selectedWorkloads) {
    const errors = validateParamValues(workload.paramSchema ?? [], paramsByWorkload[workload.id] ?? {});
    if (errors.length > 0) paramErrorsByWorkload[workload.id] = errors;
  }
  const hasParamErrors = Object.keys(paramErrorsByWorkload).length > 0;
  // 依赖环 / 依赖不存在时服务端必然拒绝，前端先行拦截（避免提交后必然失败）。
  const hasCycle = preview.cycle !== null;
  const hasMissingDeps = preview.missingDependencyIds.length > 0;
  const canStart = !overLimit && !hasParamErrors && !hasCycle && !hasMissingDeps;

  const handleConfirm = async () => {
    if (!canStart) return;
    setStarting(true);
    setError(null);
    try {
      const selections: CloudWorkloadSelectionData[] = selectedIds.map((id) => {
        const selection: CloudWorkloadSelectionData = {
          workloadId: id,
          params: paramsByWorkload[id] ?? {},
        };
        // 仅「必须」项携带 required=true；非必须项省略（缺省 false）
        if (requiredByWorkload[id]) selection.required = true;
        return selection;
      });
      if (effectiveContainerKey) {
        await onStart(purpose, selections, effectiveContainerKey);
      } else {
        await onStart(purpose, selections);
      }
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? mapWorkloadError(err.message) : '启动失败，请重试');
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>启动容器运行时实例</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label>任务类型</Label>
            <Select
              value={purpose}
              onValueChange={(value) => value && setPurpose(value as CloudContainerPurpose)}
            >
              <SelectTrigger aria-label="任务类型">
                <SelectValue>{CONTAINER_PURPOSE_LABELS[purpose]}</SelectValue>
                <SelectIcon />
              </SelectTrigger>
              <SelectPopup>
                {PURPOSE_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    <SelectItemText>{CONTAINER_PURPOSE_LABELS[option]}</SelectItemText>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <p className="text-xs text-muted-foreground">本期仅支持 idle（空闲测试容器运行时实例）。</p>
          </div>

          {catalog.length > 0 && (
            <div className="min-w-0 space-y-2">
              <Label>基础镜像</Label>
              <Select
                value={effectiveContainerKey ?? ''}
                onValueChange={(value) => handleContainerKeyChange(value)}
              >
                <SelectTrigger aria-label="基础镜像" className="h-auto min-h-8 py-1.5">
                  <SelectValue className="min-w-0 flex-1 text-left">
                    {selectedBaseImage ? (
                      <span className="flex min-w-0 flex-1 flex-col text-left">
                        <span
                          className="w-full truncate text-sm text-foreground"
                          title={selectedBaseImage.name}
                        >
                          {selectedBaseImage.name}
                        </span>
                        <span
                          className="w-full truncate font-mono text-xs text-muted-foreground"
                          title={`${selectedBaseImage.key} · ${selectedBaseImage.image}`}
                        >
                          {selectedBaseImage.key} · {selectedBaseImage.image}
                        </span>
                      </span>
                    ) : (
                      '请选择基础镜像'
                    )}
                  </SelectValue>
                  <SelectIcon className="shrink-0" />
                </SelectTrigger>
                <SelectPopup className="max-w-[calc(100vw-2rem)] overflow-hidden">
                  {catalog.map((item) => (
                    <SelectItem key={item.key} value={item.key} className="min-w-0">
                      <SelectItemText className="min-w-0">
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-sm text-foreground" title={item.name}>
                            {item.name}
                          </span>
                          <span
                            className="truncate font-mono text-xs text-muted-foreground"
                            title={`${item.key} · ${item.image}`}
                          >
                            {item.key} · {item.image}
                          </span>
                        </span>
                      </SelectItemText>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {selectedBaseImage && (
                <p className="break-all text-xs text-muted-foreground" title={selectedBaseImage.image}>
                  镜像地址：{selectedBaseImage.image}
                </p>
              )}
              {compatNotice && (
                <p role="status" className="break-words text-xs text-muted-foreground">
                  {compatNotice}
                </p>
              )}
            </div>
          )}

          <div className="min-w-0 space-y-2">
            <Label>工作负载</Label>
            {workloadsError ? (
              <div role="alert" className="space-y-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
                <p>{workloadsError}</p>
                {onRetryWorkloads && (
                  <Button variant="outline" size="sm" onClick={onRetryWorkloads}>
                    重试
                  </Button>
                )}
              </div>
            ) : workloadsLoading ? (
              <p className="text-xs text-muted-foreground">加载中...</p>
            ) : workloads.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无可用工作负载</p>
            ) : workloadGroups.length === 0 ? (
              <p className="text-xs text-muted-foreground">当前基础镜像暂无兼容的工作负载</p>
            ) : (
              <ScrollArea className="max-h-48 rounded-md border p-2">
                <div className="space-y-2">
                  {workloadGroups.map((group) => (
                    <div key={group.key} className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">{group.title}</p>
                      <ul className="space-y-1">
                        {group.items.map((workload) => {
                          const selected = selectedIds.includes(workload.id);
                          return (
                            <li key={workload.id} className="flex min-w-0 items-center gap-2">
                              <Checkbox
                                aria-label={workload.name}
                                checked={selected}
                                disabled={atLimit && !selected}
                                onCheckedChange={(checked) => toggleWorkload(workload.id, checked)}
                              />
                              <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                                {workload.name}
                              </span>
                              {selected && canBeRequired(workload) && (
                                <label className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                                  <Checkbox
                                    aria-label={`${workload.name} ${REQUIRED_LABEL}`}
                                    checked={requiredByWorkload[workload.id] === true}
                                    onCheckedChange={(checked) => toggleRequired(workload.id, checked)}
                                  />
                                  {REQUIRED_LABEL}
                                </label>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            )}
            <p className="text-xs text-muted-foreground">
              可多选，按勾选顺序依次执行；最多 {MAX_WORKLOADS_PER_START} 个。
            </p>
            <p className="text-xs text-muted-foreground">{REQUIRED_HINT}</p>
          </div>

          {selectedWorkloads.length > 0 && (
            <div className="min-w-0 space-y-3 rounded-lg border p-3">
              <p className="text-sm font-medium text-foreground">参数</p>
              {selectedWorkloads.map((workload) => {
                // 仅提示「存在但未勾选」的可执行依赖；容器镜像依赖不进入执行计划，不提示自动初始化。
                const missingDeps = (workload.dependsOnWorkloadIds ?? [])
                  .filter((depId) => {
                    if (selectedIds.includes(depId)) return false;
                    const dep = workloadById.get(depId);
                    return Boolean(dep) && !isContainerWorkloadKind(dep?.workloadKind);
                  })
                  .map((depId) => workloadById.get(depId)?.name ?? depId);
                return (
                  <div key={workload.id} className="min-w-0 space-y-2 rounded-md bg-muted/40 p-3">
                    <p className="truncate text-sm font-medium text-foreground">{workload.name}</p>
                    {missingDeps.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        将自动初始化 {missingDeps.join('、')}（默认参数）
                      </p>
                    )}
                    <WorkloadParamsForm
                      workload={workload}
                      values={paramsByWorkload[workload.id] ?? {}}
                      errors={paramErrorsByWorkload[workload.id] ?? []}
                      onChange={(next) =>
                        setParamsByWorkload((prev) => ({ ...prev, [workload.id]: next }))
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}

          {selectedIds.length > 0 && (
            <div className="min-w-0 space-y-2 rounded-lg border p-3">
              <p className="text-sm font-medium text-foreground">初始化顺序预览</p>
              {preview.cycle ? (
                <p role="alert" className="text-xs text-destructive-text">
                  检测到依赖环：{preview.cycle.join(' → ')} → {preview.cycle[0]}
                </p>
              ) : (
                <ol className="min-w-0 space-y-1">
                  {preview.items.map((item) => (
                    <li key={item.workloadId} className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="min-w-0 truncate text-foreground">{item.name}</span>
                      {!item.implicit && requiredByWorkload[item.workloadId] && (
                        <span className="shrink-0 rounded bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive-text">
                          {REQUIRED_LABEL}
                        </span>
                      )}
                      {item.implicit && (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          隐式
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {preview.missingDependencyIds.length > 0 && (
                <p role="alert" className="text-xs text-destructive-text">
                  依赖的工作负载不存在：{preview.missingDependencyIds.join('、')}，无法启动。
                </p>
              )}
              {overLimit && (
                <p role="alert" className="text-xs text-destructive-text">
                  展开依赖后超过单次挂载上限（{MAX_PLAN_ITEMS} 个），无法启动。
                </p>
              )}
            </div>
          )}
        </div>
        {error && (
          <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
            {error}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleConfirm} disabled={starting || !canStart}>
            {starting ? '启动中...' : '确认启动'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
