import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { GET_ACP_CAPABILITIES, GET_ACP_SERVER_OPTIONS, GET_CONTROLLER_WORKSPACES_ENABLED, GET_CONTROLLERS } from '@/graphql/queries';
import {
  CREATE_WORKGROUP,
  GET_WORKGROUPS,
  type CreateWorkgroupMutation,
} from '@/graphql/workgroup';
import type {
  AcpServerOptionsData,
  ControllerData,
  ControllerWorkspaceData,
  GetAcpServerOptionsQuery,
} from '@/graphql/types';
import { Button } from '@/components/ui/button';

export interface CreateWorkgroupDialogProps {
  onClose: () => void;
  /** 测试注入；缺省导航到详情页 */
  onCreated?: (workgroupId: string) => void;
}

interface AcpCapability {
  type: string;
  available: boolean;
}

const DEFAULT_OPTION_VALUE = '__default__';
const NAME_MAX_LENGTH = 64;
const GOAL_MAX_LENGTH = 2000;

/**
 * 用户主动创建工作组的对话框（PRD 功能点 1）。
 *
 * 字段与 `NewSessionDialog` 对齐：名称 / 目标 / 控制器（online + 云电脑 RUNNING）/
 * Harness / 项目工作区 / 模式·模型（可选，「默认」不传）。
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
  const [controllerWorkspaceId, setControllerWorkspaceId] = useState('');
  const [modeId, setModeId] = useState('');
  const [modelId, setModelId] = useState('');
  const [initNewWorktree, setInitNewWorktree] = useState(true);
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

  const { data: acpData, loading: acpLoading } = useQuery<{ acpCapabilities: AcpCapability[] }>(
    GET_ACP_CAPABILITIES,
    { variables: { controllerId }, skip: !controllerId },
  );
  const harnesses = (acpData?.acpCapabilities ?? []).filter((item) => item.available);

  const { data: workspaceData, loading: workspacesLoading } = useQuery<{
    controllerWorkspaces: ControllerWorkspaceData[];
  }>(GET_CONTROLLER_WORKSPACES_ENABLED, {
    variables: { controllerId },
    skip: !controllerId,
    fetchPolicy: 'cache-and-network',
  });
  const workspaces = workspaceData?.controllerWorkspaces ?? [];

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
    if (workspaces.length > 0 && !workspaces.some((workspace) => workspace.id === controllerWorkspaceId)) {
      setControllerWorkspaceId(workspaces[0].id);
    }
  }, [workspaces, controllerWorkspaceId]);

  const [createWorkgroup, { loading: submitting }] = useMutation<CreateWorkgroupMutation>(
    CREATE_WORKGROUP,
    { refetchQueries: [{ query: GET_WORKGROUPS }] },
  );

  const canSubmit =
    name.trim() !== '' &&
    goal.trim() !== '' &&
    controllerId !== '' &&
    acpServerType !== '' &&
    controllerWorkspaceId !== '' &&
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
            controllerWorkspaceId,
            modeId: modeId || null,
            modelId: modelId || null,
            initNewWorktree,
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
                setControllerWorkspaceId('');
                setModeId('');
                setModelId('');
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
            <label htmlFor="wg-workspace" className="mb-1 block text-sm font-medium text-card-foreground">
              项目工作区
            </label>
            <select
              id="wg-workspace"
              aria-label="项目工作区"
              value={controllerWorkspaceId}
              disabled={!controllerId || workspacesLoading}
              onChange={(event) => setControllerWorkspaceId(event.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              required
            >
              <option value="">选择项目工作区</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}（{workspace.path}）
                </option>
              ))}
            </select>
            {!workspacesLoading && controllerId && workspaces.length === 0 && (
              <p className="mt-1 text-xs text-muted-foreground">该控制器暂无可用工作区</p>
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

          <label className="flex min-w-0 items-start gap-2 rounded-md border border-border p-3 text-sm text-card-foreground">
            <input
              type="checkbox"
              aria-label="每个成员独立 Worktree"
              data-testid="create-workgroup-init-new-worktree"
              className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              checked={initNewWorktree}
              onChange={(event) => setInitNewWorktree(event.target.checked)}
            />
            <span className="min-w-0">
              <span className="block font-medium">每个成员独立 Worktree</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                默认每个成员在自己的独立工作副本中工作。取消勾选后全部成员直接使用所选项目工作区目录，
                成员并行改动可能相互干扰；该选项仅创建时生效，创建后不可修改。
              </span>
            </span>
          </label>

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
