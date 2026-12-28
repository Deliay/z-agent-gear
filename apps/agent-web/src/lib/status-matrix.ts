import type { CloudHostStatus } from '@/graphql/types'
import type { AutomationRunStatus } from '@/graphql/generated/schema'
import type { ResourceScopeStatus, WorkflowNodeStatus, WorkflowNodeType } from '@/graphql/workflow'
import type {
  WorkgroupMemberKind,
  WorkgroupMemberState,
  WorkgroupStatus,
  WorkgroupWorktreeCleanupState,
} from '@/graphql/workgroup'

/**
 * 跨领域状态语义矩阵：会话 / 云容器 / 工作流节点的状态 → 视觉与文案唯一映射。
 *
 * 设计依据：`docs/engineering/prototypes/20261127-ui-specification.md` §2.4
 * 与实现计划裁决 D2（多领域状态口径收敛为单一实现，`session/status-colors.ts`、
 * `workflow/WorkflowNodeTreeConstants.ts`、`cloud-host/cloud-host-status.ts`
 * 均改为消费本模块，禁止各自维护第二套取色口径）。
 *
 * 视觉约定：
 * - `dot`  ：状态指示圆点（展示型列表、状态行）
 * - `badge`：状态徽标底色 + 文字色（胶囊徽标）
 * - `label`：统一中文文案
 *
 * 全部取值只允许使用 `index.css` 中的 OKLCH 语义 Token
 * （`success` / `warning` / `info` / `destructive` / `muted`），禁止硬编码调色板色值。
 */

/** 会话状态（与 agent-api Session.status 取值对齐） */
export type SessionStatusValue =
  | 'creating'
  | 'connecting'
  | 'idling'
  | 'running'
  | 'disconnected'
  | 'ended'

export interface StatusVisual {
  /** 状态指示圆点类 */
  dot: string
  /** 状态徽标类（底色 + 文字色） */
  badge: string
  /** 统一中文文案 */
  label: string
}

/** 工作流节点视觉额外包含卡片色脊与底色 */
export interface WorkflowNodeStatusVisual extends StatusVisual {
  /** 卡片左侧 4px 语义色脊 / 顶部状态条 */
  spine: string
  /** 卡片底色（统一不透明，避免与画布混叠） */
  tint: string
}

/** 未知状态的兜底视觉：中性灰，绝不继承任意领域的语义色 */
export const STATUS_FALLBACK: StatusVisual = {
  dot: 'bg-muted-foreground',
  badge: 'bg-muted text-muted-foreground',
  label: '',
}

/** 规范 §2.4：会话 6 态 */
export const SESSION_STATUS_MATRIX: Record<SessionStatusValue, StatusVisual> = {
  creating: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '创建中',
  },
  connecting: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '连接中',
  },
  idling: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '空闲',
  },
  running: {
    dot: 'bg-info animate-pulse',
    badge: 'bg-info/15 text-info-text animate-pulse',
    label: '工作中',
  },
  disconnected: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '已断连',
  },
  ended: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '已结束',
  },
}

/** 轨道 B：终端 CLI 需要关注的警示视觉（复用 --warning 语义，不新增 SessionStatus） */
export const CLI_ATTENTION_VISUAL: StatusVisual = {
  dot: 'bg-warning',
  badge: 'bg-warning/15 text-warning-text',
  label: '需要关注',
};

/** 会话状态视觉派生：cliAttentionActive 优先切警示语义务 */
export function sessionListVisual(status: string, cliAttentionActive?: boolean): StatusVisual {
  return cliAttentionActive ? CLI_ATTENTION_VISUAL : sessionStatusVisual(status);
}

export type TerminalStatusValue = 'running' | 'completed' | 'failed' | 'canceled'

/**
 * 只读终端 4 态（UI 派生，D-8）：入库只有 `status`（running/exited）与
 * `cancelState`（none/pending/accepted/failed）两维，「已取消」为派生态
 * （`cancelState=accepted && status=exited`）。
 */
export const TERMINAL_STATUS_MATRIX: Record<TerminalStatusValue, StatusVisual> = {
  running: {
    dot: 'bg-primary animate-pulse',
    badge: 'bg-primary/15 text-primary',
    label: '运行中',
  },
  completed: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '已完成',
  },
  failed: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '失败',
  },
  canceled: {
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text',
    label: '已取消',
  },
}

