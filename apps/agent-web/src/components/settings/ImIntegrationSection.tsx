import { useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Copy, Plus, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  DELETE_IM_APP_CONNECTION,
  GET_IM_APP_CONNECTIONS,
  TEST_IM_APP_CONNECTION,
  UPDATE_IM_APP_CONNECTION,
} from '@/graphql/im';
import type {
  DeleteImAppConnectionMutation,
  GetImAppConnectionsQuery,
  ImAppConnectionData,
  ImConnectivityTestResultData,
  ImPlatform,
  TestImAppConnectionMutation,
  UpdateImAppConnectionMutation,
} from '@/graphql/types';
import { formatDateTime } from '@/lib/format';
import { imErrorMessage } from '@/lib/im-errors';
import {
  formatImConnectivityTestResult,
  type ImTestResultPresentation,
} from '@/lib/im-form';
import {
  IM_PLATFORM_LABELS,
  IM_PLATFORM_ORDER,
  imConnectionStatusLabel,
  imConnectionStatusTone,
  imEndpointPurposeLabel,
  imModeLabel,
  imPlatformLabel,
} from '@/lib/im-labels';
import { useWorkspaceAccess } from '@/stores/workspace';
import ImAppConnectionDialog from './ImAppConnectionDialog';
import ImMemberBindingSection from './ImMemberBindingSection';

/**
 * 设置中心「IM 集成」容器（PRD 3.4 / 提案 §5.7）。
 *
 * 租户管理员同时承担两类职责：租户级接入配置与本人 IM 账号绑定，二者通过页签并列展示，
 * 不再按 `isAdmin` 互斥（personal 租户唯一成员恒为 admin，若互斥将无法绑定本人账号）。
 * 普通成员仅展示「我的 IM 账号」。独立查询不插入 `SETTINGS_OVERVIEW`，
 * `loading && !data` 才展示骨架，错误内联重试，凭据只显示已配置键名。
 */
type ImIntegrationTab = 'connections' | 'account';

