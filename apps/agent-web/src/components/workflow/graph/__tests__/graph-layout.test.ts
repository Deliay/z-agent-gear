import { describe, expect, it } from 'vitest'
import {
  ESTIMATE_MAX_HEIGHT,
  ESTIMATE_MIN_HEIGHT,
  GRAPH_EDGE_SEP,
  GRAPH_NODE_SEP,
  GRAPH_NODE_WIDTH,
  GRAPH_RANK_SEP,
  MAX_NODE_RESOURCES,
  buildGraphViewModel,
  buildResourceOwnership,
  estimateNodeHeight,
  layoutGraphNodes,
  layoutSignature,
  mergeGraphNodes,
  pickFocusWindow,
  quantizeHeight,
  shouldRelayout,
} from '../graph-layout'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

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

function heightInput(overrides: Partial<Parameters<typeof estimateNodeHeight>[0]> = {}) {
  return {
    type: 'FLAG' as const,
    status: 'READY' as const,
    sessionId: null,
    approvalPending: false,
    hasPendingInteraction: false,
    prLinks: [],
    resources: [],
    moreResources: 0,
    ...overrides,
  }
}

function prLink(id: string) {
  return {
    pullRequestId: id,
    prUrl: `https://github.com/acme/repo/pull/${id}`,
    nodeId: 'a',
    nodeName: 'a',
    registeredAt: '',
    checkRunUrl: null,
    lastSyncedCommitSha: null,
    lastSyncAt: '',
    lastSyncError: null,
  }
}

describe('布局参数（T-GC-U01）', () => {
  it('卡片宽度 320，横向/纵向/边间距 56/88/24', () => {
    expect(GRAPH_NODE_WIDTH).toBe(320)
    expect(GRAPH_NODE_SEP).toBe(56)
    expect(GRAPH_RANK_SEP).toBe(88)
    expect(GRAPH_EDGE_SEP).toBe(24)
  })

  it('dagre 节点宽度与视觉宽度一致（320）', () => {
    const positions = layoutGraphNodes([{ id: 'only', dependsOn: [], height: 140 }])
    expect(positions.get('only')).toMatchObject({ height: 140 })
    expect(Number.isFinite(positions.get('only')!.x)).toBe(true)
  })
})

describe('layoutGraphNodes', () => {
  it('竖向布局：链式依赖 y 坐标单调递增', () => {
    const positions = layoutGraphNodes([
      { id: 'a', dependsOn: [], height: 140 },
      { id: 'b', dependsOn: ['a'], height: 140 },
      { id: 'c', dependsOn: ['b'], height: 140 },
    ])
    const ys = ['a', 'b', 'c'].map((id) => positions.get(id)!.y)
    expect(ys[0]).toBeLessThan(ys[1])
    expect(ys[1]).toBeLessThan(ys[2])
  })

  it('并行分支同层横排（同 y、不同 x）', () => {
    const positions = layoutGraphNodes([
      { id: 'root', dependsOn: [], height: 140 },
      { id: 'left', dependsOn: ['root'], height: 140 },
      { id: 'right', dependsOn: ['root'], height: 140 },
    ])
    expect(positions.get('left')!.y).toBe(positions.get('right')!.y)
    expect(positions.get('left')!.x).not.toBe(positions.get('right')!.x)
  })

  it('T-GC-U05 自环 / 未知依赖不抛错，坐标有限', () => {
    const positions = layoutGraphNodes([
      { id: 'a', dependsOn: ['a', 'ghost'], height: 140 },
      { id: 'b', dependsOn: ['a'], height: 140 },
    ])
    for (const id of ['a', 'b']) {
      const position = positions.get(id)!
      expect(Number.isFinite(position.x)).toBe(true)
      expect(Number.isFinite(position.y)).toBe(true)
    }
  })

  it('T-GC-U05 空输入返回空映射（不抛错）', () => {
    expect(layoutGraphNodes([]).size).toBe(0)
  })
})

