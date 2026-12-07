import { useMemo } from 'react';
import { AlertTriangle, Info, OctagonAlert } from 'lucide-react';
import { parseSessionUpdate, type AcpMessage } from './group-messages';

interface NoticeCardProps {
  messages: AcpMessage[];
}

interface NoticeContent {
  severity?: string;
  title?: string;
  description?: string | null;
}

type NoticeLevel = 'info' | 'warning' | 'error';

const SEVERITY_META: Record<NoticeLevel, { label: string; icon: typeof Info; container: string; title: string }> = {
  info: {
    label: '提示',
    icon: Info,
    container: 'border-info/30 bg-info/10 text-info-text',
    title: 'text-info-text',
  },
  warning: {
    label: '警告',
    icon: AlertTriangle,
    container: 'border-warning/30 bg-warning/10 text-warning-text',
    title: 'text-warning-text',
  },
  error: {
    label: '错误',
    icon: OctagonAlert,
    container: 'border-destructive/30 bg-destructive/10 text-destructive-text',
    title: 'text-destructive-text',
  },
};

/** 未知/缺失 severity 降级为提示样式（PRD 功能点 3） */
function normalizeSeverity(severity: string | undefined): NoticeLevel {
  if (severity === 'warning' || severity === 'error') return severity;
  return 'info';
}

/** 协议级通知卡片：按严重级别区分语义色，纯文本呈现，不混入助手消息 */
export default function NoticeCard({ messages }: NoticeCardProps) {
  const content = useMemo<NoticeContent>(() => {
    const last = messages[messages.length - 1];
    if (!last) return {};
    const parsed = parseSessionUpdate(last.content) as Record<string, unknown> | null;
    return (parsed ?? {}) as NoticeContent;
  }, [messages]);

  const rawSeverity = typeof content.severity === 'string' ? content.severity : '';
  const level = normalizeSeverity(rawSeverity);
  const meta = SEVERITY_META[level];
  const Icon = meta.icon;
  const title = typeof content.title === 'string' ? content.title : '';
  const description = typeof content.description === 'string' ? content.description : '';

  return (
    <div
      role="status"
      data-testid="notice-card"
      data-severity={rawSeverity || 'info'}
      data-level={level}
      className={`rounded-lg border px-3 py-2 ${meta.container}`}
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-current/20 px-1.5 text-xs font-medium">{meta.label}</span>
            <span className={`min-w-0 break-words text-sm font-medium ${meta.title}`}>
              {title || '系统通知'}
            </span>
          </div>
          {description && (
            <p className="mt-1 min-w-0 whitespace-pre-wrap break-words text-sm text-foreground/80">
              {description}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
