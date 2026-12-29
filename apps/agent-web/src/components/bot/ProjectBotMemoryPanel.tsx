import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, BookOpen, Pencil, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import MarkdownContent from '@/components/session/MarkdownContent';
import ProjectBotWarning from '@/components/bot/ProjectBotWarning';
import {
  GET_BOT,
  GET_PROJECT_BOT_MEMORY,
  UPDATE_BOT,
  UPDATE_PROJECT_BOT_MEMORY,
} from '@/graphql/bot';
import type {
  BotData,
  GetProjectBotMemoryQuery,
  UpdateBotMutation,
  UpdateProjectBotMemoryMutation,
} from '@/graphql/types';
import { botErrorMessage } from '@/lib/bot-error-messages';
import { knowledgeBaseDocHref } from '@/lib/knowledge-base-path';
import { projectBotKnowledgeBaseId } from '@/lib/repo-knowledge-base';

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export interface ProjectBotMemoryPanelProps {
  bot: BotData;
  readOnly?: boolean;
  compact?: boolean;
}

/** 项目 Bot 仓库人设与记忆：在线编辑、sha 防覆盖、离线只读快照与 Git 提示。 */
export default function ProjectBotMemoryPanel({
  bot,
  readOnly = false,
  compact = false,
}: ProjectBotMemoryPanelProps) {
  const navigate = useNavigate();
  const {
    data: memoryData,
    loading: memoryLoading,
    error: memoryError,
    refetch: refetchMemory,
  } = useQuery<GetProjectBotMemoryQuery>(GET_PROJECT_BOT_MEMORY, {
    variables: { botId: bot.id },
    fetchPolicy: 'cache-and-network',
  });

  const [updateProjectMemory, updateMemoryState] = useMutation<UpdateProjectBotMemoryMutation>(
    UPDATE_PROJECT_BOT_MEMORY,
  );
  const [updateBotMutation, updateBotState] = useMutation<UpdateBotMutation>(UPDATE_BOT);

  const memory = memoryData?.projectBotMemory ?? null;
  const offline = Boolean(memory?.isOfflineSnapshot) || bot.controllerOnline === false;
  const writeDisabled = readOnly || offline;

  const [editingSoul, setEditingSoul] = useState(false);
  const [soulDraft, setSoulDraft] = useState(bot.soulMarkdown ?? '');
  const [soulDirty, setSoulDirty] = useState(false);
  const soulDirtyRef = useRef(false);
  const [soulAck, setSoulAck] = useState(false);
  const [editingMemory, setEditingMemory] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [memoryDirty, setMemoryDirty] = useState(false);
  const memoryDirtyRef = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);

  useEffect(() => {
    setEditingSoul(false);
    setSoulDirty(false);
    soulDirtyRef.current = false;
    setSoulAck(false);
    setEditingMemory(false);
    setMemoryDraft('');
    setMemoryDirty(false);
    memoryDirtyRef.current = false;
    setNotice(null);
    setActionError(null);
    setConflict(null);
  }, [bot.id]);

  useEffect(() => {
    soulDirtyRef.current = soulDirty;
  }, [soulDirty]);

  // 后台刷新/Cache 更新时仅同步未处于脏编辑态的 SOUL 草稿，避免覆盖用户输入
  useEffect(() => {
    if (!editingSoul || !soulDirtyRef.current) {
      setSoulDraft(bot.soulMarkdown ?? '');
      if (!editingSoul) setSoulDirty(false);
    }
  }, [bot.soulMarkdown, editingSoul]);

  useEffect(() => {
    memoryDirtyRef.current = memoryDirty;
  }, [memoryDirty]);

  useEffect(() => {
    if (!memory) return;
    if (!memoryDirtyRef.current) {
      setMemoryDraft(memory.contentMarkdown);
      setMemoryDirty(false);
    }
  }, [memory]);

  const savingSoul = updateBotState.loading;
  const savingMemory = updateMemoryState.loading;
  const kbHref =
    bot.workingDirectoryId
      ? knowledgeBaseDocHref(projectBotKnowledgeBaseId(bot.workingDirectoryId, bot.slug), '/SOUL.md')
      : null;

  const handleRefresh = async () => {
    setConflict(null);
    setActionError(null);
    await refetchMemory();
  };

  const handleSaveSoul = async () => {
    if (writeDisabled || savingSoul || !soulAck) return;
    setActionError(null);
    try {
      await updateBotMutation({
        variables: {
          id: bot.id,
          input: {
            soulMarkdown: soulDraft,
            repoWriteAcknowledged: true,
          },
        },
        refetchQueries: [{ query: GET_BOT, variables: { id: bot.id } }],
      });
      setEditingSoul(false);
      setSoulDirty(false);
      soulDirtyRef.current = false;
      setSoulAck(false);
      setNotice(`已写入仓库 .zag/bots/${bot.slug}/SOUL.md，请视需要自行提交到 Git`);
      toast.success('人设已写入仓库');
    } catch (error) {
      setActionError(botErrorMessage(error, '保存人设失败，请重试'));
    }
  };

  const handleSaveMemory = async () => {
    if (writeDisabled || savingMemory) return;
    setActionError(null);
    setConflict(null);
    try {
      const { data } = await updateProjectMemory({
        variables: {
          botId: bot.id,
          contentMarkdown: memoryDraft,
          expectedSha256: memory?.sha256 ?? null,
        },
      });
      const payload = data?.updateProjectBotMemory;
      await refetchMemory();
      setEditingMemory(false);
      setMemoryDirty(false);
      setNotice(
        payload?.notice ||
          `已写入仓库 .zag/bots/${bot.slug}/MEMORY.md，请视需要自行提交到 Git`,
      );
      toast.success('记忆已写入仓库');
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error ?? '');
      if (raw.includes('MEMORY_VERSION_CONFLICT') || raw.includes('sha256_mismatch')) {
        setConflict('记忆文件已被更新，请刷新后重试');
      } else {
        setActionError(botErrorMessage(error, '保存记忆失败，请重试'));
      }
    }
  };

  if (memoryLoading && !memoryData) {
    return (
      <section data-testid="project-bot-memory-panel" className="min-w-0 p-4">
        <p className="text-sm text-muted-foreground">加载中…</p>
      </section>
    );
  }

  if (memoryError && !memoryData) {
    return (
      <section data-testid="project-bot-memory-panel" className="min-w-0 p-4" role="alert">
        <p className="text-sm text-destructive-text">项目 Bot 记忆加载失败</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={() => void refetchMemory()}>
          重试
        </Button>
      </section>
    );
  }

  return (
    <section
      data-testid="project-bot-memory-panel"
      className={`min-w-0 space-y-5 ${compact ? 'p-3' : 'p-4'}`}
    >
      {offline && (
        <div
          role="status"
          data-testid="project-bot-offline-banner"
          className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/30 border-l-4 border-l-warning bg-warning/10 px-3 py-2 text-sm text-warning-text"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">控制器离线，展示最近同步内容</p>
            <p className="text-xs text-muted-foreground">
              离线期间仅展示只读快照，编辑、保存与沉淀写入已禁用；控制器重新上线后可读取最新文件。
            </p>
          </div>
        </div>
      )}

      {readOnly && (
        <p
          data-testid="project-bot-readonly-notice"
          className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
        >
          全局工作区为只读状态，仅可查看项目 Bot 内容，无法编辑或保存。
        </p>
      )}

      {notice && (
        <div
          role="status"
          data-testid="project-bot-notice"
          className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-success-text"
        >
          {notice}
        </div>
      )}

      {conflict && (
        <div
          role="alert"
          data-testid="project-bot-conflict"
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
        >
          <span className="min-w-0 flex-1">{conflict}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="project-bot-refresh-button"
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
          data-testid="project-bot-error"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
        >
          {actionError}
        </div>
      )}

      <div className="min-w-0 space-y-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold text-foreground">
              <span>人设（SOUL）</span>
              <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                .zag/bots/{bot.slug}/SOUL.md
              </code>
            </h2>
            <p className="text-xs text-muted-foreground" data-testid="project-bot-soul-synced-at">
              最近同步：<span className="tabular-nums">{formatTime(bot.soulSyncedAt)}</span>
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {kbHref && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="project-bot-open-kb"
                onClick={() => navigate(kbHref)}
              >
                <BookOpen className="size-3.5" />
                在知识库中查看
              </Button>
            )}
            {!editingSoul && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="project-bot-edit-soul"
                disabled={writeDisabled || savingSoul}
                onClick={() => {
                  setSoulDraft(bot.soulMarkdown ?? '');
                  setSoulDirty(false);
                  setSoulAck(false);
                  setEditingSoul(true);
                }}
              >
                <Pencil className="size-3.5" />
                编辑人设
              </Button>
            )}
          </div>
        </div>

        {editingSoul ? (
          <div className="min-w-0 space-y-3">
            <ProjectBotWarning
              acknowledged={soulAck}
              onAcknowledgedChange={setSoulAck}
              readOnly={writeDisabled}
              compact
            />
            <Textarea
              aria-label="项目 Bot 人设内容"
              data-testid="project-bot-soul-editor"
              value={soulDraft}
              disabled={writeDisabled || savingSoul}
              rows={compact ? 8 : 12}
              onChange={(event) => {
                setSoulDraft(event.target.value);
                setSoulDirty(event.target.value !== (bot.soulMarkdown ?? ''));
                setSoulAck(false);
              }}
            />
            <div className="flex min-w-0 items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingSoul}
                onClick={() => {
                  setEditingSoul(false);
                  setSoulDraft(bot.soulMarkdown ?? '');
                  setSoulDirty(false);
                  soulDirtyRef.current = false;
                  setSoulAck(false);
                }}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="project-bot-save-soul"
                disabled={writeDisabled || savingSoul || !soulAck}
                onClick={() => void handleSaveSoul()}
              >
                {savingSoul ? '保存中…' : '保存人设'}
              </Button>
            </div>
          </div>
        ) : (
          <div
            className="min-w-0 overflow-auto rounded-lg border border-border bg-card p-3 text-sm"
            data-testid="project-bot-soul-view"
          >
            {bot.soulMarkdown?.trim() ? (
              <MarkdownContent content={bot.soulMarkdown} />
            ) : (
              <p className="text-xs text-muted-foreground">暂无人设内容</p>
            )}
          </div>
        )}
      </div>

      <div className="min-w-0 space-y-2 border-t border-border pt-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex min-w-0 flex-wrap items-center gap-2 text-base font-semibold text-foreground">
              <span>长期记忆（MEMORY）</span>
              <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                .zag/bots/{bot.slug}/MEMORY.md
              </code>
            </h2>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>
                最近同步：<span className="tabular-nums">{formatTime(memory?.syncedAt)}</span>
              </span>
              {memory?.sha256 && (
                <span className="min-w-0 truncate font-mono" title={memory.sha256}>
                  sha256: {memory.sha256.slice(0, 12)}…
                </span>
              )}
              {offline && <Badge variant="warning">只读快照</Badge>}
            </div>
          </div>
          {!editingMemory && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="project-bot-edit-memory"
              disabled={writeDisabled || savingMemory}
              onClick={() => setEditingMemory(true)}
            >
              <Pencil className="size-3.5" />
              编辑记忆
            </Button>
          )}
        </div>

        {editingMemory ? (
          <div className="min-w-0 space-y-2">
            <Textarea
              aria-label="项目 Bot 记忆内容"
              data-testid="project-bot-memory-editor"
              value={memoryDraft}
              disabled={writeDisabled || savingMemory}
              rows={compact ? 10 : 14}
              onChange={(event) => {
                setMemoryDraft(event.target.value);
                setMemoryDirty(event.target.value !== (memory?.contentMarkdown ?? ''));
              }}
            />
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <span className="text-xs tabular-nums text-muted-foreground">
                {memoryDraft.length} 字符
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingMemory}
                  onClick={() => {
                    setEditingMemory(false);
                    setMemoryDraft(memory?.contentMarkdown ?? '');
                    setMemoryDirty(false);
                  }}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-testid="project-bot-save-memory"
                  disabled={writeDisabled || savingMemory}
                  onClick={() => void handleSaveMemory()}
                >
                  {savingMemory ? '保存中…' : '保存记忆'}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div
            className="min-w-0 overflow-auto rounded-lg border border-border bg-card p-3 text-sm"
            data-testid="project-bot-memory-view"
          >
            {memory?.contentMarkdown?.trim() ? (
              <MarkdownContent content={memory.contentMarkdown} />
            ) : (
              <p className="text-xs text-muted-foreground">暂无记忆内容</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
