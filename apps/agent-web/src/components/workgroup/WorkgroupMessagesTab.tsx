import { useCallback, useState } from 'react';
import { useLazyQuery } from '@apollo/client/react';
import { ChevronDown, ChevronRight, MessageSquare } from 'lucide-react';
import {
  GET_WORKGROUP_MESSAGE_BODY,
  type GetWorkgroupMessageBodyQuery,
  type WorkgroupMessageData,
} from '@/graphql/workgroup';
import { formatDateTime } from '@/lib/format';
import { EmptyState } from '@/components/ui/empty-state';

export interface WorkgroupMessagesTabProps {
  messages: WorkgroupMessageData[];
  /**
   * 正文加载器（可注入，测试用）。缺省经 Apollo `useLazyQuery` 懒加载
   * `workgroupMessageBody(id)`（契约：列表不含正文）。
   */
  onLoadBody?: (messageId: string) => Promise<string>;
}

/**
 * Messages 页签：消息元数据列表 + 点击展开按需取正文。
 *
 * 正文按消息懒加载并缓存于本地（同一消息只请求一次）；
 * 加载失败就地展示错误与「重试」，不阻断其他消息。
 */
export default function WorkgroupMessagesTab({ messages, onLoadBody }: WorkgroupMessagesTabProps) {
  const [loadBodyQuery] = useLazyQuery<GetWorkgroupMessageBodyQuery>(
    GET_WORKGROUP_MESSAGE_BODY,
    // 正文只读一次：避免缓存命中导致新的已读语义未走服务端（一期仅展示）
    { fetchPolicy: 'network-only' },
  );

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<Set<string>>(() => new Set());

  const loadBody = useCallback(
    async (messageId: string) => {
      setLoading((prev) => new Set(prev).add(messageId));
      setErrors((prev) => {
        const next = { ...prev };
        delete next[messageId];
        return next;
      });
      try {
        const body = onLoadBody
          ? await onLoadBody(messageId)
          : await loadBodyQuery({ variables: { id: messageId } }).then((result) => {
              const data = result.data?.workgroupMessageBody;
              if (!data) throw new Error('消息正文不存在');
              return data.body;
            });
        setBodies((prev) => ({ ...prev, [messageId]: body }));
      } catch (err) {
        setErrors((prev) => ({
          ...prev,
          [messageId]: err instanceof Error ? err.message : '正文加载失败',
        }));
      } finally {
        setLoading((prev) => {
          const next = new Set(prev);
          next.delete(messageId);
          return next;
        });
      }
    },
    [loadBodyQuery, onLoadBody],
  );

  const toggle = (message: WorkgroupMessageData) => {
    if (expanded.has(message.slug)) {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.delete(message.slug);
        return next;
      });
      return;
    }
    setExpanded((prev) => new Set(prev).add(message.slug));
    if (bodies[message.id] === undefined && !loading.has(message.id)) {
      void loadBody(message.id);
    }
  };

  if (messages.length === 0) {
    return (
      <EmptyState
        icon={MessageSquare}
        title="暂无消息"
        description="成员发送消息后，这里会展示主题、发送者与接收者。"
      />
    );
  }

  return (
    <ul className="space-y-2" data-testid="workgroup-messages">
      {messages.map((message) => {
        const isExpanded = expanded.has(message.slug);
        const isLoading = loading.has(message.id);
        const error = errors[message.id];
        const body = bodies[message.id];

        return (
          <li
            key={message.id}
            data-testid={`workgroup-message-item-${message.slug}`}
            className="overflow-hidden rounded-lg border border-border bg-card"
          >
            <button
              type="button"
              data-testid={`workgroup-message-row-${message.slug}`}
              aria-expanded={isExpanded}
              onClick={() => toggle(message)}
              className="w-full min-w-0 px-3 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {isExpanded ? (
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {message.subject}
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {formatDateTime(message.createdAt)}
                </span>
              </div>
              <p className="mt-1 min-w-0 truncate pl-5 text-xs text-muted-foreground">
                {message.description}
              </p>
              <p className="mt-1 min-w-0 truncate pl-5 text-xs text-muted-foreground">
                <span className="font-mono">{message.sender}</span>
                {' → '}
                {message.receivers.length === 0 ? '全员' : message.receivers.join('、')}
              </p>
            </button>

            {isExpanded && (
              <div
                data-testid={`workgroup-message-body-${message.slug}`}
                className="border-t border-border bg-muted/30 px-3 py-2 pl-5"
              >
                {isLoading ? (
                  <p data-testid="workgroup-message-body-loading" className="text-xs text-muted-foreground">
                    正文加载中…
                  </p>
                ) : error ? (
                  <div className="flex items-center gap-2 text-xs text-destructive-text">
                    <span>{error}</span>
                    <button
                      type="button"
                      className="underline hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => void loadBody(message.id)}
                    >
                      重试
                    </button>
                  </div>
                ) : (
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-foreground">
                    {body ?? ''}
                  </pre>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
