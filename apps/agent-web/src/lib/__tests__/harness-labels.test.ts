import { describe, expect, it } from 'vitest'
import { HARNESS_LABELS, harnessLabel, harnessLabelFromOption } from '../harness-labels'

describe('harnessLabel', () => {
  it('已知类型映射为展示名', () => {
    expect(harnessLabel('opencode')).toBe('OpenCode')
    expect(harnessLabel('deepseek_harness')).toBe('DeepSeek Harness')
    expect(Object.keys(HARNESS_LABELS)).toHaveLength(8)
  })

  it('未知类型回退原值', () => {
    expect(harnessLabel('custom_harness')).toBe('custom_harness')
  })

  it('空值返回空串', () => {
    expect(harnessLabel(undefined)).toBe('')
    expect(harnessLabel(null)).toBe('')
    expect(harnessLabel('')).toBe('')
  })
})

describe('harnessLabelFromOption', () => {
  it('优先使用 harnessOptions 的 displayName', () => {
    expect(
      harnessLabelFromOption('my_agent', [
        { harnessKey: 'my_agent', displayName: 'My Agent' },
      ]),
    ).toBe('My Agent')
  })

  it('displayName 空白时回退静态映射，再回退 key', () => {
    expect(
      harnessLabelFromOption('opencode', [{ harnessKey: 'opencode', displayName: '  ' }]),
    ).toBe('OpenCode')
    expect(harnessLabelFromOption('unknown_key', [])).toBe('unknown_key')
  })

  it('空 key 返回空串', () => {
    expect(harnessLabelFromOption(undefined, [])).toBe('')
    expect(harnessLabelFromOption(null, [])).toBe('')
  })
})