describe('结构高度估算（T-GC-U02）', () => {
  it('最小 88、最大不超过 320（不再有 220 硬上限）', () => {
    expect(estimateNodeHeight(heightInput())).toBe(ESTIMATE_MIN_HEIGHT)
    const rich = estimateNodeHeight(
      heightInput({
        type: 'AI',
        status: 'RUNNING',
        sessionId: 's1',
        hasPendingInteraction: true,
        approvalPending: true,
        prLinks: [prLink('1'), prLink('2'), prLink('3')],
        resources: [
          { id: 'r1', kind: 'blackboard', title: 't1', value: 'v', url: null, checkRunUrl: null, pullRequestId: null, nodeId: 'a' },
          { id: 'r2', kind: 'blackboard', title: 't2', value: 'v', url: null, checkRunUrl: null, pullRequestId: null, nodeId: 'a' },
        ],
        moreResources: 1,
      }),
    )
    expect(rich).toBeLessThanOrEqual(ESTIMATE_MAX_HEIGHT)
    expect(rich).toBeGreaterThan(220)
  })

  it('分段递增：AI 运行中 / DONE / PR / 产物 / 审批各自增大高度', () => {
    const base = estimateNodeHeight(heightInput({ type: 'AI', status: 'DONE' }))
    const running = estimateNodeHeight(heightInput({ type: 'AI', status: 'RUNNING' }))
    const withPr = estimateNodeHeight(heightInput({ type: 'AI', status: 'DONE', prLinks: [prLink('1')] }))
    const withResource = estimateNodeHeight(
      heightInput({
        type: 'AI',
        status: 'DONE',
        resources: [
          { id: 'r1', kind: 'blackboard', title: 't1', value: 'v', url: null, checkRunUrl: null, pullRequestId: null, nodeId: 'a' },
        ],
      }),
    )
    const approval = estimateNodeHeight(
      heightInput({ type: 'HUMAN', status: 'READY', approvalPending: true }),
    )

    expect(running).toBeGreaterThan(base)
    expect(withPr).toBeGreaterThan(base)
    expect(withResource).toBeGreaterThan(base)
    expect(approval).toBeGreaterThan(estimateNodeHeight(heightInput({ type: 'HUMAN' })))
  })
})

describe('布局签名与测量校正（T-GC-U03 / U04）', () => {
  it('2px 量化：桶内抖动签名不变，跨桶变化签名变化', () => {
    expect(quantizeHeight(141.4)).toBe(142)
    expect(layoutSignature([{ id: 'a', height: 140 }])).toBe(
      layoutSignature([{ id: 'a', height: 140.9 }]),
    )
    expect(layoutSignature([{ id: 'a', height: 142 }])).not.toBe(
      layoutSignature([{ id: 'a', height: 145 }]),
    )
    expect(shouldRelayout(layoutSignature([{ id: 'a', height: 140 }]), layoutSignature([{ id: 'a', height: 140.9 }]))).toBe(false)
    expect(shouldRelayout(layoutSignature([{ id: 'a', height: 140 }]), layoutSignature([{ id: 'a', height: 144 }]))).toBe(true)
  })

  it('节点集合变化签名变化', () => {
    const single = layoutSignature([{ id: 'a', height: 120 }])
    const pair = layoutSignature([{ id: 'a', height: 120 }, { id: 'b', height: 120 }])
    expect(pair).not.toBe(single)
    expect(shouldRelayout(null, single)).toBe(true)
  })

  it('T-GC-U03 测量高度参与二次布局；缺失/0 高度回退估算', () => {
    const instanceData = instance([
      node({ id: 'a', type: 'AI', status: 'DONE' }),
      node({ id: 'b', type: 'AI', status: 'DONE', dependsOn: ['a'] }),
    ])
    const estimated = buildGraphViewModel(instanceData)
    const measured = buildGraphViewModel(instanceData, {
      measuredHeights: new Map([
        ['a', 300],
        ['b', 0],
      ]),
    })
    const estimatedB = estimated.nodes.find((item) => item.id === 'b')!.position.y
    const measuredB = measured.nodes.find((item) => item.id === 'b')!.position.y
    expect(measuredB).toBeGreaterThan(estimatedB)
    expect(Number.isFinite(measured.nodes.find((item) => item.id === 'b')!.position.y)).toBe(true)
  })
})

