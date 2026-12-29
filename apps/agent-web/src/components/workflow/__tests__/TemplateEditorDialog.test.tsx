import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import TemplateEditorDialog from '../TemplateEditorDialog'

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn().mockResolvedValue({})],
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('../WorkflowGraphEditor', () => ({
  default: ({ nodes }: { nodes: unknown[] }) => (
    <div data-testid="stub-graph-editor">{nodes.length} nodes</div>
  ),
}))

describe('TemplateEditorDialog 布局与脏检查（T-WFUX12）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('固定头尾 + 主体滚动', () => {
    render(<TemplateEditorDialog open onOpenChange={vi.fn()} />)
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expect(content.className).toContain('flex')
    expect(content.className).toContain('max-h-app-viewport-inset')
    expect(content.className).toContain('flex-col')
    expect(content.className).toContain('overflow-hidden')
    expect(content.querySelector('.overflow-y-auto')).toBeTruthy()
  })

  it('无改动时关闭直接生效，不打扰用户', () => {
    const onOpenChange = vi.fn()
    render(<TemplateEditorDialog open onOpenChange={onOpenChange} />)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText('放弃未保存的改动？')).not.toBeInTheDocument()
  })

  it('有未保存改动时关闭弹出确认，确认后丢弃', () => {
    const onOpenChange = vi.fn()
    render(<TemplateEditorDialog open onOpenChange={onOpenChange} />)

    fireEvent.change(screen.getByLabelText('模板名称'), { target: { value: '新模板' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('放弃未保存的改动？')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '放弃并关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('只读查看不拦截关闭', () => {
    const onOpenChange = vi.fn()
    render(<TemplateEditorDialog open onOpenChange={onOpenChange} readOnly />)
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' }).at(-1)!)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
