import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { WorkgroupData } from '@/graphql/workgroup';
import { harnessLabel } from '@/lib/harness-labels';
import { worktreeModeLabel } from '@/lib/workgroup-worktree';
import { cn } from '@/lib/utils';

export interface WorkgroupEnvironmentSummaryProps {
  workgroup: WorkgroupData;
}

/** 目标首行摘要：取首个非空行（允许目标以空行开头），全空降级「未记录」 */
function goalFirstLine(goal: string): string {
  const first =
    goal
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  if (!first) return '未记录';
  return first.length > 120 ? `${first.slice(0, 120)}…` : first;
}

/**
 * 工作组详情页头部「目标与环境」折叠摘要（#765 / PRD 功能点 1 / 提案 §5.8）。
 *
 * - 默认折叠：目标首行 + 关键环境胶囊；展开后展示完整目标、组默认配置、
 *   工作目录（名称/路径/控制器）与工作目录策略；
 * - 缺失降级：目标空串 → 「未记录」；组默认配置缺失 → 「组默认配置未记录」；
 *   工作目录缺失 → 「工作目录不可用或已删除」；
 * - 目标与配置创建后冻结，本组件无任何编辑入口。
 */
export default function WorkgroupEnvironmentSummary({
  workgroup,
}: WorkgroupEnvironmentSummaryProps) {
  const [expanded, setExpanded] = useState(false);

  const goal = workgroup.goal ?? '';
  const agentConfig = workgroup.agentConfig ?? null;
  const workingDirectory = workgroup.workingDirectory ?? null;

  const harness = agentConfig ? harnessLabel(agentConfig.acpServerType) : '';
  const modeLabel = agentConfig?.modeId?.trim() ? agentConfig.modeId : '默认模式';
  const modelLabel = agentConfig?.modelId?.trim() ? agentConfig.modelId : '默认模型';

  return (
    <section
      data-testid="workgroup-environment-summary"
      className="min-w-0 space-y-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-1.5"
    >
      <button
        type="button"
        data-testid="workgroup-environment-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full min-w-0 items-center gap-1.5 text-left text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" />
        )}
        <span className="shrink-0 font-medium text-foreground">目标与环境</span>
        <span data-testid="workgroup-environment-goal-summary" className="min-w-0 truncate">
          {goalFirstLine(goal)}
        </span>
        {!expanded && (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <span className="rounded-full bg-muted px-1.5 py-0.5">
              {harness || '配置未记录'}
            </span>
            {workingDirectory ? (
              <span
                className="max-w-[140px] truncate rounded-full bg-muted px-1.5 py-0.5"
                title={workingDirectory.path}
              >
                {workingDirectory.name}
              </span>
            ) : (
              <span className="rounded-full bg-muted px-1.5 py-0.5">环境不可用</span>
            )}
          </span>
        )}
      </button>

      {expanded && (
        <dl
          data-testid="workgroup-environment-details"
          className="grid max-h-[min(calc(var(--app-viewport-height)*0.45),320px)] grid-cols-1 gap-2 overflow-y-auto overscroll-contain border-t border-border pt-2 pr-1 text-xs"
        >
          <div className="min-w-0">
            <dt className="text-muted-foreground">工作组目标</dt>
            <dd
              data-testid="workgroup-environment-goal"
              className="mt-0.5 max-h-56 min-w-0 overflow-auto whitespace-pre-wrap break-words text-foreground"
            >
              {goal.trim() ? goal : '未记录'}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className="text-muted-foreground">组默认配置</dt>
            <dd
              data-testid="workgroup-environment-default-config"
              className="mt-0.5 min-w-0 break-words text-foreground"
            >
              {agentConfig ? (
                <span>
                  <span className="font-medium">{harness}</span>
                  {' · '}
                  {modeLabel}
                  {' · '}
                  {modelLabel}
                </span>
              ) : (
                '组默认配置未记录'
              )}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className="text-muted-foreground">工作目录</dt>
            {/* data-testid 保留旧值以兼容既有组件/E2E 断言 */}
            <dd
              data-testid="workgroup-environment-workspace"
              className="mt-0.5 min-w-0 text-foreground"
            >
              {workingDirectory ? (
                <div className="space-y-0.5">
                  <p className="min-w-0 truncate font-medium">{workingDirectory.name}</p>
                  <p className="min-w-0 break-all font-mono text-muted-foreground">
                    {workingDirectory.path}
                  </p>
                  <p className="min-w-0 truncate text-muted-foreground">
                    控制器：{workingDirectory.controllerName ?? '不可用'}
                  </p>
                </div>
              ) : (
                '工作目录不可用或已删除'
              )}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className="text-muted-foreground">工作目录策略</dt>
            <dd
              data-testid="workgroup-environment-worktree-mode"
              className={cn('mt-0.5 min-w-0 break-words text-foreground')}
            >
              {worktreeModeLabel(workgroup.worktreeMode)}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
