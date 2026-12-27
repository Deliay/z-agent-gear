import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser'
import { GET_ACP_SERVER_OPTIONS } from '@/graphql/queries'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'
import WorkflowGraphView from '../WorkflowGraphView'
import NodeDetailDrawer, { type NodeDetailTarget } from '../NodeDetailDrawer'

function node(
  id: string,
  overrides: Partial<WorkflowNodeData> = {},
): WorkflowNodeData {
  return {
    id,
    nodeKey: id,
    type: 'AI',
    name: id,
    description: null,
    status: 'READY',
    stage: '设计阶段',
    sessionId: null,
    prompts: null,
    artifactTitles: null,
    agentConfig: { acpServerType: 'opencode', modeId: null, modelId: 'gpt-4o', initNewWorktree: false },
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

function pr(id: string, nodeId: string) {
  return {
    pullRequestId: `acme/repo#${id}`,
    prUrl: `https://github.com/acme/repo/pull/${id}`,
    nodeId,
    nodeName: nodeId,
    registeredAt: '',
    checkRunUrl: `https://checks/${id}`,
    lastSyncedCommitSha: 'abcdef1',
    lastSyncAt: '',
    lastSyncError: null,
  }
}

function artifact(key: string, value = '内容') {
  return { key, value, updatedAt: '' }
}

/** 最坏数据：8 节点、2 Harness、2 PR、3 产物、1 待审批、1 失败、1 返工、长标题、2 阶段 */
function worstInstance(): WorkflowInstanceData {
  const longName = '这是一个用于验证两行标题截断与卡片几何稳定性的超长中文节点名称'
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
    nodes: [
      node('n1', { name: longName, status: 'DONE' }),
      node('n2', { name: '实现方案', status: 'DONE', dependsOn: ['n1'], stage: '实现阶段' }),
      node('n3', {
        name: '并行校验',
        status: 'FAILED',
        dependsOn: ['n2'],
        stage: '实现阶段',
        agentConfig: { acpServerType: 'claude_code', modeId: null, modelId: 'sonnet', initNewWorktree: false },
      }),
      node('n4', { name: '人类评审', type: 'HUMAN', status: 'READY', dependsOn: ['n2'], stage: '实现阶段', agentConfig: null }),
      node('n5', { name: '返工实现', status: 'REWORK', dependsOn: ['n4'], stage: '实现阶段', reworkCount: 2 }),
      node('n6', { name: '产物收集', status: 'DONE', dependsOn: ['n5'], stage: '实现阶段' }),
      node('n7', { name: '验收', type: 'HUMAN', status: 'DONE', dependsOn: ['n6'], stage: '评审阶段', agentConfig: null }),
      node('n8', { name: '归档', status: 'READY', dependsOn: ['n7'], stage: '评审阶段' }),
    ],
    blackboard: [
      artifact('n6-产物收集-产物-变更摘要'),
      artifact('n6-产物收集-产物-测试报告'),
      artifact('n6-产物收集-产物-回滚预案'),
    ],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [pr('1', 'n2'), pr('2', 'n2')],
    createdAt: '',
    updatedAt: '',
  }
}

function threeNodeInstance(): WorkflowInstanceData {
  const base = worstInstance()
  return {
    ...base,
    nodes: [
      node('a', { status: 'DONE' }),
      node('b', { status: 'DONE', dependsOn: ['a'], stage: '实现阶段' }),
      node('c', { status: 'DONE', dependsOn: ['b'], stage: '实现阶段' }),
    ],
    blackboard: [],
    pullRequestLinks: [],
  }
}

function singleRunningInstance(): WorkflowInstanceData {
  return {
    ...threeNodeInstance(),
    nodes: [node('r1', { status: 'RUNNING', startedAt: '2026-12-12T00:00:00Z' })],
  }
}

function promptInstance(): WorkflowInstanceData {
  return {
    ...threeNodeInstance(),
    nodes: [node('r1', { status: 'RUNNING' })],
    additionalPrompts: [
      { key: 'p1', value: '提示一' },
      { key: 'p2', value: '提示二' },
      { key: 'p3', value: '提示三' },
    ],
  }
}

function viewportScale(): number {
  const viewport = document.querySelector<HTMLElement>('.react-flow__viewport')
  if (!viewport) return 0
  const transform = getComputedStyle(viewport).transform
  if (!transform.startsWith('matrix')) return 1
  return Number(transform.slice(transform.indexOf('(') + 1).split(',')[0])
}

function rectsIntersect(a: DOMRect, b: DOMRect, tolerance = 1): boolean {
  return (
    a.left < b.right - tolerance &&
    a.right > b.left + tolerance &&
    a.top < b.bottom - tolerance &&
    a.bottom > b.top + tolerance
  )
}

/** 解析颜色 alpha（rgb/rgba/color(srgb)/oklch 第四分量） */
function colorAlpha(value: string): number {
  const numbers = value.match(/-?[\d.]+/g)?.map(Number) ?? []
  const hasAlpha = value.includes('/') || value.startsWith('rgba')
  return hasAlpha && numbers.length >= 4 ? numbers[numbers.length - 1] : 1
}

const ACP_MOCK_TYPES = ['opencode', 'claude_code']

function graphMocks() {
  return ACP_MOCK_TYPES.map((type) => ({
    request: {
      query: GET_ACP_SERVER_OPTIONS,
      variables: { controllerId: 'ctrl-1', acpServerType: type },
    },
    result: {
      data: {
        acpServerOptions: {
          modes: [],
          models: [{ id: type === 'opencode' ? 'gpt-4o' : 'sonnet', name: 'Model', provider: 'p' }],
          currentModeId: null,
          currentModelId: null,
          probedAt: null,
        },
      },
    },
  }))
}

function Harness({
  instance,
  onOpenDetail,
}: {
  instance: WorkflowInstanceData
  onOpenDetail?: (target: NodeDetailTarget) => void
}) {
  const [target, setTarget] = useState<NodeDetailTarget | null>(null)
  return (
    <div style={{ width: '100%', height: '760px' }}>
      <WorkflowGraphView
        instance={instance}
        onOpenDetail={(next) => {
          onOpenDetail?.(next)
          setTarget(next)
        }}
      />
      <NodeDetailDrawer
        open={target != null}
        onOpenChange={(open) => {
          if (!open) setTarget(null)
        }}
        instance={instance}
        target={target}
      />
    </div>
  )
}

function cardElements(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-testid^="workflow-node-card-"]')]
}

