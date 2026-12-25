import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import HostsPanel from '../HostsPanel'
import type { HomeOverviewControllerData, HomeOverviewWorkingDirectoryData, SessionData } from '@/graphql/types'

const mockNavigate = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}))
vi.mock('../../worktree/WorktreeSidebarGroup', () => ({
  default: ({ workingDirectoryId }: { workingDirectoryId: string }) => (
    <li data-testid={`mock-worktree-group-${workingDirectoryId}`}>Worktree 组</li>
  ),
}))
vi.mock('../../GatewayItem', () => ({ default: () => null }))
vi.mock('../../cloud-host/cloud-host-status', () => ({
  cloudHostStatusDotClass: () => '',
  cloudHostStatusText: () => '',
  isTerminalCloudHost: () => false,
}))

function makeController(overrides: Partial<HomeOverviewControllerData> = {}): HomeOverviewControllerData {
  return {
    id: 'ctrl-1',
    name: '本机',
    hostname: 'host-a',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '',
    updatedAt: '',
    gateways: { gateways: [], total: 0, limit: 5 },
    ...overrides,
  } as HomeOverviewControllerData
}

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'sess-1',
    userId: 'u-1',
    controllerId: 'ctrl-1',
    controllerName: '本机',
    acpServerType: 'opencode',
    status: 'running',
    title: '会话',
    externalSessionId: null,
    cwd: null,
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: '',
    updatedAt: '',
    endedAt: null,
    ...overrides,
  }
}

function renderHosts(controllers: HomeOverviewControllerData[] = [], workingDirectories: HomeOverviewWorkingDirectoryData[] = [], sessions: SessionData[] = []) {
  return render(
    <HostsPanel
      controllers={controllers}
      allWorkingDirectories={workingDirectories}
      sessions={sessions}
      resolveWorkingDirectoryName={() => 'project'}
      onCreateSession={vi.fn()}
      onOpenNewSession={vi.fn()}
      onOpenGithubSetup={vi.fn()}
      onOpenNewGateway={vi.fn()}
    />,
  )
}

describe('HostsPanel Issues & PRs 全局入口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('顶部全局入口导航 /github（无工作目录上下文），不新增一级导航项', () => {
    renderHosts()
    const entry = screen.getByRole('button', { name: 'Issues & PRs' })
    expect(entry).toHaveAttribute('title', 'Issues & PRs')
    fireEvent.click(entry)
    expect(mockNavigate).toHaveBeenCalledWith('/github')
  })

  it('工作目录行继续传递 controllerId/workingDirectoryId 给 Worktree 组，不破坏控制器树', () => {
    renderHosts(
      [makeController()],
      [{ id: 'wd-1', userId: 'u-1', controllerId: 'ctrl-1', name: 'project', path: '/repo', isEnabled: true, createdAt: '', updatedAt: '', worktrees: [] }],
      [makeSession()],
    )
    expect(screen.getByTestId('mock-worktree-group-wd-1')).toBeInTheDocument()
    expect(screen.getByTestId('hosts-open-github')).toBeInTheDocument()
  })
})
