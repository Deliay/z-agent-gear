import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import GithubSetupProgressDialog from '../GithubSetupProgressDialog'
import { CLOUD_HOST } from '../../../graphql/queries'
import type { CloudHostData, CloudHostSetupOperationData } from '../../../graphql/types'

const mockUseQuery = vi.fn()
const mockNavigate = vi.fn()
const mockRetry = vi.fn()
const mockRefetch = vi.fn()
const mockRefetchHome = vi.fn()
const mockRefetchQueries = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [mockRetry, { loading: false }],
  useApolloClient: () => ({ refetchQueries: mockRefetchQueries }),
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('../../../stores/homeOverview', () => ({
  useHomeOverview: () => ({ refetch: mockRefetchHome }),
}))

function makeOperation(overrides: Partial<CloudHostSetupOperationData> = {}): CloudHostSetupOperationData {
  return {
    id: 'op-1',
    kind: 'GITHUB_SETUP',
    status: 'RUNNING',
    steps: [
      { key: 'workload', status: 'SUCCEEDED', detail: null },
      { key: 'gitSetup', status: 'RUNNING', detail: '正在拉取仓库' },
      { key: 'session', status: 'PENDING', detail: null },
    ],
    sessionId: null,
    error: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

function mockOperation(operation: CloudHostSetupOperationData | null, options: { loading?: boolean } = {}) {
  mockUseQuery.mockReturnValue({
    data: operation ? { cloudHostSetupOperation: operation } : null,
    loading: Boolean(options.loading),
    error: undefined,
    refetch: mockRefetch,
  })
}

function renderDialog(operationId: string | null = 'op-1', onClose = vi.fn()) {
  return render(
    <GithubSetupProgressDialog open operationId={operationId} onClose={onClose} />,
  )
}

describe('GithubSetupProgressDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRetry.mockResolvedValue({ data: { retryCloudHostSetupOperation: makeOperation() } })
    mockRefetch.mockResolvedValue(undefined)
    mockRefetchHome.mockResolvedValue(undefined)
    mockRefetchQueries.mockResolvedValue(undefined)
  })

  it('T-AW-G8 三步状态渲染且每 1.5s 轮询', () => {
    mockOperation(makeOperation())
    renderDialog()

    expect(screen.getByText('工作负载设置')).toBeInTheDocument()
    expect(screen.getByText('Git 项目设置')).toBeInTheDocument()
    expect(screen.getByText('会话创建')).toBeInTheDocument()

    expect(screen.getByText('成功')).toBeInTheDocument()
    expect(screen.getByText('进行中')).toBeInTheDocument()
    expect(screen.getByText('等待')).toBeInTheDocument()

    const options = mockUseQuery.mock.calls[0][1]
    expect(options.pollInterval).toBe(1500)
    expect(options.variables).toEqual({ id: 'op-1' })
  })

  it('T-AW-G8 轮询期间 loading 但已有数据时不卸载内容', () => {
    mockOperation(makeOperation())
    const { rerender } = renderDialog()

    mockOperation(makeOperation(), { loading: true })
    rerender(<GithubSetupProgressDialog open operationId="op-1" onClose={vi.fn()} />)

    expect(screen.getByText('工作负载设置')).toBeInTheDocument()
    expect(screen.queryByText('正在加载进度...')).not.toBeInTheDocument()
  })

  it('T-AW-G8 首次加载（无数据）展示加载态', () => {
    mockUseQuery.mockReturnValue({ data: null, loading: true, error: undefined, refetch: mockRefetch })
    renderDialog()

    expect(screen.getByText('正在加载进度...')).toBeInTheDocument()
  })

  it('T-AW-G9 失败展示 error 与 step detail，点击重试调用 mutation', async () => {
    mockOperation(
      makeOperation({
        status: 'FAILED',
        error: '等待工作负载执行超时',
        steps: [
          { key: 'workload', status: 'SUCCEEDED', detail: null },
          { key: 'gitSetup', status: 'FAILED', detail: '正在拉取仓库' },
          { key: 'session', status: 'PENDING', detail: null },
        ],
      }),
    )
    renderDialog()

    expect(screen.getByRole('alert')).toHaveTextContent('等待工作负载执行超时')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => {
      expect(mockRetry).toHaveBeenCalledWith({ variables: { id: 'op-1' } })
    })
    expect(mockRefetch).toHaveBeenCalled()
  })

  it('T-AW-G10 成功且有 sessionId 时 refetch 首页并跳转会话', async () => {
    mockOperation(
      makeOperation({
        status: 'SUCCEEDED',
        sessionId: 'session-9',
        steps: [
          { key: 'workload', status: 'SUCCEEDED', detail: null },
          { key: 'gitSetup', status: 'SUCCEEDED', detail: null },
          { key: 'session', status: 'SUCCEEDED', detail: null },
        ],
      }),
    )
    const onClose = vi.fn()
    renderDialog('op-1', onClose)

    await waitFor(() => {
      expect(mockRefetchHome).toHaveBeenCalled()
      expect(mockNavigate).toHaveBeenCalledWith('/sessions/session-9')
    })
    expect(mockRefetchQueries).toHaveBeenCalledWith(
      expect.objectContaining({ include: expect.any(Array) }),
    )
    expect(onClose).toHaveBeenCalled()
  })

  it('T-AW-G11 session 步骤失败时展示手动建会话提示且不跳转', () => {
    mockOperation(
      makeOperation({
        status: 'SUCCEEDED',
        sessionId: null,
        steps: [
          { key: 'workload', status: 'SUCCEEDED', detail: null },
          { key: 'gitSetup', status: 'SUCCEEDED', detail: null },
          { key: 'session', status: 'FAILED', detail: '创建会话失败' },
        ],
      }),
    )
    renderDialog()

    expect(screen.getByText('仓库已就绪，请手动创建会话')).toBeInTheDocument()
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('单步安装只展示工作负载一步', () => {
    mockOperation(
      makeOperation({
        kind: 'INSTALL_WORKLOAD',
        status: 'SUCCEEDED',
        steps: [{ key: 'workload', status: 'SUCCEEDED', detail: null }],
      }),
    )
    renderDialog()

    expect(screen.getByText('工作负载设置')).toBeInTheDocument()
    expect(screen.queryByText('Git 项目设置')).not.toBeInTheDocument()
    expect(screen.queryByText('会话创建')).not.toBeInTheDocument()
  })

  it('不展示 token 或命令细节', () => {
    mockOperation(
      makeOperation({
        steps: [
          { key: 'workload', status: 'SUCCEEDED', detail: null },
          { key: 'gitSetup', status: 'FAILED', detail: '正在拉取仓库' },
          { key: 'session', status: 'PENDING', detail: null },
        ],
        error: 'failed to issue github token',
      }),
    )
    renderDialog()

    expect(screen.queryByText(/ghp_/)).not.toBeInTheDocument()
    expect(screen.queryByText(/gh auth login/)).not.toBeInTheDocument()
  })

  it('operation 为空时提示无记录', () => {
    mockOperation(null)
    renderDialog()

    expect(screen.getByText('未找到操作记录')).toBeInTheDocument()
  })

  it('轮询查询使用 operationId，关闭时 onClose 被调用', () => {
    mockOperation(makeOperation())
    const onClose = vi.fn()
    renderDialog('op-1', onClose)

    const options = mockUseQuery.mock.calls[0][1]
    expect(options.skip).toBe(false)
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0])
    expect(onClose).toHaveBeenCalled()
  })
})

