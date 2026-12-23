import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ControllerWorkflowConcurrencySection from '../ControllerWorkflowConcurrencySection'
import { GET_CONTROLLER_WORKFLOW_CONCURRENCY } from '@/graphql/queries'
import { SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS } from '@/graphql/mutations'

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  mutate: vi.fn(),
  refetch: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  mutationState: { loading: false } as { loading: boolean },
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
  useMutation: (...args: unknown[]) => {
    h.useMutation(...args)
    return [h.mutate, h.mutationState]
  },
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => h.toastSuccess(...args),
    error: (...args: unknown[]) => h.toastError(...args),
  },
}))

const QUEUED_AT_1 = new Date(2026, 11, 23, 8, 30).toISOString()
const QUEUED_AT_2 = new Date(2026, 11, 23, 8, 35).toISOString()

function concurrencyData(overrides: {
  maxConcurrentWorkflows?: number
  activeWorkflowCount?: number
  queuedWorkflowCount?: number
  slotsAvailable?: number
  queue?: Array<{
    workflowInstanceId: string
    workflowInstanceName: string
    queuedAt: string
    position: number
  }>
} = {}) {
  return {
    controller: {
      id: 'ctrl-1',
      maxConcurrentWorkflows: overrides.maxConcurrentWorkflows ?? 2,
      workflowConcurrency: {
        maxConcurrentWorkflows: overrides.maxConcurrentWorkflows ?? 2,
        activeWorkflowCount: overrides.activeWorkflowCount ?? 1,
        queuedWorkflowCount: overrides.queuedWorkflowCount ?? 2,
        slotsAvailable: overrides.slotsAvailable ?? 1,
        queue: overrides.queue ?? [
          {
            workflowInstanceId: 'wf-2',
            workflowInstanceName: '排队实例二',
            queuedAt: QUEUED_AT_1,
            position: 1,
          },
          {
            workflowInstanceId: 'wf-3',
            workflowInstanceName: '排队实例三',
            queuedAt: QUEUED_AT_2,
            position: 2,
          },
        ],
      },
    },
  }
}

function mockQueryResult(overrides: Record<string, unknown> = {}) {
  return {
    data: concurrencyData(),
    loading: false,
    error: null,
    refetch: h.refetch,
    ...overrides,
  }
}

