import type { ContentChunk } from '@agentclientprotocol/sdk';
import AcpCard from './AcpCard';
import MarkdownContent from './MarkdownContent';

interface ThoughtBlockProps {
  chunks: ContentChunk[];
  createdAt?: string;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

export default function ThoughtBlock({ chunks, createdAt, expanded, onExpandedChange }: ThoughtBlockProps) {
  const text = chunks
    .flatMap((chunk) => {
      const content = (chunk as { content?: unknown }).content;
      if (!content) return [];
      const blocks = Array.isArray(content) ? content : [content];
      return blocks.map((block) => {
        if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
          const t = (block as { text?: unknown }).text;
          return typeof t === 'string' ? t : '';
        }
        return '';
      });
    })
    .join('');

  if (!text) return null;

  const summary = text.length > 60 ? text.slice(0, 60) + '...' : text;

  return (
    <AcpCard
      title="思考过程"
      summary={summary}
      defaultCollapsed={true}
      color="gray"
      expanded={expanded}
      onExpandedChange={onExpandedChange}
    >
      <div className="text-sm text-foreground leading-relaxed">
        <MarkdownContent content={text} />
      </div>
      <div className="mt-2 text-xs text-muted-foreground tabular-nums">
        {createdAt ? new Date(createdAt).toLocaleTimeString() : ''}
      </div>
    </AcpCard>
  );
}
