import { useEffect, useId, useMemo, useState } from 'react';
import { Code2, Copy, Minus, Plus, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import CodeBlock from './CodeBlock';

interface MermaidBlockProps {
  code: string;
}

type MermaidTheme = 'dark' | 'default';

function detectTheme(): MermaidTheme {
  if (typeof document === 'undefined') return 'default';
  return document.documentElement.classList.contains('dark') ? 'dark' : 'default';
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

export default function MermaidBlock({ code }: MermaidBlockProps) {
  const [svg, setSvg] = useState('');
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showSource, setShowSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [theme, setTheme] = useState<MermaidTheme>(() => detectTheme());
  const rawId = useId();
  const renderId = useMemo(() => `mermaid-${rawId.replace(/[^a-zA-Z0-9]/g, '')}`, [rawId]);

  // 主题跟随：documentElement 的 dark class 变化时更新 theme，effect 依赖 theme 触发重渲染
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => setTheme(detectTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    setSvg('');

    // mermaid 在渲染失败时可能把错误图临时挂到 document.body（先 throw 后清理），
    // 这里兜底移除，避免每个坏块在页面底部残留「Syntax error」（R-8）
    const cleanupTempElements = () => {
      if (typeof document === 'undefined') return;
      for (const id of [`d${renderId}`, renderId]) {
        const element = document.getElementById(id);
        if (element?.parentElement === document.body) element.remove();
      }
    };

    (async () => {
      try {
        const mod = await import('mermaid');
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme,
          suppressErrorRendering: true,
        });
        const result = await mermaid.render(renderId, code);
        if (!cancelled) {
          setSvg(result.svg);
          setLoading(false);
        }
        cleanupTempElements();
      } catch {
        cleanupTempElements();
        if (!cancelled) {
          setError(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, theme, renderId]);

  if (error) {
    return <CodeBlock code={code} language="mermaid" />;
  }

  const adjustZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.round((prev + delta) * 100) / 100;
      return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    });
  };

  return (
    <div
      className="group my-2 overflow-hidden rounded-lg border border-code-border bg-code"
      data-testid="mermaid-block"
      data-theme={theme}
    >
      <div className="flex items-center justify-between gap-2 border-b border-code-border bg-code-header px-3 py-1">
        <span className="min-w-0 truncate font-mono text-xs text-code-muted-foreground">mermaid</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="缩小"
            title="缩小"
            onClick={() => adjustZoom(-ZOOM_STEP)}
            disabled={zoom <= MIN_ZOOM}
            className="rounded p-1 text-code-muted-foreground hover:bg-code-hover hover:text-code-foreground disabled:opacity-40"
          >
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="重置缩放"
            title="重置缩放"
            onClick={() => setZoom(1)}
            className="rounded px-1 text-xs tabular-nums text-code-muted-foreground hover:bg-code-hover hover:text-code-foreground"
            data-testid="mermaid-zoom-value"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="放大"
            title="放大"
            onClick={() => adjustZoom(ZOOM_STEP)}
            disabled={zoom >= MAX_ZOOM}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <Plus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={showSource ? '查看图形' : '查看源码'}
            title={showSource ? '查看图形' : '查看源码'}
            onClick={() => setShowSource((prev) => !prev)}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {showSource ? <RotateCcw className="size-3.5" /> : <Code2 className="size-3.5" />}
          </button>
        </div>
      </div>

      {showSource ? (
        <div className="relative">
          <button
            type="button"
            aria-label="复制源码"
            title="复制源码"
            onClick={async () => {
              try {
                if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
                await navigator.clipboard.writeText(code);
                toast.success('已复制');
              } catch {
                toast.error('复制失败');
              }
            }}
            className="absolute right-2 top-2 rounded bg-muted/80 p-1 text-muted-foreground hover:text-foreground"
          >
            <Copy className="size-3.5" />
          </button>
          <pre className="m-0 overflow-x-auto p-3 font-mono text-xs whitespace-pre">{code}</pre>
        </div>
      ) : loading ? (
        <div className="animate-pulse p-6" data-testid="mermaid-skeleton">
          <div className="mx-auto h-24 w-3/4 rounded bg-muted" />
        </div>
      ) : (
        <div className="overflow-auto p-3">
          <div
            className="origin-top-left [&_svg]:max-w-full"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'top left' }}
            data-testid="mermaid-diagram"
            // mermaid securityLevel=strict 输出，无脚本
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      )}
    </div>
  );
}