async function waitForCards(count: number) {
  await vi.waitFor(() => {
    expect(cardElements().length).toBe(count)
  }, { timeout: 5000 })
  // 允许一次测量后的二次布局与动画帧完成
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

function overlaps(a: DOMRect, b: DOMRect, tolerance = 1): boolean {
  return (
    a.left < b.right - tolerance &&
    a.right > b.left + tolerance &&
    a.top < b.bottom - tolerance &&
    a.bottom > b.top + tolerance
  )
}

describe('工作流图形画布（L2-b 真实浏览器）', () => {
  it('T-GC-B01 最坏数据下任意两卡片矩形不相交', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={worstInstance()} />, { mocks: graphMocks() })
    await waitForCards(8)

    const rects = cardElements().map((element) => element.getBoundingClientRect())
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(overlaps(rects[i], rects[j]), `卡片 ${i} 与 ${j} 重叠`).toBe(false)
      }
    }
  })

  it('T-GC-B02 连线采样点不落在任何节点卡片内（内缩 2px）', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={threeNodeInstance()} />, { mocks: graphMocks() })
    await waitForCards(3)

    const paths = [...document.querySelectorAll<SVGPathElement>('.react-flow__edge-path')]
    expect(paths.length).toBe(2)
    const cardRects = cardElements().map((element) => element.getBoundingClientRect())

    for (const path of paths) {
      const matrix = path.getScreenCTM()
      expect(matrix).not.toBeNull()
      const total = path.getTotalLength()
      for (let distance = 0; distance <= total; distance += 6) {
        const point = path.getPointAtLength(distance).matrixTransform(matrix!)
        for (const rect of cardRects) {
          const inside =
            point.x > rect.left + 2 &&
            point.x < rect.right - 2 &&
            point.y > rect.top + 2 &&
            point.y < rect.bottom - 2
          expect(
            inside,
            `连线采样点 (${point.x.toFixed(1)}, ${point.y.toFixed(1)}) 落入卡片 [${rect.left.toFixed(1)}, ${rect.top.toFixed(1)}]`,
          ).toBe(false)
        }
      }
    }
  })

  it('T-GC-B03 阶段带位于卡片之下（负 z-index）且不拦截指针', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={worstInstance()} />, { mocks: graphMocks() })
    await waitForCards(8)

    const band = document.querySelector<HTMLElement>('[data-testid^="stage-band-"]')
    expect(band).not.toBeNull()
    expect(Number(getComputedStyle(band!).zIndex)).toBeLessThan(0)
    expect(getComputedStyle(band!).pointerEvents).toBe('none')

    // 测量后布局可能超出首屏：先点击「适配视图」使所有卡片可见，再取样命中元素
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="graph-fit-view"]')!)
    await new Promise((resolve) => setTimeout(resolve, 500))

    const flow = document.querySelector<HTMLElement>('.react-flow')!
    const flowRect = flow.getBoundingClientRect()
    const card = cardElements().find((element) => {
      const rect = element.getBoundingClientRect()
      return (
        rect.left >= flowRect.left &&
        rect.top >= flowRect.top &&
        rect.right <= flowRect.right &&
        rect.bottom <= flowRect.bottom
      )
    })
    expect(card).toBeDefined()
    const rect = card!.getBoundingClientRect()
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    )
    expect(hit).not.toBeNull()
    // 命中卡片或其后代（阶段带 pointer-events-none，不会拦截指针）
    expect(hit === card || card!.contains(hit), `hit=${hit?.className ?? 'null'}`).toBe(true)
  })

  it('T-GC-B07 少节点初始不过度放大，卡片宽度 320±2', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={threeNodeInstance()} />, { mocks: graphMocks() })
    await waitForCards(3)

    const width = cardElements()[0].getBoundingClientRect().width
    expect(Math.abs(width - 320)).toBeLessThanOrEqual(2)
    const viewport = document.querySelector<HTMLElement>('.react-flow__viewport')
    const transform = getComputedStyle(viewport!).transform
    const scale = transform.startsWith('matrix') ? Number(transform.split('(')[1].split(',')[0]) : 1
    expect(scale).toBeLessThanOrEqual(1.01)
  })

  it('T-GC-B07b 单节点 RUNNING 时自动定位不放大超过 1x', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={singleRunningInstance()} />, { mocks: graphMocks() })
    await waitForCards(1)

    await vi.waitFor(() => expect(viewportScale()).toBeLessThanOrEqual(1.01), { timeout: 5000 })
    expect(viewportScale()).toBeGreaterThan(0)
  })

  it('T-GC-B08 1280 / 1440 桌面视口无横向溢出', async () => {
    await setViewport('DESKTOP')
    const { container } = await renderWithProviders(<Harness instance={worstInstance()} />, {
      mocks: graphMocks(),
    })
    await waitForCards(8)
    expectNoHorizontalOverflow(container)

    await setViewport('DESKTOP_WIDE')
    expectNoHorizontalOverflow(container)
  })

  it('T-GC-B09 点击唯一：卡片非交互区/标题各只打开一次详情', async () => {
    await setViewport('DESKTOP')
    const onOpenDetail = vi.fn()
    await renderWithProviders(<Harness instance={threeNodeInstance()} onOpenDetail={onOpenDetail} />, {
      mocks: graphMocks(),
    })
    await waitForCards(3)

    const first = cardElements()[0]
    fireEvent.click(first)
    expect(onOpenDetail).toHaveBeenCalledTimes(1)

    onOpenDetail.mockClear()
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="node-title-a"]')!)
    expect(onOpenDetail).toHaveBeenCalledTimes(1)
  })

  it('T-GC-B10 点击「去审批」打开抽屉且结论输入获得焦点', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={worstInstance()} />, { mocks: graphMocks() })
    await waitForCards(8)

    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="node-approval-entry-n4"]')!)

    await vi.waitFor(() => {
      const drawer = document.querySelector('[data-testid="node-detail-drawer"]')
      expect(drawer).not.toBeNull()
      const input = document.querySelector<HTMLTextAreaElement>('[data-testid="human-node-input"]')
      expect(input).not.toBeNull()
      expect(document.activeElement).toBe(input)
    }, { timeout: 5000 })
  })

  it('T-GC-B11 产物「+N」入口完整落在卡片内（未被裁切）', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={worstInstance()} />, { mocks: graphMocks() })
    await waitForCards(8)

    const more = document.querySelector<HTMLElement>('[data-testid="resource-more"]')
    expect(more).not.toBeNull()
    const card = more!.closest('[data-testid^="workflow-node-card-"]') as HTMLElement
    const moreRect = more!.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    expect(moreRect.width).toBeGreaterThan(0)
    expect(moreRect.right).toBeLessThanOrEqual(cardRect.right + 1)
    expect(moreRect.bottom).toBeLessThanOrEqual(cardRect.bottom + 1)

    // 点击「+N」→ 抽屉展示该节点全部产物
    fireEvent.click(more!)
    await vi.waitFor(() => {
      const drawer = document.querySelector('[data-testid="node-detail-drawer"]')
      expect(drawer).not.toBeNull()
      expect(drawer!.textContent).toContain('变更摘要')
      expect(drawer!.textContent).toContain('测试报告')
      expect(drawer!.textContent).toContain('回滚预案')
    }, { timeout: 5000 })
  })

  it('T-GC-B11b 追加提示词「+N」打开抽屉展示全部提示词', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={promptInstance()} />, { mocks: graphMocks() })
    await waitForCards(1)

    const more = document.querySelector<HTMLElement>('[data-testid="resource-more"]')
    expect(more).not.toBeNull()
    expect(more!.textContent).toContain('1')

    fireEvent.click(more!)
    await vi.waitFor(() => {
      const section = document.querySelector('[data-testid="drawer-prompts-section"]')
      expect(section).not.toBeNull()
      for (const key of ['p1', 'p2', 'p3']) {
        expect(document.querySelector(`[data-testid="drawer-prompt-${key}"]`)).not.toBeNull()
      }
      expect(section!.textContent).toContain('提示三')
    }, { timeout: 5000 })
  })

  it('T-GC-B12 超长标题两行内截断且保留完整 title', async () => {
    await setViewport('DESKTOP')
    await renderWithProviders(<Harness instance={worstInstance()} />, { mocks: graphMocks() })
    await waitForCards(8)

    const title = document.querySelector<HTMLElement>('[data-testid="node-title-n1"]')!
    const style = getComputedStyle(title)
    const lineHeight = Number.parseFloat(style.lineHeight)
    // line-clamp 通过 overflow 裁切：可视高度受 2 行约束，完整文本保留在 title
    expect(title.clientHeight).toBeLessThanOrEqual(lineHeight * 2 + 2)
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1)
    expect(title.getAttribute('title')).toContain('超长中文节点名称')
  })

  it('T-GC-B05 MiniMap 遮罩半透明且状态色可辨', async () => {
    await setViewport('DESKTOP')
    const onOpenDetail = vi.fn()
    await renderWithProviders(<Harness instance={worstInstance()} onOpenDetail={onOpenDetail} />, {
      mocks: graphMocks(),
    })
    await waitForCards(8)

    const mask = document.querySelector<SVGElement>('.react-flow__minimap-mask')
    expect(mask).not.toBeNull()
    const maskFill = getComputedStyle(mask!).fill
    expect(colorAlpha(maskFill)).toBeLessThan(1)

    const minimapNodes = [...document.querySelectorAll<SVGElement>('.react-flow__minimap-node')]
    expect(minimapNodes.length).toBeGreaterThan(0)
    const nodeFill = getComputedStyle(minimapNodes[0]).fill
    expect(nodeFill.length).toBeGreaterThan(0)
    expect(nodeFill).not.toBe(maskFill)
  })

  it('T-GC-B06 画布顶部无实例资源行，首卡不被工具条遮挡，且缩放控件与版权标识不重叠', async () => {
    await setViewport('DESKTOP')
    const instanceWithResource: WorkflowInstanceData = {
      ...worstInstance(),
      pullRequestLinks: [pr('1', 'n2'), pr('2', 'n2'), pr('9', 'ghost-node')],
    }
    await renderWithProviders(<Harness instance={instanceWithResource} />, { mocks: graphMocks() })
    await waitForCards(8)

    expect(document.querySelector<HTMLElement>('[data-testid="instance-resource-row"]')).toBeNull()

    const fitButton = document.querySelector<HTMLElement>('[data-testid="graph-fit-view"]')
    expect(fitButton).not.toBeNull()
    const chrome = fitButton!.parentElement!.parentElement!
    expect(chrome.querySelector('[data-testid="instance-resource-row"]')).toBeNull()
    expect(chrome.querySelector('[data-testid="resource-row"]')).toBeNull()

    fireEvent.click(fitButton!)
    await new Promise((resolve) => setTimeout(resolve, 500))

    const chromeRect = chrome.getBoundingClientRect()
    const minTop = Math.min(...cardElements().map((element) => element.getBoundingClientRect().top))
    expect(minTop).toBeGreaterThanOrEqual(chromeRect.bottom - 1)

    const controls = document.querySelector<HTMLElement>('.react-flow__controls')
    const attribution = document.querySelector<HTMLElement>('.react-flow__attribution')
    expect(controls).not.toBeNull()
    expect(attribution).not.toBeNull()
    expect(rectsIntersect(controls!.getBoundingClientRect(), attribution!.getBoundingClientRect())).toBe(false)
  })
})

