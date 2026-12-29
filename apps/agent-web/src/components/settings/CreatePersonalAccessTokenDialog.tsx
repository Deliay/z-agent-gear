import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { SETTINGS_OVERVIEW } from '@/graphql/queries';
import { CREATE_PERSONAL_ACCESS_TOKEN } from '@/graphql/pat';
import type {
  CreatePersonalAccessTokenInputData,
  CreatePersonalAccessTokenMutation,
  CreatePersonalAccessTokenPayloadData,
  PatScope,
  WorkspaceData,
} from '@/graphql/types';
import {
  PAT_PRESET_DESCRIPTIONS,
  PAT_PRESET_LABELS,
  buildScopes,
  expiryFromCustomDate,
  expiryFromDays,
  isExpiryInFuture,
  patErrorMessage,
  type PatPreset,
} from '@/lib/pat';
import { formatDateTime } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type ExpiryMode = '7' | '30' | '90' | 'custom';

interface CreatePersonalAccessTokenDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 仅当前租户可授权工作区 */
  workspaces: WorkspaceData[];
  onCreated: (payload: CreatePersonalAccessTokenPayloadData) => void;
}

const EXPIRY_OPTIONS: Array<{ value: ExpiryMode; label: string }> = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天' },
  { value: 'custom', label: '自定义日期' },
];

/**
 * 创建访问令牌弹窗（PRD 功能点 1；提案 §5.5）。
 *
 * 表单校验在本地先拦截，成功后由父级切换到「一次性原文展示」弹窗；
 * 工作区 allowlist 强制非空（显式最小授权，D4）。
 */
