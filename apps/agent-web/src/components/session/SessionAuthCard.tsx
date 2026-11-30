import { useState } from 'react';
import { Check, Copy, ExternalLink, KeyRound, Loader2, ShieldAlert, Terminal } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/button';
import type { AuthMethodInfoData } from '../../graphql/types';

import { authMethodFormOf, type AuthMethodForm } from './auth-method-form';

interface SessionAuthCardProps {
  /** Agent 声明的认证方式（Session.authMethods / SSE auth:required） */
  authMethods: AuthMethodInfoData[];
  /** 进行中的认证方式 id（按钮禁用防重复提交） */
  submittingMethodId?: string | null;
  /** 上次认证失败原因（原样展示，不拼接文案） */
  error?: string | null;
  /**
   * 发起认证。`env_var` 形态携带用户填写的信息（敏感值仅内存传给 mutation，不持久化）。
   * 认证信息字段名由 Agent 侧 schema 定义，平台侧只有单个通用输入，提交为 `{ value }`。
   */
  onSubmit: (methodId: string, input?: Record<string, unknown>) => void;
}

const SUBMIT_LABEL: Record<AuthMethodForm, string> = {
  env_var: '提交认证',
  terminal: '已完成，发起认证',
  agent: '已完成授权，发起认证',
  generic: '发起认证',
};

const KIND_ICON: Record<AuthMethodForm, typeof KeyRound> = {
  env_var: KeyRound,
  terminal: Terminal,
  agent: ExternalLink,
  generic: ShieldAlert,
};

/** 复制文本（剪贴板不可用时降级提示，不抛错） */
async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
    toast.success(`${label}已复制`);
  } catch {
    toast.error('复制失败，请手动选择复制');
  }
}

/**
 * 会话级认证引导卡片（#628，D7/D10/D11）：
 * 按 `authMethods[].kind` 渲染三形态（填写信息 / 终端操作 / 跳转授权）+ 未知 kind 通用降级；
 * 进行中防重复提交、失败原因原样展示可重试、成功后由上层收起。
 */
export default function SessionAuthCard({
  authMethods,
  submittingMethodId,
  error,
  onSubmit,
}: SessionAuthCardProps) {
  const [values, setValues] = useState<Record<string, string>>({});

  const submitEnvVar = (methodId: string) => {
    const value = (values[methodId] ?? '').trim();
    if (!value) return;
    onSubmit(methodId, { value });
    // 敏感值提交后清空本地受控 state（不回显，D8）
    setValues((prev) => ({ ...prev, [methodId]: '' }));
  };

  return (
    <section
      data-testid="session-auth-card"
      aria-label="需要认证"
      className="border-b border-warning/30 bg-warning/10 px-4 py-3"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning-text" aria-hidden />
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">需要认证</h2>
            <p className="text-xs text-muted-foreground">
              该 Agent 工具需要完成认证后才能继续使用，请按可用方式完成认证。
            </p>
          </div>
        </div>

        {error && (
          <div
            data-testid="session-auth-error"
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          >
            {error}
          </div>
        )}

        <ul className="flex flex-col gap-2">
          {authMethods.map((method) => {
            const form = authMethodFormOf(method.kind);
            const Icon = KIND_ICON[form];
            const submitting = submittingMethodId === method.id;
            const disabled = submittingMethodId != null;
            const value = values[method.id] ?? '';
            return (
              <li
                key={method.id}
                data-testid={`session-auth-method-${method.id}`}
                data-kind={method.kind ?? 'unknown'}
                className="rounded-md border border-border bg-card px-3 py-2"
              >
                <div className="flex items-start gap-2">
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {method.name || method.id}
                      </span>
                      {form === 'generic' && method.kind ? (
                        <span className="text-xs text-muted-foreground">（{method.kind}）</span>
                      ) : null}
                    </div>
                    {method.description && (
                      <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                        {method.description}
                      </p>
                    )}

                    {form === 'agent' && method.url && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <a
                          href={method.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-info-text underline underline-offset-2"
                          data-testid={`session-auth-link-${method.id}`}
                        >
                          <ExternalLink className="size-3" aria-hidden />
                          打开授权页面
                        </a>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void copyText(method.url as string, '授权链接')}
                          data-testid={`session-auth-copy-${method.id}`}
                        >
                          <Copy className="size-3" aria-hidden />
                          复制链接
                        </Button>
                      </div>
                    )}

                    {form === 'terminal' && method.description && (
                      <div className="mt-2 flex items-start gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void copyText(method.description as string, '操作指引')}
                          data-testid={`session-auth-copy-${method.id}`}
                        >
                          <Copy className="size-3" aria-hidden />
                          复制指引
                        </Button>
                      </div>
                    )}

                    {form === 'env_var' && (
                      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                        <input
                          type="password"
                          autoComplete="off"
                          aria-label={`${method.name || method.id} 认证信息`}
                          placeholder="请输入认证信息"
                          value={value}
                          onChange={(event) =>
                            setValues((prev) => ({ ...prev, [method.id]: event.target.value }))
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              submitEnvVar(method.id);
                            }
                          }}
                          disabled={disabled}
                          data-testid={`session-auth-input-${method.id}`}
                          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm focus-visible:ring-3 focus-visible:ring-ring/50"
                        />
                      </div>
                    )}

                    <div className="mt-2 flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          if (form === 'env_var') submitEnvVar(method.id);
                          else onSubmit(method.id);
                        }}
                        disabled={disabled || (form === 'env_var' && value.trim().length === 0)}
                        data-testid={`session-auth-submit-${method.id}`}
                      >
                        {submitting ? (
                          <>
                            <Loader2 className="size-3 animate-spin" aria-hidden />
                            认证中...
                          </>
                        ) : (
                          <>
                            {form !== 'env_var' && <Check className="size-3" aria-hidden />}
                            {SUBMIT_LABEL[form]}
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
