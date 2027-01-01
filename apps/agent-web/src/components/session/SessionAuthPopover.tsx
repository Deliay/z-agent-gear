import { useEffect, useRef, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import type { AuthMethodInfoData } from '../../graphql/types';
import SessionAuthCard from './SessionAuthCard';

/** 悬停移出后延时收起，给指针进入浮层留出桥接时间（防抖动） */
const HOVER_CLOSE_DELAY_MS = 120;

/** 浮层内首个可聚焦控件（键盘用户 Tab / Enter / ArrowDown 进入） */
const FOCUSABLE_SELECTOR =
  'input:not([disabled]), button:not([disabled]), a[href], textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
 * - 键盘聚焦后 Tab / Enter / ArrowDown 把焦点送入浮层首个可聚焦控件，可完成全部认证操作；
 * - 认证成功（authRequired=false）徽标翻「已认证」并强制收起，且任何状态变化都不会自动弹出；
 * - 「已认证」保持纯展示（仅 title 提示），不触发浮层；
 * - 浮层承载既有 `SessionAuthCard` 渲染体，认证能力零退化。
 */
/** 纯展示「已认证」徽标（供宽档顶栏与中/窄档元信息静态项复用，不承担交互） */
export function SessionAuthStatusBadge({ testId = 'session-auth-status-badge' }: { testId?: string }) {
  return (
    <span
      data-testid={testId}
      data-auth-required="false"
      title="已认证"
      className="inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-success/10 px-0.5 text-xs font-medium text-success-text"
    >
      <ShieldCheck className="size-3 shrink-0" aria-hidden />
      已认证
    </span>
  );
}

export default function SessionAuthPopover({
  authRequired,
  authMethods,
  submittingMethodId,
  error,
  onSubmit,
}: SessionAuthPopoverProps) {
  const [open, setOpen] = useState(false);
  const [pendingFocus, setPendingFocus] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 最近一次指针按下类型：用于区分鼠标/触屏焦点与键盘焦点，避免 focus + click 双翻转 */
  const pointerTypeRef = useRef<string | null>(null);
  /** Esc 关闭后需要把焦点还给徽标（提交后的 effect 保证浮层卸载不吞焦点） */
  const returnFocusRef = useRef(false);
  /** 程序化回焦徽标时抑制 onFocus 重新打开（Esc 关闭必须保持收起） */
  const suppressFocusOpenRef = useRef(false);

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
      setPendingFocus(false);
    }
  }, [authRequired]);

  // 键盘进入：浮层挂载后把焦点送到首个可聚焦控件（hover 打开不抢焦点）
  useEffect(() => {
    if (!open || !pendingFocus) return;
    const root = contentRef.current;
    if (!root) return;
    root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus();
    setPendingFocus(false);
  }, [open, pendingFocus]);

  // 页面滚动收起（浮层内部滚动不冒泡到 window，不影响填写）
  useEffect(() => {
    if (!open) return;
    const handleScroll = () => setOpen(false);
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [open]);

  // Esc 关闭（无论焦点在浮层内还是提交后短暂丢失）：统一标记需要回焦
  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      returnFocusRef.current = true;
      setOpen(false);
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [open]);

  // Esc 关闭：等浮层卸载提交后再回焦徽标，避免焦点被卸载节点吞掉
  useEffect(() => {
    if (open || !returnFocusRef.current) return;
    returnFocusRef.current = false;
    // 等浮层卸载与浏览器默认焦点处理完成后再回焦，避免焦点被卸载节点或默认行为覆盖
    const timer = setTimeout(() => {
      if (!triggerRef.current) return;
      suppressFocusOpenRef.current = true;
      triggerRef.current.focus();
      // 若已聚焦不会再次触发 focus 事件，下一拍清除抑制标记
      setTimeout(() => {
        suppressFocusOpenRef.current = false;
      }, 0);
    }, 0);
    return () => clearTimeout(timer);
  }, [open]);

  if (authMethods.length === 0) return null;

  if (!authRequired) {
    return <SessionAuthStatusBadge />;
  }

  const isWithinTriggerOrContent = (node: Node | null) =>
    Boolean(node && (triggerRef.current?.contains(node) || contentRef.current?.contains(node)));

  const openWithKeyboard = () => {
    clearCloseTimer();
    setOpen(true);
    setPendingFocus(true);
  };

  return (
    <Popover
      className="flex shrink-0"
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
          onPointerDown={(event) => {
            pointerTypeRef.current = event.pointerType || 'mouse';
          }}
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
            // Esc 后程序化回焦不重新打开（终态保持收起）
            if (suppressFocusOpenRef.current) {
              suppressFocusOpenRef.current = false;
              return;
            }
            // 指针（鼠标/触屏）按下引发的聚焦不自动打开，交给悬停/点按语义；
            // 键盘 Tab 聚焦（无指针按下）等同悬停弹出；再按 Tab/Enter 才把焦点送入浮层。
            if (pointerTypeRef.current) return;
            clearCloseTimer();
            setOpen(true);
          }}
          onBlur={(event) => {
            if (isWithinTriggerOrContent(event.relatedTarget as Node | null)) return;
            scheduleClose();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              event.preventDefault();
              returnFocusRef.current = true;
              setOpen(false);
              return;
            }
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
              event.preventDefault();
              openWithKeyboard();
              return;
            }
            if (event.key === 'Tab' && !event.shiftKey && open) {
              event.preventDefault();
              openWithKeyboard();
            }
          }}
          onClick={(event) => {
            // 自定义点击语义，阻止 PopoverTrigger 的默认翻转（focus + click 不再双翻转）
            event.preventDefault();
            const pointerType = pointerTypeRef.current;
            pointerTypeRef.current = null;
            clearCloseTimer();
            // 触屏点按：再次点按切换收起；鼠标/键盘/AT 激活：只打开或保持打开
            if (pointerType === 'touch') {
              setOpen((prev) => !prev);
              return;
            }
            setOpen(true);
          }}
          className="relative inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-warning/10 px-0.5 text-xs font-medium text-warning-text outline-none transition-colors after:absolute after:-inset-2 after:content-[''] hover:bg-warning/15 focus-visible:ring-3 focus-visible:ring-ring/50"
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
        className="w-80 max-w-[calc(100vw-2rem)] p-0"
      >
        <div
          ref={contentRef}
          data-testid="session-auth-popover-body"
          className="max-h-[calc(var(--app-viewport-height)*0.7)] overflow-y-auto p-3"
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
            returnFocusRef.current = true;
            setOpen(false);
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
