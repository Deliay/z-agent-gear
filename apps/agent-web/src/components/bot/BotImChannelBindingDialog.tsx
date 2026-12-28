import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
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
import { Switch } from '@/components/ui/switch';
import {
  CREATE_BOT_IM_CHANNEL_BINDING,
  UPDATE_BOT_IM_CHANNEL_BINDING,
} from '@/graphql/im';
import type {
  BotImChannelBindingData,
  CreateBotImChannelBindingMutation,
  ImBindableAppData,
  ImChannelRouteType,
  ImPlatform,
  UpdateBotImChannelBindingMutation,
} from '@/graphql/types';
import { imErrorMessage } from '@/lib/im-errors';
import {
  allowedImRouteTypes,
  buildCreateBotImChannelBindingInput,
  buildUpdateBotImChannelBindingInput,
  emptyImChannelBindingForm,
  imChannelBindingFormFromBinding,
  isImDefaultDmAllowed,
  isImRedactionForced,
  validateImChannelBindingForm,
  type ImChannelBindingFormValues,
} from '@/lib/im-form';
import {
  imModeLabel,
  imPlatformLabel,
  imRouteTypeLabel,
  IM_ROUTE_TYPE_LABELS,
} from '@/lib/im-labels';

export interface BotImChannelBindingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  botId: string;
  apps: ImBindableAppData[];
  /** 可绑定接入列表加载中（避免把加载态误报为空态） */
  appsLoading?: boolean;
  /** 可绑定接入列表查询失败（避免把失败态误报为业务空态） */
  appsError?: boolean;
  bindings: BotImChannelBindingData[];
  /** null=新增；非空=编辑（Bot/路由类型/频道标识不可变） */
  editing: BotImChannelBindingData | null;
  readOnly?: boolean;
  onSaved: () => void;
}

/**
 * Bot 详情页 IM 频道绑定新增/编辑表单（PRD 3.4 / 提案 §5.7）。
 *
 * - `routeType=DM` 可勾选默认私聊（`channelId="*"`）；`GROUP`/`CHANNEL` 禁用；
 * - 个人微信仅 `DM` 且默认勾选默认私聊；
 * - `GROUP`/`CHANNEL` 脱敏固定开启置灰不可关闭；
 * - 编辑仅允许修改名称/启停/脱敏策略；全局只读禁用提交。
 */
