import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef, useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import IssueSessionDialog from '../IssueSessionDialog'
import {
  GET_ACP_CAPABILITIES,
  GET_ACP_SERVER_OPTIONS,
  GET_CONTROLLERS,
  GET_ENABLED_WORKING_DIRECTORIES,
} from '@/graphql/queries'
import type { RepoIssueDetailData } from '@/lib/github-tracker'

const mockUseQuery = vi.fn()
const mockUseMutation = vi.fn()
const createSessionMutate = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}))

function makeDetail(overrides: Partial<RepoIssueDetailData> = {}): RepoIssueDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'body',
    commentsTruncated: false,
    issue: {
      id: 'issue-42',
      repoFullName: 'owner/repo',
      number: 42,
      title: '修复登录问题',
      state: 'OPEN',
      authorLogin: 'alice',
      authorAvatarUrl: null,
      labels: [],
      commentCount: 0,
      createdAt: '2026-12-23T01:00:00.000Z',
      updatedAt: '2026-12-24T01:00:00.000Z',
      url: 'https://github.com/owner/repo/issues/42',
    },
    comments: [],
    ...overrides,
  }
}

const controllers = [
  { id: 'ctrl-online', name: '本机', hostname: 'host-a', type: 'local', status: 'online' },
  { id: 'ctrl-offline', name: '离线主机', hostname: 'host-b', type: 'local', status: 'offline' },
  {
    id: 'ctrl-cloud-stop',
    name: '停止的云容器',
    hostname: 'cloud-a',
    type: 'cloud',
    status: 'online',
    cloudHost: { status: 'STOPPED', deletedAt: null },
  },
  {
    id: 'ctrl-cloud-run',
    name: '运行中的云容器',
    hostname: 'cloud-b',
    type: 'cloud',
    status: 'online',
    cloudHost: { status: 'RUNNING', deletedAt: null },
  },
]

const workingDirectories = [
  { id: 'wd-1', name: '项目 A', path: '/repo/a', isEnabled: true },
  { id: 'wd-disabled', name: '禁用目录', path: '/repo/b', isEnabled: false },
]

function mockQueries(options: { harnesses?: Array<{ type: string; available: boolean; protocolMode?: string }>; dirs?: typeof workingDirectories } = {}) {
  mockUseQuery.mockImplementation((query: unknown, queryOptions?: { skip?: boolean }) => {
    if (queryOptions?.skip) return { data: undefined, loading: false }
    if (query === GET_CONTROLLERS) return { data: { controllers }, loading: false }
    if (query === GET_ENABLED_WORKING_DIRECTORIES) {
      return { data: { workingDirectories: options.dirs ?? workingDirectories }, loading: false }
    }
    if (query === GET_ACP_CAPABILITIES) {
      return {
        data: { acpCapabilities: options.harnesses ?? [{ type: 'opencode', available: true }, { type: 'claude_code', available: false }] },
        loading: false,
      }
    }
    if (query === GET_ACP_SERVER_OPTIONS) {
      return {
        data: { acpServerOptions: { modes: [{ id: 'mode-1', name: '模式一' }], models: [{ id: 'model-1', name: '模型一' }], currentModeId: null, currentModelId: null } },
        loading: false,
      }
    }
    return { data: undefined, loading: false }
  })
}

function makeSuccessPayload(contextAccepted: boolean | null = true) {
  return {
    createSessionFromIssue: {
      session: {
        id: 'sess-new',
        userId: 'u-1',
        controllerId: 'ctrl-online',
        controllerName: '本机',
        acpServerType: 'opencode',
        status: 'creating',
        title: null,
        externalSessionId: null,
        cwd: null,
        worktreePath: null,
        worktreeBranch: null,
        workingDirectoryId: 'wd-1',
        createdAt: '2026-12-24T03:00:00.000Z',
        updatedAt: '2026-12-24T03:00:00.000Z',
        endedAt: null,
      },
      queuedPrompt: contextAccepted
        ? {
            id: 'qp-1',
            sessionId: 'sess-new',
            content: 'Issue context',
            mode: 'QUEUE',
            status: 'PENDING',
            error: null,
            createdAt: '2026-12-24T03:00:00.000Z',
            updatedAt: '2026-12-24T03:00:00.000Z',
            parts: [],
          }
        : null,
      contextAccepted,
      code: contextAccepted ? null : 'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED',
      error: contextAccepted ? null : 'enqueue failed',
    },
  }
}