/**
 * 终端状态视觉唯一派生入口（组件禁止第二套映射）：
 * running → 运行中；exited 且取消被接受 → 已取消；
 * exited 且退出码非 0 / 被信号终止 → 失败；其余 exited → 已完成。
 */
export function terminalStatusVisual(
  status: string,
  cancelState?: string | null,
  exitCode?: number | null,
  signal?: string | null,
): StatusVisual {
  if (status !== 'EXITED') return TERMINAL_STATUS_MATRIX.running;
  if (cancelState === 'ACCEPTED') return TERMINAL_STATUS_MATRIX.canceled;
  if (signal || (exitCode != null && exitCode !== 0)) return TERMINAL_STATUS_MATRIX.failed;
  return TERMINAL_STATUS_MATRIX.completed;
}

/** 规范 §2.4：云容器 5 态 */
export const CLOUD_HOST_STATUS_MATRIX: Record<CloudHostStatus, StatusVisual> = {
  STARTING: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '启动中',
  },
  RUNNING: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '运行中',
  },
  STOPPING: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '停止中',
  },
  STOPPED: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '已停止',
  },
  FAILED: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '失败',
  },
}

/** 规范 §2.4 同源：工作组生命周期 2 态 */
export const WORKGROUP_STATUS_MATRIX: Record<WorkgroupStatus, StatusVisual> = {
  ACTIVE: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '进行中',
  },
  ARCHIVED: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '已归档',
  },
}

/** 工作组角色成员 4 态（CREATING → ACTIVE / FAILED → DESTROYED） */
export const WORKGROUP_MEMBER_STATE_MATRIX: Record<WorkgroupMemberState, StatusVisual> = {
  CREATING: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '创建中',
  },
  ACTIVE: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '工作中',
  },
  FAILED: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '异常',
  },
  DESTROYED: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '已销毁',
  },
}

/** 工作组成员运行态（#761）：Session.status 镜像 + 停滞派生 */
export type WorkgroupMemberRuntimeStatus =
  | 'running'
  | 'idling'
  | 'connecting'
  | 'disconnected'
  | 'ended'

/**
 * 成员运行态矩阵（Issue #761 / PRD 功能点 1）：
 * 「执行中 / 空闲中 / 连接中 / 断连 / 已结束」。
 * 与 `SESSION_STATUS_MATRIX` 分开维护，避免把会话页的「工作中」直接搬进工作组语境。
 */
export const WORKGROUP_MEMBER_RUNTIME_MATRIX: Record<
  WorkgroupMemberRuntimeStatus,
  StatusVisual
> = {
  running: {
    dot: 'bg-info animate-pulse',
    badge: 'bg-info/15 text-info-text animate-pulse',
    label: '执行中',
  },
  idling: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '空闲中',
  },
  connecting: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '连接中',
  },
  disconnected: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '断连',
  },
  ended: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '已结束',
  },
}

/** 停滞派生视觉：自动推进已用尽且会话仍空闲 */
export const WORKGROUP_MEMBER_STALLED_VISUAL: StatusVisual = {
  dot: 'bg-warning',
  badge: 'bg-warning/15 text-warning-text',
  label: '停滞',
}

/** ACTIVE 但运行态缺失时的中性视觉（不冒用「工作中」） */
export const WORKGROUP_MEMBER_READY_VISUAL: StatusVisual = {
  dot: 'bg-muted-foreground',
  badge: 'bg-muted text-muted-foreground',
  label: '已就绪',
}

export interface WorkgroupMemberRuntimeInput {
  kind?: WorkgroupMemberKind | string | null
  state?: WorkgroupMemberState | string | null
  sessionStatus?: string | null
  /** 成员是否会话（换模型入口要求存在会话） */
  sessionId?: string | null
  idleStalled?: boolean
}

/**
 * 成员运行态视觉唯一派生入口（组件禁止第二套映射）：
 * HUMAN → null；FAILED / DESTROYED / CREATING 优先于会话运行态；
 * 停滞优先于「空闲中」；运行态缺失时回退中性「已就绪」。
 */
