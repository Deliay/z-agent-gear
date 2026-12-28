import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef, useState } from 'react'
import IssueSessionDialog from '../IssueSessionDialog'
import {
  GET_ACP_CAPABILITIES,
  GET_ACP_SERVER_OPTIONS,
  GET_CONTROLLERS,
  GET_ENABLED_WORKING_DIRECTORIES,
} from '@/graphql/queries'
import { expectNoHorizontalOverflow, renderWithProviders, setViewport } from '@/test/browser'
import type { RepoIssueDetailData } from '@/lib/github-tracker'

const mockUseQuery = vi.fn()
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
}))

const detail: RepoIssueDetailData = {
  repoFullName: 'owner/repo',
  source: 'GITHUB_APP',
  fetchedAt: '2026-12-24T03:00:00.000Z',
  body: 'Issue body',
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
}

function installQueries() {
  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined, loading: false }
    if (query === GET_CONTROLLERS) {
      return {
        data: {
          controllers: [
            { id: 'ctrl-online', name: '本机', hostname: 'host-a', type: 'local', status: 'online' },
          ],
        },
        loading: false,
      }
    }
    if (query === GET_ENABLED_WORKING_DIRECTORIES) {
      return {
        data: { workingDirectories: [{ id: 'wd-1', name: '项目 A', path: '/repo/a', isEnabled: true }] },
        loading: false,
      }
    }
    if (query === GET_ACP_CAPABILITIES) {
      return {
        data: { acpCapabilities: [{ type: 'opencode', available: true, version: null, checkedAt: null }] },
        loading: false,
      }
    }
    if (query === GET_ACP_SERVER_OPTIONS) {
      return {
        data: { acpServerOptions: { modes: [], models: [], currentModeId: null, currentModelId: null } },
        loading: false,
      }
    }
    return { data: undefined, loading: false }
  })
}

function DialogHarness() {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <div className="min-h-app-viewport p-4">
      <button ref={triggerRef} type="button" data-testid="browser-open-dialog" onClick={() => setOpen(true)}>
        打开弹窗
      </button>
      <IssueSessionDialog
        open={open}
        onClose={() => setOpen(false)}
        detail={detail}
        defaultControllerId="ctrl-online"
        defaultWorkingDirectoryId="wd-1"
      />
    </div>
  )
}

describe('IssueSessionDialog（browser · 375px 全宽/焦点陷阱/焦点恢复）', () => {
  beforeEach(() => {
    installQueries()
  })

  it('375px 弹窗接近全宽且无横向溢出；初始焦点在弹窗内、Tab 陷阱、Escape 关闭后焦点恢复', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<DialogHarness />)
    const trigger = screen.getByTestId('browser-open-dialog').element() as HTMLButtonElement
    trigger.focus()
    await screen.getByTestId('browser-open-dialog').click()
    await expect.element(screen.getByTestId('issue-session-dialog')).toBeVisible()

    const dialog = screen.getByRole('dialog').element() as HTMLElement
    const heading = screen.getByRole('heading', { name: '创建会话处理此 Issue' })
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.element().id)
    const card = dialog.querySelector('.max-w-md') as HTMLElement | null
    expect(card).not.toBeNull()
    expect(card!.getBoundingClientRect().width).toBeGreaterThan(375 - 40)
    expect(card!.getBoundingClientRect().width).toBeLessThanOrEqual(375)
    expect(dialog.getBoundingClientRect().width).toBeLessThanOrEqual(375)
    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(dialog)

    const controller = screen.getByTestId('issue-session-controller').element() as HTMLSelectElement
    const submit = screen.getByTestId('issue-session-submit').element() as HTMLButtonElement
    await expect.poll(() => document.activeElement).toBe(controller)
    await expect.element(screen.getByTestId('issue-session-submit')).toBeVisible()
    await expect.poll(() => submit.disabled).toBe(false)

    submit.focus()
    submit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(controller)
    controller.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    )
    expect(document.activeElement).toBe(submit)

    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await expect.poll(() => document.activeElement).toBe(trigger)
    expect(document.querySelector('[data-testid="issue-session-dialog"]')).toBeNull()
    expectNoHorizontalOverflow(document.documentElement)
  })
})
