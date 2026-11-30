import { useMemo } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { computeDiff, type DiffLine } from '../../lib/diff';
import { useIsDark } from './useIsDark';
import { languageFromPath } from '../../lib/language-from-path';

interface DiffViewProps {
  oldText?: string | null;
  newText: string;
  filePath?: string;
  inline?: boolean;
}

function HighlightedLine({ text, language, highlight, dark }: { text: string; language: string; highlight: boolean; dark: boolean }) {
  if (!text) return <span> </span>;
  if (!highlight || language === 'text') return <span>{text}</span>;
  return (
    <SyntaxHighlighter
      language={language}
      style={dark ? oneDark : oneLight}
      PreTag="span"
      CodeTag="span"
      customStyle={{ display: 'inline', margin: 0, padding: 0, background: 'transparent' }}
      codeTagProps={{ style: { fontFamily: 'inherit', fontSize: 'inherit' } }}
    >
      {text}
    </SyntaxHighlighter>
  );
}

function lineClass(type: DiffLine['type']) {
  switch (type) {
    case 'removed': return 'border-l-2 border-l-destructive bg-diff-del-bg text-code-foreground';
    case 'added': return 'border-l-2 border-l-success bg-diff-add-bg text-code-foreground';
    default: return 'text-code-foreground';
  }
}

function prefix(type: DiffLine['type']) {
  switch (type) {
    case 'removed': return '−';
    case 'added': return '+';
    default: return ' ';
  }
}

export default function DiffView({ oldText, newText, filePath, inline }: DiffViewProps) {
  const isDark = useIsDark();
  const isNewFile = oldText == null;
  const language = useMemo(() => languageFromPath(filePath), [filePath]);
  const diffs = useMemo(
    () => computeDiff(isNewFile ? '' : (oldText ?? ''), newText ?? ''),
    [isNewFile, oldText, newText],
  );
  const { addedCount, removedCount } = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const d of diffs) {
      if (d.truncated) continue;
      if (d.type === 'added') added += 1;
      else if (d.type === 'removed') removed += 1;
    }
    return { addedCount: added, removedCount: removed };
  }, [diffs]);
  // 大 diff 逐行 Prism 开销高，超过阈值退化为纯文本（M-6）
  const highlightEnabled = diffs.length <= 400;

  const containerClass = inline
    ? 'overflow-hidden rounded-md border border-code-border bg-code text-xs'
    : 'overflow-hidden rounded-lg border border-code-border bg-code text-sm';

  return (
    <div className={containerClass} data-testid="diff-view">
      {filePath && (
        <div className="flex items-center justify-between gap-2 border-b border-code-border bg-code-header px-3 py-1.5 font-mono text-xs font-medium text-code-muted-foreground">
          <span className="min-w-0 truncate break-all">{filePath}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            {(addedCount > 0 || removedCount > 0) && (
              <span className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
                {addedCount > 0 && <span className="text-success-text">+{addedCount}</span>}
                {removedCount > 0 && <span className="text-destructive-text">−{removedCount}</span>}
              </span>
            )}
            {isNewFile && (
              <span className="shrink-0 rounded bg-success/20 px-1.5 py-0.5 text-xs font-semibold text-success-text">
                新建文件
              </span>
            )}
          </div>
        </div>
      )}
      <div className="overflow-x-auto">
        <pre className={`${inline ? 'max-h-48' : 'max-h-96'} m-0 overflow-y-auto p-0 leading-relaxed`}>
          {diffs.map((d, i) => {
            if (d.truncated) {
              return (
                <div
                  key={i}
                  className="flex px-2 py-1 text-xs text-muted-foreground"
                  data-testid="diff-truncated-notice"
                >
                  {d.text}
                </div>
              );
            }
            return (
              <div
                key={i}
                className={`flex ${lineClass(d.type)} ${d.type !== 'same' ? 'font-medium' : ''}`}
              >
                <span
                  className="min-w-10 shrink-0 select-none pr-1 text-right tabular-nums text-code-muted-foreground"
                  data-testid="diff-old-line-number"
                >
                  {d.oldLineNumber ?? ''}
                </span>
                <span
                  className="min-w-10 shrink-0 select-none pr-1 text-right tabular-nums text-code-muted-foreground"
                  data-testid="diff-new-line-number"
                >
                  {d.newLineNumber ?? ''}
                </span>
                <span className="w-4 shrink-0 select-none text-center">
                  {prefix(d.type)}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-all px-1">
                  <HighlightedLine text={d.text || ' '} language={language} highlight={highlightEnabled} dark={isDark} />
                </span>
              </div>
            );
          })}
        </pre>
      </div>
    </div>
  );
}
