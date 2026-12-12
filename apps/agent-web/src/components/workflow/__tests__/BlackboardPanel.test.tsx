import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import BlackboardPanel from '../BlackboardPanel'
import { toast } from 'sonner'

vi.mock('@/components/session/MarkdownContent', () => ({
  default: ({ content }: { content: string }) => <div data-testid="markdown-content">{content}</div>,
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const blackboard = [
  { key: 'n1-产品需求-产物-产品需求文档', value: '# 需求正文', updatedAt: '2026-11-27T05:04:00Z' },
  { key: '打回-n2-2', value: '打回理由', updatedAt: '2026-11-27T06:00:00Z' },
]
const trash = [{ key: 'legacy-key', value: '旧内容', updatedAt: '2026-11-26T00:00:00Z' }]

function openSection(title: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: title }))
}

describe('BlackboardPanel 折叠与键解析（T-WFUX5）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
  })

  it('首次进入条目全部折叠，仅标题行可见且不渲染 Markdown', () => {
    render(<BlackboardPanel blackboard={blackboard} trash={trash} nodeNameById={{ n2: '人工评审' }} />)
    openSection(/工作流黑板（2）/)

    expect(screen.getByText('产品需求文档')).toBeInTheDocument()
    expect(screen.getByText('打回记录 2')).toBeInTheDocument()
    expect(screen.getByText('产品需求')).toBeInTheDocument()
    expect(screen.getByText('人工评审')).toBeInTheDocument()
    expect(screen.queryByTestId('markdown-content')).not.toBeInTheDocument()

    const toggle = screen.getByTestId('blackboard-entry-toggle-n1-产品需求-产物-产品需求文档')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('title', 'n1-产品需求-产物-产品需求文档')
  })

  it('整行点击展开正文/再次点击折叠，更新时间格式化并保留原始 ISO tooltip', () => {
    render(<BlackboardPanel blackboard={blackboard} trash={trash} />)
    openSection(/工作流黑板（2）/)

    fireEvent.click(screen.getByTestId('blackboard-entry-toggle-n1-产品需求-产物-产品需求文档'))
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('# 需求正文')
    expect(
      screen.getByTestId('blackboard-entry-toggle-n1-产品需求-产物-产品需求文档'),
    ).toHaveAttribute('aria-expanded', 'true')

    // 更新时间已格式化（非裸 ISO），tooltip 保留原始时间
    expect(screen.queryByText('2026-11-27T05:04:00Z')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^\d{2}-\d{2} \d{2}:\d{2}$/)[0]).toHaveAttribute(
      'title',
      '2026-11-27T05:04:00Z',
    )

    fireEvent.click(screen.getByTestId('blackboard-entry-toggle-n1-产品需求-产物-产品需求文档'))
    expect(screen.queryByTestId('markdown-content')).not.toBeInTheDocument()
  })

  it('分区全部展开 / 全部折叠覆盖当前分区全部条目', () => {
    render(<BlackboardPanel blackboard={blackboard} trash={trash} />)
    openSection(/工作流黑板（2）/)

    fireEvent.click(screen.getByRole('button', { name: /全部展开/ }))
    expect(screen.getAllByTestId('markdown-content')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: /全部折叠/ }))
    expect(screen.queryByTestId('markdown-content')).not.toBeInTheDocument()
  })

  it('单条复制成功/失败有 toast 反馈', async () => {
    render(<BlackboardPanel blackboard={blackboard} trash={trash} />)
    openSection(/工作流黑板（2）/)

    fireEvent.click(screen.getByRole('button', { name: '复制 产品需求文档 正文' }))
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('# 需求正文'))
    expect(toast.success).toHaveBeenCalledWith('已复制正文')

    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(screen.getByRole('button', { name: '复制 打回记录 2 正文' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('复制失败，请手动选择正文复制'))
  })

  it('无法解析的键回退原文；空分区展示暂无内容', () => {
    render(<BlackboardPanel blackboard={[]} trash={trash} />)
    openSection(/工作流黑板（0）/)
    expect(screen.getByText('暂无内容')).toBeInTheDocument()

    openSection(/垃圾桶（1）/)
    expect(screen.getByText('legacy-key')).toBeInTheDocument()
    expect(
      screen.getByTestId('blackboard-entry-toggle-legacy-key'),
    ).toHaveAttribute('title', 'legacy-key')
  })
})
