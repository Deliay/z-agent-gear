import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import CloudStorageSection from '../CloudStorageSection'
import { CLOUD_STORAGES } from '@/graphql/queries'
import {
  ARCHIVE_CLOUD_STORAGE,
  FORK_CLOUD_STORAGE,
  RESTORE_CLOUD_STORAGE_TO_ARCHIVE,
} from '@/graphql/mutations'
import type { CloudStorageData } from '@/graphql/types'

const mockUseQuery = vi.fn()
const mockSettings = vi.fn()
const mockUseMutation = vi.fn()
const mockDestroyStorage = vi.fn()
const mockArchiveStorage = vi.fn()
const mockRestoreStorage = vi.fn()
const mockForkStorage = vi.fn()
const mockRefetch = vi.fn()
const mockWorkspaceAccess = vi.fn(() => ({ workspace: { id: 'ws-1' } }))

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}))

vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => mockWorkspaceAccess(),
}))

vi.mock('@/stores/settingsOverview', () => ({
  useSettingsOverview: () => mockSettings(),
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../NewCloudStorageDialog', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="new-storage-dialog">新建云存储</div> : null,
}))

vi.mock('../CloudStorageDetailDialog', () => ({
  default: ({ open, storageId }: { open: boolean; storageId: string | null }) =>
    open ? <div data-testid="storage-detail-dialog" data-storage-id={storageId ?? ''} /> : null,
}))

vi.mock('../ForkCloudStorageDialog', () => ({
  default: ({ open, source }: { open: boolean; source: { id: string } | null }) =>
    open ? (
      <div data-testid="fork-storage-dialog" data-source-id={source?.id ?? ''}>
        fork 云存储
      </div>
    ) : null,
}))

function makeStorage(overrides: Partial<CloudStorageData> = {}): CloudStorageData {
  return {
    id: 'st-1',
    name: '设计资料',
    sizeGi: 20,
    status: 'IDLE',
    usageBytes: 1610612736,
    usageUpdatedAt: '2026-11-02T10:00:00.000Z',
    hourlyCredits: 15,
    hourlyCreditsFull: 15,
    hourlyCreditsArchived: 7.5,
    createdBy: { id: 'u-1', name: 'alice' },
    createdAt: '2026-11-01T08:00:00.000Z',
    attachedCloudHostId: null,
    attachedCloudHostName: null,
    attachedAt: null,
    currentArchive: null,
    archiveSpace: { capacityGi: 100, usedGi: null },
    failureReason: null,
    destroyedAt: null,
    ...overrides,
  }
}

function mockStorages(main: CloudStorageData[], destroyed: CloudStorageData[] = []) {
  mockSettings.mockReturnValue({ data: { cloudStorages: main }, loading: false, error: null, refetch: mockRefetch })
  mockUseQuery.mockImplementation((query: unknown, options?: { variables?: { includeDestroyed?: boolean } }) => {
    if (query === CLOUD_STORAGES) {
      return {
        data: {
          cloudStorages: options?.variables?.includeDestroyed ? destroyed : main,
        },
        loading: false,
        error: null,
        refetch: mockRefetch,
      }
    }
    return { data: null, loading: false, error: null, refetch: mockRefetch }
  })
}

