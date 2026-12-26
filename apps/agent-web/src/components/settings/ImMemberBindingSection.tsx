import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { QrCode, RefreshCw, Unlink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  GENERATE_IM_USER_LINK_CODE,
  GET_IM_BINDABLE_APPS,
  GET_IM_USER_BINDINGS,
  REVOKE_IM_USER_BINDING,
  START_IM_OAUTH_BINDING,
} from '@/graphql/im';
import type {
  GenerateImUserLinkCodeMutation,
  GetImBindableAppsQuery,
  GetImUserBindingsQuery,
  ImBindableAppData,
  ImLinkCodePayloadData,
  ImPlatform,
  ImUserBindingData,
  RevokeImUserBindingMutation,
  StartImOAuthBindingMutation,
} from '@/graphql/types';
import { formatDateTime } from '@/lib/format';
import { imErrorMessage } from '@/lib/im-errors';
import { IM_BINDING_REFRESH_EVENT } from '@/lib/im-events';
import {
  IM_BINDING_METHOD_LABELS,
  IM_PLATFORM_LABELS,
  IM_PLATFORM_ORDER,
  imBindingMethodLabel,
  imPlatformLabel,
  imUserBindingStatusLabel,
  imUserBindingStatusTone,
} from '@/lib/im-labels';
import { useWorkspaceAccess } from '@/stores/workspace';
import ImLinkCodeDialog from './ImLinkCodeDialog';
import ImWechatQrDialog from './ImWechatQrDialog';

type PlatformFilter = 'ALL' | ImPlatform;

/**
 * 成员视图「我的 IM 账号」（PRD 3.4 / 提案 §5.6）。
 *
 * - 可绑定平台列表来自 `imBindableApps`（服务端仅返回已启用接入公开字段）；
 * - 绑定方式按 `bindMethods` 展示绑定码 / 扫码 / OAuth；
 * - 已绑定列表 `imUserBindings` 仅本人，支持平台筛选与解绑二次确认；
 * - 全局只读角色仍可绑定/解绑本人账号（服务端按用户自有校验），界面仅作提示。
 */
