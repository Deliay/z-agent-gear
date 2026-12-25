import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { UPDATE_NOTIFICATION_PREFERENCES } from '@/graphql/mutations';
import type {
  NotificationCategoryValue,
  NotificationPreferencesData,
  NotificationPreferencesInputData,
  SuppressionModeValue,
  UpdateNotificationPreferencesMutation,
} from '@/graphql/types';
import {
  NOTIFICATION_CATEGORY_HINTS,
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_CATEGORY_ORDER,
  NOTIFICATION_COPY,
  SUPPRESSION_MODE_LABELS,
} from '@/lib/notification-labels';
import { notificationErrorMessage } from '@/lib/notification-errors';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface NotificationPreferencesCardProps {
  preferences: NotificationPreferencesData
  onRefresh: () => void
}

const SUPPRESSION_MODES: SuppressionModeValue[] = ['OFF', 'DELAY', 'SUPPRESS'];
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 浏览器 Intl 预校验 IANA 时区；服务端仍保留权威校验。 */
function isValidIanaTimeZone(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format();
    return true;
  } catch {
    return false;
  }
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

function categoriesToRecord(
  categories: NotificationPreferencesData['categories'],
): Record<NotificationCategoryValue, boolean> {
  const record = Object.fromEntries(
    NOTIFICATION_CATEGORY_ORDER.map((category) => [category, true]),
  ) as Record<NotificationCategoryValue, boolean>;
  for (const setting of categories) {
    if (setting.category in record) record[setting.category] = setting.enabled;
  }
  return record;
}

/**
 * 通知偏好卡片：10 类事件开关（保存时全量提交）、免打扰时段（含 IANA 时区）、在线抑制。
 *
 * 本地态只在首次数据到达时初始化：后台刷新/重拉不得覆盖用户正在编辑的输入
 * （frontend-rules「轮询刷新 + 条件渲染 = 输入必丢」）。
 */
