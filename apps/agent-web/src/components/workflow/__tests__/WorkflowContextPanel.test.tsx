import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import WorkflowContextPanel from '../WorkflowContextPanel'
import { formatShortDateTime } from '@/lib/format'

const pullRequestLinks = [
  {
    pullRequestId: 'acme/repo#1',
    prUrl: 'https://github.com/acme/repo/pull/1',
    nodeId: 'n1',
    nodeName: '人工评审',
    registeredAt: '2026-11-27T05:00:00Z',
    checkRunUrl: 'https://checks/1',
    lastSyncedCommitSha: 'abcdef123456',
    lastSyncAt: '2026-11-27T06:30:00Z',
    lastSyncError: null,
  },
]

describe('WorkflowContextPanel 默认展开与时间格式化（T-WFUX6）', () => {
  it('有内容时分区默认展开，无需二次点击', () => {
    render(
      <WorkflowContextPanel
        additionalPrompts={[{ key: 'github-pr', value: '补充说明' }]}
        pullRequestLinks={pullRequestLinks}
      />,
    )

    expect(screen.getByText('acme/repo#1')).toBeInTheDocument()
    expect(screen.getByText('github-pr')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /关联 Pull Request（1）/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('为空时默认折叠，展开后展示空态', () => {
    render(<WorkflowContextPanel additionalPrompts={[]} pullRequestLinks={[]} />)

    expect(screen.queryByText('暂无关联')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /关联 Pull Request（0）/ }))
    expect(screen.getByText('暂无关联')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /追加提示词（0）/ }))
    expect(screen.getByText('暂无')).toBeInTheDocument()
  })

  it('关联时间/最近同步格式化为易读时间，tooltip 保留原始 ISO', () => {
    render(<WorkflowContextPanel additionalPrompts={[]} pullRequestLinks={pullRequestLinks} />)

    const registered = formatShortDateTime('2026-11-27T05:00:00Z')!
    const synced = formatShortDateTime('2026-11-27T06:30:00Z')!
    expect(screen.getByText(`关联时间：${registered}`)).toHaveAttribute(
      'title',
      '2026-11-27T05:00:00Z',
    )
    expect(screen.getByText(new RegExp(`最近同步：${synced}`)).closest('[title]')).toHaveAttribute(
      'title',
      '2026-11-27T06:30:00Z',
    )
    expect(screen.queryByText('2026-11-27T05:00:00Z')).not.toBeInTheDocument()
  })

  it('时间缺失时不渲染占位噪点', () => {
    render(
      <WorkflowContextPanel
        additionalPrompts={[]}
        pullRequestLinks={[{ ...pullRequestLinks[0], registeredAt: '', lastSyncAt: null }]}
      />,
    )
    expect(screen.queryByText(/关联时间：/)).not.toBeInTheDocument()
    expect(screen.queryByText(/最近同步：/)).not.toBeInTheDocument()
  })
})
