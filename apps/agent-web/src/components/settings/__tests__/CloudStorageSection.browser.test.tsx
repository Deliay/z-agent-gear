import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { page } from 'vitest/browser'
import CloudStorageSection from '../CloudStorageSection'
import type { CloudStorageData } from '@/graphql/types'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const mocks = vi.hoisted(() => ({
  storages: [] as CloudStorageData[],
  destroyed: [] as CloudStorageData[],
}))

vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>()
  return {
    ...actual,
    useQuery: (query: unknown, options?: { variables?: { includeDestroyed?: boolean } }) => {
      const op = (query as { definitions?: Array<{ name?: { value?: string } }> })
        ?.definitions?.[0]?.name?.value
      if (op === 'CloudStorages') {
        if (options?.variables?.includeDestroyed) {
          return {
            data: { cloudStorages: mocks.destroyed },
            loading: false,
            error: null,
            refetch: vi.fn(),
          }
        }
        return {
          data: { cloudStorages: mocks.storages },
          loading: false,
          error: null,
          refetch: vi.fn(),
        }
      }
      return { data: null, loading: false, error: null, refetch: vi.fn() }
    },
    useMutation: () => [vi.fn(), { loading: false }],
  }
})

vi.mock('@/stores/settingsOverview', () => ({
  useSettingsOverview: () => ({
    data: { cloudStorages: mocks.storages },
    loading: false,
    error: null,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
}))

vi.mock('@/stores/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/workspace')>()
  return {
    ...actual,
    useWorkspaceAccess: () => ({ workspace: { id: 'ws-browser' } }),
  }
})

const LONG_REASON = `归档失败：${'x'.repeat(240)}`

function makeStorage(overrides: Partial<CloudStorageData> = {}): CloudStorageData {
  return {
    id: 'st-1',
    name: `云存储_${'y'.repeat(80)}`,
    sizeGi: 20,
    status: 'ARCHIVING',
    usageBytes: 1024,
    usageUpdatedAt: '2026-11-02T10:00:00.000Z',
    hourlyCredits: 15,
    hourlyCreditsFull: 15,
    hourlyCreditsArchived: 7.5,
    createdBy: { id: 'u-1', name: 'alice' },
    createdAt: '2026-11-01T08:00:00.000Z',
    attachedCloudHostId: null,
    attachedCloudHostName: null,
    attachedAt: null,
    currentArchive: {
      id: 'ar-1',
      fileName: 'failed.tar.gz2',
      status: 'FAILED',
      failureReason: LONG_REASON,
    },
    archiveSpace: { capacityGi: 100, usedGi: null },
    failureReason: null,
    destroyedAt: null,
    ...overrides,
  }
}

describe('CloudStorageSection（browser）', () => {
  it('T-UIR-B2 长失败原因/操作按钮/已销毁折叠区在窄视口无横向溢出且状态更新正常', async () => {
    let rerenderSection: (() => void) | undefined
    function Harness() {
      const [, force] = useState(0)
      rerenderSection = () => force((value) => value + 1)
      return <CloudStorageSection />
    }
    mocks.storages = [makeStorage()]
    mocks.destroyed = [
      makeStorage({
        id: 'st-dead',
        name: `已销毁_${'z'.repeat(80)}`,
        status: 'CREATE_FAILED',
        failureReason: LONG_REASON,
        destroyedAt: '2026-11-02T12:00:00.000Z',
        currentArchive: null,
      }),
    ]
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(<Harness />)

    await expect.element(page.getByTestId('cloud-storage-section')).toBeVisible()
    await expect.element(page.getByRole('button', { name: '销毁 云存储_' + 'y'.repeat(80) })).toBeVisible()
    expectNoHorizontalOverflow()

    await page.getByRole('button', { name: '已销毁' }).click()
    await expect.element(page.getByTestId('destroyed-cloud-storages')).toBeVisible()
    expect(document.body.textContent ?? '').toContain(LONG_REASON)
    expectNoHorizontalOverflow()

    mocks.storages = [makeStorage({ status: 'ATTACHED', currentArchive: null })]
    rerenderSection?.()
    await expect.element(page.getByText('已挂载')).toBeVisible()
    expectNoHorizontalOverflow()
  })
})