function makeHost(overrides: Partial<CloudHostData> = {}): CloudHostData {
  return {
    id: 'cloud-1',
    name: '云容器 A',
    controllerId: 'ctrl-cloud',
    status: 'STARTING',
    harnessTypes: ['OPENCODE'],
    defaultSessionId: null,
    activeSessionCount: 0,
    failureReason: null,
    deletedAt: null,
    ...overrides,
  }
}

function mockHostAndOperation(
  host: CloudHostData,
  operation: CloudHostSetupOperationData | null,
) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === CLOUD_HOST) {
      return { data: { cloudHost: host }, loading: false, error: undefined }
    }
    return {
      data: operation ? { cloudHostSetupOperation: operation } : null,
      loading: false,
      error: undefined,
      refetch: mockRefetch,
    }
  })
}

describe('GithubSetupProgressDialog 新建云容器编排（四阶段）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRetry.mockResolvedValue({ data: { retryCloudHostSetupOperation: makeOperation() } })
    mockRefetch.mockResolvedValue(undefined)
    mockRefetchHome.mockResolvedValue(undefined)
    mockRefetchQueries.mockResolvedValue(undefined)
  })

  it('传入 hostId 时展示「启动云容器」前置阶段与 1.5s 轮询', () => {
    mockHostAndOperation(makeHost({ status: 'STARTING' }), null)
    render(
      <GithubSetupProgressDialog open hostId="cloud-1" operationId={null} onClose={vi.fn()} />,
    )

    expect(screen.getByText('启动云容器')).toBeInTheDocument()
    expect(screen.getByText('工作负载设置')).toBeInTheDocument()
    expect(screen.getByText('Git 项目设置')).toBeInTheDocument()
    expect(screen.getByText('会话创建')).toBeInTheDocument()
    expect(screen.getByText('正在启动云容器...')).toBeInTheDocument()

    const hostCall = mockUseQuery.mock.calls.find((call) => call[0] === CLOUD_HOST)
    expect(hostCall?.[1]).toEqual(
      expect.objectContaining({ variables: { id: 'cloud-1' }, pollInterval: 1500, skip: false }),
    )
  })

  it('云容器 RUNNING 时只回调一次 onHostRunning', () => {
    const onHostRunning = vi.fn()
    mockHostAndOperation(makeHost({ status: 'RUNNING' }), null)
    const { rerender } = render(
      <GithubSetupProgressDialog
        open
        hostId="cloud-1"
        operationId={null}
        onHostRunning={onHostRunning}
        onClose={vi.fn()}
      />,
    )

    rerender(
      <GithubSetupProgressDialog
        open
        hostId="cloud-1"
        operationId={null}
        onHostRunning={onHostRunning}
        onClose={vi.fn()}
      />,
    )

    expect(onHostRunning).toHaveBeenCalledTimes(1)
    expect(onHostRunning).toHaveBeenCalledWith(expect.objectContaining({ id: 'cloud-1' }))
  })

  it('启动失败停在「启动云容器」：展示失败原因与「返回新建」，返回新建不关闭外层弹窗并停止 host 轮询', async () => {
    const onStartupFailed = vi.fn()
    const onClose = vi.fn()
    mockHostAndOperation(
      makeHost({ status: 'FAILED', failureReason: '容器启动超时' }),
      null,
    )
    render(
      <GithubSetupProgressDialog
        open
        hostId="cloud-1"
        operationId={null}
        onStartupFailed={onStartupFailed}
        onClose={onClose}
      />,
    )

    expect(screen.getByText('容器启动超时')).toBeInTheDocument()
    expect(screen.getByText('云容器启动失败，请删除后重新创建')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    await waitFor(() => {
      const hostCall = mockUseQuery.mock.calls.filter((call) => call[0] === CLOUD_HOST).at(-1)
      expect(hostCall?.[1]).toMatchObject({ pollInterval: 0 })
    })

    fireEvent.click(screen.getByRole('button', { name: '返回新建' }))
    expect(onStartupFailed).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('N-3: 终态停止轮询，点击重试后重新启用 1.5s 轮询', async () => {
    mockOperation(makeOperation({ status: 'FAILED', error: 'git clone failed' }))
    renderDialog()

    const operationPolls = () =>
      mockUseQuery.mock.calls
        .filter(([, options]) => (options as { variables?: { id?: string } })?.variables?.id === 'op-1')
        .map(([, options]) => (options as { pollInterval?: number }).pollInterval)

    await waitFor(() => expect(operationPolls()).toContain(0))
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => expect(operationPolls()).toContain(1500))
  })

  it('项目准备请求失败（无 operation）时展示错误并可原地重试', () => {
    const onRetrySetup = vi.fn()
    mockHostAndOperation(makeHost({ status: 'RUNNING' }), null)
    render(
      <GithubSetupProgressDialog
        open
        hostId="cloud-1"
        operationId={null}
        setupError="repository is not authorized"
        onRetrySetup={onRetrySetup}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('repository is not authorized')
    fireEvent.click(screen.getByRole('button', { name: '重新设置' }))
    expect(onRetrySetup).toHaveBeenCalledTimes(1)
  })

  function latestHostOptions() {
    return mockUseQuery.mock.calls.filter((call) => call[0] === CLOUD_HOST).at(-1)?.[1] as
      | { pollInterval?: number; skip?: boolean }
      | undefined
  }

  it('T-UIR-PROG2 云容器 RUNNING / 传入 operationId 时停止 host 轮询', async () => {
    mockHostAndOperation(makeHost({ status: 'RUNNING' }), makeOperation())
    const { rerender } = render(
      <GithubSetupProgressDialog open hostId="cloud-1" operationId={null} onClose={vi.fn()} />,
    )
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(0))

    // 已取得 operationId（项目设置阶段）后同样保持 host 轮询停止
    mockHostAndOperation(makeHost({ status: 'STARTING' }), makeOperation())
    rerender(
      <GithubSetupProgressDialog open hostId="cloud-1" operationId="op-1" onClose={vi.fn()} />,
    )
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(0))
  })

  it('T-UIR-PROG3 云容器返回 null 视为不可用：停止轮询、展示提示与重试/返回新建', async () => {
    const hostRefetch = vi.fn().mockResolvedValue(undefined)
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === CLOUD_HOST) {
        return { data: { cloudHost: null }, loading: false, error: undefined, refetch: hostRefetch }
      }
      return { data: null, loading: false, error: undefined, refetch: mockRefetch }
    })
    const onStartupFailed = vi.fn()
    render(
      <GithubSetupProgressDialog
        open
        hostId="cloud-1"
        operationId={null}
        onStartupFailed={onStartupFailed}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('云容器不存在或已删除，无法继续启动')
    expect(screen.getByRole('button', { name: '返回新建' })).toBeInTheDocument()
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(0))

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(hostRefetch).toHaveBeenCalled())
  })

  it('T-UIR-PROG4 云容器查询错误：停止轮询、展示可读错误与重试，重试成功后恢复条件轮询', async () => {
    const hostRefetch = vi.fn()
    let hostResponse: Record<string, unknown> = {
      data: null,
      loading: false,
      error: new Error('network down'),
      refetch: hostRefetch,
    }
    hostRefetch.mockImplementation(async () => {
      hostResponse = {
        data: { cloudHost: makeHost({ status: 'STARTING' }) },
        loading: false,
        error: undefined,
        refetch: hostRefetch,
      }
    })
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === CLOUD_HOST) return hostResponse
      return { data: null, loading: false, error: undefined, refetch: mockRefetch }
    })
    render(
      <GithubSetupProgressDialog open hostId="cloud-1" operationId={null} onClose={vi.fn()} />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('network down')
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(0))

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(hostRefetch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(1500))
    expect(screen.queryAllByText('network down')).toHaveLength(0)
  })

  it('T-UIR-PROG5 hostId 变化复位一次性回调与停止态，新主机可再次触发 onHostRunning', async () => {
    const onHostRunning = vi.fn()
    let currentHost = makeHost({ id: 'cloud-1', status: 'RUNNING' })
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === CLOUD_HOST) {
        return { data: { cloudHost: currentHost }, loading: false, error: undefined }
      }
      return { data: null, loading: false, error: undefined, refetch: mockRefetch }
    })
    const { rerender } = render(
      <GithubSetupProgressDialog
        open
        hostId="cloud-1"
        operationId={null}
        onHostRunning={onHostRunning}
        onClose={vi.fn()}
      />,
    )
    await waitFor(() => expect(onHostRunning).toHaveBeenCalledTimes(1))
    expect(onHostRunning).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'cloud-1' }))
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(0))

    currentHost = makeHost({ id: 'cloud-2', status: 'RUNNING' })
    rerender(
      <GithubSetupProgressDialog
        open
        hostId="cloud-2"
        operationId={null}
        onHostRunning={onHostRunning}
        onClose={vi.fn()}
      />,
    )
    await waitFor(() => expect(onHostRunning).toHaveBeenCalledTimes(2))
    expect(onHostRunning).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'cloud-2' }))

    rerender(
      <GithubSetupProgressDialog
        open
        hostId="cloud-2"
        operationId={null}
        onHostRunning={onHostRunning}
        onClose={vi.fn()}
      />,
    )
    expect(onHostRunning).toHaveBeenCalledTimes(2)
  })

  it('T-UIR-PROG6 关闭后重开复位启动停止态，重新开启 host 条件轮询', async () => {
    let currentHost = makeHost({ status: 'FAILED', failureReason: 'boom' })
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === CLOUD_HOST) {
        return { data: { cloudHost: currentHost }, loading: false, error: undefined }
      }
      return { data: null, loading: false, error: undefined, refetch: mockRefetch }
    })
    const { rerender, unmount } = render(
      <GithubSetupProgressDialog open hostId="cloud-1" operationId={null} onClose={vi.fn()} />,
    )
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(0))

    rerender(
      <GithubSetupProgressDialog open={false} hostId="cloud-1" operationId={null} onClose={vi.fn()} />,
    )
    currentHost = makeHost({ status: 'STARTING' })
    rerender(
      <GithubSetupProgressDialog open hostId="cloud-1" operationId={null} onClose={vi.fn()} />,
    )
    await waitFor(() => expect(latestHostOptions()?.pollInterval).toBe(1500))
    unmount()
  })
})