function renderSection(props: { controllerStatus?: string | null } = {}) {
  return render(
    <MemoryRouter>
      <ControllerWorkflowConcurrencySection controllerId="ctrl-1" {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
  h.refetch.mockResolvedValue({})
  h.mutate.mockResolvedValue({
    data: {
      setControllerMaxConcurrentWorkflows: {
        id: 'ctrl-1',
        maxConcurrentWorkflows: 4,
        workflowConcurrency: {
          maxConcurrentWorkflows: 4,
          activeWorkflowCount: 1,
          queuedWorkflowCount: 2,
          slotsAvailable: 3,
          queue: [],
        },
      },
    },
  })
  h.mutationState.loading = false
  h.useQuery.mockReturnValue(mockQueryResult())
})

describe('ControllerWorkflowConcurrencySection 数据加载与默认值', () => {
  it('loading && !data 展示加载态，按需单控制器查询并配置可见轮询', () => {
    h.useQuery.mockReturnValue(mockQueryResult({ data: null, loading: true }))
    renderSection()

    expect(screen.getByTestId('workflow-concurrency-loading')).toHaveTextContent('加载中')
    expect(h.useQuery).toHaveBeenCalledWith(
      GET_CONTROLLER_WORKFLOW_CONCURRENCY,
      expect.objectContaining({
        variables: { controllerId: 'ctrl-1' },
        fetchPolicy: 'cache-and-network',
        notifyOnNetworkStatusChange: false,
        pollInterval: 5000,
      }),
    )
  })

  it('展示上限/活跃/排队/剩余槽位与有序队列（位次、链接、时间）', () => {
    renderSection()

    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(2)
    expect(screen.getByTestId('workflow-concurrency-max')).toHaveTextContent('2')
    expect(screen.getByTestId('workflow-concurrency-active')).toHaveTextContent('1')
    expect(screen.getByTestId('workflow-concurrency-queued')).toHaveTextContent('2')
    expect(screen.getByTestId('workflow-concurrency-slots')).toHaveTextContent('1')

    const items = screen.getAllByTestId(/^workflow-concurrency-queue-item-/)
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('第 1 位')
    expect(items[0]).toHaveTextContent('排队实例二')
    expect(items[0]).toHaveTextContent('12-23 08:30')
    expect(screen.getByRole('link', { name: '排队实例二' })).toHaveAttribute(
      'href',
      '/workflows/wf-2',
    )
    expect(items[1]).toHaveTextContent('第 2 位')
    expect(screen.getByRole('link', { name: '排队实例三' })).toHaveAttribute(
      'href',
      '/workflows/wf-3',
    )
  })

  it('无排队数据展示空态；存量缺失字段默认 2 / 空队列', () => {
    h.useQuery.mockReturnValue(
      mockQueryResult({
        data: {
          controller: {
            id: 'ctrl-1',
            workflowConcurrency: null,
          },
        },
      }),
    )
    renderSection()

    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(2)
    expect(screen.getByTestId('workflow-concurrency-max')).toHaveTextContent('2')
    expect(screen.getByTestId('workflow-concurrency-active')).toHaveTextContent('0')
    expect(screen.getByTestId('workflow-concurrency-queued')).toHaveTextContent('0')
    expect(screen.getByTestId('workflow-concurrency-slots')).toHaveTextContent('2')
    expect(screen.getByTestId('workflow-concurrency-queue-empty')).toHaveTextContent(
      '暂无排队工作流',
    )
  })

  it('controller=null 时展示控制器不存在错误态，不展示默认 2 的可编辑表单', () => {
    h.useQuery.mockReturnValue(mockQueryResult({ data: { controller: null } }))
    renderSection()

    const error = screen.getByTestId('workflow-concurrency-controller-not-found')
    expect(error).toHaveAttribute('role', 'alert')
    expect(error).toHaveTextContent('Controller not found')
    expect(error).toHaveTextContent('控制器不存在或不可见')
    expect(screen.queryByTestId('workflow-concurrency-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-concurrency-save')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-concurrency-max')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(h.refetch).toHaveBeenCalledTimes(1)
  })
})

describe('ControllerWorkflowConcurrencySection 校验与保存', () => {
  it.each(['', '0', '-1', '1.5', 'abc', '101'])(
    '非法输入 %j 拒绝保存：不调用 mutation、保留输入并展示可读错误',
    (value) => {
      renderSection()
      const input = screen.getByTestId('workflow-concurrency-input')
      fireEvent.change(input, { target: { value } })

      fireEvent.click(screen.getByTestId('workflow-concurrency-save'))

      expect(h.mutate).not.toHaveBeenCalled()
      const error = screen.getByTestId('workflow-concurrency-validation-error')
      expect(error).toHaveTextContent('请输入 1~100 的整数')
      expect(error).toHaveAttribute('id', 'workflow-concurrency-error-message')
      expect(error).toHaveAttribute('role', 'alert')
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveAttribute(
        'aria-describedby',
        'workflow-concurrency-range-hint workflow-concurrency-error-message',
      )
      if (value === '') expect(input).toHaveValue(null)
      else if (value !== 'abc') expect(input).toHaveValue(Number(value))
    },
  )

  it('合法值保存：调用 mutation、成功 toast、回显并刷新概览', async () => {
    renderSection()
    const input = screen.getByTestId('workflow-concurrency-input')
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.click(screen.getByTestId('workflow-concurrency-save'))

    await waitFor(() =>
      expect(h.mutate).toHaveBeenCalledWith({
        variables: { controllerId: 'ctrl-1', maxConcurrentWorkflows: 4 },
      }),
    )
    expect(h.useMutation).toHaveBeenCalledWith(SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS)
    await waitFor(() => expect(h.refetch).toHaveBeenCalled())
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalled())
    expect(input).toHaveValue(4)
    expect(screen.queryByTestId('workflow-concurrency-validation-error')).not.toBeInTheDocument()
  })

  it('range 边界 1 与 100 合法', async () => {
    renderSection()
    const input = screen.getByTestId('workflow-concurrency-input')
    for (const value of ['1', '100']) {
      fireEvent.change(input, { target: { value } })
      fireEvent.click(screen.getByTestId('workflow-concurrency-save'))
      await waitFor(() =>
        expect(h.mutate).toHaveBeenLastCalledWith({
          variables: { controllerId: 'ctrl-1', maxConcurrentWorkflows: Number(value) },
        }),
      )
    }
  })

  it.each([
    'global workspace is read-only',
    'Controller not found',
    'maxConcurrentWorkflows must be an integer between 1 and 100',
  ])('服务端错误「%s」原样透传，保留用户输入并提示失败', async (message) => {
    h.mutate.mockRejectedValueOnce(new Error(message))
    renderSection()
    const input = screen.getByTestId('workflow-concurrency-input')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.click(screen.getByTestId('workflow-concurrency-save'))

    const error = await screen.findByTestId('workflow-concurrency-save-error')
    expect(error).toHaveTextContent(message)
    expect(error).toHaveAttribute('id', 'workflow-concurrency-error-message')
    expect(error).toHaveAttribute('role', 'alert')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).toHaveAttribute('aria-describedby', 'workflow-concurrency-range-hint')
    expect(h.toastError).toHaveBeenCalledWith(message)
    expect(input).toHaveValue(3)
    expect(h.refetch).not.toHaveBeenCalled()
  })

  it('保存中禁用按钮与输入并显示保存中状态', () => {
    h.mutationState.loading = true
    renderSection()
    const button = screen.getByTestId('workflow-concurrency-save')
    expect(button).toBeDisabled()
    expect(button).toHaveTextContent('保存中')
    expect(screen.getByTestId('workflow-concurrency-input')).toBeDisabled()
  })
})