describe('CloudStorageSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseMutation.mockImplementation((mutation: unknown) => {
      if (mutation === ARCHIVE_CLOUD_STORAGE) return [mockArchiveStorage, { loading: false }]
      if (mutation === RESTORE_CLOUD_STORAGE_TO_ARCHIVE)
        return [mockRestoreStorage, { loading: false }]
      if (mutation === FORK_CLOUD_STORAGE) return [mockForkStorage, { loading: false }]
      return [mockDestroyStorage, { loading: false }]
    })
    mockDestroyStorage.mockResolvedValue({ data: { destroyCloudStorage: makeStorage() } })
    mockArchiveStorage.mockResolvedValue({ data: { archiveCloudStorage: makeStorage() } })
    mockRestoreStorage.mockResolvedValue({ data: { restoreCloudStorageToArchive: makeStorage() } })
    mockRefetch.mockResolvedValue({ data: { cloudStorages: [] } })
  })

  it('T-WEB1 主列表展示名称/容量/状态/占用/费用/创建人/创建时间/挂载云容器', () => {
    mockStorages([
      makeStorage({
        status: 'ATTACHED',
        attachedCloudHostId: 'host-1',
        attachedCloudHostName: '我的云容器',
        usageBytes: 2 * 1024 * 1024,
      }),
    ])

    render(<CloudStorageSection />)

    expect(screen.getByText('设计资料')).toBeInTheDocument()
    expect(screen.getByText('已挂载')).toBeInTheDocument()
    expect(screen.getByText('20Gi')).toBeInTheDocument()
    expect(screen.getByText('2.0 MiB')).toBeInTheDocument()
    expect(screen.getByText('15 credits')).toBeInTheDocument()
    expect(screen.getByText('alice')).toBeInTheDocument()
    expect(screen.getByText('我的云容器')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看 设计资料 详情' })).toBeInTheDocument()
  })

  it('T-WEB1 已销毁折叠区默认折叠、展开后无操作入口（含创建失败）', () => {
    mockStorages(
      [],
      [
        makeStorage({
          id: 'st-dead',
          name: '旧存储',
          status: 'DESTROYED',
          destroyedAt: '2026-11-02T11:00:00.000Z',
        }),
        makeStorage({
          id: 'st-failed',
          name: '失败存储',
          status: 'CREATE_FAILED',
          failureReason: 'pvc create failed',
          destroyedAt: '2026-11-02T12:00:00.000Z',
        }),
      ],
    )

    render(<CloudStorageSection />)

    expect(screen.queryByText('旧存储')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '已销毁' }))

    const region = screen.getByRole('region', { name: '已销毁的云存储' })
    expect(within(region).getByText('旧存储')).toBeInTheDocument()
    expect(within(region).getByText('失败存储')).toBeInTheDocument()
    expect(within(region).getByText('已销毁')).toBeInTheDocument()
    expect(within(region).getByText('创建失败')).toBeInTheDocument()
    expect(within(region).queryByRole('button')).not.toBeInTheDocument()
  })

  it('T-WEB1 空态引导新建云存储', () => {
    mockStorages([])

    render(<CloudStorageSection />)

    expect(screen.getByText('暂无云存储')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: '新建云存储' })[0])
    expect(screen.getByTestId('new-storage-dialog')).toBeInTheDocument()
  })

  it('T-WEB1 主列表来自设置页聚合（工作区由服务端上下文隔离）', () => {
    mockStorages([])

    render(<CloudStorageSection />)

    expect(mockSettings).toHaveBeenCalled()
    // 无瞬态时主列表条件查询仍声明但 skip:true（不发起额外请求）
    const mainCalls = mockUseQuery.mock.calls.filter(
      (call) => call[0] === CLOUD_STORAGES && call[1]?.variables?.includeDestroyed === false,
    )
    expect(mainCalls.length).toBeGreaterThan(0)
    expect(mainCalls.at(-1)?.[1]).toMatchObject({
      skip: true,
      variables: { onlyAttachable: false, includeDestroyed: false },
    })
  })

  it('T-WEB6 ATTACHED / ARCHIVING 进行中无销毁入口；归档失败时展示额外警示', async () => {
    mockStorages([
      makeStorage({ id: 'st-attached', name: '已挂载存储', status: 'ATTACHED' }),
      makeStorage({
        id: 'st-running',
        name: '归档中存储',
        status: 'ARCHIVING',
        currentArchive: {
          id: 'ar-1',
          fileName: 'a.tar.gz2',
          status: 'RUNNING',
        },
      }),
      makeStorage({
        id: 'st-failed-archive',
        name: '归档失败存储',
        status: 'ARCHIVING',
        currentArchive: {
          id: 'ar-2',
          fileName: 'b.tar.gz2',
          status: 'FAILED',
          failureReason: '用量标记行缺失',
        },
      }),
    ])

    render(<CloudStorageSection />)

    expect(screen.queryByRole('button', { name: '销毁 已挂载存储' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '销毁 归档中存储' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '销毁 归档失败存储' }))
    expect(screen.getByText(/数据尚未成功归档/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }))
    await waitFor(() => {
      expect(mockDestroyStorage).toHaveBeenCalledWith({ variables: { id: 'st-failed-archive' } })
    })
  })

  it('点击详情打开详情对话框并传入存储 id', () => {
    mockStorages([makeStorage()])

    render(<CloudStorageSection />)

    fireEvent.click(screen.getByRole('button', { name: '查看 设计资料 详情' }))
    expect(screen.getByTestId('storage-detail-dialog')).toHaveAttribute('data-storage-id', 'st-1')
  })

  it('T-WEB2 六态按钮矩阵：IDLE/ARCHIVED/ATTACHED/ARCHIVING/RESTORING', () => {
    mockStorages([
      makeStorage({
        id: 'st-idle-ok',
        name: '待挂载有归档',
        status: 'IDLE',
        currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'SUCCEEDED' },
      }),
      makeStorage({ id: 'st-idle', name: '待挂载无归档', status: 'IDLE' }),
      makeStorage({
        id: 'st-archived',
        name: '已归档',
        status: 'ARCHIVED',
        currentArchive: { id: 'a2', fileName: 'b.tar.gz2', status: 'SUCCEEDED' },
      }),
      makeStorage({ id: 'st-attached', name: '已挂载', status: 'ATTACHED' }),
      makeStorage({ id: 'st-archiving', name: '归档中', status: 'ARCHIVING' }),
      makeStorage({
        id: 'st-restoring',
        name: '复原中',
        status: 'RESTORING',
        currentArchive: { id: 'a3', fileName: 'c.tar.gz2', status: 'SUCCEEDED' },
        currentRestore: { id: 'op-1', status: 'RUNNING' },
      }),
      makeStorage({
        id: 'st-restore-failed',
        name: '复原失败',
        status: 'RESTORING',
        currentRestore: { id: 'op-2', status: 'FAILED' },
      }),
    ])

    render(<CloudStorageSection />)

    // IDLE + SUCCEEDED：归档 / 复原 / fork / 销毁
    expect(screen.getByRole('button', { name: '归档 待挂载有归档' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复原到归档 待挂载有归档' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'fork 待挂载有归档' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '销毁 待挂载有归档' })).toBeInTheDocument()

    // IDLE 无归档：仅归档/销毁
    expect(screen.getByRole('button', { name: '归档 待挂载无归档' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复原到归档 待挂载无归档' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'fork 待挂载无归档' })).not.toBeInTheDocument()

    // ARCHIVED：仅 fork/销毁
    expect(screen.queryByRole('button', { name: '归档 已归档' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复原到归档 已归档' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'fork 已归档' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '销毁 已归档' })).toBeInTheDocument()

    // ATTACHED / ARCHIVING / RESTORING 进行中：无三操作
    for (const name of ['已挂载', '归档中', '复原中']) {
      expect(screen.queryByRole('button', { name: `归档 ${name}` })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: `复原到归档 ${name}` })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: `fork ${name}` })).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: '销毁 复原中' })).not.toBeInTheDocument()

    // RESTORING+FAILED：重试复原 + 销毁
    expect(screen.getByRole('button', { name: '复原到归档 复原失败' })).toHaveTextContent('重试复原')
    expect(screen.getByRole('button', { name: '销毁 复原失败' })).toBeInTheDocument()
  })

  it('T-WEB2 归档确认文案与 mutation；复原确认 destructive 文案', async () => {
    mockStorages([
      makeStorage({
        status: 'IDLE',
        currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'SUCCEEDED' },
      }),
    ])
    render(<CloudStorageSection />)

    fireEvent.click(screen.getByRole('button', { name: '归档 设计资料' }))
    expect(screen.getByText(/归档后将释放数据卷并转为半价计费/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }))
    await waitFor(() => {
      expect(mockArchiveStorage).toHaveBeenCalledWith({ variables: { id: 'st-1' } })
    })

    fireEvent.click(screen.getByRole('button', { name: '复原到归档 设计资料' }))
    expect(screen.getByText(/当前内容将被丢弃并回滚到归档版本，不可恢复/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认复原' }))
    await waitFor(() => {
      expect(mockRestoreStorage).toHaveBeenCalledWith({ variables: { id: 'st-1' } })
    })
  })

  it('T-WEB4 新错误文案映射（not archivable / not allowed to restore）', async () => {
    mockStorages([
      makeStorage({
        status: 'IDLE',
        currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'SUCCEEDED' },
      }),
    ])
    mockArchiveStorage.mockRejectedValueOnce(new Error('storage is not archivable'))
    render(<CloudStorageSection />)

    fireEvent.click(screen.getByRole('button', { name: '归档 设计资料' }))
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }))
    await waitFor(() => {
      expect(mockArchiveStorage).toHaveBeenCalledWith({ variables: { id: 'st-1' } })
    })
    expect(await screen.findByText('仅待挂载状态可归档')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    mockRestoreStorage.mockRejectedValueOnce(new Error('not allowed to restore storage'))
    fireEvent.click(screen.getByRole('button', { name: '复原到归档 设计资料' }))
    fireEvent.click(screen.getByRole('button', { name: '确认复原' }))
    expect(await screen.findByText('没有复原该云存储的权限')).toBeInTheDocument()
  })

  it('T-CCT-STORAGE1 云存储说明明确停止云容器时可选归档', () => {
    mockStorages([makeStorage()])
    render(<CloudStorageSection />)

    expect(
      screen.getByText('云存储归属当前工作区，创建成功即开始按小时计费；停止云容器时可选归档（归档后按半价计费）。'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/销毁云容器时自动归档/)).not.toBeInTheDocument()
  })

})

