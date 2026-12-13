import { describe, expect, it } from 'vitest'
import { STAGE_BAND_PADDING, computeStageBands } from '../graph-stages'

function bandNode(id: string, stage: string | null, x: number, y: number, height = 120) {
  return { id, stage, position: { x, y }, width: 320, height }
}

describe('阶段分组（T-GC-U11）', () => {
  it('空/空白 stage 剔除；按组内最小 y 排序', () => {
    const result = computeStageBands([
      bandNode('a', '实现', 0, 400),
      bandNode('b', '设计', 0, 0),
      bandNode('c', '', 0, 200),
      bandNode('d', '   ', 0, 240),
      bandNode('e', null, 0, 280),
    ])
    expect(result.degraded).toBe(false)
    expect(result.bands.map((band) => band.stage)).toEqual(['设计', '实现'])
  })

  it('包围盒外扩 16px 且包含组内所有节点', () => {
    const result = computeStageBands([
      bandNode('a', '设计', 0, 0, 100),
      bandNode('b', '设计', 400, 100, 100),
      bandNode('c', '实现', 0, 400, 100),
      bandNode('d', '实现', 400, 500, 100),
    ])
    const design = result.bands.find((band) => band.stage === '设计')!
    expect(design.x).toBe(-STAGE_BAND_PADDING)
    expect(design.y).toBe(-STAGE_BAND_PADDING)
    expect(design.width).toBe(720 + STAGE_BAND_PADDING * 2)
    expect(design.height).toBe(200 + STAGE_BAND_PADDING * 2)
    // 包含组内所有节点矩形
    for (const node of [bandNode('a', '设计', 0, 0, 100), bandNode('b', '设计', 400, 100, 100)]) {
      expect(design.x).toBeLessThanOrEqual(node.position.x)
      expect(design.y).toBeLessThanOrEqual(node.position.y)
      expect(design.x + design.width).toBeGreaterThanOrEqual(node.position.x + 320)
      expect(design.y + design.height).toBeGreaterThanOrEqual(node.position.y + 100)
    }
  })

  it('可自定义外扩距离', () => {
    const result = computeStageBands(
      [bandNode('a', '设计', 0, 0), bandNode('b', '实现', 0, 400)],
      { padding: 8 },
    )
    expect(result.bands[0].x).toBe(-8)
  })
})

describe('阶段降级（T-GC-U12）', () => {
  it('无阶段 / 仅一个阶段时不画带', () => {
    expect(computeStageBands([]).bands).toEqual([])
    expect(computeStageBands([bandNode('a', '', 0, 0)]).bands).toEqual([])
    expect(
      computeStageBands([bandNode('a', '设计', 0, 0), bandNode('b', '设计', 0, 300)]).bands,
    ).toEqual([])
  })

  it('组间纵向区间交叉 > 50% 时 degraded=true 且不画带', () => {
    const result = computeStageBands([
      bandNode('a', '设计', 0, 0, 120),
      bandNode('b', '实现', 0, 50, 120),
    ])
    expect(result.degraded).toBe(true)
    expect(result.bands).toEqual([])
  })

  it('交叉未超阈值时正常画带', () => {
    const result = computeStageBands([
      bandNode('a', '设计', 0, 0, 120),
      bandNode('b', '实现', 0, 300, 120),
    ])
    expect(result.degraded).toBe(false)
    expect(result.bands).toHaveLength(2)
  })
})
