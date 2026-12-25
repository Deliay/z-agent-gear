import { BookOpen, Bot as BotIcon, Pencil, Play, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { BotData, BotToolGroupMetaData } from '@/graphql/types';
import { isImageAvatar } from '@/lib/bot-avatar';

export interface BotDetailHeaderProps {
  bot: BotData;
  readOnly?: boolean;
  deleting?: boolean;
  onStartChat: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenKnowledgeBase?: () => void;
  /** 工具组元数据（用于将 enabledToolGroups 展示为可读名称） */
  toolGroups?: BotToolGroupMetaData[];
  /** 默认模型展示名（GET_MODELS 解析；缺省回退 defaultModelId） */
  defaultModelName?: string | null;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '未同步';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

/** 详情页顶栏：Bot 身份/徽标/绑定项目（含离线与同步时间）/主要操作。 */
export default function BotDetailHeader({
  bot,
  readOnly = false,
  deleting = false,
  onStartChat,
  onEdit,
  onDelete,
  onOpenKnowledgeBase,
  toolGroups = [],
  defaultModelName = null,
}: BotDetailHeaderProps) {
  const projectOffline = bot.scope === 'PROJECT' && bot.controllerOnline === false;
  const toolGroupLabels = bot.enabledToolGroups.map(
    (key) => toolGroups.find((group) => group.key === key)?.label ?? key,
  );
  const startDisabled = readOnly && bot.scope === 'PROJECT';

  return (
    <header
      data-testid="bot-detail-header"
      className="min-w-0 space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          {isImageAvatar(bot.avatar) ? (
            <img
              src={bot.avatar}
              alt=""
              aria-hidden="true"
              className="size-11 shrink-0 rounded-full object-cover"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary"
            >
              <BotIcon className="size-5" />
            </span>
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="min-w-0 wrap-anywhere text-xl font-semibold text-foreground">
                {bot.name}
              </h1>
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                @{bot.slug}
              </span>
              <Badge variant={bot.scope === 'PROJECT' ? 'info' : 'secondary'}>
                {bot.scope === 'PROJECT' ? '项目 Bot' : '工作区 Bot'}
              </Badge>
              <Badge variant={bot.runtimeMode === 'HOSTED' ? 'primary' : 'outline'}>
                {bot.runtimeMode === 'HOSTED' ? '服务端托管' : '控制器运行'}
              </Badge>
              {projectOffline && <Badge variant="warning">控制器离线</Badge>}
            </div>
            {bot.description && (
              <p className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
                {bot.description}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              更新时间：
              <span className="tabular-nums">{formatTime(bot.updatedAt)}</span>
            </p>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            data-testid="bot-start-chat"
            disabled={startDisabled}
            title={startDisabled ? '全局工作区为只读状态，无法发起项目 Bot 会话' : undefined}
            onClick={onStartChat}
          >
            <Play className="size-3.5" />
            开始对话
          </Button>
          {!readOnly && (
            <>
              <Button
                type="button"
                variant="outline"
                data-testid="bot-edit-config"
                onClick={onEdit}
              >
                <Pencil className="size-3.5" />
                编辑配置
              </Button>
              <Button
                type="button"
                variant="destructive"
                data-testid="bot-delete-button"
                disabled={deleting}
                onClick={onDelete}
              >
                <Trash2 className="size-3.5" />
                {deleting ? '删除中…' : '删除'}
              </Button>
            </>
          )}
        </div>
      </div>

      {bot.scope === 'PROJECT' && (
        <div
          data-testid="bot-project-binding"
          className="min-w-0 rounded-md border border-border bg-muted/30 p-3 text-sm"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <div className="min-w-0">
              <span className="text-xs text-muted-foreground">绑定项目：</span>
              <span className="min-w-0 wrap-anywhere font-medium text-foreground">
                {bot.controllerName ?? bot.controllerId ?? '未知控制器'} ·{' '}
                {bot.workingDirectoryName ?? bot.workingDirectoryId ?? '未知工作目录'}
              </span>
            </div>
            <div className="text-xs text-muted-foreground">
              控制器状态：
              <span className={projectOffline ? 'text-warning-text' : 'text-success-text'}>
                {bot.controllerOnline === false ? '离线' : '在线'}
              </span>
            </div>
            <div className="text-xs text-muted-foreground">
              SOUL 同步：<span className="tabular-nums">{formatTime(bot.soulSyncedAt)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              MEMORY 同步：<span className="tabular-nums">{formatTime(bot.memorySyncedAt)}</span>
            </div>
            {onOpenKnowledgeBase && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="bot-open-knowledge-base"
                onClick={onOpenKnowledgeBase}
              >
                <BookOpen className="size-3.5" />
                在知识库中查看
              </Button>
            )}
          </div>
        </div>
      )}

      {readOnly && (
        <p
          data-testid="bot-detail-readonly-notice"
          className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
        >
          全局工作区为只读状态：可查看 Bot 配置与记忆，但无法编辑、删除或沉淀写入。
        </p>
      )}

      <section
        data-testid="bot-config-summary"
        className="min-w-0 space-y-2 rounded-md border border-border bg-muted/30 p-3"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <div className="min-w-0" data-testid="bot-default-harness">
            默认 Harness：
            <span className="font-medium text-foreground">
              {bot.defaultHarnessKey || '使用默认 Harness'}
            </span>
          </div>
          <div className="min-w-0" data-testid="bot-default-model">
            默认模型：
            <span className="font-medium text-foreground">
              {defaultModelName || bot.defaultModelId || '使用默认模型'}
            </span>
          </div>
          <div className="min-w-0" data-testid="bot-default-mode">
            默认模式：
            <span className="font-medium text-foreground">
              {bot.defaultModeId || '使用默认模式'}
            </span>
          </div>
          <div className="min-w-0" data-testid="bot-auto-distill-status">
            自动沉淀记忆：
            <span className="font-medium text-foreground">
              {bot.autoDistillMemory ? '已开启' : '已关闭'}
            </span>
          </div>
          {bot.scope === 'PROJECT' && (
            <div className="min-w-0" data-testid="bot-auto-wake-status">
              自动唤醒云电脑：
              <span className="font-medium text-foreground">
                {bot.autoWakeCloudHost ? '已开启' : '已关闭'}
              </span>
            </div>
          )}
        </div>
        <div className="min-w-0 space-y-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>启用工具组</span>
            <span
              data-testid="bot-tool-group-count"
              className="rounded-full bg-muted px-1.5 py-0.5 font-medium tabular-nums text-muted-foreground"
            >
              {bot.enabledToolGroups.length}
            </span>
          </div>
          {toolGroupLabels.length > 0 ? (
            <div className="flex min-w-0 flex-wrap gap-1.5" data-testid="bot-tool-group-summary">
              {bot.enabledToolGroups.map((key, index) => (
                <Badge key={key} variant="secondary" size="sm" className="px-1.5 text-xs">
                  {toolGroupLabels[index]}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">未启用工具组</p>
          )}
        </div>
      </section>
    </header>
  );
}
