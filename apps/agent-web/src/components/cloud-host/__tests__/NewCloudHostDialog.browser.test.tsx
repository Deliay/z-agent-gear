import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { page } from 'vitest/browser'
import NewCloudHostDialog from '../NewCloudHostDialog'
import {
  CLOUD_HOST_BILLING_QUOTE,
  CLOUD_HOST_SPEC_BILLING_QUOTE,
  CLOUD_HOST_SPECS,
  CLOUD_HOST_WORKLOAD_CATALOG,
  CLOUD_STORAGE_CAPABILITIES,
  GET_GITHUB_ACCOUNTS,
} from '../../../graphql/queries'
import type { CloudHostCapabilitiesData } from '../../../graphql/types'
import {
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setAppViewportOverride,
  setViewport,
} from '@/test/browser'

const mockUseQuery = vi.fn()
let specsFailed = false
let onSpecsRecovered: (() => void) | undefined

vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>()
  return {
    ...actual,
    useQuery: (...args: unknown[]) => mockUseQuery(...args),
    useMutation: () => [vi.fn()],
  }
})

const LONG_KEY = `custom_${'a'.repeat(23)}`
const LONG_NAME = `Very Long Custom Harness ${'x'.repeat(48)}`

function installQueryMocks() {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === CLOUD_HOST_SPECS) {
      if (specsFailed) {
        return {
          data: null,
          loading: false,
          error: new Error('specs down'),
          refetch: async () => {
            specsFailed = false
            onSpecsRecovered?.()
            return { data: { cloudHostSpecs: [] } }
          },
        }
      }
      return {
        data: {
          cloudHostSpecs: [
            {
              id: 'spec-2c',
              name: '2C 4G 10G',
              cpu: 2,
              memoryGi: 4,
              ephemeralStorageGi: 10,
              unlimited: false,
              isPreset: true,
              hourlyCredits: 90,
            },
          ],
        },
        loading: false,
        error: null,
        refetch: vi.fn(),
      }
    }
    if (query === CLOUD_HOST_SPEC_BILLING_QUOTE) {
      return {
        data: {
          cloudHostSpecBillingQuote: { hourlyCredits: 90, tiers: [], availableBalance: 100 },
        },
        loading: false,
        error: null,
      }
    }
    if (query === CLOUD_HOST_BILLING_QUOTE) {
      return {
        data: {
          cloudHostBillingQuote: {
            createCredits: 0,
            perMinuteCredits: 0,
            availableBalance: 100,
          },
        },
        loading: false,
        error: null,
      }
    }
    if (query === CLOUD_STORAGE_CAPABILITIES) {
      return { data: { cloudStorageCapabilities: { enabled: false } }, loading: false, error: null }
    }
    if (query === GET_GITHUB_ACCOUNTS) {
      return { data: { githubAccounts: [] }, loading: false, error: null }
    }
    if (query === CLOUD_HOST_WORKLOAD_CATALOG) {
      return { data: { cloudHostWorkloadCatalog: [] }, loading: false, error: null }
    }
    return { data: undefined, loading: false, error: null }
  })
}

const capabilities: CloudHostCapabilitiesData = {
  enabled: true,
  supportedHarnesses: [LONG_KEY, 'opencode'],
  harnessOptions: [
    {
      harnessKey: LONG_KEY,
      displayName: LONG_NAME,
      source: 'CUSTOM',
      available: false,
    },
    {
      harnessKey: 'opencode',
      displayName: 'OpenCode',
      source: 'BUILTIN',
      available: true,
    },
  ],
}

describe('NewCloudHostDialog（browser）', () => {
  it('T-NCH-B1 harnessOptions 长显示名/key 与不可用态在窄视口不溢出', async () => {
    installQueryMocks()
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <NewCloudHostDialog
        open
        capabilities={capabilities}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    await expect.element(page.getByText('新建云容器')).toBeVisible()
    await expect.element(page.getByText('云容器创建后立即启动，使用所选 Harness 工具。')).toBeVisible()
    await expect.element(page.getByText(LONG_NAME)).toBeVisible()
    await expect.element(page.getByText('不可用')).toBeVisible()
    await expect.element(page.getByText('自定义')).toBeVisible()
    await expect.element(page.getByText('内置')).toBeVisible()
    const unavailable = page.getByLabelText(LONG_NAME).element() as HTMLInputElement
    expect(unavailable.disabled).toBe(true)
    expectNoHorizontalOverflow()
  })

  it('T-NCH-B2 空 Harness 列表展示提示', async () => {
    installQueryMocks()
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <NewCloudHostDialog
        open
        capabilities={{ enabled: true, supportedHarnesses: [], harnessOptions: [] }}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    await expect.element(page.getByText('暂无可用的 Harness 工具')).toBeVisible()
    expectNoHorizontalOverflow()
  })

  it('T-UIR-B1 规格加载失败态与重试恢复在窄视口无横向溢出', async () => {
    specsFailed = true
    installQueryMocks()
    function Harness() {
      const [, force] = useState(0)
      onSpecsRecovered = () => force((value) => value + 1)
      return (
        <NewCloudHostDialog
          open
          capabilities={capabilities}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      )
    }
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(<Harness />)

    await expect.element(page.getByText('规格加载失败：specs down')).toBeVisible()
    await expect.element(page.getByRole('button', { name: '重试' })).toBeVisible()
    expectNoHorizontalOverflow()

    await page.getByRole('button', { name: '重试' }).click()
    await expect.element(page.getByText('2C 4G 10G')).toBeVisible()
    expect(document.body.textContent ?? '').not.toContain('规格加载失败')
    expectNoHorizontalOverflow()
    onSpecsRecovered = undefined
  })
  it('T-NCH-B3 注入键盘覆盖帧时弹窗完整落入有效视口帧且无横向溢出', async () => {
    installQueryMocks()
    await setViewport('MOBILE_NARROW')
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 })
    await renderWithProviders(
      <NewCloudHostDialog
        open
        capabilities={capabilities}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    await expect.element(page.getByText('新建云容器')).toBeVisible()
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expect(content.className).toContain('max-h-app-viewport-inset')
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0)
    expectElementWithinAppViewport(content)
    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(content)
  });
});
