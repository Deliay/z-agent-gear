import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { History, RefreshCw, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import DiffView from '@/components/session/DiffView';
import {
  GET_WORKSPACE_BOT_MEMORY,
  GET_WORKSPACE_BOT_MEMORY_EVENTS,
  REVERT_WORKSPACE_BOT_MEMORY,
  UPDATE_WORKSPACE_BOT_MEMORY,
} from '@/graphql/bot';
import type {
  BotData,
  GetWorkspaceBotMemoryEventsQuery,
  GetWorkspaceBotMemoryQuery,
  RevertWorkspaceBotMemoryMutation,
  UpdateWorkspaceBotMemoryMutation,
  WorkspaceBotMemoryEventActionValue,
  WorkspaceBotMemoryEventData,
} from '@/graphql/types';
import { botErrorMessage, mapBotErrorMessage } from '@/lib/bot-error-messages';

const MEMORY_MAX_LENGTH = 200000;
const EVENT_PAGE_SIZE = 20;

const ACTION_LABELS: Record<WorkspaceBotMemoryEventActionValue, string> = {
  CREATE: '创建',
  UPDATE: '编辑',
  APPEND: '追加',
  REVERT: '回滚',
  DISTILL: '提炼',
};

const ACTION_VARIANTS: Record<
  WorkspaceBotMemoryEventActionValue,
  'primary' | 'secondary' | 'info' | 'warning' | 'success'
> = {
  CREATE: 'primary',
  UPDATE: 'secondary',
  APPEND: 'info',
  REVERT: 'warning',
  DISTILL: 'success',
};

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export interface WorkspaceBotMemoryPanelProps {
  bot: BotData;
  readOnly?: boolean;
  compact?: boolean;
}

/** 工作区 Bot 独立长期记忆：编辑、CAS 冲突、版本历史、Diff 对比与回滚。 */
export default function WorkspaceBotMemoryPanel({
  bot,
  readOnly = false,
  compact = false,
}: WorkspaceBotMemoryPanelProps) {
  const { data: memoryData, loading: memoryLoading, error: memoryError, refetch: refetchMemory } =
    useQuery<GetWorkspaceBotMemoryQuery>(GET_WORKSPACE_BOT_MEMORY, {
      variables: { botId: bot.id },
      fetchPolicy: 'cache-and-network',
    });

  const {
    data: eventsData,
    loading: eventsLoading,
    error: eventsError,
    refetch: refetchEvents,
    fetchMore,
  } = useQuery<GetWorkspaceBotMemoryEventsQuery>(GET_WORKSPACE_BOT_MEMORY_EVENTS, {
    variables: { botId: bot.id, limit: EVENT_PAGE_SIZE },
    fetchPolicy: 'cache-and-network',
  });

  const [updateMemory, updateState] = useMutation<UpdateWorkspaceBotMemoryMutation>(
    UPDATE_WORKSPACE_BOT_MEMORY,
  );
  const [revertMemory, revertState] = useMutation<RevertWorkspaceBotMemoryMutation>(
    REVERT_WORKSPACE_BOT_MEMORY,
  );

  const memory = memoryData?.workspaceBotMemory ?? null;
  const events = useMemo(
    () => eventsData?.workspaceBotMemoryEvents ?? [],
    [eventsData?.workspaceBotMemoryEvents],
  );
  const [draft, setDraft] = useState('');
  const [summary, setSummary] = useState('');
  const baselineVersionRef = useRef<number | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const draftDirtyRef = useRef(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<WorkspaceBotMemoryEventData | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<WorkspaceBotMemoryEventData | null>(null);
  const [olderEvents, setOlderEvents] = useState<WorkspaceBotMemoryEventData[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const initialEventsLoadedRef = useRef(false);
  const lastRequestedBeforeRef = useRef<string | null>(null);

  useEffect(() => {
    draftDirtyRef.current = draftDirty;
  }, [draftDirty]);

  useEffect(() => {
    if (!memory) return;
    const previous = baselineVersionRef.current;
    if (previous === null || (previous !== memory.version && !draftDirtyRef.current)) {
      setDraft(memory.contentMarkdown);
      setDraftDirty(false);
    }
    baselineVersionRef.current = memory.version;
  }, [memory]);

  // 仅首屏数据到达时依据首页长度初始化 hasMore；后续只按实际返回页长度更新（避免 olderEvents 变化反复置回 true）
  useEffect(() => {
    if (!eventsData || initialEventsLoadedRef.current) return;
    initialEventsLoadedRef.current = true;
    setHasMore(eventsData.workspaceBotMemoryEvents.length >= EVENT_PAGE_SIZE);
  }, [eventsData]);

  const previousBotIdRef = useRef(bot.id);
  useEffect(() => {
    if (previousBotIdRef.current === bot.id) return;
    previousBotIdRef.current = bot.id;
    setOlderEvents([]);
    setSelectedEvent(null);
    setRollbackTarget(null);
    setConflict(null);
    setActionError(null);
    setSummary('');
    setDraft('');
    setDraftDirty(false);
    draftDirtyRef.current = false;
    baselineVersionRef.current = null;
    initialEventsLoadedRef.current = false;
    lastRequestedBeforeRef.current = null;
    setHasMore(false);
    setLoadingMore(false);
  }, [bot.id]);

  const displayEvents = useMemo(() => {
    const seen = new Set(events.map((event) => event.id));
    return [...events, ...olderEvents.filter((event) => !seen.has(event.id))];
  }, [events, olderEvents]);

  const tooLarge = draft.length > MEMORY_MAX_LENGTH;
  const saving = updateState.loading;
  const reverting = revertState.loading;

  const handleRefresh = async () => {
    setConflict(null);
    setActionError(null);
    await Promise.all([refetchMemory(), refetchEvents()]);
  };

  const handleSave = async () => {
    if (!memory || readOnly || tooLarge || saving) return;
    setActionError(null);
    setConflict(null);
    try {
      await updateMemory({
        variables: {
          botId: bot.id,
          contentMarkdown: draft,
          summary: summary.trim() ? summary.trim() : null,
          expectedVersion: memory.version,
        },
      });
      await Promise.all([refetchMemory(), refetchEvents()]);
      setSummary('');
      setDraftDirty(false);
      toast.success('记忆已保存');
    } catch (error) {
      const raw = error instanceof Error ? error.message : '';
      if (raw.includes('MEMORY_VERSION_CONFLICT')) {
        setConflict('记忆已被更新，请刷新后重试');
      } else if (raw.includes('memory content too large')) {
        setActionError('记忆内容超过上限（200,000 字符）');
      } else {
        setActionError(botErrorMessage(error, '保存记忆失败，请重试'));
      }
    }
  };

  const handleRevert = async () => {
    if (!rollbackTarget || readOnly || reverting) return;
    const targetVersion = rollbackTarget.version;
    setActionError(null);
    try {
      const { data } = await revertMemory({
        variables: { botId: bot.id, targetVersion },
      });
      const payload = data?.revertWorkspaceBotMemory;
      if (payload) {
        // 立即以服务端返回的目标版本内容同步草稿与版本基线，避免 refetch 时序覆盖
        baselineVersionRef.current = payload.version;
        setDraft(payload.contentMarkdown);
        setDraftDirty(false);
        draftDirtyRef.current = false;
      } else {
        setDraftDirty(false);
        draftDirtyRef.current = false;
      }
      await Promise.all([refetchMemory(), refetchEvents()]);
      toast.success(`已回滚到版本 v${targetVersion}`);
      setRollbackTarget(null);
    } catch (error) {
      // 回滚失败保留未保存草稿与脏标记（刷新时不得静默覆盖）
      const raw =
        error instanceof Error
          ? error.message
          : typeof error === 'string'
            ? error
            : String((error as { message?: unknown })?.message ?? '');
      const mapped = mapBotErrorMessage(raw);
      setActionError(mapped ?? botErrorMessage(error, '回滚记忆失败，请重试'));
      setRollbackTarget(null);
    }
  };

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore || displayEvents.length === 0) return;
    const last = displayEvents[displayEvents.length - 1];
    if (!last || lastRequestedBeforeRef.current === last.id) return;
    lastRequestedBeforeRef.current = last.id;
    setLoadingMore(true);
    try {
      const result = await fetchMore({
        variables: { botId: bot.id, limit: EVENT_PAGE_SIZE, before: last.id },
      });
      const more = result.data?.workspaceBotMemoryEvents ?? [];
      setOlderEvents((previous) => {
        const known = new Set([...events.map((item) => item.id), ...previous.map((item) => item.id)]);
        return [...previous, ...more.filter((item) => !known.has(item.id))];
      });
      // 末页不足一页即无更多；游标已推进，下一页按新末项继续
      if (more.length < EVENT_PAGE_SIZE) {
        setHasMore(false);
      }
    } catch (error) {
      lastRequestedBeforeRef.current = null;
      toast.error(botErrorMessage(error, '加载历史版本失败，请重试'));
    } finally {
      setLoadingMore(false);
    }
  };

  if (memoryLoading && !memoryData) {
    return (
      <section data-testid="workspace-bot-memory-panel" className="min-w-0 p-4">
        <p className="text-sm text-muted-foreground">加载中…</p>
      </section>
    );
  }

  if (memoryError && !memoryData) {
    return (
      <section data-testid="workspace-bot-memory-panel" className="min-w-0 p-4" role="alert">
        <p className="text-sm text-destructive-text">记忆加载失败</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={() => void refetchMemory()}>
          重试
        </Button>
      </section>
    );
  }

  const currentContent = memory?.contentMarkdown ?? '';

  return (
    <section
      data-testid="workspace-bot-memory-panel"
      className={`min-w-0 space-y-5 ${compact ? 'p-3' : 'p-4'}`}
    >
      <div className="min-w-0 space-y-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">长期记忆</h2>
            <p className="text-xs text-muted-foreground">
              独立存储，可手工编辑、查看历史版本并回滚；每次写入生成新版本。
            </p>
          </div>
          {memory && (
            <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="primary" data-testid="memory-version" className="tabular-nums">
                v{memory.version}
              </Badge>
              <span className="tabular-nums" data-testid="memory-updated-at">
                {formatTime(memory.updatedAt)}
              </span>
            </div>
          )}
        </div>

        {readOnly && (
          <p
            data-testid="memory-readonly-notice"
            className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
          >
            全局工作区为只读状态，仅可查看记忆与历史版本，无法保存或回滚。
          </p>
        )}

        <Textarea
          aria-label="长期记忆内容"
          data-testid="memory-editor"
          value={draft}
          disabled={readOnly || saving}
          readOnly={readOnly}
          rows={compact ? 10 : 14}
          placeholder="记录跨会话沉淀的偏好、团队约定与排错经验（支持 Markdown）"
          onChange={(event) => {
            setDraft(event.target.value);
            setDraftDirty(event.target.value !== (memory?.contentMarkdown ?? ''));
          }}
        />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
          <span
            className={`tabular-nums ${tooLarge ? 'text-destructive-text' : 'text-muted-foreground'}`}
            data-testid="memory-char-count"
          >
            {draft.length} / {MEMORY_MAX_LENGTH}
          </span>
          {tooLarge && (
            <span role="alert" className="text-destructive-text">
              记忆正文超过 200,000 字符上限
            </span>
          )}
        </div>

        {conflict && (
          <div
            role="alert"
            data-testid="memory-conflict"
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
          >
            <span className="min-w-0 flex-1">{conflict}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="memory-refresh-button"
              onClick={() => void handleRefresh()}
            >
              <RefreshCw className="size-3.5" />
              刷新
            </Button>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            data-testid="memory-action-error"
            className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          >
            {actionError}
          </div>
        )}

        {!readOnly && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Input
              aria-label="本次变更摘要"
              data-testid="memory-summary-input"
              value={summary}
              disabled={saving}
              placeholder="变更摘要（可选）"
              onChange={(event) => setSummary(event.target.value)}
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              data-testid="memory-save-button"
              disabled={saving || tooLarge || !memory}
              onClick={() => void handleSave()}
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        )}
      </div>

      <div className="min-w-0 space-y-2 border-t border-border pt-4">
        <div className="flex min-w-0 items-center gap-2">
          <History className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">版本历史</h3>
          <span className="text-xs text-muted-foreground">（历史只追加、不可修改）</span>
        </div>

        {selectedEvent && memory && (
          <div className="min-w-0 space-y-2" data-testid="memory-version-diff">
            <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 truncate">
                对比：版本 v{selectedEvent.version} → 当前 v{memory.version}
              </span>
              <button
                type="button"
                className="shrink-0 underline hover:text-foreground"
                onClick={() => setSelectedEvent(null)}
              >
                关闭对比
              </button>
            </div>
            <DiffView
              oldText={selectedEvent.contentMarkdown}
              newText={memory.contentMarkdown ?? currentContent}
              filePath="MEMORY.md"
            />
          </div>
        )}

        {eventsError && !eventsData ? (
          <div className="flex items-center gap-2 text-xs text-destructive-text" role="alert">
            <span>历史版本加载失败</span>
            <button type="button" className="underline" onClick={() => void refetchEvents()}>
              重试
            </button>
          </div>
        ) : eventsLoading && !eventsData ? (
          <p className="text-xs text-muted-foreground">加载中…</p>
        ) : displayEvents.length === 0 ? (
          <p className="text-xs text-muted-foreground">暂无历史版本</p>
        ) : (
          <ul className="min-w-0 space-y-1.5" data-testid="memory-history-list">
            {displayEvents.map((event) => (
              <li
                key={event.id}
                data-testid={`memory-event-${event.version}`}
                className="min-w-0 rounded-lg border border-border bg-card p-2.5"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant={ACTION_VARIANTS[event.action]} size="sm" className="shrink-0">
                    {ACTION_LABELS[event.action]}
                  </Badge>
                  <span className="shrink-0 text-xs font-medium tabular-nums text-foreground">
                    v{event.version}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {event.actorName}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {formatTime(event.createdAt)}
                  </span>
                </div>
                {event.summary && (
                  <p className="mt-1 min-w-0 wrap-anywhere text-xs text-muted-foreground">
                    {event.summary}
                  </p>
                )}
                {event.sourceSessionId && (
                  <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                    来源会话：{event.sourceSessionId}
                  </p>
                )}
                <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid={`memory-event-view-${event.version}`}
                    onClick={() => setSelectedEvent(event)}
                  >
                    查看对比
                  </Button>
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`memory-event-rollback-${event.version}`}
                      disabled={reverting || event.version === memory?.version}
                      title={event.version === memory?.version ? '当前已是该版本' : '回滚到此版本'}
                      onClick={() => setRollbackTarget(event)}
                    >
                      <RotateCcw className="size-3.5" />
                      回滚到此版本
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {hasMore && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="memory-history-load-more"
            disabled={loadingMore}
            onClick={() => void handleLoadMore()}
          >
            {loadingMore ? '加载中…' : '加载更多历史版本'}
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRollbackTarget(null);
        }}
        title={`回滚到版本 v${rollbackTarget?.version ?? ''}？`}
        description="将以该历史版本内容生成一个新版本并记录回滚事件；中间历史不会丢失。"
        confirmLabel="确认回滚"
        loading={reverting}
        onConfirm={handleRevert}
      />
    </section>
  );
}