export default function CreatePersonalAccessTokenDialog({
  open,
  onOpenChange,
  workspaces,
  onCreated,
}: CreatePersonalAccessTokenDialogProps) {
  const [createToken, { loading }] = useMutation<
    CreatePersonalAccessTokenMutation,
    { input: CreatePersonalAccessTokenInputData }
  >(CREATE_PERSONAL_ACCESS_TOKEN, {
    refetchQueries: [{ query: SETTINGS_OVERVIEW }],
  });

  const [name, setName] = useState('');
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = useState<string[]>([]);
  const [preset, setPreset] = useState<PatPreset>('read');
  const [expiryMode, setExpiryMode] = useState<ExpiryMode>('7');
  const [customDate, setCustomDate] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const radioRefs = useRef<Record<PatPreset, HTMLButtonElement | null>>({
    read: null,
    dispatch: null,
  });

  const handlePresetKeyDown = (event: React.KeyboardEvent) => {
    const order: PatPreset[] = ['read', 'dispatch'];
    const index = order.indexOf(preset);
    let nextIndex: number;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (index + 1) % order.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft')
      nextIndex = (index + order.length - 1) % order.length;
    else return;
    event.preventDefault();
    const next = order[nextIndex];
    setPreset(next);
    radioRefs.current[next]?.focus();
  };

  useEffect(() => {
    if (!open) return;
    setName('');
    setSelectedWorkspaceIds([]);
    setPreset('read');
    setExpiryMode('7');
    setCustomDate('');
    setFormError(null);
    setServerError(null);
  }, [open]);

  const selectedNames = useMemo(
    () =>
      workspaces
        .filter((workspace) => selectedWorkspaceIds.includes(workspace.id))
        .map((workspace) => workspace.name),
    [workspaces, selectedWorkspaceIds],
  );

  const previewExpiry = useMemo(() => {
    if (expiryMode === 'custom') return expiryFromCustomDate(customDate);
    return expiryFromDays(Number(expiryMode) as 7 | 30 | 90);
  }, [expiryMode, customDate]);

  const toggleWorkspace = (id: string, checked: boolean) => {
    setFormError(null);
    setSelectedWorkspaceIds((prev) =>
      checked ? [...prev.filter((item) => item !== id), id] : prev.filter((item) => item !== id),
    );
  };

  const handleSubmit = async () => {
    if (loading) return;
    const trimmedName = name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 64) {
      setFormError('令牌名称需为 1-64 个字符');
      return;
    }
    if (selectedWorkspaceIds.length === 0) {
      setFormError('请至少选择一个工作区');
      return;
    }
    const expiresAt =
      expiryMode === 'custom'
        ? expiryFromCustomDate(customDate)
        : expiryFromDays(Number(expiryMode) as 7 | 30 | 90);
    if (!expiresAt || !isExpiryInFuture(expiresAt)) {
      setFormError('到期时间必须晚于当前时间');
      return;
    }

    setFormError(null);
    setServerError(null);
    const scopes: PatScope[] = buildScopes(preset);
    try {
      const result = await createToken({
        variables: {
          input: {
            name: trimmedName,
            workspaceIds: selectedWorkspaceIds,
            scopes,
            expiresAt,
          },
        },
      });
      const payload = result.data?.createPersonalAccessToken;
      if (!payload) {
        setServerError('创建失败，请稍后重试');
        return;
      }
      toast.success('令牌已创建');
      onCreated(payload);
    } catch (err) {
      setServerError(patErrorMessage(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0" data-testid="create-pat-dialog">
        <DialogHeader>
          <DialogTitle>创建访问令牌</DialogTitle>
          <DialogDescription>
            令牌将继承你当前的用户与租户身份，且只能在勾选的工作区内使用。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(var(--app-viewport-height)*0.65)] space-y-4 overflow-y-auto pr-1">
          <div className="space-y-2">
            <Label htmlFor="pat-name">名称</Label>
            <Input
              id="pat-name"
              value={name}
              maxLength={64}
              placeholder="例如：Claude Code 本机"
              onChange={(event) => {
                setName(event.target.value);
                setFormError(null);
                setServerError(null);
              }}
            />
          </div>

          <div className="space-y-2">
            <Label>允许访问的工作区</Label>
            {workspaces.length === 0 ? (
              <p className="text-xs text-muted-foreground">当前租户暂无可授权工作区</p>
            ) : (
              <div className="space-y-2" role="group" aria-label="允许访问的工作区">
                {workspaces.map((workspace) => (
                  <label
                    key={workspace.id}
                    className="flex min-w-0 items-center gap-2 text-sm text-foreground"
                  >
                    <Checkbox
                      checked={selectedWorkspaceIds.includes(workspace.id)}
                      aria-label={workspace.name}
                      onCheckedChange={(checked) =>
                        toggleWorkspace(workspace.id, checked === true)
                      }
                    />
                    <span className="min-w-0 break-all">{workspace.name}</span>
                    {workspace.type === 'global' && (
                      <span className="shrink-0 text-xs text-muted-foreground">全局工作区</span>
                    )}
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label>权限范围</Label>
            <div
              role="radiogroup"
              aria-label="权限范围"
              className="space-y-2"
              onKeyDown={handlePresetKeyDown}
            >
              {(['read', 'dispatch'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={preset === key}
                  tabIndex={preset === key ? 0 : -1}
                  ref={(element) => {
                    radioRefs.current[key] = element;
                  }}
                  onClick={() => setPreset(key)}
                  className={`w-full min-w-0 rounded-lg border p-2 text-left transition-colors ${
                    preset === key
                      ? 'border-primary bg-primary/10'
                      : 'border-border hover:bg-muted/50'
                  }`}
                >
                  <span className="block text-sm font-medium text-foreground">
                    {PAT_PRESET_LABELS[key]}
                  </span>
                  <span className="mt-0.5 block break-words text-xs text-muted-foreground">
                    {PAT_PRESET_DESCRIPTIONS[key]}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="pat-expiry">有效期</Label>
            <select
              id="pat-expiry"
              value={expiryMode}
              onChange={(event) => {
                setExpiryMode(event.target.value as ExpiryMode);
                setFormError(null);
              }}
              className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {EXPIRY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {expiryMode === 'custom' && (
              <div className="space-y-1">
                <Label htmlFor="pat-custom-expiry">自定义到期日期</Label>
                <Input
                  id="pat-custom-expiry"
                  type="date"
                  value={customDate}
                  onChange={(event) => {
                    setCustomDate(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>
            )}
          </div>

          <div
            className="space-y-1 rounded-md bg-muted/40 p-2 text-xs text-muted-foreground"
            data-testid="pat-authorization-summary"
          >
            <p className="break-words">允许工作区：{selectedNames.join('、') || '未选择'}</p>
            <p className="break-words">
              权限范围：{PAT_PRESET_LABELS[preset]}（{PAT_PRESET_DESCRIPTIONS[preset]}）
            </p>
            <p className="break-words">
              到期时间：{previewExpiry ? formatDateTime(previewExpiry) : '未设置'}
            </p>
          </div>

          {formError && (
            <p role="alert" className="break-words text-sm text-destructive-text">
              {formError}
            </p>
          )}
          {serverError && (
            <p role="alert" className="break-words text-sm text-destructive-text">
              {serverError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={loading}>
            {loading ? '创建中...' : '创建令牌'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
