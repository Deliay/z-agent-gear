import { useEffect, useRef, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import type { AuthMethodInfoData } from '../../graphql/types';
import SessionAuthCard from './SessionAuthCard';

/** 悬停移出后延时收起，给指针进入浮层留出桥接时间（防抖动） */
const HOVER_CLOSE_DELAY_MS = 120;

interface SessionAuthPopoverProps {
  /** 当前是否未登录（true=「未登录」可交互徽标；false=「已认证」纯展示） */
  authRequired: boolean;
  /** Agent 声明的认证方式；为空时不渲染任何认证状态展示 */
  authMethods: AuthMethodInfoData[];
  /** 进行中的认证方式 id（按钮禁用防重复提交） */
  submittingMethodId?: string | null;
  /** 上次认证失败原因（原样展示，重开浮层仍可见可重试） */
  error?: string | null;
  /** 发起认证（回调语义与 SessionAuthCard 一致） */
  onSubmit: (methodId: string, input?: Record<string, unknown>) => void;
}

/**
 * 会话顶栏认证状态徽标 + 认证提示浮层（#664）：
 * - 「未登录」为受控 Popover 触发器：悬停 / 点按 / 键盘聚焦弹出，移出徽标与浮层后收起；
 * - 认证成功（authRequired=false）徽标翻「已认证」并强制收起，且任何状态变化都不会自动弹出；
 * - 「已认证」保持纯展示（仅 title 提示），不触发浮层；
 * - 浮层承载既有 `SessionAuthCard` 渲染体，认证能力零退化。
 */
export default function SessionAuthPopover({
  authRequired,
  authMethods,
  submittingMethodId,
  error,
  onSubmit,
}: SessionAuthPopoverProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  useEffect(() => clearCloseTimer, []);

  // 认证成功/登出后的状态变化只允许收起，绝不自动打开（终态单调）
  useEffect(() => {
    if (!authRequired) {
      clearCloseTimer();
      setOpen(false);
    }
  }, [authRequired]);

  if (authMethods.length === 0) return null;

  if (!authRequired) {
    return (
      <span
        data-testid="session-auth-status-badge"
        data-auth-required="false"
        title="已认证"
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs font-medium text-success-text"
      >
        <ShieldCheck className="size-3 shrink-0" aria-hidden />
        已认证
      </span>
    );
  }

  const isWithinTriggerOrContent = (node: Node | null) =>
    Boolean(node && (triggerRef.current?.contains(node) || contentRef.current?.contains(node)));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) clearCloseTimer();
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="session-auth-status-badge"
          data-auth-required="true"
          aria-haspopup="dialog"
          aria-expanded={open}
          title="未登录"
          onPointerEnter={(event) => {
            if (event.pointerType === 'touch') return;
            clearCloseTimer();
            setOpen(true);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'touch') return;
            scheduleClose();
          }}
          onFocus={() => {
            clearCloseTimer();
            setOpen(true);
          }}
          onBlur={(event) => {
            if (isWithinTriggerOrContent(event.relatedTarget as Node | null)) return;
            scheduleClose();
          }}
          className="relative inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning-text outline-none transition-colors after:absolute after:-inset-2 after:content-[''] hover:bg-warning/15 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ShieldAlert className="size-3 shrink-0" aria-hidden />
          未登录
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        role="dialog"
        aria-label="未登录"
        data-testid="session-auth-popover"
        data-side="bottom"
        className="w-80 max-w-[calc(100vw-2rem)] p-0"
      >
        <div
          ref={contentRef}
          data-testid="session-auth-popover-body"
          className="max-h-[70vh] overflow-y-auto p-3"
          onPointerEnter={(event) => {
            if (event.pointerType === 'touch') return;
            clearCloseTimer();
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'touch') return;
            scheduleClose();
          }}
          onFocus={() => clearCloseTimer()}
          onBlur={(event) => {
            if (isWithinTriggerOrContent(event.relatedTarget as Node | null)) return;
            scheduleClose();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            setOpen(false);
            triggerRef.current?.focus();
          }}
        >
          <SessionAuthCard
            authMethods={authMethods}
            submittingMethodId={submittingMethodId}
            error={error}
            onSubmit={onSubmit}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