describe('工作流图形画布排队中节点（QUEUED）', () => {
  it('T-WFQ-GRAPH-BROWSER 展静态排队中/排位/时间，无活动连接行与人工入口，无横向溢出', async () => {
    await setViewport('DESKTOP')
    const queuedAt = new Date(2026, 11, 23, 8, 30).toISOString()
    const inst: WorkflowInstanceData = {
      ...threeNodeInstance(),
      nodes: [
        node('q1', { status: 'QUEUED', queuedAt, queuePosition: 1 }),
        node('r1', { status: 'RUNNING', dependsOn: ['q1'] }),
      ],
    }
    await renderWithProviders(<Harness instance={inst} />, { mocks: graphMocks() })
    await waitForCards(2)

    const queuedCard = cardElements().find(
      (element) => element.getAttribute('data-status') === 'QUEUED',
    )
    expect(queuedCard).toBeTruthy()
    expect(queuedCard!.textContent).toContain('排队中')
    expect(queuedCard!.textContent).toContain('排队中 · 第 1 位')
    expect(queuedCard!.textContent).toContain('进入排队 12-23 08:30')
    expect(queuedCard!.querySelector('[data-testid^="node-live-activity-"]')).toBeNull()
    expect(queuedCard!.querySelector('[data-testid^="node-pending-interaction-"]')).toBeNull()
    expectNoHorizontalOverflow(document.documentElement)
  })
})