describe('卡片视图模型（T-GC-U16）', () => {
  it('approvalPending 由类型与状态派生，AI READY 不算待审批', () => {
    const view = buildGraphViewModel(
      instance([
        node({ id: 'h1', type: 'HUMAN', status: 'READY' }),
        node({ id: 'h2', type: 'HUMAN', status: 'DONE' }),
        node({ id: 'a1', type: 'AI', status: 'READY' }),
      ]),
    )
    expect(view.nodes.find((item) => item.id === 'h1')!.data.approvalPending).toBe(true)
    expect(view.nodes.find((item) => item.id === 'h2')!.data.approvalPending).toBe(false)
    expect(view.nodes.find((item) => item.id === 'a1')!.data.approvalPending).toBe(false)
  })

  it('QUEUED 节点透传 queuedAt/queuePosition 且不误判待审批/运行中', () => {
    const queuedAt = new Date(2026, 11, 23, 8, 30).toISOString()
    const view = buildGraphViewModel(
      instance([
        node({
          id: 'q1',
          type: 'AI',
          status: 'QUEUED',
          queuedAt,
          queuePosition: 2,
        }),
      ]),
    )
    const data = view.nodes.find((item) => item.id === 'q1')!.data
    expect(data.queuedAt).toBe(queuedAt)
    expect(data.queuePosition).toBe(2)
    expect(data.approvalPending).toBe(false)
    // 排队中节点不进入实例资源归属的「执行中节点」集合
    const ownership = buildResourceOwnership({
      ...instance([
        node({ id: 'q1', type: 'AI', status: 'QUEUED', queuedAt, queuePosition: 2 }),
      ]),
      additionalPrompts: [{ key: 'p1', value: '提示词' }],
    })
    expect(ownership.byNode.get('q1')).toEqual([])
    expect(ownership.instanceResources.some((item) => item.kind === 'prompt')).toBe(true)
  })

  it('PR 与资源单源：prLinks 唯一，resources 不含 PR', () => {
    const view = buildGraphViewModel(instance([node({ id: 'a' })]))
    // 节点级 PR 不进入 resources 由 graph-layout.resources 覆盖；此处断言 VM 不含运行时时序字段
    expect(view.nodes[0].data.prLinks).toEqual([])
    expect(view.nodes[0].data.resources).toEqual([])
    expect(view.nodes[0].data).not.toHaveProperty('durationText')
    expect(view.nodes[0].data).not.toHaveProperty('tokenText')
    expect(MAX_NODE_RESOURCES).toBe(2)
  })

  it('T-WCLP-CARD4 tokenUsage 透传，变化时使卡片数据失效以触发轮询更新', () => {
    const before = buildGraphViewModel(
      instance([node({ id: 'a', type: 'AI', status: 'DONE', tokenUsage: 100 })]),
    )
    expect(before.nodes[0].data.tokenUsage).toBe(100)

    const after = buildGraphViewModel(
      instance([node({ id: 'a', type: 'AI', status: 'DONE', tokenUsage: 200 })]),
      { previousNodes: before.nodes },
    )
    expect(after.nodes[0].data.tokenUsage).toBe(200)
    expect(after.nodes[0].data).not.toBe(before.nodes[0].data)
  })

  it('模型名按节点自身 Harness 解析，缺失回退 modelId', () => {
    const view = buildGraphViewModel(
      instance([
        node({
          id: 'a',
          agentConfig: { acpServerType: 'opencode', modeId: null, modelId: 'gpt-4o', initNewWorktree: false },
        }),
        node({
          id: 'b',
          agentConfig: { acpServerType: 'claude_code', modeId: null, modelId: 'sonnet', initNewWorktree: false },
        }),
      ]),
      {
        modelLabelsByHarness: {
          opencode: { 'gpt-4o': 'GPT-4o' },
          claude_code: { sonnet: 'Claude Sonnet' },
        },
      },
    )
    expect(view.nodes.find((item) => item.id === 'a')!.data.model).toBe('GPT-4o')
    expect(view.nodes.find((item) => item.id === 'b')!.data.model).toBe('Claude Sonnet')

    const fallback = buildGraphViewModel(
      instance([
        node({
          id: 'c',
          agentConfig: { acpServerType: 'opencode', modeId: null, modelId: 'unknown-model', initNewWorktree: false },
        }),
      ]),
      { modelLabelsByHarness: { opencode: {} } },
    )
    expect(fallback.nodes[0].data.model).toBe('unknown-model')
  })
})

