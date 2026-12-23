/**
 * Atelier Console v2 — 跨领域状态唯一映射矩阵（设计系统规范 §2.4）。
 *
 * 全站状态色收敛于此：会话 / 工作流节点 / 控制器 / 云容器 / 审批。
 * 仅使用 index.css 语义 Token；图标为 lucide-react 图标名（字符串），零 Emoji。
 */

export type StatusKey = 'active' | 'ready' | 'attention' | 'error' | 'neutral' | 'info'

export type LucideStatusIcon =
  | 'Loader'
  | 'CircleCheck'
  | 'ShieldAlert'
  | 'CircleX'
  | 'Circle'
  | 'Info'

export interface StatusToken {
  key: StatusKey
  /** 圆点底色类 */
  dot: string
  /** 徽标底色 + 文字色 + 描边 */
  badge: string
  /** 文字色（`*-text` 对比度合规） */
  text: string
  /** 默认动效类（无则为空串） */
  motion: string
  /** lucide-react 图标名 */
  icon: LucideStatusIcon
}

export const STATUS_TOKENS: Record<StatusKey, StatusToken> = {
  active: {
    key: 'active',
    dot: 'bg-primary',
    badge: 'bg-primary/12 text-primary border-primary/25',
    text: 'text-primary',
    motion: 'animate-pulse',
    icon: 'Loader',
  },
  ready: {
    key: 'ready',
    dot: 'bg-success',
    badge: 'bg-success/12 text-success-text border-success/25',
    text: 'text-success-text',
    motion: '',
    icon: 'CircleCheck',
  },
  attention: {
    key: 'attention',
    dot: 'bg-warning',
    badge: 'bg-warning/15 text-warning-text border-warning/30',
    text: 'text-warning-text',
    motion: 'animate-pulse',
    icon: 'ShieldAlert',
  },
  error: {
    key: 'error',
    dot: 'bg-destructive',
    badge: 'bg-destructive/12 text-destructive-text border-destructive/25',
    text: 'text-destructive-text',
    motion: '',
    icon: 'CircleX',
  },
  neutral: {
    key: 'neutral',
    dot: 'bg-muted-foreground/50',
    badge: 'bg-muted text-muted-foreground border-border',
    text: 'text-muted-foreground',
    motion: '',
    icon: 'Circle',
  },
  info: {
    key: 'info',
    dot: 'bg-info',
    badge: 'bg-info/12 text-info-text border-info/25',
    text: 'text-info-text',
    motion: '',
    icon: 'Info',
  },
}

export interface StatusEntry {
  key: StatusKey
  label: string
  /** 强制微脉冲（如 connecting / stopping） */
  pulse?: boolean
}

export type StatusDomain = 'session' | 'workflowNode' | 'controller' | 'cloudHost' | 'approval'

export type SessionStatus =
  | 'creating'
  | 'connecting'
  | 'idling'
  | 'running'
  | 'authRequired'
  | 'disconnected'
  | 'ended'
  | 'archived'
export type WorkflowNodeStatusKey =
  | 'INITIALIZING'
  | 'READY'
  | 'QUEUED'
  | 'RUNNING'
  | 'DONE'
  | 'REJECT'
  | 'REWORK'
  | 'FAILED'
  | 'RETRY_FAILED'
  | 'PENDING'
  | 'SKIPPED'
  | 'WAITING_HUMAN'
export type ControllerStatus = 'online' | 'offline'
export type CloudHostStatusKey =
  | 'STARTING'
  | 'RUNNING'
  | 'STOPPING'
  | 'STOPPED'
  | 'FAILED'
  | 'UPGRADING'
  | 'ERROR'
export type ApprovalStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'FAILED'
  | 'APPROVED'

