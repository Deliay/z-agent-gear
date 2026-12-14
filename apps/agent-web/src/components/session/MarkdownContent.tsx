import type { ReactElement, ReactNode, ComponentType } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import CodeBlock from './markdown/CodeBlock';
import MermaidBlock from './markdown/MermaidBlock';

interface MarkdownContentProps {
  content: string;
  /**
   * 批注模式（MarkdownPreview 专用）：为块级/行内元素注入 `data-sourcepos`
   * （取自 hast node.position），供选择映射源文 offset；预览模式零开销。
   */
  annotate?: boolean;
}

interface CodeElementProps {
  className?: string;
  children?: ReactNode;
}

interface SourceposNode {
  position?: { start: { line: number; column: number }; end: { line: number; column: number } };
}

type CompProps = Record<string, unknown> & { node?: SourceposNode };

const BASE_COMPONENTS = {
  // 围栏代码块统一由 pre 覆写承接：mermaid 分流到 MermaidBlock，其余（含无语言）走 CodeBlock。
  // 这样避免 code 覆写里再嵌套 pre/高亮容器导致双层横向滚动。
  pre(props: CompProps) {
    // 只消费 withSourcepos 注入的 data-sourcepos；node 等 hast 字段不透传 DOM
    const { children, node: _node, ...rest } = props;
    const sourcepos = rest['data-sourcepos'];
    const { className: _className, ...preRest } = rest;
    const child = Array.isArray(children) ? children[0] : children;
    const codeElement = child as ReactElement<CodeElementProps> | undefined;
    if (!codeElement || typeof codeElement !== 'object' || !codeElement.props) {
      return (
        <pre className="!my-0 overflow-x-auto" {...preRest}>
          {children as ReactNode}
        </pre>
      );
    }
    const className = codeElement.props.className ?? '';
    // 语言名可含 c++ / c# 等符号，不能用 \w 截断（M-4）
    const language = /language-([^\s]+)/.exec(className)?.[1];
    const code = String(codeElement.props.children ?? '').replace(/\n$/, '');
    const content = language?.toLowerCase() === 'mermaid'
      ? <MermaidBlock code={code} />
      : <CodeBlock code={code} language={language} />;
    if (typeof sourcepos === 'string' && sourcepos.length > 0) {
      return <div data-sourcepos={sourcepos}>{content}</div>;
    }
    return content;
  },
  code(props: CompProps) {
    // 保留 language-* class 供 pre 覆写识别；块级代码最终由 pre 覆写消费
    const { children, className, node: _node, ...rest } = props;
    const classNameValue = typeof className === 'string' ? className : '';
    return (
      <code
        className={`${classNameValue ? `${classNameValue} ` : ''}rounded border border-code-border bg-code px-1.5 py-0.5 font-mono text-[0.875em] break-all`}
        {...rest}
      >
        {children as ReactNode}
      </code>
    );
  },
  p(props: CompProps) {
    // wrap-anywhere（overflow-wrap:anywhere）：缩减 min-content，超长不可断字符串也能换行，
    // 防止撑破窄面板（break-words 不影响 min-content，无效）
    const { node: _node, ...rest } = props;
    return <p className="!my-1 last:!mb-0 wrap-anywhere" {...rest} />;
  },
  ul(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <ul className="!my-1 list-disc pl-4" {...rest} />;
  },
  ol(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <ol className="!my-1 list-decimal pl-4" {...rest} />;
  },
  li(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <li className="!my-0.5" {...rest} />;
  },
  // GFM 表格/长链接无排版兜底（未装 @tailwindcss/typography，prose 类无效），
  // 必须自行约束：表格包横向滚动容器、单元格/链接断词，否则撑破窄面板。
  table(props: CompProps) {
    const { node: _node, ...rest } = props;
    return (
      <div className="!my-2 overflow-x-auto">
        <table className="w-full border-collapse text-sm" {...rest} />
      </div>
    );
  },
  th(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <th className="border border-border bg-muted/50 px-2 py-1 text-left font-medium break-words" {...rest} />;
  },
  td(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <td className="border border-border px-2 py-1 break-words" {...rest} />;
  },
  a(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <a className="break-all text-info-text underline" target="_blank" rel="noreferrer" {...rest} />;
  },
  h1(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <h1 className="!mb-2 !mt-5 text-xl font-semibold tracking-tight text-foreground first:!mt-0" {...rest} />;
  },
  h2(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <h2 className="!mb-2 !mt-4 text-lg font-semibold tracking-tight text-foreground first:!mt-0" {...rest} />;
  },
  h3(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <h3 className="!mb-1.5 !mt-3 text-base font-semibold text-foreground first:!mt-0" {...rest} />;
  },
  h4(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <h4 className="!mb-1 !mt-3 text-sm font-semibold text-foreground first:!mt-0" {...rest} />;
  },
  h5(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <h5 className="!mb-1 !mt-2 text-sm font-medium text-foreground first:!mt-0" {...rest} />;
  },
  h6(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <h6 className="!mb-1 !mt-2 text-sm font-medium text-muted-foreground first:!mt-0" {...rest} />;
  },
  blockquote(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <blockquote className="!my-2 border-l-2 border-primary pl-3 text-muted-foreground" {...rest} />;
  },
  hr(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <hr className="!my-4 border-0 border-t border-border" {...rest} />;
  },
  img(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <img className="!my-2 h-auto max-w-full rounded-md border border-border" loading="lazy" {...rest} />;
  },
  del(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <del className="text-muted-foreground" {...rest} />;
  },
  input(props: CompProps) {
    const { node: _node, ...rest } = props;
    if (rest.type === 'checkbox') {
      return <input className="mr-1.5 size-3.5 translate-y-0.5 accent-primary" {...rest} disabled />;
    }
    return <input {...rest} />;
  },
  strong(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <strong {...rest} />;
  },
  em(props: CompProps) {
    const { node: _node, ...rest } = props;
    return <em {...rest} />;
  },
};

/** 批注模式包装：从 node.position 计算 `data-sourcepos` 并注入（预览模式不启用，零开销） */
function withSourcepos(Component: ComponentType<CompProps>) {
  return function SourceposWrapped(props: CompProps) {
    const pos = props.node?.position;
    const attr = pos
      ? { 'data-sourcepos': `${pos.start.line}:${pos.start.column}-${pos.end.line}:${pos.end.column}` }
      : {};
    return <Component {...props} {...attr} />;
  };
}

const ANNOTATED_COMPONENTS = Object.fromEntries(
  Object.entries(BASE_COMPONENTS).map(([tag, Component]) => [
    tag,
    withSourcepos(Component as unknown as ComponentType<CompProps>),
  ]),
);

export default function MarkdownContent({ content, annotate = false }: MarkdownContentProps) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={(annotate ? ANNOTATED_COMPONENTS : BASE_COMPONENTS) as never}
    >
      {content}
    </Markdown>
  );
}
