import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { isGithubPresetWorkload, useGithubProjectForm } from './useGithubProjectForm'
import { CLOUD_HOST_WORKLOADS, GET_GITHUB_ACCOUNTS } from '../graphql/queries'
import type { CloudHostWorkloadItemData } from '../graphql/types'

const mockUseQuery = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}))

function mockQueries() {
  mockUseQuery.mockImplementation(() => ({ data: null, loading: false }))
}

describe('useGithubProjectForm 前缀默认值', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQueries()
  })

  it('hasDefaultWorkingDirectory=true 预填 defaultWorkingDirectory', async () => {
    const { result } = renderHook(() =>
      useGithubProjectForm({
        open: true,
        controllerId: 'ctrl-1',
        defaultWorkingDirectory: '/home/worker/custom',
        hasDefaultWorkingDirectory: true,
      }),
    )

    await waitFor(() => expect(result.current.targetPath).toBe('/home/worker/custom'))
  })

  it('hasDefaultWorkingDirectory=false 预填 ~/workspace', async () => {
    const { result } = renderHook(() =>
      useGithubProjectForm({
        open: true,
        controllerId: 'ctrl-1',
        defaultWorkingDirectory: null,
        hasDefaultWorkingDirectory: false,
      }),
    )

    await waitFor(() => expect(result.current.targetPath).toBe('~/workspace'))
  })

  it('未传 hasDefaultWorkingDirectory（新建云容器）预填 ~/workspace', async () => {
    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )

    await waitFor(() => expect(result.current.targetPath).toBe('~/workspace'))
  })

  it('~/workspace 前缀无错误、归一为 /home/worker/workspace 且预览展开', async () => {
    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )
    await waitFor(() => expect(result.current.targetPath).toBe('~/workspace'))

    act(() => result.current.setRepoFullName('alice/repo-a'))

    expect(result.current.prefixError).toBeNull()
    expect(result.current.normalizedPrefix).toBe('/home/worker/workspace')
    expect(result.current.finalClonePath).toBe('/home/worker/workspace/alice/repo-a')
  })

  it('~abc 返回起始字符错误文案', async () => {
    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )
    await waitFor(() => expect(result.current.targetPath).toBe('~/workspace'))

    act(() => result.current.setTargetPath('~abc'))

    expect(result.current.prefixError).toBe('前缀地址必须以 / 或 ~ 开头')
    expect(result.current.normalizedPrefix).toBeNull()
  })

  it('T-AW-G15: 锁定帐号固定不可切换，仓库列表来自该帐号', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_GITHUB_ACCOUNTS) {
        return {
          data: {
            githubAccounts: [
              {
                id: 'acc-1',
                githubLogin: 'alice',
                installations: [{ repos: [{ fullName: 'alice/a' }] }],
              },
              {
                id: 'acc-2',
                githubLogin: 'bob',
                installations: [{ repos: [{ fullName: 'bob/b' }] }],
              },
            ],
          },
          loading: false,
        }
      }
      return { data: null, loading: false }
    })
    const { result } = renderHook(() =>
      useGithubProjectForm({
        open: true,
        controllerId: 'ctrl-1',
        lockedAccountId: 'acc-2',
      }),
    )
    await waitFor(() => expect(result.current.accountId).toBe('acc-2'))
    expect(result.current.repos.map((repo) => repo.fullName)).toEqual(['bob/b'])
    act(() => result.current.setAccountId('acc-1'))
    expect(result.current.accountId).toBe('acc-2')
  })

  it('T-AW-G16: 锁定帐号不在账号列表时标记授权失效', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_GITHUB_ACCOUNTS) {
        return {
          data: { githubAccounts: [{ id: 'acc-1', githubLogin: 'alice', installations: [] }] },
          loading: false,
        }
      }
      return { data: null, loading: false }
    })
    const { result } = renderHook(() =>
      useGithubProjectForm({
        open: true,
        controllerId: 'ctrl-1',
        lockedAccountId: 'acc-missing',
      }),
    )
    await waitFor(() => expect(result.current.lockedAccountMissing).toBe(true))
  })
})

function mockWorkloads(workloads: CloudHostWorkloadItemData[]) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === CLOUD_HOST_WORKLOADS) {
      return { data: { cloudHostWorkloads: workloads }, loading: false }
    }
    return { data: null, loading: false }
  })
}

function workload(
  overrides: Partial<CloudHostWorkloadItemData> & Pick<CloudHostWorkloadItemData, 'workloadId' | 'name'>,
): CloudHostWorkloadItemData {
  return {
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    installed: false,
    workloadKind: 'STANDARD',
    ...overrides,
  }
}

