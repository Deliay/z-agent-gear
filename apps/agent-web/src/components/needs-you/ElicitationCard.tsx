import { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { Mic, MessageCircleQuestion } from 'lucide-react';
import type {
  ElicitationAction,
  ElicitationRequestedSchema,
  NeedsYouItemData,
  RespondElicitationMutation,
} from '../../graphql/types';
import { RESPOND_ELICITATION } from '../../graphql/mutations';
import { Button } from '../ui/button';
import { ElicitationFields } from '../session/elicitation-form';
import DictationStatusBar from '../session/DictationStatusBar';
import { useDictation } from '../../hooks/useDictation';
import { useNowTick } from '../../hooks/useNowTick';
import {
  buildElicitationDefaults,
  collectElicitationValues,
  missingRequiredFields,
} from '../../lib/elicitation-form';
import { classifyNeedsYouActionError, isExpired, needsYouActionErrorMessage } from '../../lib/needs-you';
import { NeedsYouCard, type NeedsYouResolvedHandler } from './NeedsYouCard';

function isPlainSchema(value: unknown): value is ElicitationRequestedSchema {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const schema = value as Partial<ElicitationRequestedSchema>;
  return schema.type === 'object' && schema.properties !== null && typeof schema.properties === 'object' && !Array.isArray(schema.properties);
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

export interface ElicitationCardProps {
  item: NeedsYouItemData;
  focused?: boolean;
  removing?: boolean;
  onResolved: NeedsYouResolvedHandler;
}

/** 问询卡片：表单（复用 ElicitationFields + 语音听写）与安全链接模式，复用 respondElicitation。 */
export function ElicitationCard({ item, focused, removing, onResolved }: ElicitationCardProps) {
  const payload = item.elicitation;
  const now = useNowTick(1000, Boolean(item.expiresAt));
  const expired = isExpired(item.expiresAt, now);
  const [respond] = useMutation<RespondElicitationMutation>(RESPOND_ELICITATION);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [activeField, setActiveField] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const formRef = useRef<HTMLDivElement | null>(null);

  const rawSchema = payload?.requestedSchema;
  const schema = useMemo(() => (isPlainSchema(rawSchema) ? rawSchema : null), [rawSchema]);
  const values = useMemo(() => ({ ...buildElicitationDefaults(schema), ...edits }), [edits, schema]);
  const missing = missingRequiredFields(schema, values);
  const properties = schema?.properties ?? {};
  const textFieldNames = Object.entries(properties)
    .filter(([, property]) => !property.type || property.type === 'string')
    .filter(([, property]) => !property.enum && !property.oneOf)
    .map(([name]) => name);
  const dictationField = activeField && textFieldNames.includes(activeField)
    ? activeField
    : textFieldNames[0] ?? null;
  const dictationText = dictationField && typeof values[dictationField] === 'string'
    ? (values[dictationField] as string)
    : '';
  const setValue = useCallback((name: string, value: unknown) => {
    setActiveField(name);
    setEdits((prev) => ({ ...prev, [name]: value }));
  }, []);
  const dictation = useDictation({
    value: dictationText,
    getCaret: () => {
      if (!dictationField || typeof document === 'undefined') return dictationText.length;
      const element = document.getElementById(dictationField) as HTMLInputElement | null;
      return element?.selectionStart ?? dictationText.length;
    },
    getElement: () => (dictationField && typeof document !== 'undefined' ? document.getElementById(dictationField) : null),
    onValueChange: (next) => {
      if (dictationField) setEdits((prev) => ({ ...prev, [dictationField]: next }));
    },
    sessionId: item.key,
    disabled: submitting || expired,
  });

  const disabled = submitting || expired || !payload?.requestId;

  const submit = async (action: ElicitationAction, valuesPayload?: Record<string, unknown> | null) => {
    if (disabled || submittingRef.current || !payload) return;
    if (action === 'accept' && payload.mode === 'form' && missing.length > 0) {
      setError(`请填写必填项：${missing.map((name) => properties[name]?.title || name).join('、')}`);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await respond({
        variables: {
          requestId: payload.requestId,
          action,
          values: action === 'accept' && payload.mode === 'form' ? valuesPayload ?? collectElicitationValues(values) : null,
        },
      });
      onResolved(item.key);
    } catch (err) {
      if (classifyNeedsYouActionError(err) === 'already_resolved') {
        onResolved(item.key, { alreadyResolved: true });
      } else {
        setError(needsYouActionErrorMessage(err, '提交问询回复失败，请重试'));
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const mode = payload?.mode;
  const httpUrl = mode === 'url' ? safeHttpUrl(payload?.url) : null;

  return (
    <NeedsYouCard
      item={item}
      focused={focused}
      removing={removing}
      expiredOverride={expired}
      error={error}
      headerAction={
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-info/15 text-info-text">
          <MessageCircleQuestion className="size-4" aria-hidden="true" />
        </span>
      }
    >
      {!payload ? (
        <p className="text-sm text-muted-foreground">该问询信息不完整，请前往会话处理。</p>
      ) : mode === 'url' ? (
        <div className="space-y-3">
          <p className="min-w-0 break-words text-sm text-foreground">{payload.message || 'Agent 请求打开外部链接'}</p>
          <div className="min-w-0 rounded-md border border-border bg-muted/40 px-3 py-2">
            <p className="break-all font-mono text-xs text-foreground">{httpUrl ?? '链接地址无效或不安全'}</p>
            <p className="mt-1 text-xs text-muted-foreground">仅允许 http/https 外链，打开时将使用 noopener,noreferrer。</p>
          </div>
          {!httpUrl && item.route && (
            <a
              href={item.route}
              className="inline-flex min-h-11 items-center rounded-md border border-input px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              前往会话处理
            </a>
          )}
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled || !httpUrl}
              data-testid="needs-you-elicitation-open-url"
              onClick={() => {
                if (!httpUrl) return;
                window.open(httpUrl, '_blank', 'noopener,noreferrer');
                void submit('accept', null);
              }}
            >
              打开链接
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled}
              data-testid="needs-you-elicitation-decline"
              onClick={() => void submit('decline', null)}
            >
              拒绝
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled}
              data-testid="needs-you-elicitation-cancel"
              onClick={() => void submit('cancel', null)}
            >
              取消
            </Button>
          </div>
        </div>
      ) : mode === 'form' && schema ? (
        <div className="space-y-3" ref={formRef} onFocusCapture={(event) => {
          const target = event.target as { id?: string } | null;
          if (target?.id && properties[target.id]) setActiveField(target.id);
        }}>
          <p className="min-w-0 break-words text-sm text-foreground">{payload.message || '请填写以下信息'}</p>
          <div className="min-w-0">
            <ElicitationFields schema={schema} values={values} disabled={submitting || expired} onChange={setValue} />
          </div>
          {!dictation.supported ? (
            <p className="text-xs text-muted-foreground" data-testid="needs-you-dictation-unsupported">
              当前浏览器不支持语音听写，可手动输入回复。
            </p>
          ) : (
            <div className="space-y-2">
              {dictation.status !== 'idle' ? (
                <DictationStatusBar status={dictation.status} onStop={dictation.stop} onCancel={dictation.cancel} />
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  disabled={disabled || !dictationField}
                  data-testid="needs-you-dictation-start"
                  onClick={dictation.start}
                >
                  <Mic className="size-3.5" aria-hidden="true" />
                  语音听写
                </Button>
              )}
            </div>
          )}
          {missing.length > 0 && (
            <p className="text-xs text-muted-foreground">
              请填写必填项：{missing.map((name) => properties[name]?.title || name).join('、')}
            </p>
          )}
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled || missing.length > 0}
              data-testid="needs-you-elicitation-accept"
              onClick={() => void submit('accept', collectElicitationValues(values))}
            >
              接受
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled}
              data-testid="needs-you-elicitation-decline"
              onClick={() => void submit('decline', null)}
            >
              拒绝
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled}
              data-testid="needs-you-elicitation-cancel"
              onClick={() => void submit('cancel', null)}
            >
              取消
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="min-w-0 break-words text-sm text-foreground">{payload.message || '当前问询类型暂不支持在收件箱处理。'}</p>
          <p className="text-xs text-muted-foreground">复杂或未识别的问询请前往会话处理。</p>
          {item.route ? (
            <a
              href={item.route}
              className="inline-flex min-h-11 items-center rounded-md border border-input px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              前往会话处理
            </a>
          ) : null}
        </div>
      )}
    </NeedsYouCard>
  );
}
