import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'
import ControllerWorkflowConcurrencySection from '../ControllerWorkflowConcurrencySection'

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
}))

vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>()
  return {
    ...actual,
    useQuery: () => h.useQuery(),
    useMutation: () => [vi.fn(), { loading: false }],
  }
})

const LONG_NAME = `超长无空格排队实例名称${'x'.repeat(180)}`

function dataWithLongQueue() {
  return {
    controller: {
      id: 'ctrl-1',
      maxConcurrentWorkflows: 2,
      workflowConcurrency: {
        maxConcurrentWorkflows: 2,
        activeWorkflowCount: 2,
        queuedWorkflowCount: 10,
        slotsAvailable: 0,
        queue: Array.from({ length: 10 }, (_, index) => ({
          workflowInstanceId: `wf-${index + 1}`,
          workflowInstanceName: `${LONG_NAME}-${index + 1}`,
          queuedAt: new Date(2026, 11, 23, 8, index).toISOString(),
          position: index + 1,
        })),
      },
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.useQuery.mockReturnValue({
    data: dataWithLongQueue(),
    loading: false,
    error: null,
    refetch: vi.fn(),
  })
})

describe('ControllerWorkflowConcurrencySection 真实浏览器布局（T-WFQ-BROWSER）', () => {
  it('375px 窄视口：超长实例名与长队列列表无横向溢出，输入可聚焦', async () => {
    await setViewport({ width: 375, height: 812 })
    const screen = await renderWithProviders(
      <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />,
      { withToaster: false },
    )

    await expect
      .element(screen.getByTestId('controller-workflow-concurrency-section'))
      .toBeVisible()
    await expect.element(screen.getByTestId('workflow-concurrency-queue')).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(
      screen.getByTestId('controller-workflow-concurrency-section').element() as HTMLElement,
    )

    const input = screen.getByTestId('workflow-concurrency-input')
    await input.click()
    expect(document.activeElement).toBe(input.element())
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('375px 窄视口：错误态保留概览/队列展示并可重试，无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 })
    h.useQuery.mockReturnValue({
      data: dataWithLongQueue(),
      loading: false,
      error: new Error('network down with a long unbroken error token'),
      refetch: vi.fn(),
    })
    const screen = await renderWithProviders(
      <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />,
      { withToaster: false },
    )

    await expect
      .element(screen.getByTestId('workflow-concurrency-refresh-error'))
      .toBeVisible()
    await expect.element(screen.getByTestId('workflow-concurrency-queue')).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('窄视口空队列态无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 })
    h.useQuery.mockReturnValue({
      data: {
        controller: {
          id: 'ctrl-1',
          maxConcurrentWorkflows: 2,
          workflowConcurrency: {
            maxConcurrentWorkflows: 2,
            activeWorkflowCount: 0,
            queuedWorkflowCount: 0,
            slotsAvailable: 2,
            queue: [],
          },
        },
      },
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
    const screen = await renderWithProviders(
      <ControllerWorkflowConcurrencySection controllerId="ctrl-1" />,
      { withToaster: false },
    )

    await expect
      .element(screen.getByTestId('workflow-concurrency-queue-empty'))
      .toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('375px 控制器离线：顶部 role=status 离线提示无溢出，保留输入可聚焦', async () => {
    await setViewport({ width: 375, height: 812 })
    h.useQuery.mockReturnValue({
      data: {
        controller: {
          ...dataWithLongQueue().controller,
          status: 'offline',
        },
      },
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
    const screen = await renderWithProviders(
      <ControllerWorkflowConcurrencySection controllerId="ctrl-1" controllerStatus="online" />,
      { withToaster: false },
    )

    const notice = screen.getByTestId('workflow-concurrency-offline-notice')
    await expect.element(notice).toBeVisible()
    await expect.element(notice).toHaveTextContent('控制器离线')
    await expect.element(screen.getByTestId('workflow-concurrency-queue')).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)

    const input = screen.getByTestId('workflow-concurrency-input')
    await input.click()
    expect(document.activeElement).toBe(input.element())
    expectNoHorizontalOverflow(document.documentElement)
  })
})