export default function ImMemberBindingSection() {
  const { readOnly } = useWorkspaceAccess();
  const [filter, setFilter] = useState<PlatformFilter>('ALL');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const {
    data: appsData,
    loading: appsLoading,
    error: appsError,
    refetch: refetchApps,
  } = useQuery<GetImBindableAppsQuery>(GET_IM_BINDABLE_APPS, {
    fetchPolicy: 'cache-and-network',
  });
  const {
    data: bindingsData,
    loading: bindingsLoading,
    error: bindingsError,
    refetch: refetchBindings,
  } = useQuery<GetImUserBindingsQuery>(GET_IM_USER_BINDINGS, {
    variables: { platform: filter === 'ALL' ? undefined : filter },
    fetchPolicy: 'cache-and-network',
  });

  const [generateLinkCode, generateState] = useMutation<GenerateImUserLinkCodeMutation>(
    GENERATE_IM_USER_LINK_CODE,
  );
  const [revokeBinding, revokeState] = useMutation<RevokeImUserBindingMutation>(
    REVOKE_IM_USER_BINDING,
  );
  const [startOAuth, oauthState] = useMutation<StartImOAuthBindingMutation>(
    START_IM_OAUTH_BINDING,
  );

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkPayload, setLinkPayload] = useState<ImLinkCodePayloadData | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkTarget, setLinkTarget] = useState<{ appConnectionId: string; platform: ImPlatform } | null>(
    null,
  );
  const [qrTarget, setQrTarget] = useState<{ appConnectionId: string; appName: string } | null>(null);
  const [unbindTarget, setUnbindTarget] = useState<ImUserBindingData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const apps = appsData?.imBindableApps ?? [];
  const bindings = bindingsData?.imUserBindings ?? [];

  const refreshBindings = async () => {
    await refetchBindings({ platform: filter === 'ALL' ? undefined : filter });
  };

  useEffect(() => {
    const handleRefresh = () => {
      void refetchBindings({ platform: filter === 'ALL' ? undefined : filter });
    };
    window.addEventListener(IM_BINDING_REFRESH_EVENT, handleRefresh);
    return () => window.removeEventListener(IM_BINDING_REFRESH_EVENT, handleRefresh);
  }, [filter, refetchBindings]);

  const handleRefreshAll = () => {
    setActionError(null);
    void refetchApps();
    void refreshBindings();
  };

  const handleGenerateLinkCode = async (app: ImBindableAppData) => {
    setActionError(null);
    setActionNotice(null);
    setLinkError(null);
    setBusyId(app.appConnectionId);
    try {
      const result = await generateLinkCode({
        variables: { appConnectionId: app.appConnectionId },
      });
      const payload = result.data?.generateImUserLinkCode ?? null;
      if (!payload) {
        setActionError('生成绑定码失败，请稍后重试');
        return;
      }
      setLinkTarget({ appConnectionId: app.appConnectionId, platform: app.platform });
      setLinkPayload(payload);
      setLinkError(null);
      setLinkOpen(true);
    } catch (error) {
      setActionError(imErrorMessage(error, '生成绑定码失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleRegenerateLinkCode = async () => {
    if (!linkTarget) return;
    setLinkError(null);
    setActionError(null);
    try {
      const result = await generateLinkCode({
        variables: { appConnectionId: linkTarget.appConnectionId },
      });
      const payload = result.data?.generateImUserLinkCode ?? null;
      if (!payload) {
        setLinkError('生成绑定码失败，请稍后重试');
        return;
      }
      setLinkPayload(payload);
      setLinkError(null);
    } catch (error) {
      setLinkError(imErrorMessage(error, '生成绑定码失败，请重试'));
    }
  };

  const handleStartOAuth = async (app: ImBindableAppData) => {
    setActionError(null);
    setActionNotice(null);
    setBusyId(app.appConnectionId);
    try {
      const result = await startOAuth({
        variables: { appConnectionId: app.appConnectionId },
      });
      const payload = result.data?.startImOAuthBinding ?? null;
      if (!payload?.authorizeUrl) {
        setActionError('获取 OAuth 授权地址失败，请稍后重试');
        return;
      }
      window.location.assign(payload.authorizeUrl);
    } catch (error) {
      setActionError(imErrorMessage(error, '发起 OAuth 绑定失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async () => {
    if (!unbindTarget) return;
    setActionError(null);
    setActionNotice(null);
    setBusyId(unbindTarget.id);
    try {
      const result = await revokeBinding({ variables: { id: unbindTarget.id } });
      if (result.data?.revokeImUserBinding === false) {
        setUnbindTarget(null);
        setActionError('解绑失败，请稍后重试');
        return;
      }
      setUnbindTarget(null);
      setActionNotice('已解绑 IM 账号');
      await refreshBindings();
    } catch (error) {
      setUnbindTarget(null);
      setActionError(imErrorMessage(error, '解绑 IM 账号失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  if ((appsLoading && !appsData) || (bindingsLoading && !bindingsData)) {
    return (
      <div data-testid="im-member-section-skeleton" className="space-y-4">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (appsError && !appsData && bindingsError && !bindingsData) {
    return (
      <div className="rounded-lg border border-border bg-card p-6" data-testid="im-member-error">
        <div className="flex items-start gap-3">
          <div className="min-w-0 space-y-2">
            <p className="text-sm font-medium text-foreground">IM 账号信息加载失败，请稍后重试</p>
            <Button variant="outline" size="sm" onClick={handleRefreshAll}>
              <RefreshCw className="size-4" aria-hidden="true" />
              重试
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6" data-testid="im-member-binding-section">
      <header className="min-w-0 space-y-1">
        <h2 className="text-lg font-semibold text-foreground">我的 IM 账号</h2>
        <p className="text-sm text-muted-foreground">
          绑定个人 IM 账号后，可在对应 IM 私聊中驱动 Bot 对话、接收通知与完成审批；绑定与解绑仅影响你本人。
        </p>
      </header>

      {readOnly ? (
        <p
          className="break-words rounded-md border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground"
          data-testid="im-member-readonly-note"
        >
          当前工作区为只读；你仍可绑定/解绑本人 IM 账号，工作区级 Bot 频道能力由管理员配置。
        </p>
      ) : null}

      {actionError ? (
        <div
          role="alert"
          className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {actionError}
        </div>
      ) : null}
      {actionNotice ? (
        <div
          role="status"
          className="break-words rounded-md border border-success/30 bg-success/10 px-4 py-3 text-sm text-success-text"
        >
          {actionNotice}
        </div>
      ) : null}
      {appsError && appsData ? (
        <p className="text-xs text-destructive-text" role="status">
          可绑定平台列表刷新失败，已展示缓存数据。
        </p>
      ) : null}
      {bindingsError && bindingsData ? (
        <p className="text-xs text-destructive-text" role="status">
          已绑定账号列表刷新失败，已展示缓存数据。
        </p>
      ) : null}

      <section className="min-w-0 space-y-3" aria-label="可绑定平台">
        <h3 className="text-sm font-semibold text-foreground">可绑定平台</h3>
        {appsError && !appsData ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 p-4"
            data-testid="im-bindable-apps-error"
          >
            <p className="text-sm text-destructive-text">可绑定平台加载失败，请稍后重试</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => {
                setActionError(null);
                void refetchApps();
              }}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : apps.length === 0 ? (
          <div
            className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground"
            data-testid="im-bindable-apps-empty"
          >
            当前没有可绑定的 IM 平台接入，请联系租户管理员在设置中心「IM 集成」中启用平台接入。
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {apps.map((app) => {
              const busy = busyId === app.appConnectionId;
              return (
                <li
                  key={app.appConnectionId}
                  data-testid={`im-bindable-app-${app.appConnectionId}`}
                  className="min-w-0 rounded-lg border border-border bg-card p-4"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{imPlatformLabel(app.platform)}</Badge>
                      <span className="min-w-0 break-all text-sm font-medium text-foreground">
                        {app.name}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      支持方式：
                      {app.bindMethods.map((method) => imBindingMethodLabel(method)).join(' / ')}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {app.bindMethods.includes('LINK_CODE') ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || generateState.loading}
                          onClick={() => void handleGenerateLinkCode(app)}
                          data-testid={`im-bind-link-${app.appConnectionId}`}
                        >
                          {busy || generateState.loading ? '生成中…' : '生成绑定码'}
                        </Button>
                      ) : null}
                      {app.bindMethods.includes('QR') ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setActionError(null);
                            setActionNotice(null);
                            setQrTarget({
                              appConnectionId: app.appConnectionId,
                              appName: app.name,
                            });
                          }}
                          data-testid={`im-bind-qr-${app.appConnectionId}`}
                        >
                          <QrCode className="size-4" aria-hidden="true" />
                          扫码绑定
                        </Button>
                      ) : null}
                      {app.bindMethods.includes('OAUTH') ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || oauthState.loading}
                          onClick={() => void handleStartOAuth(app)}
                          data-testid={`im-bind-oauth-${app.appConnectionId}`}
                        >
                          {busy || oauthState.loading ? '跳转中…' : 'OAuth 绑定'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="min-w-0 space-y-3" aria-label="已绑定账号">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">已绑定账号</h3>
          <div className="flex items-center gap-2">
            <label htmlFor="im-binding-filter" className="shrink-0 text-xs text-muted-foreground">
              平台筛选
            </label>
            <select
              id="im-binding-filter"
              aria-label="按平台筛选"
              className="h-8 min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              value={filter}
              onChange={(event) => setFilter(event.target.value as PlatformFilter)}
            >
              <option value="ALL">全部平台</option>
              {IM_PLATFORM_ORDER.map((platform) => (
                <option key={platform} value={platform}>
                  {IM_PLATFORM_LABELS[platform]}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void refreshBindings()}
              data-testid="im-bindings-refresh"
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        {bindingsError && !bindingsData ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 p-4"
            data-testid="im-user-bindings-error"
          >
            <p className="text-sm text-destructive-text">已绑定账号加载失败，请稍后重试</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => {
                setActionError(null);
                void refreshBindings();
              }}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : bindings.length === 0 ? (
          <div
            className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground"
            data-testid="im-user-bindings-empty"
          >
            尚未绑定任何 IM 账号，选择上方平台完成绑定后即可在 IM 中与 Bot 对话。
          </div>
        ) : (
          <ul className="space-y-3">
            {bindings.map((binding) => {
              const busy = busyId === binding.id;
              return (
                <li
                  key={binding.id}
                  data-testid={`im-user-binding-${binding.id}`}
                  className="min-w-0 rounded-lg border border-border bg-card p-4"
                >
                  <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{imPlatformLabel(binding.platform)}</Badge>
                        <span className="min-w-0 break-all text-sm font-medium text-foreground">
                          {binding.appName}
                        </span>
                        <Badge variant={imUserBindingStatusTone(binding.status)}>
                          {imUserBindingStatusLabel(binding.status)}
                        </Badge>
                        {binding.platform === 'WECHAT' ? (
                          <Badge variant={binding.credentialSet ? 'success' : 'warning'}>
                            {binding.credentialSet ? '已授权' : '未授权'}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="min-w-0 break-all text-sm text-foreground">
                        平台标识：{binding.externalUserId}
                        {binding.displayName ? `（${binding.displayName}）` : ''}
                      </p>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
                        <span>绑定方式：{IM_BINDING_METHOD_LABELS[binding.bindMethod]}</span>
                        <span>绑定时间：{formatDateTime(binding.boundAt)}</span>
                        <span>最近使用：{formatDateTime(binding.lastUsedAt)}</span>
                      </div>
                      {binding.revokedAt ? (
                        <p className="text-xs tabular-nums text-muted-foreground">
                          解绑时间：{formatDateTime(binding.revokedAt)}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {binding.status === 'ACTIVE' ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={() => setUnbindTarget(binding)}
                          data-testid={`im-unbind-${binding.id}`}
                        >
                          <Unlink className="size-4" aria-hidden="true" />
                          {busy ? '解绑中…' : '解绑'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ImLinkCodeDialog
        open={linkOpen}
        onOpenChange={(next) => {
          setLinkOpen(next);
          if (!next) {
            setLinkPayload(null);
            setLinkError(null);
          }
        }}
        payload={linkPayload}
        onRegenerate={() => void handleRegenerateLinkCode()}
        regenerating={generateState.loading}
        error={linkError}
      />

      <ImWechatQrDialog
        open={Boolean(qrTarget)}
        onOpenChange={(next) => {
          if (!next) setQrTarget(null);
        }}
        appConnectionId={qrTarget?.appConnectionId ?? ''}
        appName={qrTarget?.appName ?? null}
        onBound={() => {
          setActionNotice('个人微信已授权，已刷新绑定列表');
          void refreshBindings();
        }}
      />

      <ConfirmDialog
        open={Boolean(unbindTarget)}
        onOpenChange={(next) => {
          if (!next) setUnbindTarget(null);
        }}
        title={`确认解绑 ${unbindTarget ? imPlatformLabel(unbindTarget.platform) : 'IM'} 账号`}
        description={
          unbindTarget?.platform === 'WECHAT'
            ? '解绑个人微信将停止该成员的连接，并清除授权凭据与会话上下文，之后需重新扫码绑定。'
            : '解绑后该 IM 账号将无法继续驱动 Bot 或接收通知，重新使用需再次绑定。'
        }
        confirmLabel="确认解绑"
        loading={revokeState.loading}
        onConfirm={handleRevoke}
      />
    </div>
  );
}
