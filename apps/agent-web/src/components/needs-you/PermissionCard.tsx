import { useMemo, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { ShieldAlert } from 'lucide-react';
import type {
  NeedsYouItemData,
  NeedsYouPermissionOptionData,
  RespondPermissionMutation,
} from '../../graphql/types';
import { RESPOND_PERMISSION } from '../../graphql/mutations';
import { Button } from '../ui/button';
import { useNowTick } from '../../hooks/useNowTick';
import { classifyNeedsYouActionError, isExpired, needsYouActionErrorMessage, needsYouRoute } from '../../lib/needs-you';
import { NeedsYouCard, type NeedsYouResolvedHandler } from './NeedsYouCard';

const SUMMARY_MAX = 200;

function summarizeToolCall(rawInput: unknown, kind?: string | null): string | null {
  if (rawInput === null || rawInput === undefined) return null;
  if (typeof rawInput === 'object' && rawInput !== null) {
    const record = rawInput as Record<string, unknown>;
    if (kind === 'execute' && typeof record.command === 'string' && record.command) return record.command;
    if (kind === 'edit' || kind === 'write' || kind === 'delete') {
      const filePath = record.filePath ?? record.path;
      if (typeof filePath === 'string' && filePath) return filePath;
    }
    try {
      const json = JSON.stringify(rawInput);
      return json.length > SUMMARY_MAX ? `${json.slice(0, SUMMARY_MAX)}…` : json;
    } catch {
      return null;
    }
  }
  if (typeof rawInput === 'string') {
    return rawInput.length > SUMMARY_MAX ? `${rawInput.slice(0, SUMMARY_MAX)}…` : rawInput;
  }
  return null;
}

function normalizeOptions(
  options: NeedsYouPermissionOptionData[] | null | undefined,
): NeedsYouPermissionOptionData[] {
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  const valid: NeedsYouPermissionOptionData[] = [];
  for (const option of options) {
    if (!option || typeof option.optionId !== 'string' || !option.optionId) continue;
    if (typeof option.name !== 'string' || !option.name) continue;
    if (!['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(option.kind)) continue;
    if (seen.has(option.optionId)) continue;
    seen.add(option.optionId);
    valid.push(option);
  }
  return valid;
}

export interface PermissionCardProps {
  item: NeedsYouItemData;
  focused?: boolean;
  removing?: boolean;
  onResolved: NeedsYouResolvedHandler;
}

/** 权限审批卡片：允许一次 / 始终允许（仅存在时）/ 拒绝，复用 respondPermission。 */
export function PermissionCard({ item, focused, removing, onResolved }: PermissionCardProps) {
  const payload = item.permission;
  const now = useNowTick(1000, Boolean(item.expiresAt));
  const expired = isExpired(item.expiresAt, now);
  const [submitPermission] = useMutation<RespondPermissionMutation>(RESPOND_PERMISSION);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const lastOptionRef = useRef<NeedsYouPermissionOptionData | null>(null);

  const options = useMemo(() => normalizeOptions(payload?.options), [payload?.options]);
  const allowOnce = options.find((option) => option.kind === 'allow_once');
  const allowAlways = options.find((option) => option.kind === 'allow_always');
  const reject = options.find((option) => option.kind === 'reject_once') ?? options.find((option) => option.kind === 'reject_always');
  const toolCall = payload?.toolCall;
  const summary = summarizeToolCall(toolCall?.rawInput, toolCall?.kind);
  const disabled = submitting || expired || !payload?.requestId;

  const submit = async (option: NeedsYouPermissionOptionData) => {
    if (disabled || submittingRef.current || !payload) return;
    lastOptionRef.current = option;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await submitPermission({
        variables: {
          requestId: payload.requestId,
          outcome: 'selected',
          optionId: option.optionId,
        },
      });
      onResolved(item.key);
    } catch (err) {
      if (classifyNeedsYouActionError(err) === 'already_resolved') {
        onResolved(item.key, { alreadyResolved: true });
      } else {
        setError(needsYouActionErrorMessage(err, '提交审批失败，请重试'));
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const route = needsYouRoute(item);
  const retry = () => {
    const last = lastOptionRef.current;
    if (last) void submit(last);
    else setError(null);
  };

  return (
    <NeedsYouCard
      item={item}
      focused={focused}
      removing={removing}
      expiredOverride={expired}
      now={item.expiresAt ? now : undefined}
      error={error}
      onRetry={retry}
      headerAction={
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning-text">
          <ShieldAlert className="size-4" aria-hidden="true" />
        </span>
      }
    >
      {!payload ? (
        <p className="text-sm text-muted-foreground">该权限审批信息不完整，请前往会话处理。</p>
      ) : (
        <div className="space-y-3">
          {toolCall?.title && (
            <p className="min-w-0 break-words text-sm font-medium text-foreground">{toolCall.title}</p>
          )}
          {summary && (
            <pre className="max-h-40 max-w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-code px-3 py-2 font-mono text-xs text-code-foreground">
              {toolCall?.kind === 'execute' ? `$ ${summary}` : summary}
            </pre>
          )}
          {options.length === 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">当前审批未提供可用选项，请前往会话处理。</p>
              {route && (
                <a
                  href={route}
                  className="inline-flex min-h-11 items-center rounded-md border border-input px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  前往会话
                </a>
              )}
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
              {allowOnce && (
                <Button
                  type="button"
                  className="min-h-11 w-full sm:w-auto"
                  disabled={disabled}
                  aria-busy={submitting || undefined}
                  data-testid="needs-you-permission-allow-once"
                  onClick={() => void submit(allowOnce)}
                >
                  {submitting ? '提交中…' : '允许一次'}
                </Button>
              )}
              {allowAlways && (
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11 w-full sm:w-auto"
                  disabled={disabled}
                  data-testid="needs-you-permission-allow-always"
                  onClick={() => void submit(allowAlways)}
                >
                  始终允许
                </Button>
              )}
              {reject && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full sm:w-auto"
                  disabled={disabled}
                  data-testid="needs-you-permission-reject"
                  onClick={() => void submit(reject)}
                >
                  拒绝
                </Button>
              )}
            </div>
          )}
          {expired && <p className="text-xs text-destructive-text">审批已过期，系统将自动移除。</p>}
          {route && options.length > 0 && (
            <a
              href={route}
              className="inline-flex min-h-11 items-center text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              前往会话查看上下文
            </a>
          )}
        </div>
      )}
    </NeedsYouCard>
  );
}
