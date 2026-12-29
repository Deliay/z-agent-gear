import { describe, expect, it } from 'vitest'
import {
  CLOUD_HOST_STATUS_MATRIX,
  SESSION_STATUS_MATRIX,
  STATUS_FALLBACK,
  WORKFLOW_NODE_COLOR_VAR,
  WORKFLOW_NODE_STATUS_MATRIX,
  WORKGROUP_WORKTREE_CLEANUP_MATRIX,
  WORKGROUP_MEMBER_STATE_MATRIX,
  WORKGROUP_MEMBER_STALLED_VISUAL,
  WORKGROUP_MEMBER_RUNTIME_MATRIX,
  AUTOMATION_RUN_STATUS_MATRIX,
  automationRunStatusVisual,
  cloudHostStatusVisual,
  isWorkgroupMemberNudgeable,
  isWorkgroupMemberSwitchable,
  sessionStatusVisual,
  workflowNodeStatusLabel,
  workflowNodeStatusVisual,
  workgroupMemberRuntimeLabel,
  workgroupMemberRuntimeVisual,
  workgroupMemberStateVisual,
  workgroupWorktreeCleanupVisual,
} from '../status-matrix'

const PALETTE_REGEX =
  /(?:text|bg|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}/

describe('跨领域状态色矩阵（规范 §2.4，D2）', () => {
  it('T-SMX1a: 会话全状态均在矩阵内且 dot/badge/文案与规范一致', () => {
    const expectations = {
      creating: { dot: 'bg-warning animate-pulse', badge: 'bg-warning/15 text-warning-text', label: '创建中' },
      connecting: { dot: 'bg-warning animate-pulse', badge: 'bg-warning/15 text-warning-text', label: '连接中' },
      idling: { dot: 'bg-success', badge: 'bg-success/15 text-success-text', label: '空闲' },
      running: { dot: 'bg-info animate-pulse', badge: 'bg-info/15 text-info-text animate-pulse', label: '工作中' },
      disconnected: { dot: 'bg-destructive', badge: 'bg-destructive/15 text-destructive-text', label: '已断连' },
      ended: { dot: 'bg-muted-foreground', badge: 'bg-muted text-muted-foreground', label: '已结束' },
    } as const

    for (const [status, expected] of Object.entries(expectations)) {
      expect(SESSION_STATUS_MATRIX[status as keyof typeof SESSION_STATUS_MATRIX]).toMatchObject(expected)
    }
    expect(Object.keys(SESSION_STATUS_MATRIX)).toHaveLength(Object.keys(expectations).length)
  })

  it('T-SMX1b: 云容器全状态均在矩阵内且 dot/badge/文案与规范一致', () => {
    const expectations = {
      STARTING: { dot: 'bg-warning animate-pulse', badge: 'bg-warning/15 text-warning-text', label: '启动中' },
      RUNNING: { dot: 'bg-success', badge: 'bg-success/15 text-success-text', label: '运行中' },
      STOPPING: { dot: 'bg-warning animate-pulse', badge: 'bg-warning/15 text-warning-text', label: '停止中' },
      STOPPED: { dot: 'bg-muted-foreground', badge: 'bg-muted text-muted-foreground', label: '已停止' },
      FAILED: { dot: 'bg-destructive', badge: 'bg-destructive/15 text-destructive-text', label: '失败' },
    } as const

    for (const [status, expected] of Object.entries(expectations)) {
      expect(CLOUD_HOST_STATUS_MATRIX[status as keyof typeof CLOUD_HOST_STATUS_MATRIX]).toMatchObject(expected)
    }
  })

  it('T-SMX1c: 工作流节点 9 态齐全，扩展态按语义并入（REJECT→warning / RETRY_FAILED→destructive / QUEUED→info 静态）', () => {
    const statuses = [
      'INITIALIZING',
      'READY',
      'QUEUED',
      'RUNNING',
      'DONE',
      'REJECT',
      'REWORK',
      'FAILED',
      'RETRY_FAILED',
    ] as const

    for (const status of statuses) {
      const visual = WORKFLOW_NODE_STATUS_MATRIX[status]
      expect(visual.dot).toBeTruthy()
      expect(visual.badge).toBeTruthy()
      expect(visual.label).toBeTruthy()
      expect(visual.spine).toBeTruthy()
      expect(visual.tint).toBe('bg-card')
      expect(WORKFLOW_NODE_COLOR_VAR[status]).toMatch(/^var\(--color-/)
    }

    expect(WORKFLOW_NODE_STATUS_MATRIX.REJECT.badge).toContain('warning')
    expect(WORKFLOW_NODE_STATUS_MATRIX.REWORK.badge).toContain('warning')
    expect(WORKFLOW_NODE_STATUS_MATRIX.REWORK.badge).toContain('animate-pulse')
    expect(WORKFLOW_NODE_STATUS_MATRIX.FAILED.badge).toContain('destructive')
    expect(WORKFLOW_NODE_STATUS_MATRIX.RETRY_FAILED.badge).toContain('destructive')
    expect(WORKFLOW_NODE_STATUS_MATRIX.INITIALIZING.badge).toContain('muted')
    expect(WORKFLOW_NODE_STATUS_MATRIX.READY.badge).toContain('warning')
  })

  it('T-SMX1f: QUEUED 静态 info 虚线浅色脊，与 RUNNING 脉冲实底明确区分', () => {
    const queued = WORKFLOW_NODE_STATUS_MATRIX.QUEUED
    const running = WORKFLOW_NODE_STATUS_MATRIX.RUNNING

    expect(queued.label).toBe('排队中')
    expect(queued.dot).toBe('bg-info')
    expect(queued.dot).not.toContain('animate-pulse')
    expect(queued.badge).toContain('bg-card')
    expect(queued.badge).toContain('text-info-text')
    expect(queued.badge).toContain('border-dashed')
    expect(queued.badge).toContain('border-info/60')
    expect(queued.badge).not.toContain('animate-pulse')
    expect(queued.spine).toBe('bg-info/40')
    expect(queued.spine).not.toContain('animate-pulse')
    expect(queued.tint).toBe('bg-card')
    expect(WORKFLOW_NODE_COLOR_VAR.QUEUED).toBe('var(--color-queued)')

    // RUNNING 保留脉冲圆点 / 实底徽标 / 实心色脊，互不混淆
    expect(running.dot).toContain('animate-pulse')
    expect(running.badge).toContain('bg-info/15')
    expect(running.spine).toBe('bg-info')
    expect(queued.badge).not.toBe(running.badge)
    expect(queued.dot).not.toBe(running.dot)
    expect(queued.spine).not.toBe(running.spine)
  })

  it('T-SMX1e: READY 语义词按节点类型区分（人类节点待办=琥珀「待审批」，其他=中性「待开始」）', () => {
    // 人类节点待办：Signal Amber 人机介入语义
    expect(WORKFLOW_NODE_STATUS_MATRIX.READY.label).toBe('待审批')
    expect(WORKFLOW_NODE_STATUS_MATRIX.READY.badge).toContain('warning')
    expect(WORKFLOW_NODE_STATUS_MATRIX.READY.spine).toContain('warning')
    expect(workflowNodeStatusLabel('READY', 'HUMAN')).toBe('待审批')
    expect(workflowNodeStatusVisual('READY', 'HUMAN').badge).toContain('warning')

    // 非人类节点复用 READY（等待上游）：保持中性「待开始」，不误报待审批
    expect(workflowNodeStatusLabel('READY', 'AI')).toBe('待开始')
    expect(workflowNodeStatusLabel('READY', 'FLAG')).toBe('待开始')
    expect(workflowNodeStatusVisual('READY', 'AI').badge).toContain('muted')
    expect(workflowNodeStatusVisual('READY', 'AI').spine).toContain('border')

    // 其他状态不受节点类型影响
    expect(workflowNodeStatusLabel('RUNNING', 'AI')).toBe('执行中')
    expect(workflowNodeStatusLabel('DONE', 'HUMAN')).toBe('已完成')
  })

  it('T-SMX1d: 矩阵内全部类名只使用语义 Token，禁止硬编码调色板色值', () => {
    const allClasses = [
      ...Object.values(SESSION_STATUS_MATRIX),
      ...Object.values(CLOUD_HOST_STATUS_MATRIX),
      ...Object.values(WORKFLOW_NODE_STATUS_MATRIX),
    ].flatMap((visual) => [visual.dot, visual.badge, ...('spine' in visual ? [visual.spine] : [])])

    for (const className of allClasses) {
      expect(className).not.toMatch(PALETTE_REGEX)
    }
  })

  it('T-SMX2: 未知状态回退 muted-foreground（不继承语义色）', () => {
    expect(sessionStatusVisual('unknown-status')).toEqual(STATUS_FALLBACK)
    expect(cloudHostStatusVisual('UNKNOWN')).toMatchObject({
      dot: 'bg-muted-foreground',
      badge: 'bg-muted text-muted-foreground',
    })
    expect(workflowNodeStatusVisual('LEGACY_STATE')).toMatchObject({
      dot: 'bg-muted-foreground',
      badge: 'bg-muted text-muted-foreground',
    })
    expect(STATUS_FALLBACK.dot).toBe('bg-muted-foreground')
  })

  it('T-SMX3: Worktree 清理状态四态词表与语义色（规范 §5.2 / frontend 方案 §5.2）', () => {
    expect(WORKGROUP_WORKTREE_CLEANUP_MATRIX).toEqual({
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
    })

    for (const visual of Object.values(WORKGROUP_WORKTREE_CLEANUP_MATRIX)) {
      expect(visual.dot).not.toMatch(PALETTE_REGEX)
      expect(visual.badge).not.toMatch(PALETTE_REGEX)
    }

    expect(workgroupWorktreeCleanupVisual('FAILED').label).toBe('待清理')
    expect(workgroupWorktreeCleanupVisual('UNKNOWN')).toEqual({
      ...STATUS_FALLBACK,
      label: 'UNKNOWN',
    })

    // 超租约 PENDING 展示「清理中断」且不使用脉冲动效（前端已停轮询）
    const retryablePending = workgroupWorktreeCleanupVisual('PENDING', { retryablePending: true })
    expect(retryablePending.label).toBe('清理中断')
    expect(retryablePending.dot).not.toContain('animate-pulse')
    expect(workgroupWorktreeCleanupVisual('PENDING').label).toBe('清理中')
  })

  it('T-WGTW3: 工作组成员状态词表对齐 PRD（工作中 / 异常 / 已销毁）', () => {
    expect(workgroupMemberStateVisual('ACTIVE').label).toBe('工作中')
    expect(workgroupMemberStateVisual('FAILED').label).toBe('异常')
    expect(workgroupMemberStateVisual('DESTROYED').label).toBe('已销毁')
    expect(Object.keys(WORKGROUP_MEMBER_STATE_MATRIX)).toHaveLength(4)
  })
})

describe('工作组成员运行态矩阵（#761 / T-WGWEB1）', () => {
  it('运行态五态文案与语义色唯一来源', () => {
    expect(WORKGROUP_MEMBER_RUNTIME_MATRIX).toEqual({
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
    })
    expect(WORKGROUP_MEMBER_STALLED_VISUAL.label).toBe('停滞')
    expect(WORKGROUP_MEMBER_STALLED_VISUAL.badge).toContain('warning')

    for (const visual of [
      ...Object.values(WORKGROUP_MEMBER_RUNTIME_MATRIX),
      WORKGROUP_MEMBER_STALLED_VISUAL,
    ]) {
      expect(visual.dot).not.toMatch(PALETTE_REGEX)
      expect(visual.badge).not.toMatch(PALETTE_REGEX)
    }
  })

  it('派生优先级：HUMAN → null；异常/已销毁/创建中优先；停滞优先于空闲中', () => {
    expect(workgroupMemberRuntimeVisual({ kind: 'HUMAN', state: 'ACTIVE' })).toBeNull()
    expect(workgroupMemberRuntimeLabel({ kind: 'HUMAN', state: 'ACTIVE' })).toBeNull()

    expect(
      workgroupMemberRuntimeVisual({
        kind: 'MEMBER',
        state: 'FAILED',
        sessionStatus: 'idling',
        idleStalled: true,
      })?.label,
    ).toBe('异常')
    expect(
      workgroupMemberRuntimeVisual({ kind: 'MEMBER', state: 'DESTROYED', sessionStatus: 'ended' })
        ?.label,
    ).toBe('已销毁')
    expect(workgroupMemberRuntimeVisual({ kind: 'MEMBER', state: 'CREATING' })?.label).toBe('创建中')

    expect(
      workgroupMemberRuntimeVisual({
        kind: 'MEMBER',
        state: 'ACTIVE',
        sessionStatus: 'idling',
        idleStalled: true,
      })?.label,
    ).toBe('停滞')
    expect(
      workgroupMemberRuntimeVisual({ kind: 'MEMBER', state: 'ACTIVE', sessionStatus: 'idling' })
        ?.label,
    ).toBe('空闲中')
    expect(
      workgroupMemberRuntimeVisual({ kind: 'MEMBER', state: 'ACTIVE', sessionStatus: 'running' })
        ?.label,
    ).toBe('执行中')
  })

  it('ACTIVE 但运行态缺失 → 中性「已就绪」，不冒用「工作中」', () => {
    for (const member of [
      { kind: 'MEMBER', state: 'ACTIVE' },
      { kind: 'MEMBER', state: 'ACTIVE', sessionStatus: null },
      { kind: 'MEMBER', state: 'ACTIVE', sessionStatus: 'unknown-status' },
    ]) {
      const visual = workgroupMemberRuntimeVisual(member)
      expect(visual?.label).toBe('已就绪')
      expect(visual?.badge).toContain('muted')
    }
  })

  it('可催促判定：未归档 + 非 HUMAN + ACTIVE + idling 才开放', () => {
    const base = { kind: 'MEMBER', state: 'ACTIVE', sessionStatus: 'idling' }
    expect(isWorkgroupMemberNudgeable(base)).toBe(true)
    expect(isWorkgroupMemberNudgeable(base, true)).toBe(false)
    expect(isWorkgroupMemberNudgeable({ ...base, kind: 'HUMAN' })).toBe(false)
    expect(isWorkgroupMemberNudgeable({ ...base, kind: 'ORCHESTRATOR' })).toBe(true)
    expect(isWorkgroupMemberNudgeable({ ...base, state: 'FAILED' })).toBe(false)
    expect(isWorkgroupMemberNudgeable({ ...base, state: 'DESTROYED' })).toBe(false)
    expect(isWorkgroupMemberNudgeable({ ...base, sessionStatus: 'running' })).toBe(false)
    expect(isWorkgroupMemberNudgeable({ ...base, sessionStatus: 'disconnected' })).toBe(false)
    expect(isWorkgroupMemberNudgeable({ ...base, sessionStatus: null })).toBe(false)
  })

  it('可更换模型判定：未归档 + 非 HUMAN + ACTIVE + 有会话 + 执行中 / 空闲中', () => {
    const base = {
      kind: 'MEMBER',
      state: 'ACTIVE',
      sessionId: 's-1',
      sessionStatus: 'idling',
    }
    expect(isWorkgroupMemberSwitchable(base)).toBe(true)
    expect(isWorkgroupMemberSwitchable({ ...base, sessionStatus: 'running' })).toBe(true)
    expect(isWorkgroupMemberSwitchable({ ...base, kind: 'ORCHESTRATOR' })).toBe(true)

    // 归档 / 状态不可操作 / 人类 / 无会话 / 非运行两态一律关闭
    expect(isWorkgroupMemberSwitchable(base, true)).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, kind: 'HUMAN' })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, state: 'FAILED' })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, state: 'DESTROYED' })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, state: 'CREATING' })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, sessionId: null })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, sessionStatus: null })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, sessionStatus: 'connecting' })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, sessionStatus: 'disconnected' })).toBe(false)
    expect(isWorkgroupMemberSwitchable({ ...base, sessionStatus: 'ended' })).toBe(false)
  })

  it('T-SMX-AUTO: 自动化执行状态 6 态语义与文案唯一映射，未知值中性回退', () => {
    expect(Object.keys(AUTOMATION_RUN_STATUS_MATRIX)).toEqual([
      'SUCCEEDED',
      'FAILED',
      'SKIPPED_DEDUPE',
      'SKIPPED_COOLDOWN',
      'SKIPPED_DISABLED',
      'SKIPPED_RATE_LIMITED',
    ])
    expect(automationRunStatusVisual('SUCCEEDED')).toMatchObject({
      badge: 'bg-success/15 text-success-text',
      label: '成功',
    })
    expect(automationRunStatusVisual('FAILED')).toMatchObject({
      badge: 'bg-destructive/15 text-destructive-text',
      label: '失败',
    })
    expect(automationRunStatusVisual('SKIPPED_DEDUPE')).toMatchObject({
      badge: 'bg-muted text-muted-foreground',
      label: '已去重',
    })
    expect(automationRunStatusVisual('SKIPPED_COOLDOWN').label).toBe('冷却跳过')
    expect(automationRunStatusVisual('SKIPPED_DISABLED').label).toBe('停用跳过')
    expect(automationRunStatusVisual('SKIPPED_RATE_LIMITED')).toMatchObject({
      badge: 'bg-warning/15 text-warning-text',
      label: '已限流',
    })
    expect(automationRunStatusVisual(undefined)).toBe(STATUS_FALLBACK)
    expect(automationRunStatusVisual('UNKNOWN_STATUS')).toMatchObject({
      dot: STATUS_FALLBACK.dot,
      label: 'UNKNOWN_STATUS',
    })
    for (const visual of Object.values(AUTOMATION_RUN_STATUS_MATRIX)) {
      expect(visual.dot).not.toMatch(PALETTE_REGEX)
      expect(visual.badge).not.toMatch(PALETTE_REGEX)
    }
  })
})