export default function BotImChannelBindingDialog({
  open,
  onOpenChange,
  botId,
  apps,
  appsLoading = false,
  appsError = false,
  bindings,
  editing,
  readOnly = false,
  onSaved,
}: BotImChannelBindingDialogProps) {
  const [createBinding, createState] = useMutation<CreateBotImChannelBindingMutation>(
    CREATE_BOT_IM_CHANNEL_BINDING,
  );
  const [updateBinding, updateState] = useMutation<UpdateBotImChannelBindingMutation>(
    UPDATE_BOT_IM_CHANNEL_BINDING,
  );
  const [form, setForm] = useState<ImChannelBindingFormValues>(() => emptyImChannelBindingForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const isEdit = Boolean(editing);
  const submitting = createState.loading || updateState.loading;

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setServerError(null);
    setForm(editing ? imChannelBindingFormFromBinding(editing) : emptyImChannelBindingForm());
  }, [open, editing]);

  useEffect(() => {
    if (!open) return;
    setForm((prev) => {
      if (prev.appConnectionId || editing) return prev;
      const first = apps[0];
      if (!first) return prev;
      return emptyImChannelBindingForm(first.appConnectionId, first.platform);
    });
  }, [open, editing, apps]);

  const selectedApp =
    apps.find((app) => app.appConnectionId === form.appConnectionId) ??
    (editing
      ? {
          appConnectionId: editing.appConnectionId,
          platform: editing.platform,
          name: editing.appName,
          mode: editing.platform === 'WECHAT' ? 'ILINK_POLLING' : 'EVENTS_API',
          bindMethods: [],
        }
      : null);
  const platform: ImPlatform | null = selectedApp?.platform ?? null;
  const routeOptions = platform
    ? allowedImRouteTypes(platform)
    : (['DM', 'GROUP', 'CHANNEL'] as ImChannelRouteType[]);
  const forcedRedaction = isImRedactionForced(form.routeType);
  const defaultDmAllowed = isImDefaultDmAllowed(form.routeType);
  const defaultDmActive = form.defaultDm && defaultDmAllowed;

  const updateForm = (patch: Partial<ImChannelBindingFormValues>) => {
    setFormError(null);
    setServerError(null);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleAppChange = (appConnectionId: string) => {
    const app = apps.find((item) => item.appConnectionId === appConnectionId) ?? null;
    const nextPlatform = app?.platform ?? null;
    const nextRoute: ImChannelRouteType = 'DM';
    updateForm({
      appConnectionId,
      routeType: nextRoute,
      channelId: '',
      defaultDm: nextPlatform === 'WECHAT',
      redactSensitiveContent: true,
    });
  };

  const handleRouteTypeChange = (routeType: ImChannelRouteType) => {
    const allowDefault = isImDefaultDmAllowed(routeType);
    updateForm({
      routeType,
      defaultDm: allowDefault ? form.defaultDm : false,
      redactSensitiveContent: isImRedactionForced(routeType) ? true : form.redactSensitiveContent,
    });
  };

  const handleSubmit = async () => {
    if (readOnly || submitting) return;
    if (!selectedApp || !platform) {
      setFormError('请选择已启用的 IM 平台接入');
      return;
    }
    const validationError = validateImChannelBindingForm(form, {
      platform,
      bindings,
      editingId: editing?.id ?? null,
    });
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError(null);
    setServerError(null);
    try {
      if (editing) {
        const result = await updateBinding({
          variables: {
            id: editing.id,
            input: buildUpdateBotImChannelBindingInput(form),
          },
        });
        if (!result.data?.updateBotImChannelBinding) {
          setServerError('更新频道绑定失败，请稍后重试');
          return;
        }
        toast.success('IM 频道绑定已更新');
      } else {
        const result = await createBinding({
          variables: {
            botId,
            input: buildCreateBotImChannelBindingInput(form),
          },
        });
        if (!result.data?.createBotImChannelBinding) {
          setServerError('创建频道绑定失败，请稍后重试');
          return;
        }
        toast.success('IM 频道绑定已创建');
      }
      onSaved();
      onOpenChange(false);
    } catch (error) {
      setServerError(
        imErrorMessage(error, editing ? '更新频道绑定失败，请重试' : '创建频道绑定失败，请重试'),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 sm:max-w-lg" data-testid="im-channel-binding-dialog">
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑 IM 频道绑定' : '新增 IM 频道绑定'}</DialogTitle>
          <DialogDescription className="break-words">
            {isEdit
              ? '仅可修改频道/群组名称、启停状态与私聊脱敏策略；Bot 归属、路由类型与频道标识创建后不可变更。'
              : '选择已启用的 IM 平台接入，配置私聊、群组或频道路由与脱敏策略。'}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(var(--app-viewport-height)*0.65)] min-w-0 space-y-4 overflow-y-auto overflow-x-hidden pr-1">
          {readOnly ? (
            <p className="break-words rounded-md border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
              当前工作区为只读，无法新增或修改 IM 频道绑定。
            </p>
          ) : null}

          {isEdit && editing ? (
            <div className="min-w-0 space-y-2 rounded-lg border border-border bg-muted/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{imPlatformLabel(editing.platform)}</Badge>
                <span className="min-w-0 break-all text-sm font-medium text-foreground">
                  {editing.appName}
                </span>
                <Badge variant="secondary">{imRouteTypeLabel(editing.routeType)}</Badge>
                {editing.channelId === '*' ? <Badge variant="info">默认私聊</Badge> : null}
              </div>
              <p className="min-w-0 break-all font-mono text-xs text-muted-foreground">
                {editing.channelId}
              </p>
            </div>
          ) : (
            <>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="im-channel-app">IM 平台接入</Label>
                <select
                  id="im-channel-app"
                  aria-label="IM 平台接入"
                  className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  value={form.appConnectionId}
                  disabled={submitting}
                  onChange={(event) => handleAppChange(event.target.value)}
                >
                  {apps.length === 0 ? (
                    <option value="">
                      {appsLoading
                        ? '加载中…'
                        : appsError
                          ? '接入列表加载失败'
                          : '暂无已启用接入'}
                    </option>
                  ) : (
                    apps.map((app) => (
                      <option key={app.appConnectionId} value={app.appConnectionId}>
                        {`${imPlatformLabel(app.platform)} · ${app.name}（${imModeLabel(app.mode)}）`}
                      </option>
                    ))
                  )}
                </select>
                {apps.length === 0 && appsLoading ? (
                  <p className="break-words text-xs text-muted-foreground" role="status" data-testid="im-channel-apps-loading">
                    正在加载可用的 IM 平台接入…
                  </p>
                ) : apps.length === 0 && appsError ? (
                  <p
                    className="break-words text-xs text-destructive-text"
                    role="alert"
                    data-testid="im-channel-apps-error"
                  >
                    可绑定平台接入加载失败，请关闭弹窗后重试或刷新页面。
                  </p>
                ) : apps.length === 0 ? (
                  <p className="break-words text-xs text-warning-text" role="status">
                    当前租户没有已启用的 IM 平台接入，请先由管理员在设置中心「IM 集成」中启用。
                  </p>
                ) : null}
                {appsError && apps.length > 0 ? (
                  <p className="break-words text-xs text-destructive-text" role="status">
                    可绑定平台接入刷新失败，已展示缓存数据。
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="im-channel-route">路由类型</Label>
                <select
                  id="im-channel-route"
                  aria-label="路由类型"
                  className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  value={form.routeType}
                  disabled={submitting || platform === 'WECHAT'}
                  onChange={(event) =>
                    handleRouteTypeChange(event.target.value as ImChannelRouteType)
                  }
                >
                  {routeOptions.map((routeType) => (
                    <option key={routeType} value={routeType}>
                      {IM_ROUTE_TYPE_LABELS[routeType]}
                    </option>
                  ))}
                </select>
                {platform === 'WECHAT' ? (
                  <p className="text-xs text-muted-foreground">个人微信仅支持私聊路由。</p>
                ) : null}
              </div>
            </>
          )}

          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="im-channel-name">频道/群组名称</Label>
            <Input
              id="im-channel-name"
              aria-label="频道/群组名称"
              maxLength={128}
              value={form.channelName}
              placeholder="可选，便于识别"
              disabled={submitting || readOnly}
              onChange={(event) => updateForm({ channelName: event.target.value })}
            />
          </div>

          {!isEdit ? (
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="im-channel-id">频道/私聊标识</Label>
              <Input
                id="im-channel-id"
                aria-label="频道/私聊标识"
                maxLength={256}
                value={defaultDmActive ? '*' : form.channelId}
                placeholder={platform === 'WECHAT' ? '默认私聊路由将匹配所有未单独绑定的私聊' : '如 C0123456789 / chat_id / dm-1'}
                disabled={submitting || readOnly || defaultDmActive}
                onChange={(event) => updateForm({ channelId: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                {defaultDmActive
                  ? '默认私聊使用通配标识「*」，每个接入至多绑定一个默认私聊。'
                  : '填写平台频道/群组/私聊对象标识，长度不超过 256 个字符。'}
              </p>
            </div>
          ) : null}

          {!isEdit ? (
            <div className="min-w-0 space-y-1.5">
              <label
                htmlFor="im-channel-default-dm"
                className="flex min-w-0 items-center gap-2 text-sm text-foreground"
              >
                <Checkbox
                  id="im-channel-default-dm"
                  aria-label="默认私聊（所有未单独绑定的私聊）"
                  checked={defaultDmActive}
                  disabled={submitting || readOnly || !defaultDmAllowed}
                  onCheckedChange={(checked) =>
                    updateForm({
                      defaultDm: checked === true,
                      ...(checked === true ? { channelId: '' } : {}),
                    })
                  }
                />
                <span className="min-w-0 break-words">默认私聊（所有未单独绑定的私聊）</span>
              </label>
              <p className="text-xs text-muted-foreground">
                {defaultDmAllowed
                  ? '勾选后未单独绑定精确私聊的消息将路由到此 Bot；同一接入只能存在一个默认私聊。'
                  : '仅私聊路由可使用默认私聊；群组/频道必须填写精确标识。'}
              </p>
            </div>
          ) : null}

          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2">
              <Switch
                aria-label="脱敏敏感内容"
                checked={forcedRedaction ? true : form.redactSensitiveContent}
                disabled={submitting || readOnly || forcedRedaction}
                onCheckedChange={(checked) =>
                  updateForm({ redactSensitiveContent: checked === true })
                }
              />
              <span className="text-sm text-foreground">脱敏敏感内容</span>
              {forcedRedaction ? <Badge variant="warning" size="sm">强制开启</Badge> : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {forcedRedaction
                ? '公开频道/群组强制脱敏（仅摘要与深链），不可关闭。'
                : '私聊可配置脱敏；关闭后将向私聊会话发送更完整的内容摘要。'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Switch
              aria-label="启用绑定"
              checked={form.enabled}
              disabled={submitting || readOnly}
              onCheckedChange={(checked) => updateForm({ enabled: checked === true })}
            />
            <span className="text-sm text-foreground">{form.enabled ? '启用绑定' : '停用绑定'}</span>
          </div>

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
            onClick={() => void handleSubmit()}
            disabled={submitting || readOnly || (!isEdit && apps.length === 0)}
            data-testid="im-channel-binding-submit"
          >
            {submitting ? '保存中…' : isEdit ? '保存修改' : '创建绑定'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
