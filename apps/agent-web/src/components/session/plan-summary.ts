import type { SessionPlanData, SessionPlanEntryData } from '../../graphql/types';

/**
 * 计划摘要口径（对齐 zed plan_summary_label）：
 * - 全部完成 → 全部完成
 * - 部分完成 → x/y
 * - 未开始 → N 项任务
 */
export function planSummaryLabel(completed: number, total: number): string {
  if (total > 0 && completed >= total) return '全部完成';
  if (completed > 0) return `${completed}/${total}`;
  return `${total} 项任务`;
}

export interface PlanEntryView {
  content: string;
  status: string;
  priority: string;
}

/** 计划条目归一（仅 ITEMS 型有条目；其余类型空数组） */
export function planEntries(plan: SessionPlanData): PlanEntryView[] {
  if (plan.planType !== 'ITEMS' || !Array.isArray(plan.entries)) return [];
  return plan.entries.map((entry: SessionPlanEntryData) => ({
    content: entry.content,
    status: entry.status || 'pending',
    priority: entry.priority || 'medium',
  }));
}

/** 计划卡片标题（v1 默认计划不附加 planId，多计划以 planId/path 区分） */
export function planTitle(plan: SessionPlanData): string {
  if (plan.planType === 'UNKNOWN') return '未知计划';
  if (plan.planType === 'MARKDOWN') {
    const basename = plan.path?.split(/[\\/]/).filter(Boolean).pop();
    return basename ? `计划 · ${basename}` : '计划';
  }
  return plan.planId === 'default' ? '计划' : `计划 · ${plan.planId}`;
}

export interface PlanProgress {
  completed: number;
  total: number;
}

export function planProgress(plan: SessionPlanData): PlanProgress {
  const entries = planEntries(plan);
  return {
    completed: entries.filter((entry) => entry.status === 'completed').length,
    total: entries.length,
  };
}

/** 计划摘要文案（items 进度 / markdown / unknown 降级） */
export function planSummary(plan: SessionPlanData): string {
  if (plan.planType === 'MARKDOWN') return 'Markdown 计划';
  if (plan.planType === 'UNKNOWN') return '未知计划';
  const { completed, total } = planProgress(plan);
  return planSummaryLabel(completed, total);
}

/** 吸顶摘要里计划的末条任务（markdown 取正文首行，unknown 无内容） */
export function planPreview(plan: SessionPlanData): string {
  const entries = planEntries(plan);
  if (entries.length > 0) return entries[entries.length - 1].content;
  if (plan.planType === 'MARKDOWN' && plan.content) {
    return plan.content.split('\n').find((line) => line.trim()) ?? '';
  }
  return '';
}
