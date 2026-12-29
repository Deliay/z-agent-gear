import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import WorkspaceBotMemoryPanel from '@/components/bot/WorkspaceBotMemoryPanel';
import ProjectBotMemoryPanel from '@/components/bot/ProjectBotMemoryPanel';
import type { BotData } from '@/graphql/types';

export interface BotMemoryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bot: BotData;
  readOnly?: boolean;
}

/** Bot 对话顶栏「查看/编辑记忆」侧边抽屉（不卸载会话消息流与输入框）。 */
export default function BotMemoryDrawer({
  open,
  onOpenChange,
  bot,
  readOnly = false,
}: BotMemoryDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        data-testid="bot-memory-drawer"
        className="w-full min-w-0 sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle className="min-w-0 wrap-anywhere">查看/编辑记忆 · {bot.name}</SheetTitle>
          <SheetDescription className="min-w-0 wrap-anywhere">
            {bot.scope === 'PROJECT'
              ? '项目 Bot 的人设与长期记忆存放在仓库 .zag/bots/ 目录，由 Git 保留版本历史；系统不会自动提交。'
              : '工作区 Bot 的独立长期记忆，支持手工编辑、历史版本对比与回滚。'}
          </SheetDescription>
        </SheetHeader>
        <div className="min-w-0 overflow-x-hidden">
          {bot.scope === 'PROJECT' ? (
            <ProjectBotMemoryPanel bot={bot} readOnly={readOnly} compact />
          ) : (
            <WorkspaceBotMemoryPanel bot={bot} readOnly={readOnly} compact />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
