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

function makeCloudController(
  cloudHostOverrides: Partial<NonNullable<HomeOverviewControllerData['cloudHost']>> = {},
): HomeOverviewControllerData {
  return makeController({
    id: 'cloud-ctrl-1',
    name: '云容器卡片',
    type: 'cloud',
    cloudHost: {
      id: 'cloud-host-1',
      name: '云容器卡片',
      status: 'RUNNING',
      harnessTypes: ['OPENCODE'],
      defaultSessionId: null,
      activeSessionCount: 0,
      failureReason: null,
      deletedAt: null,
      containerKey: 'ubuntu-container',
      containerDisplayName: 'Ubuntu',
      ...cloudHostOverrides,
    },
  })
}

describe('HostsPanel 云容器基础镜像徽标（T-WEB-BADGE2）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('云容器卡片展示 Ubuntu/NixOS 基础镜像徽标并带溢出防御类', () => {
    const { unmount } = renderHosts([makeCloudController({ containerDisplayName: 'Ubuntu' })])
    let badge = screen.getByTestId('cloud-host-container-badge')
    expect(badge).toHaveTextContent('Ubuntu')
    expect(badge.className).toContain('shrink-0')
    expect(badge.className).toContain('max-w-28')
    expect(badge.className).toContain('truncate')
    expect(badge.className).toContain('text-xs')
    expect(badge).toHaveAttribute('title', 'Ubuntu')
    const row = badge.parentElement
    expect(row?.className).toContain('min-w-0')
    expect(row?.className).toContain('items-center')
    const status = screen.getByTestId('cloud-host-status')
    expect(status.className).toContain('min-w-0')
    expect(status.className).toContain('truncate')
    unmount()

    renderHosts([
      makeCloudController({
        containerKey: 'nixos-container',
        containerDisplayName: 'NixOS',
      }),
    ])
    badge = screen.getByTestId('cloud-host-container-badge')
    expect(badge).toHaveTextContent('NixOS')
  })

  it('缺失基础镜像展示名时回退 Ubuntu，本地控制器不展示徽标', () => {
    const { unmount } = renderHosts([
      makeCloudController({ containerKey: undefined, containerDisplayName: undefined }),
    ])
    expect(screen.getByTestId('cloud-host-container-badge')).toHaveTextContent('Ubuntu')
    unmount()

    renderHosts([makeController({ type: 'local' })])
    expect(screen.queryByTestId('cloud-host-container-badge')).not.toBeInTheDocument()
  })
})
