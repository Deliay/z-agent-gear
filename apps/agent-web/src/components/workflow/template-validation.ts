import type {
  WorkflowNodeType,
  WorkflowNodeSessionBehavior,
  WorkflowTemplateNodeInput,
  ConfiguredWorkflowNodeInput,
  AgentNodeConfigInput,
  ConfiguredWorkflowNodeData,
} from '@/graphql/workflow'

/** Agent 配置表单状态（acpServerType/modeId/modelId/initNewWorktree） */
export interface AgentConfigForm {
  acpServerType: string
  modeId: string
  modelId: string
  initNewWorktree: boolean
}

/** 节点会话行为表单状态（仅 AI 节点有意义；HUMAN/FLAG 不提交） */
export interface SessionBehaviorForm {
  reworkSessionBehavior: WorkflowNodeSessionBehavior
  reworkCompactOriginalContext: boolean
  resumeSessionBehavior: WorkflowNodeSessionBehavior
  resumeCompactOriginalContext: boolean
}

/** 返工时默认：原始会话（=服务端现状） */
export const DEFAULT_REWORK_SESSION_BEHAVIOR: WorkflowNodeSessionBehavior = 'ORIGINAL_SESSION'
/** 打回后默认：新会话（=服务端现状） */
export const DEFAULT_RESUME_SESSION_BEHAVIOR: WorkflowNodeSessionBehavior = 'NEW_SESSION'

/** 会话行为默认值（4 字段均与存量服务端行为一致） */
export function emptySessionBehavior(): SessionBehaviorForm {
  return {
    reworkSessionBehavior: DEFAULT_REWORK_SESSION_BEHAVIOR,
    reworkCompactOriginalContext: false,
    resumeSessionBehavior: DEFAULT_RESUME_SESSION_BEHAVIOR,
    resumeCompactOriginalContext: false,
  }
}

/**
 * 读取侧归一：行为 `??` 默认值；选择「新会话」时对应 compact 恒 false。
 * 存量文档缺字段、HUMAN/FLAG 恒 null 均走此处。
 */
export function normalizeSessionBehavior(node: {
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null
  reworkCompactOriginalContext?: boolean | null
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null
  resumeCompactOriginalContext?: boolean | null
}): SessionBehaviorForm {
  const reworkSessionBehavior = node.reworkSessionBehavior ?? DEFAULT_REWORK_SESSION_BEHAVIOR
  const resumeSessionBehavior = node.resumeSessionBehavior ?? DEFAULT_RESUME_SESSION_BEHAVIOR
  return {
    reworkSessionBehavior,
    reworkCompactOriginalContext:
      reworkSessionBehavior === 'ORIGINAL_SESSION'
        ? (node.reworkCompactOriginalContext ?? false)
        : false,
    resumeSessionBehavior,
    resumeCompactOriginalContext:
      resumeSessionBehavior === 'ORIGINAL_SESSION'
        ? (node.resumeCompactOriginalContext ?? false)
        : false,
  }
}

/** 提交侧口径：AI 节点携带 4 字段（新会话时 compact 恒 false）；HUMAN/FLAG 由调用方省略整组键 */
export function sessionBehaviorInput(node: SessionBehaviorForm): SessionBehaviorForm {
  return {
    reworkSessionBehavior: node.reworkSessionBehavior,
    reworkCompactOriginalContext:
      node.reworkSessionBehavior === 'ORIGINAL_SESSION' ? node.reworkCompactOriginalContext : false,
    resumeSessionBehavior: node.resumeSessionBehavior,
    resumeCompactOriginalContext:
      node.resumeSessionBehavior === 'ORIGINAL_SESSION' ? node.resumeCompactOriginalContext : false,
  }
}

/**
 * 客户端节点稳定标识：React key / dnd id / 折叠键统一使用，不提交服务端。
 * 优先生成 UUID；运行环境缺失 `crypto.randomUUID` 时回退到模块级单调计数器。
 */
let nodeUidCounter = 0

export function createNodeUid(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  nodeUidCounter += 1
  return `uid-${nodeUidCounter}`
}

