import { describe, expect, it } from 'vitest'
import { BLACKBOARD_REJECT_PREFIX, parseBlackboardKey } from '../blackboard-key'

describe('parseBlackboardKey 黑板复合键解析（T-WFUX1）', () => {
  it('产物键解析为可读标题与键内来源节点名', () => {
    const parsed = parseBlackboardKey('n1-产品需求-产物-产品需求文档')

    expect(parsed).toEqual({
      kind: 'artifact',
      title: '产品需求文档',
      nodeLabel: '产品需求',
      nodeId: 'n1',
    })
  })

  it('产物键缺失节点名时通过 nodeNameById 反查来源节点', () => {
    const parsed = parseBlackboardKey('n2--产物-技术方案', { n2: '技术设计' })

    expect(parsed.kind).toBe('artifact')
    expect(parsed.title).toBe('技术方案')
    expect(parsed.nodeLabel).toBe('技术设计')
  })

  it('产物键与映射均无节点名时不渲染裸节点 ID', () => {
    const parsed = parseBlackboardKey('n3--产物-实现说明', {})

    expect(parsed.kind).toBe('artifact')
    expect(parsed.nodeLabel).toBeNull()
    expect(parsed.nodeId).toBe('n3')
  })

  it('打回键解析为「打回记录 N」并通过映射反查来源节点', () => {
    const parsed = parseBlackboardKey('打回-n4-2', { n4: '人工评审' })

    expect(parsed).toEqual({
      kind: 'reject',
      title: '打回记录 2',
      nodeLabel: '人工评审',
      nodeId: 'n4',
    })
    expect(BLACKBOARD_REJECT_PREFIX).toBe('打回')
  })

  it('打回键无映射时标题仍可读、来源节点为空', () => {
    const parsed = parseBlackboardKey('打回-n5-12')

    expect(parsed.kind).toBe('reject')
    expect(parsed.title).toBe('打回记录 12')
    expect(parsed.nodeLabel).toBeNull()
  })

  it('不匹配约定的键回退原文，不丢信息', () => {
    for (const raw of ['legacy-key', 'n1-产品需求-产物', '打回-n4', '', 'xxx-产物-']) {
      const parsed = parseBlackboardKey(raw)
      expect(parsed.kind).toBe('raw')
      expect(parsed.title).toBe(raw)
      expect(parsed.nodeLabel).toBeNull()
    }
  })

  it('超长与异常键不抛错', () => {
    const raw = `${'a'.repeat(500)}-产物-${'b'.repeat(500)}`
    expect(() => parseBlackboardKey(raw)).not.toThrow()
    expect(parseBlackboardKey(raw).title).toBe('b'.repeat(500))
  })
})