export function workgroupMemberRuntimeVisual(
  member: WorkgroupMemberRuntimeInput,
): StatusVisual | null {
  if (member.kind === 'HUMAN') return null
  if (member.state === 'FAILED') return WORKGROUP_MEMBER_STATE_MATRIX.FAILED
  if (member.state === 'DESTROYED') return WORKGROUP_MEMBER_STATE_MATRIX.DESTROYED
  if (member.state === 'CREATING') return WORKGROUP_MEMBER_STATE_MATRIX.CREATING
  if (member.idleStalled) return WORKGROUP_MEMBER_STALLED_VISUAL
  if (member.sessionStatus) {
    const visual =
      WORKGROUP_MEMBER_RUNTIME_MATRIX[
        member.sessionStatus as WorkgroupMemberRuntimeStatus
      ]
    if (visual) return visual
  }
  return WORKGROUP_MEMBER_READY_VISUAL
}

/** 成员运行态文案；HUMAN 返回 null（与视觉一致，由调用方决定是否渲染） */
export function workgroupMemberRuntimeLabel(
  member: WorkgroupMemberRuntimeInput,
): string | null {
  return workgroupMemberRuntimeVisual(member)?.label ?? null
}

/**
 * 是否可一键催促（PRD 功能点 5 / D14）：
 * 仅未归档、非 HUMAN、ACTIVE 且会话空闲（`sessionStatus === 'idling'`）。
 */
export function isWorkgroupMemberNudgeable(
  member: WorkgroupMemberRuntimeInput,
  archived = false,
): boolean {
  return (
    !archived &&
    member.kind !== 'HUMAN' &&
    member.state === 'ACTIVE' &&
    member.sessionStatus === 'idling'
  )
}

/**
 * 是否可运行期更换模型（#762 / PRD 功能点 1）：
 * 仅未归档、非 HUMAN、ACTIVE、存在会话，且会话处于执行中或空闲中。
 * CREATING / FAILED / DESTROYED / 会话断连或已结束均不展示入口（服务端仍会权威校验）。
 */
export function isWorkgroupMemberSwitchable(
  member: WorkgroupMemberRuntimeInput,
  archived = false,
): boolean {
  return (
    !archived &&
    member.kind !== 'HUMAN' &&
    member.state === 'ACTIVE' &&
    Boolean(member.sessionId) &&
    (member.sessionStatus === 'running' || member.sessionStatus === 'idling')
  )
}

/**
 * Worktree 清理状态 4 态（#648，frontend 方案 §5.2）：
 * NONE 未清理 → PENDING 清理中 → REMOVED 已清理 / FAILED 待清理（可重试）。
 */
export const WORKGROUP_WORKTREE_CLEANUP_MATRIX: Record<
  WorkgroupWorktreeCleanupState,
  StatusVisual
> = {
  NONE: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '未清理',
  },
  PENDING: {
    dot: 'bg-primary animate-pulse',
    badge: 'bg-primary/15 text-primary',
    label: '清理中',
  },
  FAILED: {
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text',
    label: '待清理',
  },
  REMOVED: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '已清理',
  },
}

/** 自动化执行历史 6 态（Issue #890）：成功 / 失败 / 三类跳过 / 限流 */
export const AUTOMATION_RUN_STATUS_MATRIX: Record<AutomationRunStatus, StatusVisual> = {
  SUCCEEDED: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '成功',
  },
  FAILED: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '失败',
  },
  SKIPPED_DEDUPE: {
    dot: 'bg-muted-foreground/50',
    badge: 'bg-muted text-muted-foreground',
    label: '已去重',
  },
  SKIPPED_COOLDOWN: {
    dot: 'bg-muted-foreground/50',
    badge: 'bg-muted text-muted-foreground',
    label: '冷却跳过',
  },
  SKIPPED_DISABLED: {
    dot: 'bg-muted-foreground/50',
    badge: 'bg-muted text-muted-foreground',
    label: '停用跳过',
  },
  SKIPPED_RATE_LIMITED: {
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text',
    label: '已限流',
  },
}

