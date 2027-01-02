import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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
import { Switch } from '@/components/ui/switch';
import {
  CREATE_IM_APP_CONNECTION,
  UPDATE_IM_APP_CONNECTION,
} from '@/graphql/im';
import type {
  CreateImAppConnectionMutation,
  ImAppConnectionData,
  ImConnectionMode,
  ImPlatform,
  UpdateImAppConnectionMutation,
} from '@/graphql/types';
import { imErrorMessage } from '@/lib/im-errors';
import {
  buildCreateImAppConnectionInput,
  buildUpdateImAppConnectionInput,
  emptyImAppConnectionForm,
  imAppConnectionFormFromConnection,
  imCredentialFieldsFor,
  imModesForPlatform,
  imPublicConfigFieldsFor,
  validateImAppConnectionForm,
  type ImAppConnectionFormValues,
} from '@/lib/im-form';
import { IM_PLATFORM_LABELS, IM_PLATFORM_ORDER, imModeLabel } from '@/lib/im-labels';

export interface ImAppConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null=新建；非空=编辑（平台不可变） */
  connection: ImAppConnectionData | null;
  onSaved: () => void;
}

/**
 * 管理员 IM 应用接入新建/编辑弹窗（PRD 3.4 / 提案 §5.7）。
 *
 * - 凭据仅使用密码型输入且永不回显旧值，已配置仅显示键名徽标；
 * - 个人微信（WECHAT / ILINK_POLLING）无凭据/扫码表单，仅展示成员扫码说明；
 * - 表单草稿受控于组件 state，后台列表刷新不卸载弹窗；
 * - 更新时填写凭据即轮换，旧值立即失效提示。
 */