describe('IssueSessionDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQueries()
    mockUseMutation.mockReturnValue([createSessionMutate])
    createSessionMutate.mockResolvedValue({ data: makeSuccessPayload() })
  })

  it('仅展示在线且可见控制器/该控制器工作目录/可用 Harness，并带入上下文默认值', async () => {
    render(
      <IssueSessionDialog
        open
        onClose={vi.fn()}
        detail={makeDetail()}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-controller')).toHaveValue('ctrl-online'))
    const controllerSelect = screen.getByTestId('issue-session-controller')
    const options = Array.from(controllerSelect.querySelectorAll('option')).map((option) => option.textContent)
    expect(options).toEqual(['选择控制器', '本机', '运行中的云容器'])
    expect(screen.getByTestId('issue-session-working-directory')).toHaveValue('wd-1')
    expect(screen.getByTestId('issue-session-working-directory').textContent).not.toContain('禁用目录')
    expect(screen.getByTestId('issue-session-harness')).toHaveValue('opencode')
    expect(screen.getByTestId('issue-session-harness').textContent).not.toContain('claude_code')
    expect(screen.getByTestId('issue-session-readonly-note')).toHaveTextContent('issue-42')
    expect(screen.getByTestId('issue-session-summary')).toHaveTextContent('owner/repo #42 修复登录问题')
    expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled()
  })

  it('Closed Issue 展示已关闭提示', async () => {
    render(
      <IssueSessionDialog
        open
        onClose={vi.fn()}
        detail={makeDetail({ issue: { ...makeDetail().issue, state: 'CLOSED' } })}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-closed-notice')).toBeInTheDocument())
    expect(screen.getByTestId('issue-session-closed-notice')).toHaveTextContent('该 Issue 当前为已关闭状态')
  })

  it('无法识别控制器/无工作目录/无可用 Harness 时要求手工选择并禁用提交', async () => {
    mockQueries({ harnesses: [] })
    render(
      <IssueSessionDialog open onClose={vi.fn()} detail={makeDetail()} defaultControllerId="ctrl-offline" />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-controller')).toBeInTheDocument())
    expect(screen.getByTestId('issue-session-controller')).toHaveValue('')
    expect(screen.getByTestId('issue-session-submit')).toBeDisabled()
    fireEvent.change(screen.getByTestId('issue-session-controller'), { target: { value: 'ctrl-online' } })
    await waitFor(() => expect(screen.getByTestId('issue-session-no-harness')).toHaveTextContent('暂无可用 Harness'))
    expect(screen.getByTestId('issue-session-submit')).toBeDisabled()
  })

  it('重复点击只调用一次 mutation，成功后回调并关闭', async () => {
    let resolveMutation: (value: unknown) => void = () => {}
    createSessionMutate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMutation = resolve
        }),
    )
    const onCreated = vi.fn()
    const onClose = vi.fn()
    render(
      <IssueSessionDialog
        open
        onClose={onClose}
        detail={makeDetail()}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
        onCreated={onCreated}
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled())
    const submit = screen.getByTestId('issue-session-submit')
    fireEvent.click(submit)
    fireEvent.click(submit)
    expect(createSessionMutate).toHaveBeenCalledTimes(1)
    expect(submit).toBeDisabled()
    expect(screen.getByTestId('issue-session-submit')).toHaveTextContent('创建中')
    expect(createSessionMutate).toHaveBeenCalledWith({
      variables: {
        input: {
          repoFullName: 'owner/repo',
          issueNumber: 42,
          controllerId: 'ctrl-online',
          workingDirectoryId: 'wd-1',
          acpServerType: 'opencode',
        },
      },
    })
    resolveMutation({ data: makeSuccessPayload() })
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(makeSuccessPayload().createSessionFromIssue))
    expect(onClose).toHaveBeenCalled()
  })

  it('contextAccepted=false 保留会话并提示，进入会话触发回调', async () => {
    createSessionMutate.mockResolvedValue({ data: makeSuccessPayload(false) })
    const onCreated = vi.fn()
    const onClose = vi.fn()
    render(
      <IssueSessionDialog
        open
        onClose={onClose}
        detail={makeDetail()}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
        onCreated={onCreated}
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('issue-session-submit'))
    await waitFor(() => expect(screen.getByTestId('issue-session-context-failed')).toBeInTheDocument())
    expect(screen.getByTestId('issue-session-context-failed')).toHaveTextContent('Issue 上下文未成功加入队列')
    expect(screen.getByTestId('issue-session-context-failed')).toHaveTextContent('可在会话中手动重试或重新发送')
    expect(screen.getByTestId('issue-session-context-failed')).not.toHaveTextContent('enqueue failed')
    expect(onCreated).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('issue-session-enter'))
    expect(onCreated).toHaveBeenCalledWith(makeSuccessPayload(false).createSessionFromIssue)
    expect(onClose).toHaveBeenCalled()
  })

  it('contextAccepted=false 缺失错误码时按中文兜底，不直接展示 payload.error 内部英文', async () => {
    const failedPayload = makeSuccessPayload(false)
    failedPayload.createSessionFromIssue.code = null
    failedPayload.createSessionFromIssue.error = 'ENOENT /internal/queue worker stack trace'
    createSessionMutate.mockResolvedValue({ data: failedPayload })
    render(
      <IssueSessionDialog
        open
        onClose={vi.fn()}
        detail={makeDetail()}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('issue-session-submit'))
    await waitFor(() => expect(screen.getByTestId('issue-session-context-failed')).toBeInTheDocument())
    const panel = screen.getByTestId('issue-session-context-failed')
    expect(panel).toHaveTextContent('操作失败，请稍后重试')
    expect(panel).not.toHaveTextContent('ENOENT')
    expect(panel).not.toHaveTextContent('stack trace')
  })

  it('预检查失败展示错误不关闭弹窗；权限不足展示授权管理链接', async () => {
    createSessionMutate.mockRejectedValue({
      graphQLErrors: [
        {
          message: 'forbidden',
          extensions: { code: 'GITHUB_SCOPE_INSUFFICIENT', managementUrl: 'https://github.com/settings/installations/123' },
        },
      ],
    })
    const onCreated = vi.fn()
    const onClose = vi.fn()
    render(
      <IssueSessionDialog
        open
        onClose={onClose}
        detail={makeDetail()}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
        onCreated={onCreated}
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('issue-session-submit'))
    await waitFor(() => expect(screen.getByTestId('issue-session-error')).toBeInTheDocument())
    expect(screen.getByTestId('issue-session-error')).toHaveTextContent('GitHub 授权权限不足')
    expect(screen.getByTestId('issue-session-management-link')).toHaveAttribute(
      'href',
      'https://github.com/settings/installations/123',
    )
    expect(onCreated).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('issue-session-dialog')).toBeInTheDocument()
  })

  it('可访问性：aria-labelledby、初始焦点、Tab 焦点陷阱、Escape 关闭与焦点恢复', async () => {
    const onClose = vi.fn()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" data-testid="open-trigger" onClick={() => setOpen(true)}>
            打开弹窗
          </button>
          <button type="button" data-testid="outside-button">外部按钮</button>
          <IssueSessionDialog
            open={open}
            onClose={() => {
              onClose()
              setOpen(false)
            }}
            detail={makeDetail()}
            defaultControllerId="ctrl-online"
            defaultWorkingDirectoryId="wd-1"
          />
        </>
      )
    }
    render(<Harness />)
    const trigger = screen.getByTestId('open-trigger')
    trigger.focus()
    expect(trigger).toHaveFocus()
    fireEvent.click(trigger)

    const dialog = await screen.findByRole('dialog')
    const heading = screen.getByRole('heading', { name: '创建会话处理此 Issue' })
    expect(dialog).toHaveAttribute('aria-labelledby', heading.id)
    const controllerSelect = screen.getByTestId('issue-session-controller')
    await waitFor(() => expect(controllerSelect).toHaveFocus())
    await waitFor(() => expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled())

    // Tab 陷阱：末尾控件（关闭按钮）Tab 回到首个控件，首个控件 Shift+Tab 回到末尾控件
    const closeButton = dialog.querySelector('[data-slot="dialog-close"]') as HTMLElement
    expect(closeButton).not.toBeNull()
    closeButton.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(controllerSelect).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(closeButton).toHaveFocus()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('issue-session-dialog')).toBeNull())
    expect(onClose).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('pending 态切换后焦点收敛到弹窗内首个控件并保持陷阱，关闭后恢复焦点', async () => {
    createSessionMutate.mockResolvedValue({ data: makeSuccessPayload(false) })
    const onClose = vi.fn()
    function Harness() {
      const [open, setOpen] = useState(false)
      const triggerRef = useRef<HTMLButtonElement>(null)
      return (
        <>
          <button ref={triggerRef} type="button" data-testid="open-trigger" onClick={() => setOpen(true)}>
            打开弹窗
          </button>
          <IssueSessionDialog
            open={open}
            onClose={() => {
              onClose()
              setOpen(false)
            }}
            detail={makeDetail()}
            defaultControllerId="ctrl-online"
            defaultWorkingDirectoryId="wd-1"
          />
        </>
      )
    }
    render(<Harness />)
    const trigger = screen.getByTestId('open-trigger')
    trigger.focus()
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByTestId('issue-session-submit')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('issue-session-submit'))
    await waitFor(() => expect(screen.getByTestId('issue-session-context-failed')).toBeInTheDocument())

    const closeButton = screen.getByTestId('issue-session-context-failed-close')
    const enterButton = screen.getByTestId('issue-session-enter')
    const dialog = screen.getByTestId('issue-session-dialog')
    const xClose = dialog.querySelector('[data-slot="dialog-close"]') as HTMLElement
    await waitFor(() => expect(closeButton).toHaveFocus())
    xClose.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(closeButton).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(xClose).toHaveFocus()
    enterButton.focus()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('issue-session-dialog')).toBeNull())
    await waitFor(() => expect(trigger).toHaveFocus())
  })
})

describe('IssueSessionDialog ACP-only Harness 过滤', () => {
  it('acpCapabilities 同时含 ACP 与 PTY_CLI 时 Harness 选择器仅展示 ACP', async () => {
    mockQueries({
      harnesses: [
        { type: 'aider_cli', available: true, protocolMode: 'PTY_CLI' },
        { type: 'opencode', available: true, protocolMode: 'ACP' },
      ],
    })
    render(
      <IssueSessionDialog
        open
        onClose={vi.fn()}
        detail={makeDetail()}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId('issue-session-harness')).toHaveValue('opencode'))
    expect(screen.getByTestId('issue-session-harness').textContent).not.toContain('aider_cli')
  });
});