describe('ControllerWorkflowConcurrencySection 控制器离线提示', () => {
  it('传入 controllerStatus=offline 时顶部展示 role=status 可读提示并保留概览', () => {
    renderSection({ controllerStatus: 'offline' })

    const notice = screen.getByTestId('workflow-concurrency-offline-notice')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent('控制器离线')
    expect(notice).toHaveTextContent('排队项暂停调度')
    expect(notice).toHaveTextContent('恢复在线后自动唤醒')
    expect(screen.getByTestId('workflow-concurrency-max')).toHaveTextContent('2')
    expect(screen.getByTestId('workflow-concurrency-queue')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(2)
  })

  it('未传 props 时从单控制器查询 status=offline 推导离线提示（兜底兼容）', () => {
    h.useQuery.mockReturnValue(
      mockQueryResult({
        data: {
          controller: {
            ...concurrencyData().controller,
            status: 'offline',
          },
        },
      }),
    )
    renderSection()

    expect(screen.getByTestId('workflow-concurrency-offline-notice')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-concurrency-active')).toHaveTextContent('1')
  })

  it('在线/缺失状态不展示离线提示', () => {
    const { unmount } = renderSection({ controllerStatus: 'online' })
    expect(screen.queryByTestId('workflow-concurrency-offline-notice')).not.toBeInTheDocument()
    unmount()
    renderSection()
    expect(screen.queryByTestId('workflow-concurrency-offline-notice')).not.toBeInTheDocument()
  })

  it('离线 + 轮询刷新/已编辑草稿时保留离线提示、输入值、焦点不卸载', () => {
    const { rerender } = renderSection({ controllerStatus: 'offline' })
    const input = screen.getByTestId('workflow-concurrency-input')
    fireEvent.change(input, { target: { value: '5' } })
    input.focus()

    h.useQuery.mockReturnValue(mockQueryResult({ loading: true }))
    rerender(
      <MemoryRouter>
        <ControllerWorkflowConcurrencySection controllerId="ctrl-1" controllerStatus="offline" />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('workflow-concurrency-offline-notice')).toBeInTheDocument()
    const sameInput = screen.getByTestId('workflow-concurrency-input')
    expect(sameInput).toBe(input)
    expect(sameInput).toHaveValue(5)
    expect(document.activeElement).toBe(input)
    expect(screen.queryByTestId('workflow-concurrency-loading')).not.toBeInTheDocument()
  })
})

describe('ControllerWorkflowConcurrencySection 轮询、错误与重试', () => {
  it('轮询 loading=true 但已有 data 时不卸载输入且保留焦点与草稿', () => {
    const { rerender } = renderSection()
    const input = screen.getByTestId('workflow-concurrency-input')
    fireEvent.change(input, { target: { value: '5' } })
    input.focus()

    h.useQuery.mockReturnValue(mockQueryResult({ loading: true }))
    rerender(
      <MemoryRouter>
        <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />
      </MemoryRouter>,
    )

    const sameInput = screen.getByTestId('workflow-concurrency-input')
    expect(sameInput).toBe(input)
    expect(sameInput).toHaveValue(5)
    expect(document.activeElement).toBe(input)
    expect(screen.queryByTestId('workflow-concurrency-loading')).not.toBeInTheDocument()
  })

  it('未编辑时服务端上限变化自动回显；编辑中不被轮询覆盖', () => {
    const { rerender } = renderSection()
    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(2)

    h.useQuery.mockReturnValue(mockQueryResult({ data: concurrencyData({ maxConcurrentWorkflows: 6 }) }))
    rerender(
      <MemoryRouter>
        <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(6)

    const input = screen.getByTestId('workflow-concurrency-input')
    fireEvent.change(input, { target: { value: '3' } })
    h.useQuery.mockReturnValue(mockQueryResult({ data: concurrencyData({ maxConcurrentWorkflows: 8 }) }))
    rerender(
      <MemoryRouter>
        <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(3)
  })

  it('已有数据时刷新失败保留展示并可内联重试', () => {
    h.useQuery.mockReturnValue(mockQueryResult({ error: new Error('network down') }))
    renderSection()

    expect(screen.getByTestId('workflow-concurrency-refresh-error')).toHaveTextContent('network down')
    expect(screen.getByTestId('workflow-concurrency-queue')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(h.refetch).toHaveBeenCalledTimes(1)
  })

  it('首次加载失败展示错误态与重试', () => {
    h.useQuery.mockReturnValue(
      mockQueryResult({ data: null, loading: false, error: new Error('boom') }),
    )
    renderSection()

    expect(screen.getByTestId('workflow-concurrency-error')).toHaveTextContent('boom')
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(h.refetch).toHaveBeenCalledTimes(1)
  })

  it('页面不可见时停止轮询（pollInterval=0），恢复可见后重新开启', () => {
    const { unmount } = renderSection()
    const lastOptions = () => h.useQuery.mock.calls.at(-1)?.[1] as { pollInterval: number }
    expect(lastOptions().pollInterval).toBe(5000)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(lastOptions().pollInterval).toBe(0)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(lastOptions().pollInterval).toBe(5000)
    unmount()
  })
})

describe('ControllerWorkflowConcurrencySection 查询状态优先与非在线口径', () => {
  function dataWithStatus(status: string | null | undefined) {
    const base = concurrencyData()
    return mockQueryResult({
      data: {
        controller: {
          ...base.controller,
          status,
        },
      },
    })
  }

  it('controllerStatus=online 但查询返回 status=offline 时展示离线提示（轮询结果优先）', () => {
    h.useQuery.mockReturnValue(dataWithStatus('offline'))
    renderSection({ controllerStatus: 'online' })

    const notice = screen.getByTestId('workflow-concurrency-offline-notice')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveAttribute('data-controller-status', 'offline')
    expect(notice).toHaveTextContent('控制器离线')
  })

  it('controllerStatus=offline 但查询返回 status=online 时隐藏离线提示', () => {
    h.useQuery.mockReturnValue(dataWithStatus('online'))
    renderSection({ controllerStatus: 'offline' })

    expect(screen.queryByTestId('workflow-concurrency-offline-notice')).not.toBeInTheDocument()
    expect(screen.getByTestId('workflow-concurrency-input')).toHaveValue(2)
  })

  it('查询 status 缺失时回退父级 controllerStatus 兜底', () => {
    h.useQuery.mockReturnValue(dataWithStatus(undefined))
    renderSection({ controllerStatus: 'offline' })
    expect(screen.getByTestId('workflow-concurrency-offline-notice')).toBeInTheDocument()
  })

  it.each([
    ['offline', '控制器离线'],
    ['registering', '控制器当前非在线（注册中）'],
    ['unbound', '控制器当前非在线（未绑定）'],
    ['suspended', '控制器当前非在线（suspended）'],
  ])('非 online 状态 %s 展示暂停调度/恢复唤醒一致提示', (status, expectedText) => {
    h.useQuery.mockReturnValue(dataWithStatus(status))
    renderSection()

    const notice = screen.getByTestId('workflow-concurrency-offline-notice')
    expect(notice).toHaveTextContent(expectedText)
    expect(notice).toHaveTextContent('排队项暂停调度')
    expect(notice).toHaveTextContent('恢复在线后自动唤醒')
  })

  it('online 状态不展示非在线提示', () => {
    h.useQuery.mockReturnValue(dataWithStatus('online'))
    renderSection()
    expect(screen.queryByTestId('workflow-concurrency-offline-notice')).not.toBeInTheDocument()
  })

  it('online↔offline 轮询切换提示时保持表单挂载、输入草稿与焦点不丢失', () => {
    h.useQuery.mockReturnValue(dataWithStatus('online'))
    const view = renderSection()
    const input = screen.getByTestId('workflow-concurrency-input')
    fireEvent.change(input, { target: { value: '5' } })
    input.focus()
    expect(screen.queryByTestId('workflow-concurrency-offline-notice')).not.toBeInTheDocument()

    h.useQuery.mockReturnValue({ ...dataWithStatus('offline'), loading: true })
    view.rerender(
      <MemoryRouter>
        <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('workflow-concurrency-offline-notice')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-concurrency-input')).toBe(input)
    expect(input).toHaveValue(5)
    expect(document.activeElement).toBe(input)

    h.useQuery.mockReturnValue({ ...dataWithStatus('online'), loading: true })
    view.rerender(
      <MemoryRouter>
        <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('workflow-concurrency-offline-notice')).not.toBeInTheDocument()
    expect(screen.getByTestId('workflow-concurrency-input')).toBe(input)
    expect(input).toHaveValue(5)
    expect(document.activeElement).toBe(input)
  })
})
