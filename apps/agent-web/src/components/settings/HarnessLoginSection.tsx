import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  LOGOUT_HARNESS,
  START_HARNESS_LOGIN,
} from '@/graphql/mutations';
import { HARNESS_LOGIN_STATUS } from '@/graphql/queries';
import type {
  HarnessLoginStatusQuery,
  HarnessLoginStatusValue,
  LogoutHarnessMutation,
  StartHarnessLoginMutation,
} from '@/graphql/types';
import { useSettingsOverview } from '@/stores/settingsOverview';
import { useHomeOverview } from '@/stores/homeOverview';
import { logger } from '@/lib/logger';
import {
  HARNESS_SERVER_TYPE,
  harnessLoginStatusLabel,
  isHarnessLoginCandidate,
} from '@/lib/harness-login';

/**
 * 设置「帐号」组 - Harness 登录分区（Issue #633）：
 * 登录/登出从「每会话自动发起」改为设置中的主动操作；登录弹窗复用全站单例 `HarnessLoginDialog`（SSE 驱动）。
 */
export default function HarnessLoginSection() {
  const { data: home } = useHomeOverview();
  const { data: settings, refetch: refetchSettings } = useSettingsOverview();
  const [startLogin, startState] = useMutation<StartHarnessLoginMutation>(START_HARNESS_LOGIN);
  const [logout, logoutState] = useMutation<LogoutHarnessMutation>(LOGOUT_HARNESS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 登出成功后的本地覆盖值（避免等到下一次探测返回） */
  const [statusOverride, setStatusOverride] = useState<HarnessLoginStatusValue | null>(null);

  const candidates = useMemo(
    () => (home?.controllers ?? []).filter(isHarnessLoginCandidate),
    [home?.controllers],
  );

  useEffect(() => {
    if (candidates.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId((current) =>
      current && candidates.some((controller) => controller.id === current)
        ? current
        : candidates[0].id,
    );
  }, [candidates]);

  const controllerId = selectedId;
  const { data: statusData, refetch: refetchStatus } = useQuery<HarnessLoginStatusQuery>(
    HARNESS_LOGIN_STATUS,
    {
      variables: { controllerId: controllerId ?? '' },
      skip: !controllerId,
      fetchPolicy: 'cache-and-network',
    },
  );

  // 探测结果优先；未探测/降级时回退设置页聚合分支（UNKNOWN 保守按未知展示）
  const status: HarnessLoginStatusValue | null =
    statusOverride ?? statusData?.harnessLoginStatus ?? settings?.harnessLoginStatus ?? null;

  const handleStart = async () => {
    if (!controllerId) return;
    try {
      await startLogin({
        variables: { input: { controllerId, serverType: HARNESS_SERVER_TYPE } },
      });
      toast.success('已发起登录，请按弹窗提示完成授权');
    } catch (error) {
      logger.error({ err: error }, 'start harness login failed');
      toast.error(error instanceof Error ? error.message : '发起登录失败，请重试');
    }
  };

  const handleLogout = async () => {
    if (!controllerId) return;
    try {
      await logout({ variables: { input: { controllerId, serverType: HARNESS_SERVER_TYPE } } });
      toast.success('已登出 Harness');
      setStatusOverride('LOGGED_OUT');
      void refetchStatus();
      void refetchSettings();
    } catch (error) {
      logger.error({ err: error }, 'harness logout failed');
      toast.error(error instanceof Error ? error.message : '登出失败，请重试');
    }
  };

  const handleRefresh = () => {
    setStatusOverride(null);
    void refetchStatus();
    void refetchSettings();
  };

  if (candidates.length === 0) return null;

  const statusLabel = harnessLoginStatusLabel(status);
  const statusTone =
    statusLabel.tone === 'success'
      ? 'bg-success/10 text-success-text'
      : statusLabel.tone === 'warning'
        ? 'bg-warning/10 text-warning-text'
        : 'bg-muted text-muted-foreground';

  return (
    <section id="harness-login-section" className="mb-8 md:mb-10">
      <h2 className="mb-4 text-lg font-semibold md:mb-6 md:text-xl text-foreground">
        Harness 登录
      </h2>
      <div className="rounded-xl border bg-card p-4 md:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Kimi Code（Harness）</p>
            <p className="mt-1 text-sm text-muted-foreground">
              登录后长期有效，会话不再自动发起登录；未登录时仅提示，不阻断使用。
            </p>
          </div>
          <span
            data-testid="harness-login-status"
            className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-medium ${statusTone}`}
          >
            {statusLabel.label}
          </span>
        </div>

        {candidates.length > 1 && (
          <div className="mb-4">
            <label htmlFor="harness-login-controller" className="block text-sm font-medium text-foreground">
              控制器
            </label>
            <select
              id="harness-login-controller"
              className="mt-1 w-full max-w-md rounded-md border bg-background px-3 py-2 text-sm"
              value={controllerId ?? ''}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {candidates.map((controller) => (
                <option key={controller.id} value={controller.id}>
                  {controller.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={() => void handleStart()}
            disabled={startState.loading || status === 'LOGGED_IN'}
          >
            立即登录
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleLogout()}
            disabled={logoutState.loading || status === 'LOGGED_OUT'}
          >
            登出
          </Button>
          <Button type="button" variant="ghost" onClick={handleRefresh}>
            刷新状态
          </Button>
          {status === 'UNKNOWN' && (
            <Badge variant="outline">状态未知，可点击刷新</Badge>
          )}
        </div>
      </div>
    </section>
  );
}