export const SESSION_STATUS: Record<SessionStatus, StatusEntry> = {
  creating: { key: 'active', label: '创建中' },
  connecting: { key: 'info', label: '连接中', pulse: true },
  idling: { key: 'ready', label: '空闲' },
  running: { key: 'active', label: '运行中' },
  authRequired: { key: 'attention', label: '需要授权' },
  disconnected: { key: 'error', label: '已断开' },
  ended: { key: 'neutral', label: '已结束' },
  archived: { key: 'neutral', label: '已归档' },
}

export const WORKFLOW_NODE_STATUS: Record<WorkflowNodeStatusKey, StatusEntry> = {
  INITIALIZING: { key: 'active', label: '初始化中' },
  // READY 的节点卡语义见 status-matrix.ts（D-09）：人类节点待办=琥珀「待审批」，
  // 非人类节点等待上游=中性「待开始」。此处保留无类型上下文的通用「就绪」。
  READY: { key: 'neutral', label: '就绪' },
  // 排队中：静态 info（无 pulse），与 RUNNING 的 active 脉冲区分
  QUEUED: { key: 'info', label: '排队中' },
  RUNNING: { key: 'active', label: '运行中' },
  DONE: { key: 'ready', label: '已完成' },
  REJECT: { key: 'attention', label: '已驳回' },
  REWORK: { key: 'attention', label: '返工中' },
  FAILED: { key: 'error', label: '失败' },
  RETRY_FAILED: { key: 'error', label: '重试失败' },
  PENDING: { key: 'neutral', label: '待执行' },
  SKIPPED: { key: 'neutral', label: '已跳过' },
  WAITING_HUMAN: { key: 'attention', label: '待人工处理' },
}

export const CONTROLLER_STATUS: Record<ControllerStatus, StatusEntry> = {
  online: { key: 'ready', label: '在线' },
  offline: { key: 'error', label: '离线' },
}

export const CLOUD_HOST_STATUS: Record<CloudHostStatusKey, StatusEntry> = {
  STARTING: { key: 'active', label: '启动中' },
  UPGRADING: { key: 'active', label: '升级中' },
  RUNNING: { key: 'ready', label: '运行中' },
  STOPPING: { key: 'neutral', label: '停止中', pulse: true },
  STOPPED: { key: 'neutral', label: '已停止' },
  FAILED: { key: 'error', label: '失败' },
  ERROR: { key: 'error', label: '异常' },
}

export const APPROVAL_STATUS: Record<ApprovalStatus, StatusEntry> = {
  PENDING: { key: 'attention', label: '待处理' },
  ACCEPTED: { key: 'ready', label: '已允许' },
  APPROVED: { key: 'ready', label: '已通过' },
  DECLINED: { key: 'error', label: '已拒绝' },
  CANCELLED: { key: 'neutral', label: '已取消' },
  EXPIRED: { key: 'neutral', label: '已过期' },
  FAILED: { key: 'error', label: '失败' },
}

const DOMAIN_MAPS: Record<StatusDomain, Record<string, StatusEntry>> = {
  session: SESSION_STATUS,
  workflowNode: WORKFLOW_NODE_STATUS,
  controller: CONTROLLER_STATUS,
  cloudHost: CLOUD_HOST_STATUS,
  approval: APPROVAL_STATUS,
}

export interface ResolvedStatus extends StatusToken {
  label: string
  /** 最终动效类（含 entry 级 pulse 覆盖） */
  animation: string
}

const UNKNOWN_ENTRY: StatusEntry = { key: 'neutral', label: '未知' }

/** 按领域解析状态 → 完整视觉（未知值回退中性） */
export function resolveStatus(
  domain: StatusDomain,
  status: string | null | undefined,
): ResolvedStatus {
  const entry = (status != null ? DOMAIN_MAPS[domain][status] : undefined) ?? UNKNOWN_ENTRY
  const token = STATUS_TOKENS[entry.key]
  return {
    ...token,
    label: entry.label,
    animation: entry.pulse ? 'animate-pulse' : token.motion,
  }
}
