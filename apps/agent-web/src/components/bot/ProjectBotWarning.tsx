import { AlertTriangle } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';

export const PROJECT_BOT_WARNING_TEXT =
  '项目 Bot 的人设与长期记忆将写入项目仓库 `.zag/bots/<slug>/` 目录，并可通过仓库知识库浏览，请勿保存密钥或私人敏感信息以免误提交至代码仓库';

export const PROJECT_BOT_ACK_TEXT =
  '我已了解并确认将人设与长期记忆写入项目仓库 `.zag/bots/<slug>/`';

export interface ProjectBotWarningProps {
  acknowledged: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
  /** 只读态（全局工作区 developer） */
  readOnly?: boolean;
  /** 紧凑模式（详情页/编辑区） */
  compact?: boolean;
}

/**
 * 项目 Bot 强提示横幅 + 必选确认复选框。
 * - 警告语义色 + 图标 + 不可折叠；
 * - 未勾选时由上层禁用提交；
 * - 确认状态不持久化跨提交复用。
 */
export default function ProjectBotWarning({
  acknowledged,
  onAcknowledgedChange,
  readOnly = false,
  compact = false,
}: ProjectBotWarningProps) {
  return (
    <section
      role="alert"
      data-testid="project-bot-warning"
      className={`min-w-0 space-y-2 rounded-lg border border-warning/30 border-l-4 border-l-warning bg-warning/10 text-warning-text ${
        compact ? 'p-3' : 'p-4'
      }`}
    >
      <div className="flex min-w-0 items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <p className="min-w-0 flex-1 wrap-anywhere text-sm leading-relaxed">
          {PROJECT_BOT_WARNING_TEXT}
        </p>
      </div>
      <label className="flex min-w-0 cursor-pointer items-start gap-2 text-sm text-foreground">
        <Checkbox
          data-testid="project-bot-ack"
          checked={acknowledged}
          disabled={readOnly}
          onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
        />
        <span className="min-w-0 flex-1 wrap-anywhere">{PROJECT_BOT_ACK_TEXT}</span>
      </label>
      {readOnly && (
        <p className="text-xs text-muted-foreground">全局工作区为只读状态，无法确认或提交项目 Bot 变更。</p>
      )}
    </section>
  );
}