/** 自动化执行状态视觉唯一派生入口（未知值回退中性，不继承任意语义色） */
export function automationRunStatusVisual(
  status?: AutomationRunStatus | string | null,
): StatusVisual {
  if (!status) return STATUS_FALLBACK
  return (
    AUTOMATION_RUN_STATUS_MATRIX[status as AutomationRunStatus] ?? {
      ...STATUS_FALLBACK,
      label: status,
    }
  )
}

/** 资源进程域 7 态（PRD 功能点 5）：统一使用语义 Token，禁止组件硬编码色值 */
export const RESOURCE_SCOPE_STATUS_MATRIX: Record<ResourceScopeStatus, StatusVisual> = {
  NONE: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '未启用',
  },
  PROVISIONING: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text',
    label: '创建中',
  },
  ACTIVE: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '生效中',
  },
  DEGRADED: {
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text',
    label: '已降级',
  },
  RELEASING: {
    dot: 'bg-info animate-pulse',
    badge: 'bg-info/15 text-info-text animate-pulse',
    label: '释放中',
  },
  RELEASED: {
    dot: 'bg-muted-foreground',
    badge: 'bg-muted text-muted-foreground',
    label: '已释放',
  },
  RELEASE_FAILED: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '释放失败',
  },
}

export function resourceScopeStatusVisual(status?: ResourceScopeStatus | string | null): StatusVisual {
  if (!status) return STATUS_FALLBACK
  return (
    RESOURCE_SCOPE_STATUS_MATRIX[status as ResourceScopeStatus] ?? {
      ...STATUS_FALLBACK,
      label: status,
    }
  )
}

/**
 * 工作流节点 9 态（规范 §2.4 的 6 个语义态 + D2 扩展态）：
 * - `REJECT` 并入 warning（静态琥珀，与 REWORK 的脉冲区分）
 * - `RETRY_FAILED` 并入 destructive
 * - `INITIALIZING` 并入 muted-foreground（等待中）
 * - `QUEUED` 使用 info 色相但静态/虚线/浅色脊，与 RUNNING 脉冲+实底明确区分
 * - `READY`（主语义词）：人类节点待办 = Signal Amber「待审批」；
 *   非人类节点复用 READY 表示「等待上游」时，经 `workflowNodeStatusVisual(status, type)`
 *   降级为中性「待开始」（不误报待人工审批）。
 */
export const WORKFLOW_NODE_STATUS_MATRIX: Record<WorkflowNodeStatus, WorkflowNodeStatusVisual> = {
  INITIALIZING: {
    dot: 'bg-muted-foreground/40',
    badge: 'bg-muted text-muted-foreground',
    label: '等待中',
    spine: 'bg-muted-foreground/40',
    tint: 'bg-card',
  },
  READY: {
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text',
    label: '待审批',
    spine: 'bg-warning',
    tint: 'bg-card',
  },
  QUEUED: {
    dot: 'bg-info',
    badge: 'bg-card text-info-text border border-dashed border-info/60',
    label: '排队中',
    spine: 'bg-info/40',
    tint: 'bg-card',
  },
  RUNNING: {
    dot: 'bg-info animate-pulse',
    badge: 'bg-info/15 text-info-text',
    label: '执行中',
    spine: 'bg-info',
    tint: 'bg-card',
  },
  DONE: {
    dot: 'bg-success',
    badge: 'bg-success/15 text-success-text',
    label: '已完成',
    spine: 'bg-success',
    tint: 'bg-card',
  },
  REJECT: {
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text',
    label: '已打回',
    spine: 'bg-warning',
    tint: 'bg-card',
  },
  REWORK: {
    dot: 'bg-warning animate-pulse',
    badge: 'bg-warning/15 text-warning-text animate-pulse',
    label: '返工中',
    spine: 'bg-warning animate-pulse',
    tint: 'bg-card',
  },
  FAILED: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '失败',
    spine: 'bg-destructive',
    tint: 'bg-card',
  },
  RETRY_FAILED: {
    dot: 'bg-destructive',
    badge: 'bg-destructive/15 text-destructive-text',
    label: '重试失败',
    spine: 'bg-destructive',
    tint: 'bg-card',
  },
}