export default function NotificationPreferencesCard({
  preferences,
  onRefresh,
}: NotificationPreferencesCardProps) {
  const [savePreferences, { loading: saving }] =
    useMutation<UpdateNotificationPreferencesMutation>(UPDATE_NOTIFICATION_PREFERENCES);

  const [categories, setCategories] = useState<Record<NotificationCategoryValue, boolean>>(() =>
    categoriesToRecord(preferences.categories),
  );
  const [quietEnabled, setQuietEnabled] = useState(preferences.quietHours.enabled);
  const [quietStart, setQuietStart] = useState(preferences.quietHours.startTime);
  const [quietEnd, setQuietEnd] = useState(preferences.quietHours.endTime);
  const [timezone, setTimezone] = useState(
    preferences.quietHours.timezone || browserTimeZone(),
  );
  const [mode, setMode] = useState<SuppressionModeValue>(
    preferences.webActiveSuppression.mode,
  );
  const [delaySeconds, setDelaySeconds] = useState(
    String(preferences.webActiveSuppression.delaySeconds),
  );

  const initializedRef = useRef(false);
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    setCategories(categoriesToRecord(preferences.categories));
    setQuietEnabled(preferences.quietHours.enabled);
    setQuietStart(preferences.quietHours.startTime);
    setQuietEnd(preferences.quietHours.endTime);
    setTimezone(preferences.quietHours.timezone || browserTimeZone());
    setMode(preferences.webActiveSuppression.mode);
    setDelaySeconds(String(preferences.webActiveSuppression.delaySeconds));
  }, [preferences]);

  const delayNumber = Number(delaySeconds);
  const delayValid =
    Number.isInteger(delayNumber) && delayNumber >= 10 && delayNumber <= 600;
  const quietTimesValid = HH_MM.test(quietStart) && HH_MM.test(quietEnd);
  const timezoneValid = isValidIanaTimeZone(timezone);
  const canSave = delayValid && quietTimesValid && timezoneValid && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    const input: NotificationPreferencesInputData = {
      categories: NOTIFICATION_CATEGORY_ORDER.map((category) => ({
        category,
        enabled: categories[category],
      })),
      quietHours: {
        enabled: quietEnabled,
        startTime: quietStart,
        endTime: quietEnd,
        timezone: timezone.trim(),
      },
      webActiveSuppression: {
        mode,
        delaySeconds: delayNumber,
      },
    };
    try {
      await savePreferences({ variables: { input } });
      toast.success(NOTIFICATION_COPY.saveSuccess);
      onRefresh();
    } catch (error) {
      toast.error(notificationErrorMessage(error, NOTIFICATION_COPY.saveFailure));
    }
  };

  return (
    <Card data-testid="notification-preferences-card">
      <CardHeader>
        <CardTitle>{NOTIFICATION_COPY.preferencesTitle}</CardTitle>
        <p className="text-sm text-muted-foreground">{NOTIFICATION_COPY.preferencesDescription}</p>
      </CardHeader>
      <CardContent className="space-y-6">
        <section className="min-w-0 space-y-3" aria-label={NOTIFICATION_COPY.categoriesLabel}>
          <h3 className="text-sm font-semibold text-foreground">{NOTIFICATION_COPY.categoriesLabel}</h3>
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {NOTIFICATION_CATEGORY_ORDER.map((category) => (
              <li
                key={category}
                className="flex min-w-0 items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {NOTIFICATION_CATEGORY_LABELS[category]}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {NOTIFICATION_CATEGORY_HINTS[category]}
                  </p>
                </div>
                <Switch
                  aria-label={NOTIFICATION_CATEGORY_LABELS[category]}
                  checked={categories[category]}
                  onCheckedChange={(checked) =>
                    setCategories((prev) => ({ ...prev, [category]: checked === true }))
                  }
                />
              </li>
            ))}
          </ul>
        </section>

        <section className="min-w-0 space-y-3 border-t pt-4" aria-label={NOTIFICATION_COPY.quietHoursTitle}>
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-foreground">{NOTIFICATION_COPY.quietHoursTitle}</h3>
            <div className="flex items-center gap-2">
              <Switch
                aria-label={NOTIFICATION_COPY.quietHoursEnable}
                checked={quietEnabled}
                onCheckedChange={(checked) => setQuietEnabled(checked === true)}
              />
              <span className="text-sm text-muted-foreground">{NOTIFICATION_COPY.quietHoursEnable}</span>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="quiet-hours-start">{NOTIFICATION_COPY.quietHoursStart}</Label>
              <Input
                id="quiet-hours-start"
                aria-label="免打扰开始时间"
                type="time"
                value={quietStart}
                onChange={(event) => setQuietStart(event.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="quiet-hours-end">{NOTIFICATION_COPY.quietHoursEnd}</Label>
              <Input
                id="quiet-hours-end"
                aria-label="免打扰结束时间"
                type="time"
                value={quietEnd}
                onChange={(event) => setQuietEnd(event.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="quiet-hours-timezone">{NOTIFICATION_COPY.quietHoursTimezone}</Label>
              <Input
                id="quiet-hours-timezone"
                aria-label="免打扰时区"
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
                placeholder="Asia/Shanghai"
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{NOTIFICATION_COPY.quietHoursHint}</p>
          {!quietTimesValid ? (
            <p className="text-sm text-warning-text">{NOTIFICATION_COPY.quietTimesInvalid}</p>
          ) : null}
          {!timezoneValid ? (
            <p className="text-sm text-warning-text">{NOTIFICATION_COPY.timezoneInvalid}</p>
          ) : null}
        </section>

        <section className="min-w-0 space-y-3 border-t pt-4" aria-label={NOTIFICATION_COPY.suppressionTitle}>
          <h3 className="text-sm font-semibold text-foreground">{NOTIFICATION_COPY.suppressionTitle}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="suppression-mode">{NOTIFICATION_COPY.suppressionMode}</Label>
              <select
                id="suppression-mode"
                aria-label="在线抑制模式"
                className="h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                value={mode}
                onChange={(event) => setMode(event.target.value as SuppressionModeValue)}
              >
                {SUPPRESSION_MODES.map((value) => (
                  <option key={value} value={value}>
                    {SUPPRESSION_MODE_LABELS[value]}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="suppression-delay">{NOTIFICATION_COPY.delaySeconds}</Label>
              <Input
                id="suppression-delay"
                aria-label={NOTIFICATION_COPY.delaySeconds}
                type="number"
                min={10}
                max={600}
                value={delaySeconds}
                disabled={mode === 'OFF'}
                onChange={(event) => setDelaySeconds(event.target.value)}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{NOTIFICATION_COPY.suppressionHint}</p>
          {!delayValid ? (
            <p className="text-sm text-warning-text">{NOTIFICATION_COPY.delayInvalid}</p>
          ) : null}
        </section>

        <div className="flex justify-end">
          <Button disabled={!canSave} onClick={() => void handleSave()}>
            {saving ? '保存中…' : NOTIFICATION_COPY.savePreferences}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
