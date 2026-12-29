import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { Eye, Loader2, Play, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  TEST_AUTOMATION_TRIGGER,
  type TestAutomationTriggerMutation,
  type TestAutomationTriggerMutationVariables,
} from '@/graphql/automation';
import type { AutomationTriggerFieldsFragment } from '@/graphql/generated/operations';
import type { AutomationWebhookPreset } from '@/graphql/generated/schema';
import {
  automationErrorMessage,
  automationResourceLink,
  runSourceLabel,
  triggerKindLabel,
} from '@/lib/automation-utils';
import { automationRunStatusVisual } from '@/lib/status-matrix';
import { formatDateTime } from '@/lib/format';

export interface TestAutomationTriggerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: AutomationTriggerFieldsFragment;
  presets?: AutomationWebhookPreset[];
  onCompleted?: () => void | Promise<void>;
}

/**
 * 手动测试触发器弹窗：
 * - Webhook 支持粘贴样例报文与可选样例请求头（JSON 对象），可一键载入外部预设样例；
 * - 「预览渲染（干跑）」仅返回渲染文本、截断标记与提取的去重键；
 * - 「执行测试触发（真实试跑）」返回本次 AutomationRun 与直达产出资源链接。
 */
export default function TestAutomationTriggerDialog({
  open,
  onOpenChange,
  trigger,
  presets = [],
  onCompleted,
}: TestAutomationTriggerDialogProps) {
  const isWebhook = trigger.kind === 'WEBHOOK';
  const [samplePayloadJson, setSamplePayloadJson] = useState('');
  const [sampleHeadersText, setSampleHeadersText] = useState('{}');
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<TestAutomationTriggerMutation['testAutomationTrigger'] | null>(
    null,
  );

  const [testTrigger, { loading }] = useMutation<
    TestAutomationTriggerMutation,
    TestAutomationTriggerMutationVariables
  >(TEST_AUTOMATION_TRIGGER);

  // 每次打开或切换触发器时重置本地状态；后台刷新同一触发器不打断输入
  useEffect(() => {
    if (!open) return;
    setSamplePayloadJson('');
    setSampleHeadersText('{}');
    setFormError(null);
    setResult(null);
  }, [open, trigger.id, trigger.kind]);

  const presetSamples = useMemo(
    () => presets.filter((preset) => Boolean(preset.samplePayloadJson)),
    [presets],
  );

  const parseSample = (): { samplePayloadJson?: string | null; sampleHeaders?: Record<string, unknown> } | null => {
    if (!isWebhook) return {};
    const trimmedPayload = samplePayloadJson.trim();
    if (trimmedPayload) {
      try {
        JSON.parse(trimmedPayload);
      } catch {
        setFormError('样例报文不是合法的 JSON，请检查格式后重试');
        return null;
      }
    }
    const trimmedHeaders = sampleHeadersText.trim();
    if (trimmedHeaders) {
      try {
        const parsed = JSON.parse(trimmedHeaders) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setFormError('样例请求头需为合法的 JSON 对象（键值对）');
          return null;
        }
        if (Object.keys(parsed as Record<string, unknown>).length > 0) {
          return {
            samplePayloadJson: trimmedPayload || null,
            sampleHeaders: parsed as Record<string, unknown>,
          };
        }
      } catch {
        setFormError('样例请求头需为合法的 JSON 对象（键值对）');
        return null;
      }
    }
    return { samplePayloadJson: trimmedPayload || null };
  };

  const runTest = async (dryRun: boolean) => {
    setFormError(null);
    const sample = parseSample();
    if (!sample) return;
    try {
      const { data } = await testTrigger({
        variables: {
          id: trigger.id,
          input: {
            dryRun,
            samplePayloadJson: sample.samplePayloadJson ?? null,
            sampleHeaders: sample.sampleHeaders ?? null,
          },
        },
      });
      const payload = data?.testAutomationTrigger ?? null;
      setResult(payload);
      if (payload && !payload.dryRun) {
        if (payload.run?.status === 'FAILED') {
          toast.error('测试触发执行失败');
        } else {
          toast.success('测试触发已执行');
        }
        await onCompleted?.();
      }
    } catch (error) {
      const message = automationErrorMessage(
        error,
        dryRun ? '预览渲染失败，请稍后重试' : '执行测试触发失败，请稍后重试',
      );
      setFormError(message);
      toast.error(message);
    }
  };

  const run = result?.run ?? null;
  const resourceLink = run
    ? automationResourceLink(run.createdResourceType, run.createdResourceId)
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="min-w-0 grid-cols-1 sm:max-w-2xl"
        data-testid="test-automation-trigger-dialog"
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle className="min-w-0 wrap-anywhere">测试触发 · {trigger.name}</DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">
            {isWebhook
              ? '粘贴样例报文可先预览渲染结果与去重键；确认无误后可执行一次真实测试触发（跳过外部签名校验）。'
              : `定时触发器（${triggerKindLabel(trigger.kind)}）可直接预览渲染或执行一次真实试跑。`}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          {isWebhook && (
            <>
              <section className="min-w-0 space-y-2">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="automation-test-sample-payload">样例报文（JSON）</Label>
                  {presetSamples.length > 0 && (
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="text-xs text-muted-foreground">载入预设样例：</span>
                      {presetSamples.map((preset) => (
                        <Button
                          key={preset.key}
                          type="button"
                          variant="outline"
                          size="xs"
                          data-testid={`automation-test-load-preset-${preset.key}`}
                          onClick={() => {
                            setSamplePayloadJson(preset.samplePayloadJson);
                            setFormError(null);
                          }}
                        >
                          {preset.label}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
                <Textarea
                  id="automation-test-sample-payload"
                  aria-label="样例报文"
                  data-testid="automation-test-sample-payload"
                  value={samplePayloadJson}
                  onChange={(event) => setSamplePayloadJson(event.target.value)}
                  placeholder='{"message":"hello"}'
                  className="min-h-32 min-w-0 font-mono text-xs break-all"
                />
              </section>

              <section className="min-w-0 space-y-2">
                <Label htmlFor="automation-test-sample-headers">样例请求头（可选 JSON 对象）</Label>
                <Textarea
                  id="automation-test-sample-headers"
                  aria-label="样例请求头"
                  data-testid="automation-test-sample-headers"
                  value={sampleHeadersText}
                  onChange={(event) => setSampleHeadersText(event.target.value)}
                  placeholder='{"x-event":"issue"}'
                  className="min-h-16 min-w-0 font-mono text-xs break-all"
                />
              </section>
            </>
          )}

          {formError && (
            <p role="alert" data-testid="automation-test-error" className="min-w-0 wrap-anywhere text-sm text-destructive-text">
              {formError}
            </p>
          )}

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              data-testid="automation-test-preview-button"
              onClick={() => void runTest(true)}
            >
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Eye className="size-3.5" />}
              预览渲染（干跑）
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={loading}
              data-testid="automation-test-execute-button"
              onClick={() => void runTest(false)}
            >
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              执行测试触发
            </Button>
          </div>

          {result && (
            <div className="min-w-0 space-y-3 rounded-lg border border-border bg-muted/25 p-3" data-testid="automation-test-result">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-foreground">
                  {result.dryRun ? '渲染预览结果' : '测试执行结果'}
                </span>
                {result.truncated && (
                  <span
                    data-testid="automation-test-truncated"
                    className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text"
                  >
                    已截断（超过 32,000 字符上限）
                  </span>
                )}
              </div>

              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">渲染后的任务文本</p>
                <pre
                  data-testid="automation-test-rendered-prompt"
                  className="max-h-60 min-w-0 overflow-auto rounded-md border border-border bg-card px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground"
                >
                  {result.renderedPrompt || '（空）'}
                </pre>
              </div>

              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">提取的去重键</p>
                <p
                  data-testid="automation-test-dedupe-key"
                  className="min-w-0 rounded-md border border-border bg-card px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground"
                >
                  {result.extractedDedupeKey || '（无）'}
                </p>
              </div>

              {!result.dryRun && (
                <div
                  data-testid="automation-test-run"
                  className="min-w-0 space-y-2 border-t border-border pt-3"
                >
                  {run ? (
                    <>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span
                          data-testid="automation-test-run-status"
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${automationRunStatusVisual(run.status).badge}`}
                        >
                          <span
                            aria-hidden="true"
                            className={`size-1.5 rounded-full ${automationRunStatusVisual(run.status).dot}`}
                          />
                          {automationRunStatusVisual(run.status).label}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          来源：{runSourceLabel(run.source)}
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          耗时 {run.durationMs ?? 0} ms
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(run.createdAt)}
                        </span>
                      </div>
                      {run.error && (
                        <p className="min-w-0 wrap-anywhere text-sm text-destructive-text" role="alert">
                          {run.error}
                        </p>
                      )}
                      {resourceLink && (
                        <Link
                          to={resourceLink}
                          data-testid="automation-test-resource-link"
                          className="inline-flex items-center rounded-md border border-border px-2.5 py-1 text-sm font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          查看产出资源
                        </Link>
                      )}
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">未返回测试执行记录</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="automation-test-close">
            <RefreshCw className="size-3.5" />
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
