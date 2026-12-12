import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import TemplateEditorDialog from '../TemplateEditorDialog'
import type { WorkflowTemplateData } from '@/graphql/workflow'

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn().mockResolvedValue({})],
  useQuery: () => ({ data: undefined, loading: false, refetch: vi.fn() }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

/** 两个节点：首节点人类（合法），第二个 AI 缺少提示词（校验失败并需定位） */
function makeTemplate(): WorkflowTemplateData {
  return {
    id: 'tpl-1',
    name: '开发工作流',
    description: null,
    version: 1,
    isBuiltin: false,
    createdBy: 'HUMAN',
    createdAt: '',
    updatedAt: '',
    nodes: [
      {
        nodeKey: 'requirement',
        type: 'HUMAN',
        name: '产品需求',
        description: null,
        stage: '需求',
        prompts: null,
        artifactTitles: null,
        dependsOn: [],
        requiresWorktree: false,
        linkUpstreamPullRequest: false,
        sortOrder: 0,
      },
      {
        nodeKey: 'implement',
        type: 'AI',
        name: '代码实现',
        description: null,
        stage: '开发',
        prompts: [],
        artifactTitles: null,
        dependsOn: ['requirement'],
        requiresWorktree: false,
        linkUpstreamPullRequest: false,
        sortOrder: 1,
      },
    ],
  }
}

describe('TemplateEditorDialog 校验错误定位（T-WFUX12）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('保存失败后展开首个错误节点卡片、滚动到可视区并聚焦错误槽', async () => {
    const scrollSpy = vi.mocked(Element.prototype.scrollIntoView)
    render(<TemplateEditorDialog open onOpenChange={vi.fn()} template={makeTemplate()} />)

    // 初始所有节点卡片折叠；第二个节点（AI）不可见
    const aiCard = document.querySelector('[data-node-index="1"]') as HTMLElement
    expect(aiCard).toBeTruthy()
    expect(within(aiCard).getByRole('button', { name: '展开节点 2' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    // 校验错误展示在固定错误槽，并把焦点移入错误槽（读屏可感知）
    const errorSlot = screen.getByTestId('template-editor-errors')
    expect(errorSlot).toHaveTextContent('AI 节点至少需要一条提示词')
    await waitFor(() => expect(errorSlot).toHaveFocus())

    // 首个错误节点卡片被自动展开（aria-expanded=true），并滚动到可视区
    await waitFor(() =>
      expect(within(aiCard).getByRole('button', { name: '折叠节点 2' })).toHaveAttribute(
        'aria-expanded',
        'true',
      ),
    )
    await waitFor(() => expect(scrollSpy).toHaveBeenCalled())
    expect(within(aiCard).getByLabelText('节点 2 提示词')).toBeInTheDocument()
  })
})
