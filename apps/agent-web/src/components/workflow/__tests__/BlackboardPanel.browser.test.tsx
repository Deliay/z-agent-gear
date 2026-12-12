import { describe, expect, it } from 'vitest'
import BlackboardPanel from '../BlackboardPanel'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_KEY = `n1-${'超长节点名称'.repeat(12)}-产物-${'产物标题'.repeat(16)}`
const WIDE_MARKDOWN = `
${'A'.repeat(160)}

| 列一 | 列二 | 列三 | 列四 | 列五 | 列六 |
| --- | --- | --- | --- | --- | --- |
| value_1_long_cell | value_2_long_cell | value_3_long_cell | value_4_long_cell | value_5_long_cell | value_6_long_cell |
`

describe('BlackboardPanel 窄视口布局（T-WFUXB1）', () => {
  it('375px 下长键标题截断、展开宽 Markdown 表格不产生横向溢出', async () => {
    await setViewport({ width: 375, height: 812 })
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <BlackboardPanel
          blackboard={[{ key: LONG_KEY, value: WIDE_MARKDOWN, updatedAt: '2026-11-27T05:00:00Z' }]}
          trash={[]}
          nodeNameById={{ n1: '超长节点名称' }}
        />
      </div>,
      { withToaster: false },
    )

    await screen.getByRole('button', { name: /工作流黑板（1）/ }).click()
    const toggle = screen.getByTestId(`blackboard-entry-toggle-${LONG_KEY}`).element() as HTMLElement
    await toggle.click()

    expectNoHorizontalOverflow(document.documentElement)
    const titleSpan = toggle.querySelector('span')
    expect(titleSpan?.className).toContain('truncate')
  })
})
