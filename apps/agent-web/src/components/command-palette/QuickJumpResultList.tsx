import type { ReactNode } from 'react';
import type { QuickJumpItemData } from '../../graphql/types';
import { formatQuickJumpUpdatedAt, highlightSegments, optionDomId, resolveQuickJumpItem } from '../../lib/command-palette';

export interface QuickJumpResultListProps {
  items: QuickJumpItemData[];
  query: string;
  selectedKey: string | null;
  onSelect: (item: QuickJumpItemData) => void;
  onHover: (key: string) => void;
  renderIcon: (item: QuickJumpItemData) => ReactNode;
  kindLabel: (kind: QuickJumpItemData['kind']) => string;
}

export function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = highlightSegments(text, query);
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark key={index} className="rounded-sm bg-primary/15 px-0.5 text-foreground">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** 快速跳转实体结果列表（标准 listbox/option，纯文本高亮，不解析 HTML）。 */
export function QuickJumpResultList({
  items,
  query,
  selectedKey,
  onSelect,
  onHover,
  renderIcon,
  kindLabel,
}: QuickJumpResultListProps) {
  return (
    <ul className="space-y-0.5" role="group" aria-label="搜索结果">
      {items.map((raw) => {
        const item = resolveQuickJumpItem(raw);
        if (!item) return null;
        const key = `${item.kind}:${item.id}`;
        const selected = key === selectedKey;
        return (
          <li key={key} role="option" aria-selected={selected} id={optionDomId(key)}>
            <button
              type="button"
              data-testid={`command-result-${key}`}
              aria-label={`${item.title}，${kindLabel(item.kind)}`}
              onMouseEnter={() => onHover(key)}
              onFocus={() => onHover(key)}
              onClick={() => onSelect(item)}
              className={`flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                selected ? 'bg-accent text-foreground' : 'text-foreground hover:bg-accent/60'
              }`}
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                {renderIcon(item)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  <HighlightedText text={item.title} query={query} />
                </span>
                {item.subtitle && (
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    <HighlightedText text={item.subtitle} query={query} />
                  </span>
                )}
              </span>
              {formatQuickJumpUpdatedAt(item.updatedAt) && (
                <time
                  dateTime={item.updatedAt ?? undefined}
                  className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground"
                  aria-label={`更新于 ${formatQuickJumpUpdatedAt(item.updatedAt)}`}
                >
                  {formatQuickJumpUpdatedAt(item.updatedAt)}
                </time>
              )}
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {kindLabel(item.kind)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
