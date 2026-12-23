import { describe, expect, it } from 'vitest'
import { MarkerType } from '@xyflow/react'
import type { WorkflowInstanceData, WorkflowNodeData, WorkflowNodeStatus } from '@/graphql/workflow'
import {
  GRAPH_EDGE_NEUTRAL,
  buildGraphEdges,
  edgeColorVarForStatus,
  isEdgeAnimated,
} from '../graph-edges'

function node(overrides: Partial<WorkflowNodeData> & { id: string }): WorkflowNodeData {
  return {
    nodeKey: overrides.id,
    type: 'AI',
    name: overrides.id,
    description: null,
    status: 'READY',
    stage: '阶段',
    sessionId: null,
    prompts: null,
    artifactTitles: null,
    agentConfig: null,
    requiresWorktree: null,
    linkUpstreamPullRequest: false,
    sortOrder: null,
    dependsOn: [],
    createdAt: '',
    startedAt: null,
    reworkedAt: null,
    reworkCount: 0,
    retryCount: 0,
    nextRetryAt: null,
    rejectInfo: null,
    failInfo: null,
    tokenUsage: null,
    queuedAt: null,
    queuePosition: null,
    ...overrides,
  }
}

function instance(nodes: WorkflowNodeData[]): WorkflowInstanceData {
  return {
    id: 'inst-1',
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '实例',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    workingDirectory: null,
    controller: null,
    workflowWorktreePath: null,
    workflowWorktreeBranch: null,
    nodes,
    blackboard: [],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [],
    createdAt: '',
    updatedAt: '',
  }
}

describe('连线语义着色（T-GC-U09）', () => {
  it('五类状态映射逐字等于语义 token', () => {
    expect(edgeColorVarForStatus('DONE')).toBe('var(--color-success)')
    expect(edgeColorVarForStatus('RUNNING')).toBe('var(--color-info)')
    expect(edgeColorVarForStatus('REWORK')).toBe('var(--color-warning)')
    expect(edgeColorVarForStatus('REJECT')).toBe('var(--color-warning)')
    expect(edgeColorVarForStatus('FAILED')).toBe('var(--color-destructive)')
    expect(edgeColorVarForStatus('RETRY_FAILED')).toBe('var(--color-destructive)')
    expect(edgeColorVarForStatus('INITIALIZING')).toBe(GRAPH_EDGE_NEUTRAL)
    expect(edgeColorVarForStatus('READY')).toBe(GRAPH_EDGE_NEUTRAL)
  })

  it('未知状态回退中性 token（不出现不可见连线）', () => {
    expect(edgeColorVarForStatus('SOMETHING_NEW')).toBe('var(--color-graph-edge)')
    expect(GRAPH_EDGE_NEUTRAL).toBe('var(--color-graph-edge)')
  })
})

describe('连线动效与箭头（T-GC-U10）', () => {
  it('仅 RUNNING / REWORK 动效，REJECT 静态', () => {
    expect(isEdgeAnimated('RUNNING')).toBe(true)
    expect(isEdgeAnimated('REWORK')).toBe(true)
    expect(isEdgeAnimated('REJECT')).toBe(false)
    expect(isEdgeAnimated('DONE')).toBe(false)
  })

  it('strokeWidth=2、箭头 16×16、箭头色=线色、smoothstep', () => {
    const edges = buildGraphEdges(
      instance([node({ id: 'a' }), node({ id: 'b', status: 'FAILED', dependsOn: ['a'] })]),
    )
    expect(edges).toHaveLength(1)
    const edge = edges[0]
    expect(edge.type).toBe('smoothstep')
    expect(edge.style).toEqual({ stroke: 'var(--color-destructive)', strokeWidth: 2 })
    expect(edge.markerEnd).toMatchObject({
      type: MarkerType.ArrowClosed,
      width: 16,
      height: 16,
      color: 'var(--color-destructive)',
    })
  })

  it('未知依赖跳过，不阻断渲染', () => {
    const edges = buildGraphEdges(instance([node({ id: 'a', dependsOn: ['ghost'] })]))
    expect(edges).toHaveLength(0)
  })

  it('目标节点 RUNNING 时连线动效开启', () => {
    const edges = buildGraphEdges(
      instance([node({ id: 'a' }), node({ id: 'b', status: 'RUNNING' as WorkflowNodeStatus, dependsOn: ['a'] })]),
    )
    expect(edges[0].animated).toBe(true)
    expect(edges[0].style).toEqual({ stroke: 'var(--color-info)', strokeWidth: 2 })
  })
})