describe('useGithubProjectForm 预制项与工作负载过滤', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQueries()
  })

  it('T-WEB-NPF-H1: NixOS 预制项按 presetKey 识别并固定选中于首位', async () => {
    mockWorkloads([
      workload({ workloadId: 'wl-node', name: 'Node.js' }),
      workload({
        workloadId: 'wl-github-nixos',
        name: 'Github (NixOS)',
        isPreset: true,
        presetKey: 'github-nixos',
      }),
    ])

    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )

    await waitFor(() => expect(result.current.githubPresetId).toBe('wl-github-nixos'))
    expect(result.current.selectedWorkloadIds).toEqual(['wl-github-nixos'])
  })

  it('T-WEB-NPF-H1: Ubuntu Github 预制项按 presetKey 识别并固定选中于首位', async () => {
    mockWorkloads([
      workload({ workloadId: 'wl-node', name: 'Node.js' }),
      workload({
        workloadId: 'wl-github',
        name: 'Github',
        isPreset: true,
        presetKey: 'github',
      }),
    ])

    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )

    await waitFor(() => expect(result.current.githubPresetId).toBe('wl-github'))
    expect(result.current.selectedWorkloadIds).toEqual(['wl-github'])
  })

  it('T-WEB-NPF-H2: 旧服务端无 presetKey 时按名称回退识别', () => {
    expect(
      isGithubPresetWorkload(
        workload({ workloadId: 'wl-1', name: 'Github', isPreset: true }),
      ),
    ).toBe(true)
    expect(
      isGithubPresetWorkload(
        workload({ workloadId: 'wl-2', name: 'Github (NixOS)', isPreset: true }),
      ),
    ).toBe(true)
  })

  it('T-WEB-NPF-H2: 非预制项或非 Github presetKey 不误判', () => {
    expect(
      isGithubPresetWorkload(
        workload({ workloadId: 'wl-1', name: 'Github', isPreset: false, presetKey: 'github' }),
      ),
    ).toBe(false)
    expect(
      isGithubPresetWorkload(
        workload({ workloadId: 'wl-2', name: 'Github', isPreset: true, presetKey: 'docker' }),
      ),
    ).toBe(false)
    expect(
      isGithubPresetWorkload(
        workload({ workloadId: 'wl-3', name: 'Playwright (NixOS)', isPreset: true, presetKey: 'playwright-nixos' }),
      ),
    ).toBe(false)
  })

  it('T-WEB-NPF-H2: 旧服务端无 presetKey 时 hook 仍按名称锁定 NixOS 预制项', async () => {
    mockWorkloads([
      workload({
        workloadId: 'wl-github-nixos',
        name: 'Github (NixOS)',
        isPreset: true,
      }),
    ])

    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )

    await waitFor(() => expect(result.current.githubPresetId).toBe('wl-github-nixos'))
    expect(result.current.selectedWorkloadIds).toEqual(['wl-github-nixos'])
  })

  it('T-WEB-NPF-H3: 过滤 HARNESS 工作负载，保留缺省 workloadKind 的兼容项', async () => {
    mockWorkloads([
      workload({
        workloadId: 'wl-github',
        name: 'Github',
        isPreset: true,
        presetKey: 'github',
      }),
      workload({ workloadId: 'wl-harness', name: 'DeepSeek Harness', workloadKind: 'HARNESS' }),
      workload({
        workloadId: 'wl-legacy',
        name: 'Node.js (legacy)',
        workloadKind: undefined,
      }),
    ])

    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )

    await waitFor(() =>
      expect(result.current.workloads.map((item) => item.workloadId)).toEqual([
        'wl-github',
        'wl-legacy',
      ]),
    )
  })

  it('T-WEB-NPF-H4: 预制项不可取消，其他工作负载可正常勾选/取消', async () => {
    mockWorkloads([
      workload({
        workloadId: 'wl-github-nixos',
        name: 'Github (NixOS)',
        isPreset: true,
        presetKey: 'github-nixos',
      }),
      workload({ workloadId: 'wl-docker', name: 'Docker (NixOS)' }),
    ])

    const { result } = renderHook(() =>
      useGithubProjectForm({ open: true, controllerId: 'ctrl-1' }),
    )
    await waitFor(() => expect(result.current.selectedWorkloadIds).toEqual(['wl-github-nixos']))

    act(() => result.current.toggleWorkload('wl-github-nixos', false))
    expect(result.current.selectedWorkloadIds).toEqual(['wl-github-nixos'])

    act(() => result.current.toggleWorkload('wl-docker', true))
    expect(result.current.selectedWorkloadIds).toEqual(['wl-github-nixos', 'wl-docker'])

    act(() => result.current.toggleWorkload('wl-docker', false))
    expect(result.current.selectedWorkloadIds).toEqual(['wl-github-nixos'])
  })
})
