import { useMemo } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useIsDark } from './useIsDark';
import { languageFromPath } from '../../lib/language-from-path';
import { DIFF_HIGHLIGHT_LINE_LIMIT, diffLineClass, diffLinePrefix } from '../../lib/diff-styles';
import { parseUnifiedDiff, UNIFIED_DIFF_TRUNCATED_NOTICE, type UnifiedDiffLine, type UnifiedDiffLineType } from '../../lib/unified-diff';

export interface UnifiedDiffViewProps {
  /** 单文件 unified diff（`git diff` patch）；空串/缺省视为无差异 */
  patch?: string | null;
  filePath?: string | null;
  /** 后端 512KB 截断标注 */
  truncated?: boolean;
  /** 截断前原始字节数（展示于截断提示） */
  sizeBytes?: number;
  /** 二进制文件：不展示差异 */
  binary?: boolean;
  additions?: number | null;
  deletions?: number | null;
}

function HighlightedLine({
  text,
  language,
  highlight,
  dark,
}: {
  text: string;
  language: string;
  highlight: boolean;
  dark: boolean;
}) {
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

function diffKind(type: UnifiedDiffLineType): 'same' | 'added' | 'removed' {
  if (type === 'add') return 'added';
  if (type === 'del') return 'removed';
  return 'same';
}

function rowClass(line: UnifiedDiffLine): string {
  if (line.type === 'hunk') return 'bg-muted/60 text-code-muted-foreground';
  return diffLineClass(diffKind(line.type));
}

function rowPrefix(line: UnifiedDiffLine): string {
  return diffLinePrefix(diffKind(line.type));
}

function formatBytes(bytes: number | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Unified diff patch 渲染组件（D11）：消费 `lib/unified-diff` 解析结果，
 * 行样式与 `DiffView` 同源（`lib/diff-styles`），不改动 `DiffView` 存量语义。
 */
export default function UnifiedDiffView({
  patch,
  filePath,
  truncated = false,
  sizeBytes,
  binary = false,
  additions,
  deletions,
}: UnifiedDiffViewProps) {
  const isDark = useIsDark();
  const language = useMemo(() => languageFromPath(filePath ?? undefined), [filePath]);
  const lines = useMemo(() => (binary ? [] : parseUnifiedDiff(patch ?? '')), [binary, patch]);
  const highlightEnabled = lines.length <= DIFF_HIGHLIGHT_LINE_LIMIT;
  const onlyHunkHeaders = lines.every((line) => line.type === 'hunk');
  const addedCount = additions ?? lines.filter((line) => line.type === 'add').length;
  const removedCount = deletions ?? lines.filter((line) => line.type === 'del').length;
  const truncatedSize = formatBytes(sizeBytes);

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-code text-code-foreground" data-testid="unified-diff-view">
      {filePath && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-code-border bg-code-header px-3 py-1.5 font-mono text-xs font-medium text-code-muted-foreground">
          <span className="min-w-0 truncate break-all" title={filePath}>
            {filePath}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
            {addedCount > 0 && <span className="text-success-text">+{addedCount}</span>}
            {removedCount > 0 && <span className="text-destructive-text">−{removedCount}</span>}
            {binary && <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">二进制</span>}
          </span>
        </div>
      )}

      {binary ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground" data-testid="unified-diff-binary">
          二进制文件，不展示差异
        </div>
      ) : !patch || onlyHunkHeaders ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground" data-testid="unified-diff-empty">
          无差异内容
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="unified-diff-scroll">
          <pre className="m-0 min-w-0 p-0 text-xs leading-relaxed">
            {lines.map((line, index) => {
              if (line.type === 'hunk') {
                return (
                  <div
                    key={`hunk-${index}`}
                    className={`flex min-w-0 px-2 py-1 font-mono text-xs ${rowClass(line)}`}
                    data-testid="unified-diff-hunk"
                  >
                    <span className="min-w-0 whitespace-pre-wrap break-all">{line.text}</span>
                  </div>
                );
              }
              return (
                <div
                  key={index}
                  className={`flex min-w-0 ${rowClass(line)} ${line.type !== 'context' ? 'font-medium' : ''}`}
                  data-diff-line-type={line.type}
                >
                  <span
                    className="min-w-10 shrink-0 select-none pr-1 text-right tabular-nums text-code-muted-foreground"
                    data-testid="diff-old-line-number"
                  >
                    {line.oldLineNumber ?? ''}
                  </span>
                  <span
                    className="min-w-10 shrink-0 select-none pr-1 text-right tabular-nums text-code-muted-foreground"
                    data-testid="diff-new-line-number"
                  >
                    {line.newLineNumber ?? ''}
                  </span>
                  <span className="w-4 shrink-0 select-none text-center">{rowPrefix(line)}</span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-all px-1">
                    <HighlightedLine text={line.text || ' '} language={language} highlight={highlightEnabled} dark={isDark} />
                  </span>
                </div>
              );
            })}
          </pre>
        </div>
      )}

      {truncated && (
        <div
          className="shrink-0 border-t border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
          data-testid="unified-diff-truncated"
        >
          {UNIFIED_DIFF_TRUNCATED_NOTICE}
          {truncatedSize ? `（原始大小 ${truncatedSize}）` : ''}
        </div>
      )}
    </div>
  );
}
