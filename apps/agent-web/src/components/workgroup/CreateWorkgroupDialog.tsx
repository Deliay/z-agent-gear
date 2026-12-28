import { filterAcpCapabilities } from '@/lib/acp-capabilities';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { GET_ACP_CAPABILITIES, GET_ACP_SERVER_OPTIONS, GET_ENABLED_WORKING_DIRECTORIES, GET_CONTROLLERS } from '@/graphql/queries';
import {
  CREATE_WORKGROUP,
  GET_WORKGROUP_SUMMARIES,
  type CreateWorkgroupMutation,
  type WorktreeMode,
} from '@/graphql/workgroup';
import type { ResourceScopeIsolationMode } from '@/graphql/workflow';
import {
  degradeHint,
  isolationModeDescription,
  isolationModeLabel,
  resolveDefaultIsolationMode,
  shouldShowResourceScopeDegradeHint,
} from '@/lib/resource-scope';
import type {
  AcpServerOptionsData,
  ControllerData,
  WorkingDirectoryData,
  GetAcpServerOptionsQuery,
} from '@/graphql/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface CreateWorkgroupDialogProps {
  onClose: () => void;
  /** 测试注入；缺省导航到详情页 */
  onCreated?: (workgroupId: string) => void;
}

interface AcpCapability {
  type: string;
  available: boolean;
  protocolMode?: string | null;
}

const DEFAULT_OPTION_VALUE = '__default__';
const NAME_MAX_LENGTH = 64;
/**
 * 工作组目标上限（#765）：与服务端 `WORKGROUP_GOAL_MAX_LENGTH` 对齐。
 * 超限以服务端校验为准，前端只做提示与字数计数。
 */
const GOAL_MAX_LENGTH = 32000;
/** 接近上限时用 warning 语义色提示（剩余 < 2000 字） */
const GOAL_WARNING_THRESHOLD = GOAL_MAX_LENGTH - 2000;

const WORKTREE_MODE_OPTIONS: Array<{
  value: WorktreeMode;
  title: string;
  description: string;
}> = [
  {
    value: 'NONE',
    title: '不建 Worktree（直接使用工作目录）',
    description:
      '全部角色直接在所选工作目录工作：不产生额外副本与分支，但会占用主目录当前分支与未提交改动，并行改动可能互相干扰。',
  },
  {
    value: 'GROUP_SHARED',
    title: '工作组共享一个 Worktree',
    description:
      '建组时创建一份工作组级副本，编排者与默认成员共享：隔离主仓库且只需维护一份目录，适合串行接力；组内并行改动会相互可见。',
  },
  {
    value: 'PER_MEMBER',
    title: '每个成员独立 Worktree',
    description:
      '默认：每个角色在自己的独立工作副本中工作，互不干扰；成员越多产生的分支与目录越多，收尾需逐个清理。',
  },
];

/**
 * 用户主动创建工作组的对话框（PRD 功能点 1）。
 *
 * 字段与 `NewSessionDialog` 对齐：名称 / 目标 / 控制器（online + 云容器 RUNNING）/
 * Harness / 工作目录 / 模式·模型（可选，「默认」不传）。
 */
