import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AgentConfigFields } from '../WorkflowGraphEditor'

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({ data: undefined, loading: false, refetch: vi.fn() }),
  useMutation: () => [vi.fn(), { loading: false }],
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

function renderFields(capabilitiesLoading: boolean) {
  render(
    <AgentConfigFields
      nodeName="实现"
      config={{ acpServerType: '', modeId: '', modelId: '', initNewWorktree: false }}
      availableServerTypes={[]}
      controllerId="ctrl-1"
      readOnly={false}
      capabilitiesLoading={capabilitiesLoading}
      onChange={vi.fn()}
    />,
  )
}

describe('WorkflowGraphEditor 能力加载态语义（T-WFUX12）', () => {
  it('加载期展示加载态，不输出「暂无可用工具」结论', () => {
    renderFields(true)
    expect(screen.getByText('正在加载可用工具…')).toBeInTheDocument()
    expect(screen.queryByText('该 Controller 暂无可用工具')).not.toBeInTheDocument()
  })

  it('查询完成后才展示「暂无可用工具」', () => {
    renderFields(false)
    expect(screen.getByText('该 Controller 暂无可用工具')).toBeInTheDocument()
    expect(screen.queryByText('正在加载可用工具…')).not.toBeInTheDocument()
  })
})
