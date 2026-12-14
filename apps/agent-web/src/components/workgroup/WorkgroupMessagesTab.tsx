import { useCallback, useMemo, useState } from 'react';
import { useApolloClient, useLazyQuery, useMutation } from '@apollo/client/react';
import { ChevronDown, ChevronRight, MessageSquare, Send } from 'lucide-react';
import {
  GET_WORKGROUP,
  GET_WORKGROUP_MESSAGE_BODY,
  GET_WORKGROUP_SUMMARIES,
  SEND_WORKGROUP_MESSAGE,
  type GetWorkgroupMessageBodyQuery,
  type SendWorkgroupMessageMutation,
  type WorkgroupMemberData,
  type WorkgroupMessageData,
  type WorkgroupMessageDelivery,
} from '@/graphql/workgroup';
import { formatDateTime } from '@/lib/format';
import {
  deliveryHint,
  deliveryLabel,
  normalizeDeliveryDraft,
} from '@/lib/workgroup-message';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const DELIVERY_OPTIONS: ReadonlyArray<{
  value: WorkgroupMessageDelivery;
  label: string;
  hint: string;
}> = [
  { value: 'QUEUE', label: '普通', hint: '回合结束后送达，不打断当前任务' },
  { value: 'INTERRUPT', label: '紧急', hint: '立即打断并等待成员停下' },
];

export interface WorkgroupMessagesTabProps {
  messages: WorkgroupMessageData[];
  /** 工作组 id（提供后展示「发送消息」表单，人类仅填正文即可） */
  workgroupId?: string;
  /** 可选的接收者（默认 @orchestrator） */
  members?: WorkgroupMemberData[];
  /** 发送成功后回调（供页面刷新缓存） */
  onSent?: () => void;
  /** 工作组已归档：发送表单整块禁用，历史消息只读回看（#648 功能点 3） */
  archived?: boolean;
  /**
   * 正文加载器（可注入，测试用）。缺省经 Apollo `useLazyQuery` 懒加载
   * `workgroupMessageBody(id)`（契约：列表不含正文）。
   */
  onLoadBody?: (messageId: string) => Promise<string>;
}

/**
 * Messages 页签：消息元数据列表 + 点击展开按需取正文 + 人类发送表单。
 *
 * - 正文按消息懒加载并缓存于本地；展开人类未读消息后刷新查询使高亮与徽标收敛；
 * - 发送表单仅正文必填，接收者默认 `@orchestrator`，可选其他成员或 `@all` 广播。
 */
