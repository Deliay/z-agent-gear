import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { BellOff, Send } from 'lucide-react';
import {
  REGISTER_PUSH_SUBSCRIPTION,
  TEST_PUSH_NOTIFICATION,
  UNREGISTER_PUSH_SUBSCRIPTION,
} from '@/graphql/mutations';
import type {
  PushStatusData,
  RegisterPushSubscriptionMutation,
  TestPushNotificationMutation,
  UnregisterPushSubscriptionMutation,
} from '@/graphql/types';
import {
  NOTIFICATION_COPY,
} from '@/lib/notification-labels';
import { notificationErrorMessage } from '@/lib/notification-errors';
import { isPushSupported, permissionState, subscribePush, unsubscribePush } from '@/lib/pwa';
import { formatDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

interface NotificationPushCardProps {
  push: PushStatusData
  onRefresh: () => void
}

/** 浏览器推送：能力/服务端配置降级、开关注册与注销、测试通知、设备列表。 */
export default function NotificationPushCard({ push, onRefresh }: NotificationPushCardProps) {
  const [registerSubscription] = useMutation<RegisterPushSubscriptionMutation>(
    REGISTER_PUSH_SUBSCRIPTION,
  );
  const [unregisterSubscription] = useMutation<UnregisterPushSubscriptionMutation>(
    UNREGISTER_PUSH_SUBSCRIPTION,
  );
  const [testPush] = useMutation<TestPushNotificationMutation>(TEST_PUSH_NOTIFICATION);

  const [supported] = useState(() => isPushSupported());
  const [permission, setPermission] = useState(() => permissionState());
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setPermission(permissionState());
  }, [push.enabled]);

  const serverReady = Boolean(push.vapidPublicKey);
  const unavailableReason = !supported
    ? NOTIFICATION_COPY.pushUnavailable
    : !serverReady
      ? NOTIFICATION_COPY.pushServerUnconfigured
      : null;
  const switchDisabled = !supported || !serverReady || busy;

  const handleToggle = async (next: boolean) => {
    if (switchDisabled) return;
    setBusy(true);
    try {
      if (next) {
        const subscription = await subscribePush(push.vapidPublicKey ?? '');
        if (!subscription) {
          setPermission(permissionState());
          toast.error(NOTIFICATION_COPY.pushRegisterFailed);
          return;
        }
        await registerSubscription({
          variables: {
            input: {
              endpoint: subscription.endpoint,
              keys: {
                p256dh: subscription.keys?.p256dh ?? '',
                auth: subscription.keys?.auth ?? '',
              },
              expirationTime: subscription.expirationTime
                ? new Date(subscription.expirationTime).toISOString()
                : null,
            },
          },
        });
        toast.success(NOTIFICATION_COPY.pushEnabledToast);
      } else {
        const endpoint = await unsubscribePush();
        if (!endpoint) {
          // 当前浏览器无本地订阅（多设备场景服务端 enabled 仍可能为 true）：明确开关的「当前浏览器」语义。
          toast.info(NOTIFICATION_COPY.pushNotSubscribed);
          return;
        }
        await unregisterSubscription({ variables: { endpoint } });
        toast.success(NOTIFICATION_COPY.pushDisabledToast);
      }
      setPermission(permissionState());
      onRefresh();
    } catch (error) {
      toast.error(notificationErrorMessage(error, NOTIFICATION_COPY.pushRegisterFailed));
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const { data } = await testPush();
      if (data?.testPushNotification) {
        toast.success(NOTIFICATION_COPY.pushTestSuccess);
      } else {
        setPermission(permissionState());
        toast.warning(NOTIFICATION_COPY.pushTestNotDelivered);
      }
    } catch (error) {
      toast.error(
        `${NOTIFICATION_COPY.pushTestFailure}：${notificationErrorMessage(error)}`,
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card data-testid="notification-push-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          浏览器推送
          <Badge variant={push.enabled ? 'success' : 'secondary'}>
            {push.enabled ? '已开启' : '未开启'}
          </Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.pushDescription}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <Switch
              aria-label={NOTIFICATION_COPY.pushEnable}
              checked={push.enabled}
              disabled={switchDisabled}
              onCheckedChange={(checked) => void handleToggle(checked === true)}
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{NOTIFICATION_COPY.pushEnable}</p>
              <p className="text-sm text-muted-foreground">
                {push.enabled ? '切走或关闭标签页后仍可收到系统通知。' : NOTIFICATION_COPY.pushPermissionPrompt}
              </p>
              <p className="text-xs text-muted-foreground">{NOTIFICATION_COPY.pushPerBrowserHint}</p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={!push.enabled || !push.vapidPublicKey || testing}
            onClick={() => void handleTest()}
          >
            <Send className="size-4" aria-hidden="true" />
            {NOTIFICATION_COPY.pushTest}
          </Button>
        </div>

        {unavailableReason ? (
          <p className="flex items-start gap-2 rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
            <BellOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0">{unavailableReason}</span>
          </p>
        ) : null}

        {supported && permission === 'denied' ? (
          <p className="rounded-lg bg-warning/15 p-3 text-sm text-warning-text">
            {NOTIFICATION_COPY.pushPermissionDenied}
          </p>
        ) : null}

        <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.pushIosHint}</p>

        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground">{NOTIFICATION_COPY.pushSubscriptions}</p>
          {push.subscriptions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.pushNoSubscriptions}</p>
          ) : (
            <ul className="space-y-2">
              {push.subscriptions.map((subscription) => (
                <li
                  key={subscription.id}
                  data-testid={`push-subscription-${subscription.id}`}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
                >
                  <span className="min-w-0 break-all text-sm text-foreground">
                    {subscription.userAgent || '未知设备'}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    订阅于 {formatDateTime(subscription.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
