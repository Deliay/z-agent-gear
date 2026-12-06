import { useMemo, useState } from 'react';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import { ChevronDown, ChevronRight, Loader2, Scissors } from 'lucide-react';
import { ContentBlockView } from './ContentBlockRenderer';
import { parseSessionUpdate, type AcpMessage } from './group-messages';

interface CompactionCardProps {
  messages: AcpMessage[];
}

interface CompactionContent {
  compactionId?: string;
  status?: string;
  summary?: ContentBlock | ContentBlock[] | null;
  error?: string | null;
}

const KNOWN_STATUSES = new Set(['in_progress', 'completed', 'failed', 'cancelled']);

function normalizeSummary(summary: CompactionContent['summary']): ContentBlock[] {
  if (!summary) return [];
  return Array.isArray(summary) ? summary : [summary];
}

/** 上下文压缩卡片：进行中提示卡 / 终态分割线卡（可展开摘要）/ 失败取消状态标识 */
export default function CompactionCard({ messages }: CompactionCardProps) {
  const [expanded, setExpanded] = useState(false);

  const content = useMemo<CompactionContent>(() => {
    const last = messages[messages.length - 1];
    if (!last) return {};
    const parsed = parseSessionUpdate(last.content) as Record<string, unknown> | null;
    return (parsed ?? {}) as CompactionContent;
  }, [messages]);

  const rawStatus = typeof content.status === 'string' && content.status ? content.status : 'in_progress';
  const status = KNOWN_STATUSES.has(rawStatus) ? rawStatus : 'unknown';
  const summaryBlocks = normalizeSummary(content.summary);
  const hasSummary = summaryBlocks.length > 0;
  const expandable = hasSummary && status !== 'in_progress';

  if (status === 'in_progress') {
    return (
      <div
        data-testid="compaction-card"
        data-status="in_progress"
        className="flex items-center gap-2 rounded-lg border border-info/25 bg-info/5 px-3 py-2 text-sm text-info-text"
      >
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
        <span className="min-w-0">正在压缩上下文…</span>
      </div>
    );
  }

  const tone =
    status === 'completed'
      ? { icon: Scissors, text: '上下文已压缩', colorClass: 'text-muted-foreground', borderClass: 'border-border' }
      : status === 'failed'
        ? { icon: Scissors, text: '上下文压缩失败', colorClass: 'text-destructive-text', borderClass: 'border-destructive/30' }
        : status === 'cancelled'
          ? { icon: Scissors, text: '上下文压缩已取消', colorClass: 'text-warning-text', borderClass: 'border-warning/30' }
          : { icon: Scissors, text: '上下文压缩（未知状态）', colorClass: 'text-muted-foreground', borderClass: 'border-border' };
  const Icon = tone.icon;

  return (
    <div
      data-testid="compaction-card"
      data-status={status}
      className={`rounded-lg border ${tone.borderClass} bg-muted/30`}
    >
      <button
        type="button"
        onClick={() => expandable && setExpanded(!expanded)}
        aria-expanded={expandable ? expanded : undefined}
        className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs ${tone.colorClass} ${
          expandable ? 'hover:opacity-80' : 'cursor-default'
        }`}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{tone.text}</span>
        {expandable && (
          <>
            <span className="shrink-0 text-xs">{expanded ? '收起摘要' : '展开摘要'}</span>
            {expanded ? (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" aria-hidden />
            )}
          </>
        )}
      </button>
      {status === 'failed' && content.error && (
        <p className="min-w-0 border-t border-destructive/20 px-3 py-2 text-xs break-words text-destructive-text">
          {content.error}
        </p>
      )}
      {expanded && hasSummary && (
        <div className="space-y-2 border-t border-border/60 px-3 py-2" data-testid="compaction-summary">
          {summaryBlocks.map((block, index) => (
            <ContentBlockView key={index} block={block} />
          ))}
        </div>
      )}
    </div>
  );
}