/** 模板编辑器中的可编辑节点（prompts/artifactTitles 以「每行一条」文本编辑） */
export interface EditableNode extends SessionBehaviorForm {
  /** 客户端稳定标识（不提交服务端） */
  _uid: string
  nodeKey: string
  type: WorkflowNodeType
  name: string
  description: string
  stage: string
  promptsText: string
  artifactTitlesText: string
  dependsOn: string[]
  requiresWorktree: boolean
  /** 人类节点：是否联动上游 Pull Request */
  linkUpstreamPullRequest: boolean
  /** 已配置/实例化场景下的 Agent 配置；模板节点为 null（模板不含 agentConfig） */
  agentConfig?: AgentConfigForm | null
  /** 展示顺序（仅影响 UI 排列，不影响执行顺序） */
  sortOrder?: number | null
}

export function createEmptyNode(type: WorkflowNodeType = 'HUMAN'): EditableNode {
  return {
    _uid: createNodeUid(),
    nodeKey: '',
    type,
    name: '',
    description: '',
    stage: '',
    promptsText: '',
    artifactTitlesText: '',
    dependsOn: [],
    requiresWorktree: false,
    linkUpstreamPullRequest: false,
    ...emptySessionBehavior(),
    agentConfig: null,
    sortOrder: null,
  }
}

export function emptyAgentConfig(): AgentConfigForm {
  return { acpServerType: '', modeId: '', modelId: '', initNewWorktree: false }
}

/** 批量应用 Agent 配置的选择（Mode/Model 可选，空串=留空） */
export interface AgentConfigSelection {
  acpServerType: string
  modeId: string
  modelId: string
}

export interface ApplyAgentConfigBatchOptions {
  /** 仅填充未配置的 AI 节点（已有 Harness 的节点不覆盖） */
  onlyUnconfigured?: boolean
}

export interface ApplyAgentConfigBatchResult {
  nodes: EditableNode[]
  affectedCount: number
}

/**
 * 一键批量应用 Harness / Mode / Model：
 * - 只作用于 AI 节点，人类/旗帜节点与其它字段原样保留；
 * - 保留节点既有 `initNewWorktree`；
 * - `onlyUnconfigured` 时仅补 `agentConfig` 为空或无 Harness 的节点；
 * - 不可变：返回新数组/新对象，`affectedCount` 为实际修改数量。
 */
export function applyAgentConfigBatch(
  nodes: EditableNode[],
  selection: AgentConfigSelection,
  options: ApplyAgentConfigBatchOptions = {},
): ApplyAgentConfigBatchResult {
  if (!selection.acpServerType) {
    return { nodes, affectedCount: 0 }
  }
  const onlyUnconfigured = options.onlyUnconfigured === true
  let affectedCount = 0
  const next = nodes.map((node) => {
    if (node.type !== 'AI') return node
    if (onlyUnconfigured && node.agentConfig?.acpServerType) return node
    affectedCount += 1
    return {
      ...node,
      agentConfig: {
        acpServerType: selection.acpServerType,
        modeId: selection.modeId ?? '',
        modelId: selection.modelId ?? '',
        initNewWorktree: node.agentConfig?.initNewWorktree ?? false,
      },
    }
  })
  return affectedCount > 0 ? { nodes: next, affectedCount } : { nodes, affectedCount: 0 }
}

/** 节点展示名（名称优先，回退节点标识） */
function displayNameOf(node: EditableNode): string {
  return node.name.trim() || node.nodeKey.trim() || '未命名节点'
}

/** 折叠标题里的 Harness · Mode · Model 摘要（无配置返回「未配置」） */
export function agentConfigSummary(node: EditableNode): string {
  if (node.type !== 'AI') return ''
  const config = node.agentConfig
  if (!config?.acpServerType) return '未配置'
  const parts = [config.acpServerType, config.modeId, config.modelId].filter(Boolean)
  return parts.join(' · ')
}

export interface NodeSummaryHarnessGroup {
  acpServerType: string
  modeId: string | null
  modelId: string | null
  count: number
}

export interface NodeSummary {
  total: number
  byType: Record<WorkflowNodeType, number>
  harnessGroups: NodeSummaryHarnessGroup[]
  missingHarness: string[]
  unavailableHarness: string[]
  /** 需要 Worktree 隔离的 AI 节点（口径与服务端 requiresWorktree && initNewWorktree 对齐） */
  worktreeRequired: string[]
  blockedReason: string | null
}