/** 未知状态兜底视觉（T-SMX2）：中性灰，不继承任何领域语义色 */
export function workflowNodeFallback(): WorkflowNodeStatusVisual {
  return { ...STATUS_FALLBACK, spine: 'bg-border', tint: 'bg-card' }
}

/**
 * 非人类节点复用 READY（等待上游）时的中性视觉：
 * 保留「待开始」语义，避免人类节点「待审批」的琥珀色误报。
 */
export const WORKFLOW_NODE_READY_WAITING_VISUAL: WorkflowNodeStatusVisual = {
  dot: 'bg-muted-foreground',
  badge: 'bg-muted text-muted-foreground',
  label: '待开始',
  spine: 'bg-border',
  tint: 'bg-card',
}

export function sessionStatusVisual(status: string): StatusVisual {
  return SESSION_STATUS_MATRIX[status as SessionStatusValue] ?? STATUS_FALLBACK
}

export function cloudHostStatusVisual(status?: CloudHostStatus | string | null): StatusVisual {
  if (!status) return STATUS_FALLBACK
  return CLOUD_HOST_STATUS_MATRIX[status as CloudHostStatus] ?? { ...STATUS_FALLBACK, label: status }
}

export function workgroupStatusVisual(status?: WorkgroupStatus | string | null): StatusVisual {
  if (!status) return STATUS_FALLBACK
  return WORKGROUP_STATUS_MATRIX[status as WorkgroupStatus] ?? { ...STATUS_FALLBACK, label: status }
}

export function workgroupMemberStateVisual(
  state?: WorkgroupMemberState | string | null,
): StatusVisual {
  if (!state) return STATUS_FALLBACK
  return (
    WORKGROUP_MEMBER_STATE_MATRIX[state as WorkgroupMemberState] ?? { ...STATUS_FALLBACK, label: state }
  )
}

export function workgroupWorktreeCleanupVisual(
  state?: WorkgroupWorktreeCleanupState | string | null,
  opts?: { retryablePending?: boolean },
): StatusVisual {
  if (!state) return STATUS_FALLBACK
  // 租约已过期（可重试）的 PENDING 是「清理中断」而非「仍在清理」：
  // 去掉脉冲动效并改用警示语义，避免前端已停轮询却仍显示「还在跑」。
  if (state === 'PENDING' && opts?.retryablePending) {
    return {
      dot: 'bg-warning',
      badge: 'bg-warning/15 text-warning-text',
      label: '清理中断',
    }
  }
  return (
    WORKGROUP_WORKTREE_CLEANUP_MATRIX[state as WorkgroupWorktreeCleanupState] ?? {
      ...STATUS_FALLBACK,
      label: state,
    }
  )
}

export function workflowNodeStatusVisual(
  status: string,
  nodeType?: WorkflowNodeType | null,
): WorkflowNodeStatusVisual {
  // READY 语义按节点类型区分：人类节点 = 待审批（琥珀），其他节点 = 待开始（中性）
  if (status === 'READY' && nodeType != null && nodeType !== 'HUMAN') {
    return WORKFLOW_NODE_READY_WAITING_VISUAL
  }
  return WORKFLOW_NODE_STATUS_MATRIX[status as WorkflowNodeStatus] ?? workflowNodeFallback()
}

/** 状态文案（类型感知）：与 `workflowNodeStatusVisual` 同一口径 */
export function workflowNodeStatusLabel(
  status: string,
  nodeType?: WorkflowNodeType | null,
): string {
  return workflowNodeStatusVisual(status, nodeType).label
}

/** 状态 → 语义色 CSS 变量（Canvas / MiniMap / 连线等无法使用 Tailwind 类的场景） */
export const WORKFLOW_NODE_COLOR_VAR: Record<WorkflowNodeStatus, string> = {
  INITIALIZING: 'var(--color-muted-foreground)',
  READY: 'var(--color-warning)',
  QUEUED: 'var(--color-queued)',
  RUNNING: 'var(--color-info)',
  DONE: 'var(--color-success)',
  REJECT: 'var(--color-warning)',
  REWORK: 'var(--color-warning)',
  FAILED: 'var(--color-destructive)',
  RETRY_FAILED: 'var(--color-destructive)',
}