export default function CreateWorkgroupDialog({
  onClose,
  onCreated,
}: CreateWorkgroupDialogProps) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [controllerId, setControllerId] = useState('');
  const [acpServerType, setAcpServerType] = useState('');
  const [workingDirectoryId, setWorkingDirectoryId] = useState('');
  const [modeId, setModeId] = useState('');
  const [modelId, setModelId] = useState('');
  const [worktreeMode, setWorktreeMode] = useState<WorktreeMode>('PER_MEMBER');
  const [isolationMode, setIsolationMode] = useState<ResourceScopeIsolationMode>('SHARED');
  const userTouchedIsolationRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const { data: controllerData, loading: controllersLoading } = useQuery<{
    controllers: ControllerData[];
  }>(GET_CONTROLLERS, { fetchPolicy: 'cache-and-network' });

  const onlineControllers = useMemo(
    () =>
      (controllerData?.controllers ?? []).filter(
        (controller) =>
          controller.status === 'online' &&
          (controller.type !== 'cloud' ||
            (controller.cloudHost?.status === 'RUNNING' && !controller.cloudHost.deletedAt)),
      ),
    [controllerData],
  );
  const selectedController = useMemo(
    () => (controllerData?.controllers ?? []).find((controller) => controller.id === controllerId) ?? null,
    [controllerData, controllerId],
  );

  useEffect(() => {
    if (!controllerId || userTouchedIsolationRef.current) return;
    setIsolationMode(resolveDefaultIsolationMode(selectedController));
  }, [controllerId, selectedController]);

  const { data: acpData, loading: acpLoading } = useQuery<{ acpCapabilities: AcpCapability[] }>(
    GET_ACP_CAPABILITIES,
    { variables: { controllerId }, skip: !controllerId },
  );
  const harnesses = filterAcpCapabilities(acpData?.acpCapabilities).filter((item) => item.available);

  const { data: workingDirectoryData, loading: workingDirectoriesLoading } = useQuery<{
    workingDirectories: WorkingDirectoryData[];
  }>(GET_ENABLED_WORKING_DIRECTORIES, {
    variables: { controllerId },
    skip: !controllerId,
    fetchPolicy: 'cache-and-network',
  });
  const workingDirectories = workingDirectoryData?.workingDirectories ?? [];

  const { data: optionsData } = useQuery<GetAcpServerOptionsQuery>(GET_ACP_SERVER_OPTIONS, {
    variables: { controllerId, acpServerType },
    skip: !controllerId || !acpServerType,
  });
  const options: AcpServerOptionsData | null = optionsData?.acpServerOptions ?? null;

  useEffect(() => {
    if (harnesses.length > 0 && !harnesses.some((item) => item.type === acpServerType)) {
      setAcpServerType(harnesses[0].type);
    }
  }, [harnesses, acpServerType]);

  useEffect(() => {
    if (workingDirectories.length > 0 && !workingDirectories.some((workingDirectory) => workingDirectory.id === workingDirectoryId)) {
      setWorkingDirectoryId(workingDirectories[0].id);
    }
  }, [workingDirectories, workingDirectoryId]);

  // 新建后立即刷新侧边栏摘要（#763）：DocumentNode 直传，不显式给 variables，
  // 由 Apollo 按活跃/已展开的归档查询各自变量重取；不再拉取全量 workgroups。
  const [createWorkgroup, { loading: submitting }] = useMutation<CreateWorkgroupMutation>(
    CREATE_WORKGROUP,
    { refetchQueries: [GET_WORKGROUP_SUMMARIES] },
  );

  const canSubmit =
    name.trim() !== '' &&
    goal.trim() !== '' &&
    controllerId !== '' &&
    acpServerType !== '' &&
    workingDirectoryId !== '' &&
    !submitting;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setError(null);
    try {
      const result = await createWorkgroup({
        variables: {
          input: {
            name: name.trim(),
            goal: goal.trim(),
            controllerId,
            acpServerType,
            workingDirectoryId,
            modeId: modeId || null,
            modelId: modelId || null,
            worktreeMode,
            isolationMode,
          },
        },
      });
      const workgroupId = result.data?.createWorkgroup.id;
      toast.success('工作组已创建，编排者会话正在拉起');
      onClose();
      if (workgroupId) {
        if (onCreated) onCreated(workgroupId);
        else navigate(`/workgroups/${workgroupId}`);
      }
    } catch (err) {
      // 服务端错误文案原样展示，对话框保持打开
      setError(err instanceof Error ? err.message : '创建失败，请重试');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="新建工作组"
      data-testid="create-workgroup-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/50 p-4"
    >
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-card p-6 shadow-xl">
        <h2 className="mb-4 text-lg font-semibold text-foreground">新建工作组</h2>
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <div>
            <label htmlFor="wg-name" className="mb-1 block text-sm font-medium text-card-foreground">
              工作组名称
            </label>
            <input
              id="wg-name"
              aria-label="工作组名称"
              value={name}
              maxLength={NAME_MAX_LENGTH}
              onChange={(event) => setName(event.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              required
            />
          </div>

          <div>
            <label htmlFor="wg-goal" className="mb-1 block text-sm font-medium text-card-foreground">
              工作组目标
            </label>
            <textarea
              id="wg-goal"
              aria-label="工作组目标"
              value={goal}
              maxLength={GOAL_MAX_LENGTH}
              rows={3}
              onChange={(event) => setGoal(event.target.value)}
              className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              required
            />
            <div className="mt-1 flex min-w-0 items-center justify-between gap-2 text-xs">
              <span
                data-testid="create-workgroup-goal-limit"
                className={cn(
                  'min-w-0 text-muted-foreground',
                  goal.length >= GOAL_WARNING_THRESHOLD && 'text-warning-text',
                )}
              >
                最长 {GOAL_MAX_LENGTH} 字符
                {goal.length >= GOAL_WARNING_THRESHOLD &&
                  (goal.length >= GOAL_MAX_LENGTH ? ' · 已达上限' : ' · 接近上限')}
              </span>
              <span
                data-testid="create-workgroup-goal-counter"
                className={cn(
                  'shrink-0 tabular-nums',
                  goal.length >= GOAL_WARNING_THRESHOLD
                    ? 'text-warning-text'
                    : 'text-muted-foreground',
                )}
              >
                {goal.length} / {GOAL_MAX_LENGTH}
              </span>
            </div>
          </div>

          <div>
            <label htmlFor="wg-controller" className="mb-1 block text-sm font-medium text-card-foreground">
              控制器
            </label>
            <select
              id="wg-controller"
              aria-label="控制器"
              value={controllerId}
              disabled={controllersLoading}
              onChange={(event) => {
                setControllerId(event.target.value);
                setAcpServerType('');
                setWorkingDirectoryId('');
                setModeId('');
                setModelId('');
                userTouchedIsolationRef.current = false;
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              required
            >
              <option value="">选择控制器</option>
              {onlineControllers.map((controller) => (
                <option key={controller.id} value={controller.id}>
                  {controller.name}
                </option>
              ))}
            </select>
            {!controllersLoading && onlineControllers.length === 0 && (
              <p className="mt-1 text-xs text-destructive-text">无在线控制器</p>
            )}
          </div>

          <div>
            <label htmlFor="wg-harness" className="mb-1 block text-sm font-medium text-card-foreground">
              Harness
            </label>
            <select
              id="wg-harness"
              aria-label="Harness"
              value={acpServerType}
              disabled={!controllerId || acpLoading}
              onChange={(event) => {
                setAcpServerType(event.target.value);
                setModeId('');
                setModelId('');
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              required
            >
              <option value="">选择 Harness</option>
              {harnesses.map((item) => (
                <option key={item.type} value={item.type}>
                  {item.type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="wg-working-directory" className="mb-1 block text-sm font-medium text-card-foreground">
              工作目录
            </label>
            <select
              id="wg-working-directory"
              aria-label="工作目录"
              value={workingDirectoryId}
              disabled={!controllerId || workingDirectoriesLoading}
              onChange={(event) => setWorkingDirectoryId(event.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              required
            >
              <option value="">选择工作目录</option>
              {workingDirectories.map((workingDirectory) => (
                <option key={workingDirectory.id} value={workingDirectory.id}>
                  {workingDirectory.name}（{workingDirectory.path}）
                </option>
              ))}
            </select>
            {!workingDirectoriesLoading && controllerId && workingDirectories.length === 0 && (
              <p className="mt-1 text-xs text-muted-foreground">该控制器暂无可用工作目录</p>
            )}
          </div>

          <div className="rounded-md border border-border p-3">
            <span className="mb-2 block text-sm font-medium text-card-foreground">模式与模型（可选）</span>
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="模式"
                value={modeId || DEFAULT_OPTION_VALUE}
                onChange={(event) =>
                  setModeId(
                    !event.target.value || event.target.value === DEFAULT_OPTION_VALUE
                      ? ''
                      : event.target.value,
                  )
                }
                disabled={!acpServerType}
                className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-xs"
              >
                <option value={DEFAULT_OPTION_VALUE}>默认</option>
                {(options?.modes ?? []).map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {mode.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="模型"
                value={modelId || DEFAULT_OPTION_VALUE}
                onChange={(event) =>
                  setModelId(
                    !event.target.value || event.target.value === DEFAULT_OPTION_VALUE
                      ? ''
                      : event.target.value,
                  )
                }
                disabled={!acpServerType}
                className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-xs"
              >
                <option value={DEFAULT_OPTION_VALUE}>默认</option>
                {(options?.models ?? []).map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <fieldset
            className="min-w-0 rounded-md border border-border p-3"
            data-testid="create-workgroup-isolation-mode"
          >
            <legend className="px-1 text-sm font-medium text-card-foreground">执行模式</legend>
            <div role="radiogroup" aria-label="执行模式" className="mt-1 space-y-2">
              {(['SUB_WORKER', 'SHARED'] as ResourceScopeIsolationMode[]).map((mode) => {
                const checked = isolationMode === mode;
                return (
                  <label
                    key={mode}
                    className={cn(
                      'flex min-w-0 cursor-pointer items-start gap-2 rounded-md border p-2.5 text-sm text-card-foreground transition-colors',
                      checked
                        ? 'border-primary/50 bg-primary/5'
                        : 'border-border hover:bg-accent/40',
                    )}
                  >
                    <input
                      type="radio"
                      name="workgroup-isolation-mode"
                      value={mode}
                      aria-label={isolationModeLabel(mode)}
                      data-testid={`create-workgroup-isolation-mode-${mode.toLowerCase()}`}
                      className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      checked={checked}
                      onChange={() => {
                        userTouchedIsolationRef.current = true;
                        setIsolationMode(mode);
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium break-words">
                        {isolationModeLabel(mode)}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground break-words">
                        {isolationModeDescription(mode)}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {shouldShowResourceScopeDegradeHint(selectedController) && (
              <p
                data-testid="create-workgroup-resource-scope-degrade-hint"
                className="mt-2 min-w-0 break-words rounded-md bg-warning/10 p-2 text-xs text-warning-text"
              >
                {degradeHint}
              </p>
            )}
          </fieldset>

          <fieldset className="min-w-0 rounded-md border border-border p-3" data-testid="create-workgroup-worktree-mode">
            <legend className="px-1 text-sm font-medium text-card-foreground">工作目录策略</legend>
            <div role="radiogroup" aria-label="工作目录策略" className="mt-1 space-y-2">
              {WORKTREE_MODE_OPTIONS.map((option) => {
                const checked = worktreeMode === option.value;
                return (
                  <label
                    key={option.value}
                    className={cn(
                      'flex min-w-0 cursor-pointer items-start gap-2 rounded-md border p-2.5 text-sm text-card-foreground transition-colors',
                      checked ? 'border-primary/50 bg-primary/5' : 'border-border hover:bg-accent/40',
                    )}
                  >
                    <input
                      type="radio"
                      name="worktree-mode"
                      value={option.value}
                      aria-label={option.title}
                      data-testid={`create-workgroup-worktree-mode-${option.value.toLowerCase()}`}
                      className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      checked={checked}
                      onChange={() => setWorktreeMode(option.value)}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium break-words">{option.title}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground break-words">
                        {option.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              工作目录策略仅创建时生效，创建后不可修改。
            </p>
          </fieldset>

          {error && (
            <p role="alert" data-testid="create-workgroup-error" className="text-sm text-destructive-text">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
              取消
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitting ? '创建中…' : '创建工作组'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