describe('引用稳定性（T-GC-U18）', () => {
  it('相同 instance 二次构建复用 data 与节点引用', () => {
    const instanceData = instance([
      node({ id: 'a', type: 'AI', status: 'DONE' }),
      node({ id: 'b', type: 'HUMAN', dependsOn: ['a'] }),
    ])
    const first = buildGraphViewModel(instanceData)
    const second = buildGraphViewModel(instanceData, { previousNodes: first.nodes })
    expect(second.nodes[0]).toBe(first.nodes[0])
    expect(second.nodes[0].data).toBe(first.nodes[0].data)
    expect(second.nodes[1].data).toBe(first.nodes[1].data)
  })

  it('单节点状态变化只替换该节点 data', () => {
    const before = buildGraphViewModel(
      instance([node({ id: 'a', type: 'AI', status: 'DONE' }), node({ id: 'b', type: 'AI', status: 'DONE' })]),
    )
    const after = buildGraphViewModel(
      instance([node({ id: 'a', type: 'AI', status: 'DONE' }), node({ id: 'b', type: 'AI', status: 'RUNNING' })]),
      { previousNodes: before.nodes },
    )
    expect(after.nodes[0].data).toBe(before.nodes[0].data)
    expect(after.nodes[1].data).not.toBe(before.nodes[1].data)
  })

  it('mergeGraphNodes 保留未变化节点的对象与 measured 尺寸', () => {
    const before = buildGraphViewModel(instance([node({ id: 'a', type: 'AI', status: 'DONE' })]))
    const measuredNode = { ...before.nodes[0], measured: { width: 320, height: 132 } }
    const next = buildGraphViewModel(instance([node({ id: 'a', type: 'AI', status: 'RUNNING' })])).nodes
    const merged = mergeGraphNodes([measuredNode], next)
    expect(merged[0].data.status).toBe('RUNNING')
    expect(merged[0].measured).toEqual({ width: 320, height: 132 })
  })
})

describe('连线（语义着色见 graph-edges）', () => {
  it('strokeWidth=2 且带箭头指向下游', () => {
    const view = buildGraphViewModel(instance([node({ id: 'a' }), node({ id: 'b', dependsOn: ['a'] })]))
    expect(view.edges).toHaveLength(1)
    const edge = view.edges[0]
    expect(edge.source).toBe('a')
    expect(edge.target).toBe('b')
    expect(edge.style).toMatchObject({ strokeWidth: 2 })
    expect(edge.markerEnd).toBeTruthy()
  })

  it('节点 data 宽度统一为 320', () => {
    const view = buildGraphViewModel(instance([node({ id: 'a' })]))
    expect(view.nodes[0].style).toMatchObject({ width: GRAPH_NODE_WIDTH })
  })
})