describe('工作流图形画布暗色主题（L2-b）', () => {
  it('T-GC-B04 暗色下中性连线与画布背景对比度 ≥ 3:1', async () => {
    await setViewport('DESKTOP')
    const neutralInstance: WorkflowInstanceData = {
      ...threeNodeInstance(),
      nodes: [
        node('a', { status: 'DONE' }),
        node('b', { status: 'READY', dependsOn: ['a'], stage: '实现阶段' }),
      ],
    }
    await renderWithProviders(<Harness instance={neutralInstance} />, {
      mocks: graphMocks(),
      theme: 'dark',
    })
    await waitForCards(2)
    await vi.waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(true)
    })

    const path = document.querySelector<SVGPathElement>('.react-flow__edge-path')
    expect(path).not.toBeNull()
    const stroke = getComputedStyle(path!).stroke

    // 解析 oklch()/color(srgb)/rgb()，按 alpha 与暗色背景合成后计算相对亮度比
    const clamp = (value: number) => Math.min(1, Math.max(0, value))
    const toSrgb = (value: number) => {
      const v = clamp(value)
      return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055
    }
    const parse = (value: string): [number, number, number, number] => {
      const numbers = value.match(/-?[\d.]+/g)?.map(Number) ?? []
      if (value.startsWith('oklch')) {
        const [l = 0, c = 0, h = 0] = numbers
        const alpha = numbers.length > 3 ? numbers[3] : 1
        const hRad = (h * Math.PI) / 180
        const a = c * Math.cos(hRad)
        const b = c * Math.sin(hRad)
        const lPrime = l + 0.3963377774 * a + 0.2158037573 * b
        const mPrime = l - 0.1055613458 * a - 0.0638541728 * b
        const sPrime = l - 0.0894841775 * a - 1.291485548 * b
        const l3 = lPrime ** 3
        const m3 = mPrime ** 3
        const s3 = sPrime ** 3
        const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3
        const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3
        const blue = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3
        return [toSrgb(r) * 255, toSrgb(g) * 255, toSrgb(blue) * 255, alpha]
      }
      const [r = 0, g = 0, b = 0] = numbers
      const alpha = numbers.length > 3 ? numbers[3] : 1
      const isFloat = value.startsWith('color(') || (r <= 1 && g <= 1 && b <= 1)
      const scale = isFloat ? 255 : 1
      return [r * scale, g * scale, b * scale, alpha]
    }
    const luminance = ([r, g, b]: [number, number, number]) => {
      const channel = (value: number) => {
        const v = value / 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }
    const bg = parse(getComputedStyle(document.body).backgroundColor)
    const [fr, fgGreen, fb, alpha] = parse(stroke)
    const fg: [number, number, number] = [
      fr * alpha + bg[0] * (1 - alpha),
      fgGreen * alpha + bg[1] * (1 - alpha),
      fb * alpha + bg[2] * (1 - alpha),
    ]
    const [light, dark] = [luminance(fg), luminance([bg[0], bg[1], bg[2]])].sort((a, b) => b - a)
    const ratio = (light + 0.05) / (dark + 0.05)
    expect(ratio).toBeGreaterThanOrEqual(3)
    expect(path!.style.stroke.length + (path!.getAttribute('stroke')?.length ?? 0)).toBeGreaterThan(0)
  })
})
