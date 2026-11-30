import { useState } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { Copy, WrapText } from 'lucide-react';
import { toast } from 'sonner';
import { useIsDark } from '../useIsDark';

interface CodeBlockProps {
  code: string;
  /** 无语言时展示 text 标签并按纯文本渲染 */
  language?: string;
}

/** Prism 高亮别名：展示标签保持原文，仅高亮器使用规范名（M-4） */
const HIGHLIGHT_ALIASES: Record<string, string> = {
  'c++': 'cpp',
  'c#': 'csharp',
  'objective-c': 'objectivec',
  sh: 'bash',
  shell: 'bash',
  html: 'markup',
};

export default function CodeBlock({ code, language }: CodeBlockProps) {
  const [wrap, setWrap] = useState(false);
  const isDark = useIsDark();
  const displayLanguage = language || 'text';
  const highlightLanguage = HIGHLIGHT_ALIASES[displayLanguage.toLowerCase()] ?? displayLanguage;

  const handleCopy = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(code);
      toast.success('已复制');
    } catch {
      toast.error('复制失败');
    }
  };

  return (
    <div className="group my-2 overflow-hidden rounded-lg border border-code-border bg-code" data-testid="code-block">
      <div className="flex items-center justify-between gap-2 border-b border-code-border bg-code-header px-3 py-1.5">
        <span className="min-w-0 truncate rounded bg-code-hover px-1.5 py-0.5 font-mono text-xs font-medium text-code-muted-foreground" data-testid="code-block-language">
          {displayLanguage}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="复制代码"
            title="复制代码"
            onClick={handleCopy}
            className="rounded p-1 text-code-muted-foreground transition-colors hover:bg-code-hover hover:text-code-foreground"
          >
            <Copy className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={wrap ? '关闭自动换行' : '自动换行'}
            title={wrap ? '关闭自动换行' : '自动换行'}
            aria-pressed={wrap}
            onClick={() => setWrap((prev) => !prev)}
            className={`rounded p-1 transition-colors hover:bg-code-hover hover:text-code-foreground ${wrap ? 'bg-code-hover text-code-foreground' : 'text-code-muted-foreground'}`}
          >
            <WrapText className="size-3.5" />
          </button>
        </div>
      </div>
      <div className={wrap ? 'overflow-x-hidden' : 'overflow-x-auto'}>
        {language ? (
          <SyntaxHighlighter
            language={highlightLanguage}
            style={isDark ? oneDark : oneLight}
            PreTag="pre"
            customStyle={{
              margin: 0,
              padding: '0.875rem 1rem',
              background: 'transparent',
              overflow: 'visible',
              fontSize: '0.8125rem',
              lineHeight: '1.6',
            }}
            codeTagProps={{
              className: wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
              style: {
                whiteSpace: wrap ? 'pre-wrap' : 'pre',
                wordBreak: wrap ? 'break-all' : 'normal',
              },
            }}
          >
            {code}
          </SyntaxHighlighter>
        ) : (
          <pre
            className={`m-0 p-3 text-sm text-code-foreground ${wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}`}
          >
            {code}
          </pre>
        )}
      </div>
    </div>
  );
}