describe('pickFocusWindow（执行中节点前后各 2 卡片窗口，T-GC-U17）', () => {
  const vertical = Array.from({ length: 7 }, (_, index) => ({
    id: `n${index + 1}`,
    position: { x: 0, y: index * 150 },
  }))

  it('T-WFI1 执行中节点居中：取前后各 2 个', () => {
    expect(pickFocusWindow(vertical, ['n4'])).toEqual(['n2', 'n3', 'n4', 'n5', 'n6'])
  })

  it('T-WFI2 执行中在首/尾时索引越界自动收敛', () => {
    expect(pickFocusWindow(vertical, ['n1'])).toEqual(['n1', 'n2', 'n3'])
    expect(pickFocusWindow(vertical, ['n7'])).toEqual(['n5', 'n6', 'n7'])
  })

  it('T-WFI3 多执行中节点取布局序最靠前者作为中心', () => {
    expect(pickFocusWindow(vertical, ['n6', 'n3'])).toEqual(['n1', 'n2', 'n3', 'n4', 'n5'])
  })

  it('T-WFI4 无执行中节点返回空数组', () => {
    expect(pickFocusWindow(vertical, [])).toEqual([])
    expect(pickFocusWindow(vertical, ['ghost'])).toEqual([])
  })

  it('T-WFI5 同层（y 相同）按 x 稳定排序', () => {
    const sameLayer = [
      { id: 'a', position: { x: 400, y: 0 } },
      { id: 'b', position: { x: 0, y: 0 } },
      { id: 'c', position: { x: 200, y: 0 } },
      { id: 'd', position: { x: 0, y: 150 } },
    ]
    expect(pickFocusWindow(sameLayer, ['c'], 0, 0)).toEqual(['c'])
    expect(pickFocusWindow(sameLayer, ['c'], 1, 0)).toEqual(['b', 'c'])
    expect(pickFocusWindow(sameLayer, ['a'], 0, 1)).toEqual(['a', 'd'])
  })
})

describe('排队中节点轮询刷新（T-WFQ-GRAPH-UPDATE）', () => {
  it('仅 queuePosition 或 queuedAt 变化时，buildGraphViewModel(previousNodes) 与 mergeGraphNodes 均替换该节点 data，未变化兄弟复用', () => {
    const t1 = new Date(2026, 11, 23, 8, 30).toISOString()
    const t2 = new Date(2026, 11, 23, 8, 45).toISOString()
    const build = (
      queuePosition: number,
      queuedAt: string,
      previousNodes?: ReturnType<typeof buildGraphViewModel>['nodes'],
    ) =>
      buildGraphViewModel(
        instance([
          node({ id: 'q1', type: 'AI', status: 'QUEUED', queuedAt, queuePosition }),
          node({ id: 'q2', type: 'AI', status: 'QUEUED', queuedAt: t1, queuePosition: 4 }),
        ]),
        { previousNodes },
      )

    const before = build(3, t1)
    expect(before.nodes[0].data.queuePosition).toBe(3)
    expect(before.nodes[0].data.queuedAt).toBe(t1)

    // 仅排位前移 3 → 2：q1 data 引用必须替换，q2 复用
    const afterPosition = build(2, t1, before.nodes)
    expect(afterPosition.nodes[0].data).not.toBe(before.nodes[0].data)
    expect(afterPosition.nodes[0].data.queuePosition).toBe(2)
    expect(afterPosition.nodes[0].data.queuedAt).toBe(t1)
    expect(afterPosition.nodes[1].data).toBe(before.nodes[1].data)

    // 仅进入排队时间刷新 t1 → t2：q1 data 引用必须替换，q2 继续复用
    const afterTime = build(2, t2, afterPosition.nodes)
    expect(afterTime.nodes[0].data).not.toBe(afterPosition.nodes[0].data)
    expect(afterTime.nodes[0].data.queuedAt).toBe(t2)
    expect(afterTime.nodes[0].data.queuePosition).toBe(2)
    expect(afterTime.nodes[1].data).toBe(afterPosition.nodes[1].data)

    // mergeGraphNodes 同样感知排队字段变化：替换变化节点并保留 measured，未变化节点原对象复用
    const measuredQ1 = {
      ...afterPosition.nodes[0],
      measured: { width: 320, height: 140 },
    }
    const merged = mergeGraphNodes(
      [measuredQ1, afterPosition.nodes[1]],
      [afterTime.nodes[0], afterTime.nodes[1]],
    )
    expect(merged[0].data).toBe(afterTime.nodes[0].data)
    expect(merged[0].data.queuePosition).toBe(2)
    expect(merged[0].data.queuedAt).toBe(t2)
    expect(merged[0].measured).toEqual({ width: 320, height: 140 })
    expect(merged[1]).toBe(afterPosition.nodes[1])
  })
})