export interface SummarizeNodesOptions {
  /** 实例名称（传入时参与阻断判断） */
  name?: string
  /** 是否已选择工作目录（传入时参与阻断判断） */
  hasWorkingDirectory?: boolean
  /**
   * 目标控制器可用 Harness 清单。
   * 为空且 `capabilitiesLoaded` 为 true 时表示控制器确实没有可用 Harness；
   * 缺省/空且未加载完成时不做可用性判定，避免能力查询未返回时误报。
   */
  availableServerTypes?: string[]
  /** 能力清单是否已返回（区分「加载中」与「确实为空」） */
  capabilitiesLoaded?: boolean
  /** 目标工作目录是否 Git 仓库（传入时参与 Worktree 阻断判断） */
  isGitRepo?: boolean
}

/**
 * 实例化前紧凑摘要（纯函数，无 React 依赖）。
 * 阻断原因优先级：名称 → 工作目录 → 缺 Harness → Harness 不可用 → 非 Git 需 Worktree。
 */
export function summarizeNodes(
  nodes: EditableNode[],
  options: SummarizeNodesOptions = {},
): NodeSummary {
  const byType: Record<WorkflowNodeType, number> = { HUMAN: 0, AI: 0, FLAG: 0 }
  const harnessGroups = new Map<string, NodeSummaryHarnessGroup>()
  const missingHarness: string[] = []
  const unavailableHarness: string[] = []
  const worktreeRequired: string[] = []

  const available = options.availableServerTypes ?? []
  for (const node of nodes) {
    byType[node.type] += 1
    if (node.type !== 'AI') continue
    const config = node.agentConfig
    const serverType = config?.acpServerType?.trim() ?? ''
    if (!serverType) {
      missingHarness.push(displayNameOf(node))
    } else {
      if (available.length > 0 && !available.includes(serverType)) {
        unavailableHarness.push(displayNameOf(node))
      }
      const modeId = config?.modeId?.trim() || null
      const modelId = config?.modelId?.trim() || null
      const key = `${serverType}|${modeId ?? ''}|${modelId ?? ''}`
      const group = harnessGroups.get(key)
      if (group) group.count += 1
      else harnessGroups.set(key, { acpServerType: serverType, modeId, modelId, count: 1 })
    }
    if (node.requiresWorktree && config?.initNewWorktree) {
      worktreeRequired.push(displayNameOf(node))
    }
  }

  let blockedReason: string | null = null
  if (options.name !== undefined && !options.name.trim()) {
    blockedReason = '实例名称不能为空'
  } else if (options.hasWorkingDirectory === false) {
    blockedReason = '请选择一个工作目录'
  } else if (missingHarness.length > 0) {
    blockedReason = `以下 AI 节点缺少 Harness：${missingHarness.join('、')}`
  } else if (options.capabilitiesLoaded === true && available.length === 0) {
    blockedReason = '当前控制器暂无可用 Harness'
  } else if (unavailableHarness.length > 0) {
    blockedReason = `以下 AI 节点的 Harness 在当前控制器不可用：${unavailableHarness.join('、')}`
  } else if (options.isGitRepo === false && worktreeRequired.length > 0) {
    blockedReason = '当前工作目录不支持 Git，无法实例化需要 Worktree 的工作流'
  }

  return {
    total: nodes.length,
    byType,
    harnessGroups: [...harnessGroups.values()],
    missingHarness,
    unavailableHarness,
    worktreeRequired,
    blockedReason,
  }
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/** 模板节点 → 可编辑节点（不含 agentConfig） */
export function templateNodeToEditable(
  node: {
    nodeKey: string
    type: WorkflowNodeType
    name: string
    description: string | null
    stage: string
    prompts: string[] | null
    artifactTitles: string[] | null
    dependsOn: string[]
    requiresWorktree: boolean
    linkUpstreamPullRequest?: boolean
    sortOrder?: number | null
    reworkSessionBehavior?: WorkflowNodeSessionBehavior | null
    reworkCompactOriginalContext?: boolean | null
    resumeSessionBehavior?: WorkflowNodeSessionBehavior | null
    resumeCompactOriginalContext?: boolean | null
  },
): EditableNode {
  return {
    _uid: createNodeUid(),
    nodeKey: node.nodeKey,
    type: node.type,
    name: node.name,
    description: node.description ?? '',
    stage: node.stage,
    promptsText: (node.prompts ?? []).join('\n'),
    artifactTitlesText: (node.artifactTitles ?? []).join('\n'),
    dependsOn: node.dependsOn,
    requiresWorktree: node.requiresWorktree,
    linkUpstreamPullRequest: node.type === 'HUMAN' ? (node.linkUpstreamPullRequest ?? false) : false,
    ...normalizeSessionBehavior(node),
    agentConfig: null,
    sortOrder: node.sortOrder ?? null,
  }
}

/** 已配置工作流节点 → 可编辑节点（含 agentConfig，供配置界面/实例化界面载入） */
export function configuredNodeToEditable(node: ConfiguredWorkflowNodeData): EditableNode {
  return {
    ...templateNodeToEditable(node),
    agentConfig: node.agentConfig
      ? {
          acpServerType: node.agentConfig.acpServerType,
          modeId: node.agentConfig.modeId ?? '',
          modelId: node.agentConfig.modelId ?? '',
          initNewWorktree: node.agentConfig.initNewWorktree,
        }
      : null,
  }
}

/** 可编辑节点 → 模板节点入参（不含 agentConfig，模板编辑器使用） */
export function toNodeInput(node: EditableNode): WorkflowTemplateNodeInput {
  const isAi = node.type === 'AI'
  return {
    nodeKey: node.nodeKey.trim(),
    type: node.type,
    name: node.name.trim(),
    description: node.description.trim() || null,
    stage: node.stage.trim(),
    prompts: isAi ? splitLines(node.promptsText) : null,
    artifactTitles: isAi ? splitLines(node.artifactTitlesText) : null,
    dependsOn: node.dependsOn,
    requiresWorktree: isAi ? node.requiresWorktree : false,
    linkUpstreamPullRequest: node.type === 'HUMAN' ? node.linkUpstreamPullRequest : false,
    // 仅 AI 节点携带会话行为；HUMAN/FLAG 省略该组键（保持旧报文形状）
    ...(isAi ? sessionBehaviorInput(node) : {}),
    sortOrder: node.sortOrder,
  }
}

/** 可编辑节点 → 已配置工作流节点入参（全量，含 agentConfig，配置界面/实例化界面使用） */
export function toConfiguredNodeInput(node: EditableNode): ConfiguredWorkflowNodeInput {
  const isAi = node.type === 'AI'
  const config: AgentNodeConfigInput | null =
    isAi && node.agentConfig
      ? {
          acpServerType: node.agentConfig.acpServerType,
          modeId: node.agentConfig.modeId.trim() || null,
          modelId: node.agentConfig.modelId.trim() || null,
          initNewWorktree: node.agentConfig.initNewWorktree,
        }
      : null
  return {
    nodeKey: node.nodeKey.trim(),
    type: node.type,
    name: node.name.trim(),
    description: node.description.trim() || null,
    stage: node.stage.trim(),
    prompts: isAi ? splitLines(node.promptsText) : null,
    artifactTitles: isAi ? splitLines(node.artifactTitlesText) : null,
    dependsOn: node.dependsOn,
    requiresWorktree: isAi ? node.requiresWorktree : false,
    linkUpstreamPullRequest: node.type === 'HUMAN' ? node.linkUpstreamPullRequest : false,
    agentConfig: config,
    // 仅 AI 节点携带会话行为；HUMAN/FLAG 省略该组键（保持旧报文形状）
    ...(isAi ? sessionBehaviorInput(node) : {}),
    sortOrder: node.sortOrder,
  }
}

/** 校验问题（可携带节点定位信息，供弹窗展开并滚动到首个错误节点） */
export interface TemplateValidationIssue {
  message: string
  /** 出错节点在 nodes 数组中的下标（图级错误可能缺省） */
  nodeIndex?: number
}

/** 会话行为合法性校验：compact 仅在对应会话行为为「原始会话」时合法（仅 AI 节点） */
function validateSessionBehavior(
  node: EditableNode,
  label: string,
  issues: TemplateValidationIssue[],
  nodeIndex: number,
) {
  if (node.type !== 'AI') return
  const name = node.name.trim() || node.nodeKey.trim()
  if (node.reworkCompactOriginalContext && node.reworkSessionBehavior !== 'ORIGINAL_SESSION') {
    issues.push({
      message: `${label}「${name}」：「返工时」为「新会话」时不可开启「压缩原始上下文」（仅原始会话可压缩）`,
      nodeIndex,
    })
  }
  if (node.resumeCompactOriginalContext && node.resumeSessionBehavior !== 'ORIGINAL_SESSION') {
    issues.push({
      message: `${label}「${name}」：「打回后」为「新会话」时不可开启「压缩原始上下文」（仅原始会话可压缩）`,
      nodeIndex,
    })
  }
}

/**
 * 前端基础校验（后端仍会做完整图校验：DAG、唯一首节点等）。
 * 返回带节点定位信息的问题列表，空数组表示通过。
 */
export function validateTemplateNodesDetailed(nodes: EditableNode[]): TemplateValidationIssue[] {
  const issues: TemplateValidationIssue[] = []

  if (nodes.length === 0) {
    issues.push({ message: '至少需要一个节点' })
    return issues
  }

  const keys = nodes.map((n) => n.nodeKey.trim())
  const keySet = new Set(keys)

  nodes.forEach((node, index) => {
    const label = `节点 ${index + 1}`
    if (!node.nodeKey.trim()) {
      issues.push({ message: `${label}：节点标识（nodeKey）不能为空`, nodeIndex: index })
    }
    if (!node.name.trim()) {
      issues.push({ message: `${label}：节点名称不能为空`, nodeIndex: index })
    }
    if (!node.stage.trim()) {
      issues.push({ message: `${label}：所属阶段不能为空`, nodeIndex: index })
    }
    if (node.type === 'AI' && splitLines(node.promptsText).length === 0) {
      issues.push({
        message: `${label}「${node.name.trim() || node.nodeKey.trim()}」：AI 节点至少需要一条提示词`,
        nodeIndex: index,
      })
    }
    if (node.type !== 'HUMAN' && node.linkUpstreamPullRequest) {
      issues.push({
        message: `${label}「${node.name.trim() || node.nodeKey.trim()}」：仅人类节点可开启「联动上游 Pull Request」`,
        nodeIndex: index,
      })
    }
    validateSessionBehavior(node, label, issues, index)
    for (const dep of node.dependsOn) {
      if (dep === node.nodeKey.trim()) {
        issues.push({ message: `${label}：不能依赖自身`, nodeIndex: index })
      } else if (!keySet.has(dep)) {
        issues.push({ message: `${label}：依赖的节点「${dep}」不存在`, nodeIndex: index })
      }
    }
  })

  const seen = new Map<string, number>()
  keys.forEach((key, index) => {
    if (!key) return
    if (seen.has(key)) {
      issues.push({ message: `节点标识「${key}」重复`, nodeIndex: index })
    } else {
      seen.set(key, index)
    }
  })

  // 首节点（入度为 0）必须唯一且为人类节点
  const firstNodes = nodes.filter((n) => n.dependsOn.length === 0)
  if (firstNodes.length === 0) {
    issues.push({ message: '必须有一个首节点（无上游依赖的节点）' })
  } else if (firstNodes.length > 1) {
    issues.push({
      message: '首节点必须唯一（仅允许一个无上游依赖的节点）',
      nodeIndex: nodes.findIndex((node) => node === firstNodes[0]),
    })
  } else if (firstNodes[0].type !== 'HUMAN') {
    issues.push({
      message: '首节点必须是人类节点',
      nodeIndex: nodes.findIndex((node) => node === firstNodes[0]),
    })
  }

  return issues
}

/**
 * 前端基础校验（后端仍会做完整图校验：DAG、唯一首节点等）。
 * 返回错误文案列表，空数组表示通过。
 */
export function validateTemplateNodes(nodes: EditableNode[]): string[] {
  return validateTemplateNodesDetailed(nodes).map((issue) => issue.message)
}

/**
 * 已配置/实例化节点图校验 = 图校验 + Agent 配置校验。
 * 图校验与模板一致；AI 节点需已选 acpServerType（模式/模型可选）。
 */
export function validateConfiguredNodes(nodes: EditableNode[]): string[] {
  const issues = validateTemplateNodesDetailed(nodes)
  nodes.forEach((node, index) => {
    if (node.type !== 'AI') return
    const label = `节点 ${index + 1}`
    if (!node.agentConfig?.acpServerType) {
      issues.push({
        message: `${label}「${node.name.trim() || node.nodeKey.trim()}」：请为 AI 节点选择 Harness 工具`,
        nodeIndex: index,
      })
    }
  })
  return issues.map((issue) => issue.message)
}
