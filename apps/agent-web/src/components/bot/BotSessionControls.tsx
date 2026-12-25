import { useState } from 'react';
import { Bot as BotIcon, ChevronDown, Plus, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import BotMemoryDrawer from '@/components/bot/BotMemoryDrawer';
import BotDistillDialog from '@/components/bot/BotDistillDialog';
import type { BotData } from '@/graphql/types';
import { isImageAvatar } from '@/lib/bot-avatar';

export interface BotSessionControlsProps {
  bot: BotData;
  sessionId: string;
  /** 工作区只读（全局工作区 developer）：可查看记忆，不可编辑/沉淀 */
  readOnly?: boolean;
  /** 新建 Bot 会话（BotChatPage 注入） */
  onNewSession?: () => void;
  newSessionStarting?: boolean;
  /** 发送前准备/云电脑唤醒进度提示（BotChatPage 注入） */
  preparingLabel?: string | null;
}

/** Bot 对话顶栏集成：Bot 身份徽标 + 记忆抽屉 + 沉淀弹窗 + 项目绑定信息。 */
export default function BotSessionControls({
  bot,
  sessionId,
  readOnly = false,
  onNewSession,
  newSessionStarting = false,
  preparingLabel = null,
}: BotSessionControlsProps) {
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [distillOpen, setDistillOpen] = useState(false);

  const projectOffline = bot.scope === 'PROJECT' && bot.controllerOnline === false;
  const distillDisabled = readOnly || projectOffline;
  const distillTitle = readOnly
    ? '全局工作区为只读状态，无法沉淀写入记忆'
    : projectOffline
      ? '控制器离线，无法沉淀写入项目仓库记忆'
      : '从当前会话提炼并沉淀到长期记忆';

  return (
    <div
      data-testid="bot-session-controls"
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    >
      {isImageAvatar(bot.avatar) ? (
        <img
          src={bot.avatar}
          alt=""
          aria-hidden="true"
          className="size-5 shrink-0 rounded-full object-cover"
        />
      ) : (
        <BotIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
      )}
      <span
        className="min-w-0 max-w-36 truncate text-sm font-medium text-foreground"
        data-testid="bot-session-name"
      >
        {bot.name}
      </span>
      <Badge
        variant={bot.scope === 'PROJECT' ? 'info' : 'secondary'}
        size="sm"
        data-testid="bot-scope-badge"
        className="shrink-0 px-1.5 text-xs"
      >
        {bot.scope === 'PROJECT' ? '项目 Bot' : '工作区 Bot'}
      </Badge>
      <Badge
        variant={bot.runtimeMode === 'HOSTED' ? 'primary' : 'outline'}
        size="sm"
        data-testid="bot-runtime-badge"
        className="shrink-0 px-1.5 text-xs"
      >
        {bot.runtimeMode === 'HOSTED' ? '服务端托管' : '控制器运行'}
      </Badge>
      {bot.scope === 'PROJECT' && (
        <details
          className="min-w-0 text-xs text-muted-foreground"
          data-testid="bot-binding-details"
        >
          <summary className="flex cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="max-w-40 truncate">绑定项目</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
          </summary>
          <div className="mt-1 min-w-0 rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-sm">
            <p className="min-w-0 wrap-anywhere">
              {bot.controllerName ?? bot.controllerId ?? '未知控制器'} ·{' '}
              {bot.workingDirectoryName ?? bot.workingDirectoryId ?? '未知工作目录'}
            </p>
            <p className="mt-1 flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  bot.controllerOnline === false ? 'bg-warning' : 'bg-success'
                }`}
              />
              {bot.controllerOnline === false ? '控制器离线' : '控制器在线'}
            </p>
          </div>
        </details>
      )}
      {preparingLabel && (
        <span
          role="status"
          data-testid="bot-controls-preparing"
          className="inline-flex min-w-0 shrink items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-xs text-warning-text"
        >
          <span
            aria-hidden="true"
            className="size-3 shrink-0 rounded-full border-2 border-warning/40 border-t-warning motion-safe:animate-spin"
          />
          <span className="min-w-0 truncate">{preparingLabel}</span>
        </span>
      )}
      <span className="mx-0.5 hidden h-4 w-px bg-border/60 sm:inline-block" aria-hidden="true" />
      {onNewSession && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="bot-new-session-button"
          disabled={newSessionStarting}
          onClick={onNewSession}
          className="h-7 shrink-0 px-2 text-xs"
        >
          <Plus className="size-3.5" />
          {newSessionStarting ? '新建中…' : '新建会话'}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="bot-memory-button"
        onClick={() => setMemoryOpen(true)}
        className="h-7 shrink-0 px-2 text-xs"
      >
        <BotIcon className="size-3.5" />
        查看/编辑记忆
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="bot-distill-button"
        disabled={distillDisabled}
        title={distillTitle}
        onClick={() => setDistillOpen(true)}
        className="h-7 shrink-0 px-2 text-xs"
      >
        <Sparkles className="size-3.5" />
        沉淀到长期记忆
      </Button>
      <BotMemoryDrawer
        open={memoryOpen}
        onOpenChange={setMemoryOpen}
        bot={bot}
        readOnly={readOnly}
      />
      <BotDistillDialog
        open={distillOpen}
        onOpenChange={setDistillOpen}
        sessionId={sessionId}
        bot={bot}
      />
    </div>
  );
}
