import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useCloudHostProvisioning } from './useCloudHostProvisioning'

const mockCreateCloudHost = vi.fn()
const mockSetupGithubProject = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useMutation: (doc: unknown) =>
    JSON.stringify(doc).includes('setupCloudHostGithubProject')
      ? [mockSetupGithubProject]
      : [mockCreateCloudHost],
}))

const project = {
  accountId: 'acc-1',
  repoFullName: 'alice/repo-a',
  targetPath: '/root/workspace',
}

const specId = 'spec-8c'

describe('useCloudHostProvisioning', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateCloudHost.mockResolvedValue({
      data: {
        createCloudHost: {
          id: 'cloud-1',
          name: '云容器 A',
          controllerId: 'ctrl-cloud',
          status: 'STARTING',
          harnessKeys: ['opencode'],
          defaultSessionId: null,
          activeSessionCount: 0,
          failureReason: null,
          deletedAt: null,
        },
      },
    })
    mockSetupGithubProject.mockResolvedValue({
      data: { setupCloudHostGithubProject: { id: 'op-1', kind: 'GITHUB_SETUP', status: 'RUNNING', steps: [] } },
    })
  })

  it('createCloudHost 显式关闭默认会话，并记录 hostId', async () => {
    const { result } = renderHook(() => useCloudHostProvisioning())

    await act(async () => {
      await result.current.start({
        name: '云容器 A',
        harnessKeys: ['opencode'],
        specId,
        project,
        workloadIds: ['wl-docker'],
      })
    })

    expect(mockCreateCloudHost).toHaveBeenCalledWith({
      variables: {
        input: {
          name: '云容器 A',
          harnessKeys: ['opencode'],
          specId,
          workloadIds: ['wl-docker'],
          createDefaultSession: false,
        },
      },
    })
    expect(result.current.hostId).toBe('cloud-1')
    expect(result.current.operationId).toBeNull()
    expect(mockSetupGithubProject).not.toHaveBeenCalled()
  })

  it('勾选 Github 项目时创建报文携带 githubAccountId', async () => {
    const { result } = renderHook(() => useCloudHostProvisioning())
    await act(async () => {
      await result.current.start({
        name: '云容器 A',
        harnessKeys: ['opencode'],
        specId,
        project,
        githubAccountId: 'acc-1',
      })
    })
    expect(mockCreateCloudHost.mock.calls[0][0].variables.input).toMatchObject({
      githubAccountId: 'acc-1',
      createDefaultSession: false,
    })
  })

  it('单 Harness 时 setup 传 createSession=true 并记录 operationId', async () => {
    const { result } = renderHook(() => useCloudHostProvisioning())
    await act(async () => {
      await result.current.start({ name: '云容器 A', harnessKeys: ['opencode'], specId, project })
    })

    await act(async () => {
      await result.current.beginProjectSetup({
        controllerId: 'ctrl-cloud',
        harnessKeys: ['opencode'],
        project,
      })
    })

    expect(mockSetupGithubProject).toHaveBeenCalledWith({
      variables: {
        input: {
          controllerId: 'ctrl-cloud',
          accountId: 'acc-1',
          repoFullName: 'alice/repo-a',
          targetPath: '/root/workspace',
          createSession: true,
        },
      },
    })
    expect(result.current.operationId).toBe('op-1')
  })

  it('多 Harness 时 setup 传 createSession=false（会话步骤 SKIPPED）', async () => {
    const { result } = renderHook(() => useCloudHostProvisioning())

    await act(async () => {
      await result.current.beginProjectSetup({
        controllerId: 'ctrl-cloud',
        harnessKeys: ['opencode', 'claude_code'],
        project,
      })
    })

    const input = mockSetupGithubProject.mock.calls[0][0].variables.input
    expect(input.createSession).toBe(false)
    expect(input).not.toHaveProperty('workloadIds')
  })

  it('reset 清空编排状态', async () => {
    const { result } = renderHook(() => useCloudHostProvisioning())
    await act(async () => {
      await result.current.start({ name: '云容器 A', harnessKeys: ['opencode'], specId, project })
    })

    act(() => result.current.reset())

    expect(result.current.hostId).toBeNull()
    expect(result.current.operationId).toBeNull()
    expect(result.current.error).toBeNull()
  })

  it('T-UIR-HOOK1 创建请求 reject 后复位 submitting 并记录错误，Promise 继续抛出', async () => {
    mockCreateCloudHost.mockRejectedValueOnce(new Error('insufficient balance'))
    const { result } = renderHook(() => useCloudHostProvisioning())

    let caught: unknown
    await act(async () => {
      try {
        await result.current.start({ name: '云容器 A', harnessKeys: ['opencode'], specId, project })
      } catch (err) {
        caught = err
      }
    })

    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('insufficient balance')
    expect(result.current.hostId).toBeNull()
    expect(result.current.operationId).toBeNull()
    expect(result.current.submitting).toBe(false)
    expect(result.current.error).toBe('insufficient balance')
  })

  it('T-UIR-HOOK2 创建返回空结果同样复位 submitting 并抛出', async () => {
    mockCreateCloudHost.mockResolvedValueOnce({ data: { createCloudHost: null } })
    const { result } = renderHook(() => useCloudHostProvisioning())

    let caught: unknown
    await act(async () => {
      try {
        await result.current.start({ name: '云容器 A', harnessKeys: ['opencode'], specId, project })
      } catch (err) {
        caught = err
      }
    })

    expect(caught).toBeInstanceOf(Error)
    expect(result.current.submitting).toBe(false)
    expect(result.current.error).toBe('创建云容器失败，请稍后重试')
    expect(result.current.hostId).toBeNull()
  })
})
