import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApolloClient, useLazyQuery, useMutation } from '@apollo/client/react';
import { ChevronDown, ChevronRight, MessageSquare, Send } from 'lucide-react';
import { toast } from 'sonner';
import {
  GET_WORKGROUP,
  GET_WORKGROUP_MESSAGE_BODY,
  GET_WORKGROUP_SUMMARIES,
  MARK_WORKGROUP_MESSAGES_READ,
  SEND_WORKGROUP_MESSAGE,
  type GetWorkgroupMessageBodyQuery,
  type MarkWorkgroupMessagesReadMutation,
  type SendWorkgroupMessageMutation,
  type WorkgroupMemberData,
  type WorkgroupMessageData,
  type WorkgroupMessageDelivery,
} from '@/graphql/workgroup';
import { formatDateTime } from '@/lib/format';
import {
  DELIVERY_OPTIONS,
  deliveryHint,
  deliveryLabel,
  normalizeDeliveryDraft,
} from '@/lib/workgroup-message';
import {
  filterAndSortMessages,
  inactiveMemberLabel,
  partitionReceivers,
  receiversSummary,
  resolveDefaultReceivers,
  type WorkgroupMessageOrder,
} from '@/lib/workgroup-messages';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface WorkgroupMessagesTabProps {
  messages: WorkgroupMessageData[];
  /** 工作组 id（提供后展示「发送消息」表单，人类仅填正文即可） */
  workgroupId?: string;
  /** 可选的接收者（默认 @orchestrator） */
  members?: WorkgroupMemberData[];
  /** 发送 / 标记已读成功后回调（供页面刷新缓存） */
  onSent?: () => void;
  /** 工作组已归档：发送表单整块禁用，历史消息只读回看（#648 功能点 3） */
  archived?: boolean;
  /** 当前 @人类 未读消息数（#765：驱动「全部标为已读」可用态） */
  unreadForHuman?: number;
  /**
   * 正文加载器（可注入，测试用）。缺省经 Apollo `useLazyQuery` 懒加载
   * `workgroupMessageBody(id)`（契约：列表不含正文）。
   */
  onLoadBody?: (messageId: string) => Promise<string>;
}

/**
 * Messages 页签：消息元数据列表 + 点击展开按需取正文 + 人类发送表单。
 *
 * #765 交互升级：
 * - 接收者多选（活跃可投递 / 创建中禁用 / 失效成员折叠且不可选），@all 与具体成员互斥；
 * - `Ctrl/Cmd + Enter` 快捷发送；一键全部已读；
 * - 仅看未读 / 按成员筛选 / 最新在前切换（本地派生，不改服务端顺序）。
 */