export default function ImIntegrationSection() {
  const { isAdmin } = useWorkspaceAccess();
  const [activeTab, setActiveTab] = useState<ImIntegrationTab>('connections');

  if (!isAdmin) {
    return (
      <div className="min-w-0" data-testid="im-integration-section">
        <ImMemberBindingSection />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-5" data-testid="im-integration-section">
      <header className="min-w-0 space-y-1">
        <h2 className="text-lg font-semibold text-foreground">IM 集成</h2>
        <p className="text-sm text-muted-foreground">
          管理租户级 IM 平台应用接入、凭据与连通性；你也可在「我的 IM 账号」中绑定本人 IM 账号。凭据仅显示已配置键名，永不回显明文。
        </p>
      </header>

      <div
        role="tablist"
        aria-label="IM 集成视图"
        className="flex shrink-0 items-center gap-1 border-b border-border"
      >
        <button
          type="button"
          role="tab"
          id="im-tab-connections"
          aria-selected={activeTab === 'connections'}
          aria-controls="im-panel-connections"
          data-testid="im-tab-connections"
          onClick={() => setActiveTab('connections')}
          className={
            activeTab === 'connections'
              ? '-mb-px inline-flex h-10 items-center border-b-2 border-primary px-3 text-sm font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
              : '-mb-px inline-flex h-10 items-center border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
          }
        >
          接入配置
        </button>
        <button
          type="button"
          role="tab"
          id="im-tab-account"
          aria-selected={activeTab === 'account'}
          aria-controls="im-panel-account"
          data-testid="im-tab-account"
          onClick={() => setActiveTab('account')}
          className={
            activeTab === 'account'
              ? '-mb-px inline-flex h-10 items-center border-b-2 border-primary px-3 text-sm font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
              : '-mb-px inline-flex h-10 items-center border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
          }
        >
          我的 IM 账号
        </button>
      </div>

      {activeTab === 'connections' ? (
        <div
          role="tabpanel"
          id="im-panel-connections"
          aria-labelledby="im-tab-connections"
        >
          <ImAdminConnectionSection />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="im-panel-account"
          aria-labelledby="im-tab-account"
        >
          <ImMemberBindingSection />
        </div>
      )}
    </div>
  );
}

function groupByPlatform(
  connections: ImAppConnectionData[],
): Array<{ platform: ImPlatform; items: ImAppConnectionData[] }> {
  return IM_PLATFORM_ORDER.map((platform) => ({
    platform,
    items: connections.filter((connection) => connection.platform === platform),
  })).filter((group) => group.items.length > 0);
}

function ImAdminConnectionSection() {
  const { data, loading, error, refetch } = useQuery<GetImAppConnectionsQuery>(
    GET_IM_APP_CONNECTIONS,
    {
      notifyOnNetworkStatusChange: false,
      fetchPolicy: 'cache-and-network',
    },
  );
  const [updateConnection] = useMutation<UpdateImAppConnectionMutation>(
    UPDATE_IM_APP_CONNECTION,
  );
  const [deleteConnection, deleteState] = useMutation<DeleteImAppConnectionMutation>(
    DELETE_IM_APP_CONNECTION,
  );
  const [testConnection] = useMutation<TestImAppConnectionMutation>(
    TEST_IM_APP_CONNECTION,
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ImAppConnectionData | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ImAppConnectionData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ImTestResultPresentation>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const connections = data?.imAppConnections ?? [];
  const grouped = groupByPlatform(connections);

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (connection: ImAppConnectionData) => {
    setEditing(connection);
    setDialogOpen(true);
  };

  const handleToggle = async (connection: ImAppConnectionData, enabled: boolean) => {
    setActionError(null);
    setActionNotice(null);
    setBusyId(connection.id);
    try {
      const result = await updateConnection({
        variables: { id: connection.id, input: { enabled } },
      });
      if (!result.data?.updateImAppConnection) {
        setActionError('更新 IM 接入状态失败，请稍后重试');
        return;
      }
      await refetch();
    } catch (err) {
      setActionError(imErrorMessage(err, '更新 IM 接入状态失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (connection: ImAppConnectionData) => {
    setActionError(null);
    setActionNotice(null);
    setBusyId(connection.id);
    try {
      const result = await testConnection({ variables: { id: connection.id } });
      const payload: ImConnectivityTestResultData | null =
        result.data?.testImAppConnection ?? null;
      if (!payload) {
        setActionError('连通性测试失败，请稍后重试');
        return;
      }
      setTestResults((prev) => ({
        ...prev,
        [connection.id]: formatImConnectivityTestResult(payload),
      }));
    } catch (err) {
      setActionError(imErrorMessage(err, '连通性测试失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setActionError(null);
    setActionNotice(null);
    setBusyId(deleteTarget.id);
    try {
      const result = await deleteConnection({ variables: { id: deleteTarget.id } });
      if (result.data?.deleteImAppConnection === false) {
        setDeleteTarget(null);
        setActionError('删除 IM 接入失败，请稍后重试');
        return;
      }
      setDeleteTarget(null);
      setActionNotice('IM 接入已删除并停用，既有频道绑定将标记不可用');
      await refetch();
    } catch (err) {
      setDeleteTarget(null);
      setActionError(imErrorMessage(err, '删除 IM 接入失败，请重试'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyEndpoint = async (key: string, url: string, purpose: string) => {
    setActionError(null);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      setActionNotice(`已复制${imEndpointPurposeLabel(purpose)}地址`);
    } catch {
      setCopiedKey(null);
      setActionError('复制回调地址失败，请手动选择地址复制');
    }
  };

  if (loading && !data) {
    return (
      <div data-testid="im-integration-skeleton" className="space-y-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-lg border border-border bg-card p-6" data-testid="im-integration-error">
        <div className="min-w-0 space-y-2">
          <p className="text-sm font-medium text-foreground">IM 集成配置加载失败，请稍后重试</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            <RefreshCw className="size-4" aria-hidden="true" />
            重试
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6" data-testid="im-admin-connection-section">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-muted-foreground">
          租户级 IM 平台应用接入、凭据、回调地址与健康状态；新接入创建后默认启用。
        </p>
        <Button size="sm" variant="outline" onClick={openCreate} data-testid="im-create-connection">
          <Plus className="size-4" aria-hidden="true" />
          新建接入
        </Button>
      </header>

      {error ? (
        <p className="text-xs text-destructive-text" role="status">
          配置刷新失败，已展示缓存数据。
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

      {connections.length === 0 ? (
        <div
          className="rounded-lg border border-dashed border-border p-8 text-center"
          data-testid="im-connections-empty"
        >
          <p className="text-sm text-muted-foreground">
            尚未配置任何 IM 平台接入，点击「新建接入」开始接入 Slack、飞书、QQ、个人微信或企业微信。
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map(({ platform, items }) => (
            <section key={platform} className="min-w-0 space-y-3" aria-label={IM_PLATFORM_LABELS[platform]}>
              <h3 className="text-sm font-semibold text-foreground">
                {imPlatformLabel(platform)}
                <span className="ml-2 text-xs font-normal tabular-nums text-muted-foreground">
                  {items.length} 个接入
                </span>
              </h3>
              <ul className="grid grid-cols-1 gap-4">
                {items.map((connection) => {
                  const busy = busyId === connection.id;
                  const testResult = testResults[connection.id];
                  const hasCredentials = connection.configuredCredentials.length > 0;
                  return (
                    <li key={connection.id} className="min-w-0">
                      <Card data-testid={`im-connection-card-${connection.id}`}>
                        <CardHeader className="min-w-0">
                          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0 space-y-1">
                              <CardTitle className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className="min-w-0 break-all">{connection.name}</span>
                                <Badge variant="outline">{imPlatformLabel(connection.platform)}</Badge>
                                <Badge variant="secondary">{imModeLabel(connection.mode)}</Badge>
                              </CardTitle>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <Badge
                                  variant={imConnectionStatusTone(connection.status)}
                                  size="sm"
                                  data-testid={`im-connection-status-${connection.id}`}
                                >
                                  {imConnectionStatusLabel(connection.status)}
                                </Badge>
                                <span className="tabular-nums">
                                  最近事件：{connection.lastEventAt ? formatDateTime(connection.lastEventAt) : '暂无事件'}
                                </span>
                                <span className="tabular-nums">
                                  健康更新：{connection.healthUpdatedAt ? formatDateTime(connection.healthUpdatedAt) : '—'}
                                </span>
                              </div>
                              {connection.lastErrorCode ? (
                                <p className="break-all text-xs text-warning-text">
                                  最近错误：{connection.lastErrorCode}
                                </p>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <Switch
                                aria-label={`启用 ${connection.name}`}
                                checked={connection.enabled}
                                disabled={busy}
                                onCheckedChange={(checked) =>
                                  void handleToggle(connection, checked === true)
                                }
                              />
                              <span className="text-xs text-muted-foreground">
                                {connection.enabled ? '已启用' : '已停用'}
                              </span>
                            </div>
                          </div>
                        </CardHeader>

                        <CardContent className="min-w-0 space-y-4">
                          <section className="min-w-0 space-y-1.5" aria-label="已配置凭据">
                            <p className="text-xs font-medium text-muted-foreground">已配置凭据</p>
                            {hasCredentials ? (
                              <div
                                className="flex flex-wrap gap-1.5"
                                data-testid={`im-configured-credentials-${connection.id}`}
                              >
                                {connection.configuredCredentials.map((key) => (
                                  <Badge key={key} variant="success" size="sm">
                                    {key} 已配置
                                  </Badge>
                                ))}
                              </div>
                            ) : connection.platform === 'WECHAT' ? (
                              <p className="break-words text-xs text-muted-foreground">
                                个人微信接入无需租户凭据：成员在设置中心扫码绑定个人微信，凭据仅由成员本人保存。
                              </p>
                            ) : (
                              <p className="text-xs text-muted-foreground">暂未配置凭据</p>
                            )}
                          </section>

                          {connection.callbackEndpoints.length > 0 ? (
                            <section className="min-w-0 space-y-2 border-t border-border pt-3" aria-label="回调地址">
                              <p className="text-xs font-medium text-muted-foreground">回调地址</p>
                              <ul className="space-y-2">
                                {connection.callbackEndpoints.map((endpoint) => {
                                  const copyKey = `${connection.id}:${endpoint.purpose}`;
                                  return (
                                    <li
                                      key={endpoint.purpose}
                                      className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center"
                                    >
                                      <div className="min-w-0 flex-1">
                                        <p className="text-xs text-muted-foreground">
                                          {imEndpointPurposeLabel(endpoint.purpose)}
                                        </p>
                                        <p className="min-w-0 break-all font-mono text-xs text-foreground">
                                          {endpoint.url}
                                        </p>
                                      </div>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="shrink-0"
                                        aria-label={`复制回调地址 ${imEndpointPurposeLabel(endpoint.purpose)}`}
                                        onClick={() =>
                                          void handleCopyEndpoint(copyKey, endpoint.url, endpoint.purpose)
                                        }
                                        data-testid={`im-callback-copy-${connection.id}-${endpoint.purpose}`}
                                      >
                                        <Copy className="size-4" aria-hidden="true" />
                                        {copiedKey === copyKey ? '已复制' : '复制'}
                                      </Button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </section>
                          ) : (
                            <p className="border-t border-border pt-3 text-xs text-muted-foreground">
                              该接入模式由服务端主动连接或长轮询，无需配置回调地址。
                            </p>
                          )}

                          {testResult ? (
                            <p
                              role={testResult.ok ? 'status' : 'alert'}
                              className={`break-words rounded-md border px-3 py-2 text-xs tabular-nums ${
                                testResult.ok
                                  ? 'border-success/30 bg-success/10 text-success-text'
                                  : 'border-destructive/30 bg-destructive/10 text-destructive-text'
                              }`}
                              data-testid={`im-test-result-${connection.id}`}
                            >
                              {testResult.message}（耗时 {testResult.durationMs}ms）
                            </p>
                          ) : null}

                          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleTest(connection)}
                              data-testid={`im-test-${connection.id}`}
                            >
                              {busy ? '处理中…' : '连通测试'}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => openEdit(connection)}
                              data-testid={`im-edit-${connection.id}`}
                            >
                              编辑
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => setDeleteTarget(connection)}
                              data-testid={`im-delete-${connection.id}`}
                            >
                              删除
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      <ImAppConnectionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        connection={editing}
        onSaved={() => {
          void refetch();
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title={`删除 IM 接入「${deleteTarget?.name ?? ''}」？`}
        description="删除后该接入将立即停用并拒绝新入站与出站；既有 Bot 频道绑定会保留但显示为不可用，重新创建同名接入不会自动恢复绑定。"
        confirmLabel="确认删除"
        loading={deleteState.loading}
        onConfirm={handleDelete}
      />
    </div>
  );
}
