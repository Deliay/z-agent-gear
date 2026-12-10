import { useQuery } from '@apollo/client/react';
import { BellRing, RefreshCw } from 'lucide-react';
import { NOTIFICATION_SETTINGS } from '@/graphql/queries';
import type { NotificationSettingsQuery } from '@/graphql/types';
import { NOTIFICATION_COPY } from '@/lib/notification-labels';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import NotificationPushCard from './NotificationPushCard';
import NotificationPreferencesCard from './NotificationPreferencesCard';
import NotificationWebhookCard from './NotificationWebhookCard';

/**
 * 设置页「通知」分类容器（contracts/notification.graphql）。
 *
 * 独立分支查询（不并入 settingsOverview），`loading && !data` 才展示骨架，
 * 避免 Apollo v4 后台刷新卸载整页（frontend-rules）。
 */
export default function NotificationSection() {
  const { data, loading, error, refetch } = useQuery<NotificationSettingsQuery>(NOTIFICATION_SETTINGS, {
    notifyOnNetworkStatusChange: true,
  });

  const settings = data?.notificationSettings ?? null;
  const refresh = () => {
    void refetch();
  };

  if (loading && !settings) {
    return (
      <div data-testid="notification-section-skeleton" className="space-y-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error && !settings) {
    return (
      <div className="rounded-lg border bg-card p-6">
        <div className="flex items-start gap-3">
          <BellRing className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0 space-y-2">
            <p className="text-sm font-medium text-foreground">{NOTIFICATION_COPY.loadFailure}</p>
            <p className="text-sm text-muted-foreground">{error.message}</p>
            <Button variant="outline" size="sm" onClick={refresh}>
              <RefreshCw className="size-4" aria-hidden="true" />
              重试
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!settings) return null;

  return (
    <div className="space-y-6" data-testid="notification-section">
      <header className="min-w-0 space-y-1">
        <h2 className="text-lg font-semibold text-foreground">{NOTIFICATION_COPY.sectionTitle}</h2>
        <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.sectionDescription}</p>
      </header>
      <NotificationPushCard push={settings.push} onRefresh={refresh} />
      <NotificationPreferencesCard preferences={settings.preferences} onRefresh={refresh} />
      <NotificationWebhookCard webhooks={settings.webhooks} onRefresh={refresh} />
    </div>
  );
}