export default function WorkgroupMessagesTab({
  messages,
  workgroupId,
  members = [],
  onSent,
  archived = false,
  unreadForHuman = 0,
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
  /**
   * 接收者选择：`null` = 跟随默认（@orchestrator 或首个活跃成员）。
   * 显式数组用于多选；空数组仅出现在「无任何活跃成员」时（禁止发送）。
   */
  const [selectedReceivers, setSelectedReceivers] = useState<string[] | null>(null);
  const [receiverPanelOpen, setReceiverPanelOpen] = useState(false);
  const [inactiveOpen, setInactiveOpen] = useState(false);
  const receiverPanelRef = useRef<HTMLDivElement | null>(null);
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [slug, setSlug] = useState('');
  /** 投递方式：默认普通（回合结束后送达），紧急需显式切换 */
  const [delivery, setDelivery] = useState<WorkgroupMessageDelivery>('QUEUE');
  const [sendError, setSendError] = useState<string | null>(null);

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [memberFilter, setMemberFilter] = useState('');
  const [order, setOrder] = useState<WorkgroupMessageOrder>('newest');

  const partition = useMemo(() => partitionReceivers(members), [members]);
  const defaultReceivers = useMemo(() => resolveDefaultReceivers(members), [members]);
  /**
   * 生效接收者（随成员状态实时收敛，PRD 功能点 4 / §3.5）：
   * - `null`（跟随默认）→ 默认接收者（由当前可投递成员派生）；
   * - `@all` 仅在存在可投递成员时有效；
   * - 显式选择过滤掉已失效/创建中的 slug；过滤后为空且有可投递成员时回退默认，
   *   否则置空并禁止发送（避免空数组被服务端解释为全员广播）。
   */
  const selectableSlugs = useMemo(
    () => new Set(partition.selectable.map((member) => member.slug)),
    [partition.selectable],
  );
  const receivers = useMemo(() => {
    if (selectedReceivers === null) return defaultReceivers;
    if (selectedReceivers.includes('@all')) {
      return partition.selectable.length > 0 ? ['@all'] : [];
    }
    const active = selectedReceivers.filter((slug) => selectableSlugs.has(slug));
    if (active.length > 0) return active;
    return defaultReceivers;
  }, [selectedReceivers, defaultReceivers, partition.selectable.length, selectableSlugs]);
  const noReceivers = receivers.length === 0;

  // 接收者浮层可访问性：Escape 与点击外部关闭（键盘可达，aria-expanded 同步）
  useEffect(() => {
    if (!receiverPanelOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (receiverPanelRef.current && !receiverPanelRef.current.contains(event.target as Node)) {
        setReceiverPanelOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setReceiverPanelOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [receiverPanelOpen]);

  const visibleMessages = useMemo(
    () =>
      filterAndSortMessages(messages, {
        unreadOnly,
        memberSlug: memberFilter || null,
        order,
      }),
    [messages, unreadOnly, memberFilter, order],
  );

  const [sendMessage, { loading: sending }] = useMutation<SendWorkgroupMessageMutation>(
    SEND_WORKGROUP_MESSAGE,
  );
  const [markAllRead, { loading: marking }] = useMutation<MarkWorkgroupMessagesReadMutation>(
    MARK_WORKGROUP_MESSAGES_READ,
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

  /** @all 与具体成员互斥：选择广播清空具体成员，反之亦然 */
  const handleToggleBroadcast = () => {
    if (receivers.includes('@all')) {
      setSelectedReceivers(null);
      return;
    }
    setSelectedReceivers(['@all']);
  };

  const handleToggleReceiver = (slugValue: string) => {
    const current = receivers.filter((receiver) => receiver !== '@all');
    const next = current.includes(slugValue)
      ? current.filter((receiver) => receiver !== slugValue)
      : [...current, slugValue];
    // 全部取消且存在可选成员时回退默认接收者；无活跃成员时保持空（禁止发送）
    if (next.length === 0 && partition.selectable.length > 0) {
      setSelectedReceivers(null);
    } else {
      setSelectedReceivers(next);
    }
  };

  const handleSend = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (archived || !workgroupId || body.trim() === '' || sending || noReceivers) return;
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
      // 发送后回到安全默认（普通），接收者恢复默认
      setDelivery('QUEUE');
      setSelectedReceivers(null);
      refreshUnread();
      onSent?.();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '发送失败，请重试');
    }
  };

  const handleComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // IME 组合态优先：中文输入法候选期间 Ctrl/Cmd+Enter 不得误发送
    if (event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSend();
    }
  };

  const handleMarkAllRead = async () => {
    if (!workgroupId || marking || unreadForHuman === 0) return;
    try {
      const { data } = await markAllRead({ variables: { id: workgroupId } });
      const marked = data?.markWorkgroupMessagesRead.markedCount ?? 0;
      toast.success(
        marked > 0 ? `已标记 ${marked} 条为已读` : '没有新的未读消息',
      );
      refreshUnread();
      onSent?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标记已读失败，请重试');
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
          onKeyDown={handleComposerKeyDown}
          placeholder={
            archived ? '工作组已归档，无法发送消息' : '输入消息正文（默认发给 @orchestrator）'
          }
          className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          required
        />
        <p data-testid="workgroup-shortcut-hint" className="text-xs text-muted-foreground">
          发送 Ctrl/Cmd + Enter（普通 Enter 换行）
        </p>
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
        <div
          ref={receiverPanelRef}
          className="relative flex min-w-0 flex-wrap items-center gap-2 text-xs"
        >
          <span className="shrink-0 text-muted-foreground">接收者</span>
          <button
            type="button"
            aria-label="接收者"
            data-testid="workgroup-receiver-toggle"
            aria-expanded={receiverPanelOpen}
            disabled={archived}
            onClick={() => setReceiverPanelOpen((prev) => !prev)}
            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="min-w-0 truncate">{receiversSummary(receivers)}</span>
            <ChevronDown className="size-3.5 shrink-0" />
          </button>
          {noReceivers && (
            <span className="min-w-0 text-warning-text">暂无可用接收者，无法发送</span>
          )}
          {receiverPanelOpen && !archived && (
            <div
              data-testid="workgroup-receiver-panel"
              className="absolute left-0 top-full z-20 mt-1 max-h-72 w-72 max-w-full overflow-y-auto rounded-md border border-border bg-card p-2 shadow-lg"
            >
              <label className="flex min-w-0 items-center gap-2 rounded px-1 py-1 text-xs hover:bg-accent/40">
                <input
                  type="checkbox"
                  data-testid="workgroup-receiver-option-@all"
                  checked={receivers.includes('@all')}
                  disabled={partition.selectable.length === 0}
                  onChange={handleToggleBroadcast}
                  className="size-3.5 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <span className="min-w-0 truncate font-medium text-foreground">@all（全员广播）</span>
              </label>

              {partition.selectable.length > 0 && (
                <div className="mt-1 space-y-0.5 border-t border-border pt-1">
                  {partition.selectable.map((member) => (
                    <label
                      key={member.id}
                      className="flex min-w-0 items-center gap-2 rounded px-1 py-1 text-xs hover:bg-accent/40"
                    >
                      <input
                        type="checkbox"
                        data-testid={`workgroup-receiver-option-${member.slug}`}
                        checked={receivers.includes(member.slug)}
                        onChange={() => handleToggleReceiver(member.slug)}
                        className="size-3.5 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      />
                      <span className="min-w-0 truncate text-foreground">@{member.slug}</span>
                      <span className="min-w-0 truncate text-muted-foreground">
                        {member.subject || member.slug}
                      </span>
                    </label>
                  ))}
                </div>
              )}

              {partition.creating.length > 0 && (
                <div className="mt-1 space-y-0.5 border-t border-border pt-1">
                  {partition.creating.map((member) => (
                    <label
                      key={member.id}
                      data-testid={`workgroup-receiver-creating-${member.slug}`}
                      className="flex min-w-0 items-center gap-2 rounded px-1 py-1 text-xs text-muted-foreground opacity-70"
                    >
                      <input
                        type="checkbox"
                        checked={false}
                        disabled
                        readOnly
                        className="size-3.5 shrink-0"
                      />
                      <span className="min-w-0 truncate">@{member.slug}</span>
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5">创建中</span>
                    </label>
                  ))}
                </div>
              )}

              {partition.inactive.length > 0 && (
                <div className="mt-1 border-t border-border pt-1">
                  <button
                    type="button"
                    data-testid="workgroup-receiver-inactive-toggle"
                    aria-expanded={inactiveOpen}
                    onClick={() => setInactiveOpen((prev) => !prev)}
                    className="flex w-full min-w-0 items-center gap-1 rounded px-1 py-1 text-left text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {inactiveOpen ? (
                      <ChevronDown className="size-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0" />
                    )}
                    失效成员（<span className="tabular-nums">{partition.inactive.length}</span>）
                  </button>
                  {inactiveOpen && (
                    <div className="mt-0.5 space-y-0.5">
                      {partition.inactive.map((member) => (
                        <label
                          key={member.id}
                          data-testid={`workgroup-receiver-inactive-${member.slug}`}
                          className="flex min-w-0 items-center gap-2 rounded px-1 py-1 text-xs text-muted-foreground opacity-70"
                        >
                          <input
                            type="checkbox"
                            checked={false}
                            disabled
                            readOnly
                            className="size-3.5 shrink-0"
                          />
                          <span className="min-w-0 truncate">@{member.slug}</span>
                          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5">
                            {inactiveMemberLabel(member)}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <Button
            type="submit"
            size="sm"
            disabled={archived || body.trim() === '' || sending || noReceivers}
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

  const toolbar = (
    <div
      data-testid="workgroup-messages-toolbar"
      className="mb-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs"
    >
      <label className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <input
          type="checkbox"
          data-testid="workgroup-message-filter-unread"
          checked={unreadOnly}
          onChange={(event) => setUnreadOnly(event.target.checked)}
          className="size-3.5 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        仅看未读
      </label>
      <label className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
        按成员
        <select
          aria-label="按成员筛选"
          data-testid="workgroup-message-filter-member"
          value={memberFilter}
          onChange={(event) => setMemberFilter(event.target.value)}
          className="max-w-[140px] rounded-md border border-input bg-background px-2 py-1 text-xs"
        >
          <option value="">全部成员</option>
          {members.map((member) => (
            <option key={member.id} value={member.slug}>
              @{member.slug}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        data-testid="workgroup-message-order-toggle"
        aria-label="切换消息排序"
        onClick={() => setOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
        className="rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {order === 'newest' ? '最新在前' : '最早在前'}
      </button>
      {workgroupId && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="workgroup-mark-all-read"
          disabled={unreadForHuman === 0 || marking}
          onClick={() => void handleMarkAllRead()}
        >
          {marking ? '标记中…' : '全部标为已读'}
        </Button>
      )}
    </div>
  );

  if (messages.length === 0) {
    return (
      <div>
        {composer}
        {toolbar}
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
      {toolbar}
      {visibleMessages.length === 0 ? (
        <p
          data-testid="workgroup-messages-filtered-empty"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          当前筛选条件下没有消息。
        </p>
      ) : (
        <ul className="space-y-2" data-testid="workgroup-messages">
          {visibleMessages.map((message) => {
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
      )}
    </div>
  );
}
