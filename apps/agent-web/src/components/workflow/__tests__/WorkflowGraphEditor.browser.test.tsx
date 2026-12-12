import { describe, expect, it, vi } from 'vitest'
import WorkflowGraphEditor from '../WorkflowGraphEditor'
import { createEmptyNode, type EditableNode } from '../template-validation'
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser'

vi.mock('@/hooks/useAcpServerOptions', () => ({
  useAcpServerOptions: () => ({
    modes: [],
    models: [],
    probing: false,
    refreshing: false,
    refresh: vi.fn().mockResolvedValue(true),
  }),
}))

function longAiNode(): EditableNode {
  return {
    ...createEmptyNode('AI'),
    nodeKey: 'a-very-long-node-key-without-any-breakable-spaces-0123456789',
    name: '超长节点名称'.repeat(12),
    stage: '超长阶段名称'.repeat(8),
    promptsText: '超长提示词'.repeat(40),
    agentConfig: {
      acpServerType: 'opencode',
      modeId: 'a-very-long-mode-identifier-0123456789',
      modelId: 'a-very-long-model-identifier-0123456789',
      initNewWorktree: true,
    },
  }
}

describe('WorkflowGraphEditor 真实浏览器布局（T-WFB1）', () => {
  it('375px 窄视口 + 超长节点名/摘要 + 全部展开时无横向溢出，只读可真实展开', async () => {
    await setViewport({ width: 375, height: 800 })
    const view = await renderWithProviders(
      <WorkflowGraphEditor
        nodes={[longAiNode()]}
        onNodesChange={() => {}}
        showAgentConfig
        availableServerTypes={['opencode']}
        controllerId="ctrl-1"
      />,
    )

    await view.getByRole('button', { name: '全部展开' }).click()
    await expect.element(view.getByRole('button', { name: /刷新选项/ })).toBeVisible()
    expectNoHorizontalOverflow()

    await view.getByRole('button', { name: '全部折叠' }).click()
    await expect.element(view.getByText(/opencode · a-very-long-mode/)).toBeVisible()
    expectNoHorizontalOverflow()
  })

  it('只读模式真实点击可展开，且不渲染可编辑控件', async () => {
    await setViewport({ width: 375, height: 800 })
    const view = await renderWithProviders(
      <WorkflowGraphEditor
        nodes={[longAiNode()]}
        onNodesChange={() => {}}
        readOnly
        showAgentConfig
      />,
    )

    await view.getByRole('button', { name: '展开节点 1' }).click()
    await expect.element(view.getByLabelText('节点 1 标识')).toBeVisible()
    const identifier = view.container.querySelector<HTMLInputElement>(
      '[aria-label="节点 1 标识"]',
    )
    expect(identifier?.disabled).toBe(true)
    expectNoHorizontalOverflow()
  })
})