export default function ImAppConnectionDialog({
  open,
  onOpenChange,
  connection,
  onSaved,
}: ImAppConnectionDialogProps) {
  const [createConnection, createState] = useMutation<CreateImAppConnectionMutation>(
    CREATE_IM_APP_CONNECTION,
  );
  const [updateConnection, updateState] = useMutation<UpdateImAppConnectionMutation>(
    UPDATE_IM_APP_CONNECTION,
  );
  const [form, setForm] = useState<ImAppConnectionFormValues>(() => emptyImAppConnectionForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(connection ? imAppConnectionFormFromConnection(connection) : emptyImAppConnectionForm());
    setFormError(null);
    setServerError(null);
    setConfirmRotateOpen(false);
  }, [open, connection]);

  const isEdit = Boolean(connection);
  const submitting = createState.loading || updateState.loading;
  const credentialFields = imCredentialFieldsFor(form.platform, form.mode);
  const publicFields = imPublicConfigFieldsFor(form.platform);
  const configured = new Set(connection?.configuredCredentials ?? []);
  const hasEnteredCredentials = credentialFields.some(
    (field) => (form.credentials[field.key] ?? '').trim().length > 0,
  );

  const updateForm = (patch: Partial<ImAppConnectionFormValues>) => {
    setFormError(null);
    setServerError(null);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handlePlatformChange = (platform: ImPlatform) => {
    const next = emptyImAppConnectionForm(platform);
    updateForm({
      platform,
      mode: next.mode,
      credentials: {},
      publicConfig: {},
    });
  };

  const handleModeChange = (mode: ImConnectionMode) => {
    updateForm({ mode });
  };

  const performSubmit = async () => {
    setFormError(null);
    setServerError(null);
    try {
      if (connection) {
        const result = await updateConnection({
          variables: {
            id: connection.id,
            input: buildUpdateImAppConnectionInput(form),
          },
        });
        if (!result.data?.updateImAppConnection) {
          setServerError('更新 IM 接入失败，请稍后重试');
          return;
        }
        toast.success('IM 接入已更新');
      } else {
        const result = await createConnection({
          variables: { input: buildCreateImAppConnectionInput(form) },
        });
        if (!result.data?.createImAppConnection) {
          setServerError('创建 IM 接入失败，请稍后重试');
          return;
        }
        toast.success('IM 接入已创建');
      }
      setConfirmRotateOpen(false);
      onSaved();
      onOpenChange(false);
    } catch (error) {
      setServerError(
        imErrorMessage(error, isEdit ? '更新 IM 接入失败，请重试' : '创建 IM 接入失败，请重试'),
      );
      setConfirmRotateOpen(false);
    }
  };

  const handleSubmit = () => {
    if (submitting) return;
    const validationError = validateImAppConnectionForm(form, {
      isEdit,
      configuredCredentials: connection?.configuredCredentials ?? [],
    });
    if (validationError) {
      setFormError(validationError);
      return;
    }
    if (connection && hasEnteredCredentials) {
      setConfirmRotateOpen(true);
      return;
    }
    void performSubmit();
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="min-w-0 sm:max-w-lg"
        data-testid="im-app-connection-dialog"
      >
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑 IM 应用接入' : '新建 IM 应用接入'}</DialogTitle>
          <DialogDescription className="break-words">
            {isEdit
              ? '更新接入名称、模式、公开配置与凭据轮换；凭据提交后仅显示为已配置，永不回显明文。'
              : '选择平台并填写接入模式与凭据；凭据加密存储，提交后仅显示为已配置。'}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(var(--app-viewport-height)*0.65)] min-w-0 space-y-4 overflow-y-auto overflow-x-hidden pr-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="im-connection-platform">平台</Label>
              <select
                id="im-connection-platform"
                aria-label="平台"
                className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                value={form.platform}
                disabled={isEdit || submitting}
                onChange={(event) => handlePlatformChange(event.target.value as ImPlatform)}
              >
                {IM_PLATFORM_ORDER.map((platform) => (
                  <option key={platform} value={platform}>
                    {IM_PLATFORM_LABELS[platform]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="im-connection-mode">接入模式</Label>
              <select
                id="im-connection-mode"
                aria-label="接入模式"
                className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                value={form.mode}
                disabled={submitting}
                onChange={(event) => handleModeChange(event.target.value as ImConnectionMode)}
              >
                {imModesForPlatform(form.platform).map((mode) => (
                  <option key={mode} value={mode}>
                    {imModeLabel(mode)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="im-connection-name">接入名称</Label>
            <Input
              id="im-connection-name"
              aria-label="接入名称"
              maxLength={64}
              value={form.name}
              placeholder="如：研发群机器人"
              disabled={submitting}
              onChange={(event) => updateForm({ name: event.target.value })}
            />
          </div>

          <div className="flex items-center gap-2">
            <Switch
              aria-label="启用接入"
              checked={form.enabled}
              disabled={submitting}
              onCheckedChange={(checked) => updateForm({ enabled: checked === true })}
            />
            <span className="text-sm text-foreground">{form.enabled ? '启用接入' : '停用接入'}</span>
          </div>

          {form.platform === 'WECHAT' ? (
            <div
              className="min-w-0 break-words rounded-md border border-info/30 bg-info/10 px-3 py-2 text-sm text-info-text"
              data-testid="im-wechat-channel-hint"
            >
              个人微信接入无需租户凭据：通道已启用，成员可在设置中心扫码绑定个人微信；凭据由成员本人保存，彼此互不影响。
            </div>
          ) : (
            <>
              <section className="min-w-0 space-y-3 border-t border-border pt-3" aria-label="平台凭据">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-foreground">平台凭据</h3>
                  <p className="text-xs text-muted-foreground">
                    密码型输入不回显旧值；编辑时留空表示保持现有凭据不变。
                  </p>
                </div>
                {credentialFields.map((field) => {
                  const configuredBefore = isEdit && configured.has(field.key);
                  const id = `im-credential-${field.key}`;
                  return (
                    <div key={field.key} className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Label htmlFor={id}>{field.label}</Label>
                        <Badge variant={field.required ? 'warning' : 'secondary'} size="sm">
                          {field.required ? '必填' : '可选'}
                        </Badge>
                        {configuredBefore ? (
                          <Badge variant="success" size="sm" data-testid={`im-credential-configured-${field.key}`}>
                            已配置
                          </Badge>
                        ) : null}
                      </div>
                      <Input
                        id={id}
                        type="password"
                        autoComplete="off"
                        aria-label={field.label}
                        value={form.credentials[field.key] ?? ''}
                        placeholder={configuredBefore ? '已配置，留空保持不变' : `请输入 ${field.label}`}
                        disabled={submitting}
                        onChange={(event) =>
                          updateForm({
                            credentials: { ...form.credentials, [field.key]: event.target.value },
                          })
                        }
                      />
                    </div>
                  );
                })}
                {isEdit && hasEnteredCredentials ? (
                  <p className="text-xs text-warning-text" role="status">
                    已填写的凭据提交后将立即替换旧值，旧凭据立即失效。
                  </p>
                ) : null}
              </section>

              {publicFields.length > 0 ? (
                <section className="min-w-0 space-y-3 border-t border-border pt-3" aria-label="公开配置">
                  <h3 className="text-sm font-semibold text-foreground">公开配置</h3>
                  {publicFields.map((field) => {
                    const id = `im-public-${field.key}`;
                    if (field.type === 'boolean') {
                      return (
                        <label
                          key={field.key}
                          htmlFor={id}
                          className="flex min-w-0 items-center gap-2 text-sm text-foreground"
                        >
                          <Checkbox
                            id={id}
                            aria-label={field.label}
                            checked={Boolean(form.publicConfig[field.key])}
                            disabled={submitting}
                            onCheckedChange={(checked) =>
                              updateForm({
                                publicConfig: {
                                  ...form.publicConfig,
                                  [field.key]: checked === true,
                                },
                              })
                            }
                          />
                          <span className="min-w-0 break-words">{field.label}</span>
                        </label>
                      );
                    }
                    return (
                      <div key={field.key} className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Label htmlFor={id}>{field.label}</Label>
                          {field.required ? (
                            <Badge variant="warning" size="sm">
                              必填
                            </Badge>
                          ) : null}
                        </div>
                        <Input
                          id={id}
                          aria-label={field.label}
                          value={
                            typeof form.publicConfig[field.key] === 'string'
                              ? String(form.publicConfig[field.key])
                              : ''
                          }
                          placeholder={field.placeholder}
                          disabled={submitting}
                          onChange={(event) =>
                            updateForm({
                              publicConfig: {
                                ...form.publicConfig,
                                [field.key]: event.target.value,
                              },
                            })
                          }
                        />
                        {field.hint ? (
                          <p
                            className="break-words text-xs text-muted-foreground"
                            data-testid={`im-public-${field.key}-hint`}
                          >
                            {field.hint}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </section>
              ) : null}
            </>
          )}

          {formError ? (
            <p className="break-words text-sm text-destructive-text" role="alert">
              {formError}
            </p>
          ) : null}
          {serverError ? (
            <p className="break-words text-sm text-destructive-text" role="alert">
              {serverError}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={submitting}
            data-testid="im-connection-submit"
          >
            {submitting ? '保存中…' : isEdit ? '保存修改' : '创建接入'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
      <ConfirmDialog
        open={confirmRotateOpen}
        onOpenChange={setConfirmRotateOpen}
        title="确认轮换凭据？"
        description="已填写的凭据提交后将立即替换旧值，旧凭据立即失效且无法恢复。确认继续保存吗？"
        confirmLabel="确认轮换并保存"
        loading={submitting}
        onConfirm={performSubmit}
      />
    </>
  );
}