describe('CloudStorageSection 条件轮询与收敛（T-UIR-STORE）', () => {
  let contextStorages: CloudStorageData[]
  let mainResponse: {
    data?: { cloudStorages: CloudStorageData[] } | null
    loading?: boolean
    error?: Error | null
  }
  let destroyedStorages: CloudStorageData[]
  let settingsRefetch: ReturnType<typeof vi.fn>
  let mainRefetch: ReturnType<typeof vi.fn>
  let destroyedRefetch: ReturnType<typeof vi.fn>

  function setupHarness(options: {
    context: CloudStorageData[]
    mainResponse: {
      data?: { cloudStorages: CloudStorageData[] } | null
      loading?: boolean
      error?: Error | null
    }
    destroyed?: CloudStorageData[]
    settingsRefetch?: ReturnType<typeof vi.fn>
  }) {
    contextStorages = options.context
    mainResponse = options.mainResponse
    destroyedStorages = options.destroyed ?? []
    settingsRefetch = options.settingsRefetch ?? vi.fn().mockResolvedValue(undefined)
    mainRefetch = vi.fn().mockResolvedValue(undefined)
    destroyedRefetch = vi.fn().mockResolvedValue(undefined)
    mockSettings.mockImplementation(() => ({
      data: { cloudStorages: contextStorages },
      loading: false,
      error: null,
      refetch: settingsRefetch,
    }))
    mockUseQuery.mockImplementation((query: unknown, queryOptions?: {
      variables?: { onlyAttachable?: boolean; includeDestroyed?: boolean }
    }) => {
      if (query === CLOUD_STORAGES) {
        if (queryOptions?.variables?.includeDestroyed) {
          return {
            data: { cloudStorages: destroyedStorages },
            loading: false,
            error: null,
            refetch: destroyedRefetch,
          }
        }
        return {
          data: mainResponse.data ?? null,
          loading: mainResponse.loading ?? false,
          error: mainResponse.error ?? null,
          refetch: mainRefetch,
        }
      }
      return { data: null, loading: false, error: null, refetch: mockRefetch }
    })
  }

  function latestMainOptions() {
    return mockUseQuery.mock.calls
      .filter(
        (call) =>
          call[0] === CLOUD_STORAGES &&
          (call[1] as { variables?: { includeDestroyed?: boolean } })?.variables
            ?.includeDestroyed === false,
      )
      .at(-1)?.[1] as
      | {
          skip?: boolean
          pollInterval?: number
          variables?: { onlyAttachable?: boolean; includeDestroyed?: boolean }
        }
      | undefined
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceAccess.mockReturnValue({ workspace: { id: 'ws-1' } })
    mockUseMutation.mockImplementation((mutation: unknown) => {
      if (mutation === ARCHIVE_CLOUD_STORAGE) return [mockArchiveStorage, { loading: false }]
      if (mutation === RESTORE_CLOUD_STORAGE_TO_ARCHIVE) {
        return [mockRestoreStorage, { loading: false }]
      }
      if (mutation === FORK_CLOUD_STORAGE) return [mockForkStorage, { loading: false }]
      return [mockDestroyStorage, { loading: false }]
    })
    mockDestroyStorage.mockResolvedValue({ data: { destroyCloudStorage: makeStorage() } })
    mockArchiveStorage.mockResolvedValue({ data: { archiveCloudStorage: makeStorage() } })
    mockRestoreStorage.mockResolvedValue({ data: { restoreCloudStorageToArchive: makeStorage() } })
  })

  it('T-UIR-STORE1 无瞬态时主查询 skip:true 且展示 Context 数据', () => {
    const idle = makeStorage({ status: 'IDLE' })
    setupHarness({
      context: [idle],
      mainResponse: { data: { cloudStorages: [idle] }, loading: false, error: null },
    })
    render(<CloudStorageSection />)

    expect(screen.getByText('设计资料')).toBeInTheDocument()
    expect(latestMainOptions()).toMatchObject({
      skip: true,
      variables: { onlyAttachable: false, includeDestroyed: false },
    })
  })

  it('T-UIR-STORE2 五类进行中状态激活主查询且 pollInterval=4000', () => {
    const cases: CloudStorageData[] = [
      makeStorage({ id: 'st-creating', status: 'CREATING' }),
      makeStorage({ id: 'st-attaching', status: 'ATTACHING' }),
      makeStorage({
        id: 'st-archiving',
        status: 'ARCHIVING',
        currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'RUNNING' },
      }),
      makeStorage({
        id: 'st-restoring',
        status: 'RESTORING',
        currentRestore: { id: 'r1', status: 'RUNNING' },
      }),
      makeStorage({ id: 'st-destroying', status: 'DESTROYING' }),
    ]
    for (const item of cases) {
      setupHarness({
        context: [item],
        mainResponse: { data: { cloudStorages: [item] }, loading: false, error: null },
      })
      const { unmount } = render(<CloudStorageSection />)
      expect(latestMainOptions()).toMatchObject({
        skip: false,
        pollInterval: 4000,
      })
      unmount()
    }
  })

  it('T-UIR-STORE3 归档失败 / 复原失败等待处理态不激活轮询', () => {
    for (const item of [
      makeStorage({
        status: 'ARCHIVING',
        currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'FAILED' },
      }),
      makeStorage({
        status: 'RESTORING',
        currentRestore: { id: 'r1', status: 'FAILED' },
      }),
    ]) {
      setupHarness({
        context: [item],
        mainResponse: { data: { cloudStorages: [item] }, loading: false, error: null },
      })
      const { unmount } = render(<CloudStorageSection />)
      expect(latestMainOptions()).toMatchObject({ skip: true })
      unmount()
    }
  })

  it('T-UIR-STORE4 轮询返回最新状态后更新内容且 loading 期间不清空', async () => {
    const creating = makeStorage({ status: 'CREATING' })
    const idle = makeStorage({ status: 'IDLE', usageBytes: 2048 })
    setupHarness({
      context: [creating],
      mainResponse: { data: { cloudStorages: [creating] }, loading: false, error: null },
    })
    const { rerender } = render(<CloudStorageSection />)
    expect(screen.getByText('创建中')).toBeInTheDocument()

    mainResponse = { data: { cloudStorages: [idle] }, loading: true, error: null }
    rerender(<CloudStorageSection />)
    expect(screen.queryByText('正在加载云存储...')).not.toBeInTheDocument()
    expect(screen.getByText('2.0 KiB')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '归档 设计资料' })).toBeInTheDocument()

    mainResponse = { data: { cloudStorages: [idle] }, loading: false, error: null }
    rerender(<CloudStorageSection />)
    await waitFor(() => expect(settingsRefetch).toHaveBeenCalledTimes(1))
    expect(screen.getByText('待挂载')).toBeInTheDocument()
  })

  it('T-UIR-STORE5 收敛后保留最新结果、仅单次 refetchSettings 且不回退旧 Context', async () => {
    const creating = makeStorage({ status: 'CREATING', name: '旧状态' })
    const attached = makeStorage({ status: 'ATTACHED', name: '收敛状态' })
    setupHarness({
      context: [creating],
      mainResponse: { data: { cloudStorages: [creating] }, loading: false, error: null },
    })
    const { rerender } = render(<CloudStorageSection />)
    expect(screen.getByText('旧状态')).toBeInTheDocument()

    mainResponse = { data: { cloudStorages: [attached] }, loading: false, error: null }
    rerender(<CloudStorageSection />)
    await waitFor(() => expect(settingsRefetch).toHaveBeenCalledTimes(1))
    expect(screen.getByText('收敛状态')).toBeInTheDocument()
    expect(screen.queryByText('旧状态')).not.toBeInTheDocument()
    expect(latestMainOptions()).toMatchObject({ skip: true })

    // Context 仍为旧快照时额外渲染：不重复同步、不重新激活轮询、不回退旧状态
    rerender(<CloudStorageSection />)
    expect(settingsRefetch).toHaveBeenCalledTimes(1)
    expect(screen.getByText('收敛状态')).toBeInTheDocument()
    expect(latestMainOptions()).toMatchObject({ skip: true })

    // Context 同步完成后清除本地覆盖并回到 Context 数据
    contextStorages = [attached]
    rerender(<CloudStorageSection />)
    expect(screen.getByText('收敛状态')).toBeInTheDocument()
    expect(latestMainOptions()).toMatchObject({ skip: true })
    expect(settingsRefetch).toHaveBeenCalledTimes(1)
  })

  it('T-UIR-STORE6 showDestroyed=true 收敛时触发 refetchAll（主查询与已销毁列表均刷新）', async () => {
    const destroying = makeStorage({ id: 'st-destroying', name: '销毁中存储', status: 'DESTROYING' })
    const idle = makeStorage({ id: 'st-destroying', name: '收敛存储', status: 'IDLE' })
    const oldDestroyed = makeStorage({ id: 'st-old', name: '旧销毁', status: 'DESTROYED' })
    setupHarness({
      context: [destroying],
      mainResponse: { data: { cloudStorages: [destroying] }, loading: false, error: null },
      destroyed: [oldDestroyed],
    })
    const { rerender } = render(<CloudStorageSection />)
    fireEvent.click(screen.getByRole('button', { name: '已销毁' }))
    await waitFor(() =>
      expect(screen.getByTestId('destroyed-cloud-storages')).toHaveTextContent('旧销毁'),
    )

    mainResponse = { data: { cloudStorages: [idle] }, loading: false, error: null }
    rerender(<CloudStorageSection />)
    await waitFor(() => {
      expect(settingsRefetch).toHaveBeenCalledTimes(1)
      expect(destroyedRefetch).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('收敛存储')).toBeInTheDocument()
  })

  it('T-UIR-STORE7 同步失败保留覆盖并提示/重试，不重新激活轮询；工作区切换清理覆盖', async () => {
    const creating = makeStorage({ id: 'st-1', name: '旧状态', status: 'CREATING' })
    const idle = makeStorage({ id: 'st-1', name: '收敛状态', status: 'IDLE' })
    const refetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('sync boom'))
      .mockResolvedValue(undefined)
    setupHarness({
      context: [creating],
      mainResponse: { data: { cloudStorages: [creating] }, loading: false, error: null },
      settingsRefetch: refetch,
    })
    const { rerender } = render(<CloudStorageSection />)

    mainResponse = { data: { cloudStorages: [idle] }, loading: false, error: null }
    rerender(<CloudStorageSection />)
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
    const syncAlert = await screen.findByTestId('cloud-storage-sync-error')
    expect(syncAlert).toHaveTextContent('sync boom')
    expect(screen.getByText('收敛状态')).toBeInTheDocument()
    expect(screen.queryByText('旧状态')).not.toBeInTheDocument()
    expect(latestMainOptions()).toMatchObject({ skip: true })

    fireEvent.click(within(syncAlert).getByRole('button', { name: '重试同步' }))
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(screen.queryByTestId('cloud-storage-sync-error')).not.toBeInTheDocument(),
    )
    expect(screen.getByText('收敛状态')).toBeInTheDocument()
    expect(latestMainOptions()).toMatchObject({ skip: true })

    // 工作区切换清理覆盖并展示新工作区数据
    contextStorages = [makeStorage({ id: 'st-new', name: '新工作区', status: 'IDLE' })]
    mockWorkspaceAccess.mockReturnValue({ workspace: { id: 'ws-2' } })
    rerender(<CloudStorageSection />)
    expect(screen.getByText('新工作区')).toBeInTheDocument()
    expect(screen.queryByText('收敛状态')).not.toBeInTheDocument()
  })

  it('T-UIR-STORE7b 显式操作清理收敛覆盖并重新进入条件查询', async () => {
    const creating = makeStorage({ id: 'st-1', name: '旧状态', status: 'CREATING' })
    const idle = makeStorage({ id: 'st-1', name: '收敛状态', status: 'IDLE' })
    const refetch = vi.fn().mockResolvedValue(undefined)
    setupHarness({
      context: [creating],
      mainResponse: { data: { cloudStorages: [creating] }, loading: false, error: null },
      settingsRefetch: refetch,
    })
    const { rerender } = render(<CloudStorageSection />)
    mainResponse = { data: { cloudStorages: [idle] }, loading: false, error: null }
    rerender(<CloudStorageSection />)
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))

    const archiving = makeStorage({
      id: 'st-1',
      name: '收敛状态',
      status: 'ARCHIVING',
      currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'RUNNING' },
    })
    contextStorages = [archiving]
    mainResponse = { data: { cloudStorages: [archiving] }, loading: false, error: null }
    fireEvent.click(screen.getByRole('button', { name: '归档 收敛状态' }))
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }))
    await waitFor(() => expect(mockArchiveStorage).toHaveBeenCalled())
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2))
    expect(latestMainOptions()).toMatchObject({ skip: false, pollInterval: 4000 })
  })

  it('T-UIR-STORE8 后台轮询错误保留现有列表并展示可重试反馈', async () => {
    const archiving = makeStorage({
      id: 'st-1',
      status: 'ARCHIVING',
      currentArchive: { id: 'a1', fileName: 'a.tar.gz2', status: 'RUNNING' },
    })
    setupHarness({
      context: [archiving],
      mainResponse: { data: { cloudStorages: [archiving] }, loading: false, error: null },
    })
    const { rerender } = render(<CloudStorageSection />)
    expect(screen.getByText('设计资料')).toBeInTheDocument()

    mainResponse = {
      data: { cloudStorages: [archiving] },
      loading: false,
      error: new Error('background down'),
    }
    rerender(<CloudStorageSection />)
    expect(screen.getByText('设计资料')).toBeInTheDocument()
    expect(screen.getByText('归档中')).toBeInTheDocument()
    expect(screen.queryByText('正在加载云存储...')).not.toBeInTheDocument()
    const refreshError = screen.getByTestId('cloud-storage-refresh-error')
    expect(refreshError).toHaveTextContent('background down')
    fireEvent.click(within(refreshError).getByRole('button', { name: '重试刷新' }))
    await waitFor(() => expect(mainRefetch).toHaveBeenCalledTimes(1))
  })
})