export default function WorkgroupMessagesTab({
  messages,
  workgroupId,
  members = [],
  onSent,
  archived = false,
  onLoadBody,
}: WorkgroupMessagesTabProps) {
  const client = useApolloClient();
  const [loadBodyQuery] = useLazyQuery<GetWorkgroupMessageBodyQuery>(
    GET_WORKGROUP_MESSAGE_BODY,
    // 正文只读一次：避免缓存命中导致新的已读语义未走服务端（人类展开即记已读）
    { fetchPolicy: 'network-only' },
  );

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<Set<string>>(() => new Set());

  const [body, setBody] = useState('');
  const [receivers, setReceivers] = useState<string[]>(['orchestrator']);
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [slug, setSlug] = useState('');
  /** 投递方式：默认普通（回合结束后送达），紧急需显式切换 */
  const [delivery, setDelivery] = useState<WorkgroupMessageDelivery>('QUEUE');
  const [sendError, setSendError] = useState<string | null>(null);

  const agentMembers = useMemo(
    () => members.filter((member) => member.kind !== 'HUMAN'),
    [members],
  );

  const [sendMessage, { loading: sending }] = useMutation<SendWorkgroupMessageMutation>(
    SEND_WORKGROUP_MESSAGE,
  );

  /**
   * 人类展开正文即记已读：同时刷新详情与侧边栏汇总，徽标立即收敛
   * （#763：列表刷新目标是 `workgroupSummaries`，不等 15s 轮询）。
   */
  const refreshUnread = useCallback(() => {
    void client.refetchQueries({ include: [GET_WORKGROUP, GET_WORKGROUP_SUMMARIES] });
  }, [client]);

  const loadBody = useCallback(
    async (message: WorkgroupMessageData) => {
      const messageId = message.id;
      setLoading((prev) => new Set(prev).add(messageId));
      setErrors((prev) => {
        const next = { ...prev };
        delete next[messageId];
        return next;
      });
      try {
        const text = onLoadBody
          ? await onLoadBody(messageId)
          : await loadBodyQuery({ variables: { id: messageId } }).then((result) => {
              const data = result.data?.workgroupMessageBody;
              if (!data) throw new Error('消息正文不存在');
              return data.body;
            });
        setBodies((prev) => ({ ...prev, [messageId]: text }));
        // 人类展开正文即记已读：刷新高亮与侧边栏徽标（D9）
        if (message.unreadForHuman && !onLoadBody) refreshUnread();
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
    [loadBodyQuery, onLoadBody, refreshUnread],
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
      void loadBody(message);
    }
  };

  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();
    if (archived || !workgroupId || body.trim() === '' || sending) return;
    setSendError(null);
    try {
      await sendMessage({
        variables: {
          id: workgroupId,
          input: {
            body,
            receivers,
            slug: slug.trim() || undefined,
            subject: subject.trim() || undefined,
            description: description.trim() || undefined,
            delivery: normalizeDeliveryDraft(delivery),
          },
        },
      });
      setBody('');
      setSubject('');
      setDescription('');
      setSlug('');
      // 发送后回到安全默认（普通），避免下一次误打断成员
      setDelivery('QUEUE');
      refreshUnread();
      onSent?.();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '发送失败，请重试');
    }
  };

  const composer = workgroupId ? (
    <div className="mb-3 space-y-2">
      {archived && (
        <p
          data-testid="workgroup-messages-archived-notice"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          工作组已归档，无法发送消息；历史消息仅支持只读回看。
        </p>
      )}
      <form
        onSubmit={(event) => void handleSend(event)}
        data-testid="workgroup-message-composer"
        className="space-y-2 rounded-lg border border-border bg-card p-3"
      >
        <textarea
          aria-label="消息正文"
          value={body}
          rows={3}
          disabled={archived}
          onChange={(event) => setBody(event.target.value)}
          placeholder={
            archived ? '工作组已归档，无法发送消息' : '输入消息正文（默认发给 @orchestrator）'
          }
          className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          required
        />
        <div
          role="radiogroup"
          aria-label="投递方式"
          className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs"
        >
          <span className="shrink-0 text-muted-foreground">投递方式</span>
          {DELIVERY_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground"
            >
              <input
                type="radio"
                name="workgroup-message-delivery"
                value={option.value}
                checked={delivery === option.value}
                disabled={archived}
                onChange={() => setDelivery(option.value)}
                className="size-3.5 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <span
                className={cn(
                  'shrink-0 font-medium',
                  delivery === option.value ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {option.label}
              </span>
              <span className="min-w-0 text-muted-foreground">{option.hint}</span>
            </label>
          ))}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1 text-muted-foreground">
            接收者
            <select
              aria-label="接收者"
              value={receivers[0] ?? 'orchestrator'}
              disabled={archived}
              onChange={(event) =>
                setReceivers(
                  event.target.value === '@all' ? ['@all'] : [event.target.value],
                )
              }
              className="rounded-md border border-input bg-background px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="orchestrator">@orchestrator（默认）</option>
              {agentMembers
                .filter((member) => member.slug !== 'orchestrator')
                .map((member) => (
                  <option key={member.id} value={member.slug}>
                    @{member.slug}
                  </option>
                ))}
              <option value="@all">@all（全员广播）</option>
            </select>
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={archived || body.trim() === '' || sending}
          >
            <Send className="size-3.5" />
            {sending ? '发送中…' : '发送消息'}
          </Button>
        </div>
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">可选：主题 / 摘要 / slug</summary>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              aria-label="主题"
              value={subject}
              disabled={archived}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="主题（缺省由正文截取）"
              className="rounded-md border border-input bg-background px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-60"
            />
            <input
              aria-label="摘要"
              value={description}
              disabled={archived}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="摘要（缺省由正文截取）"
              className="rounded-md border border-input bg-background px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-60"
            />
            <input
              aria-label="消息标识符"
              value={slug}
              disabled={archived}
              onChange={(event) => setSlug(event.target.value)}
              placeholder="消息标识符（缺省自动生成）"
              className="rounded-md border border-input bg-background px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-60"
            />
          </div>
        </details>
        {sendError && (
          <p role="alert" className="text-xs text-destructive-text">
            {sendError}
          </p>
        )}
      </form>
    </div>
  ) : null;

  if (messages.length === 0) {
    return (
      <div>
        {composer}
        <EmptyState
          icon={MessageSquare}
          title="暂无消息"
          description="成员发送消息后，这里会展示主题、发送者与接收者。"
        />
      </div>
    );
  }

  return (
    <div>
      {composer}
      <ul className="space-y-2" data-testid="workgroup-messages">
        {messages.map((message) => {
          const isExpanded = expanded.has(message.slug);
          const isLoading = loading.has(message.id);
          const error = errors[message.id];
          const bodyText = bodies[message.id];
          const unread = message.unreadForHuman && !isExpanded;

          return (
            <li
              key={message.id}
              data-testid={`workgroup-message-item-${message.slug}`}
              data-unread-for-human={message.unreadForHuman ? 'true' : 'false'}
              className={
                unread
                  ? 'overflow-hidden rounded-lg border border-primary/40 bg-primary/5'
                  : 'overflow-hidden rounded-lg border border-border bg-card'
              }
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
                  <span
                    data-testid={`workgroup-message-delivery-${message.slug}`}
                    title={deliveryHint(message.delivery)}
                    className={cn(
                      'shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium',
                      message.delivery === 'INTERRUPT'
                        ? 'bg-warning/15 text-warning-text'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {deliveryLabel(message.delivery)}
                  </span>
                  {message.unreadForHuman && (
                    <span
                      data-testid={`workgroup-message-unread-${message.slug}`}
                      className="size-1.5 shrink-0 rounded-full bg-primary"
                      aria-label="未读"
                    />
                  )}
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
                        onClick={() => void loadBody(message)}
                      >
                        重试
                      </button>
                    </div>
                  ) : (
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere break-words text-xs text-foreground">
                      {bodyText ?? ''}
                    </pre>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
