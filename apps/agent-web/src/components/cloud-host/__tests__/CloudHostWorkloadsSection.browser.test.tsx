import { describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import CloudHostWorkloadsSection from '../CloudHostWorkloadsSection'
import { CLOUD_HOST_WORKLOADS } from '../../../graphql/queries'
import type { CloudHostData, CloudHostWorkloadItemData } from '../../../graphql/types'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_KEY = `custom_${'h'.repeat(23)}`
const LONG_NAME = `Installed Hidden Harness ${'y'.repeat(48)}`

const cloudHost: Pick<CloudHostData, 'id' | 'name' | 'status' | 'deletedAt' | 'workloadInstalling'> = {
  id: 'cloud-1',
  name: '云容器 A',
  status: 'RUNNING',
  deletedAt: null,
  workloadInstalling: null,
}

const workloads: CloudHostWorkloadItemData[] = [
  {
    workloadId: 'wl-hidden',
    name: 'hidden-harness-workload',
    displayName: LONG_NAME,
    workloadKind: 'HARNESS',
    harnessKey: LONG_KEY,
    containerKey: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    dependsOnWorkloads: [],
    isPreset: false,
    installed: true,
    installedAt: '2026-12-01T00:00:00.000Z',
    source: 'runtime',
    presetKey: null,
  },
]

describe('CloudHostWorkloadsSection（browser）', () => {
  it('T-WL-SECTION-B1 已安装的隐藏 Harness 仍展示，长名称/key 在窄视口不溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <CloudHostWorkloadsSection controllerId="ctrl-1" cloudHost={cloudHost} />,
      {
        mocks: [
          {
            request: {
              query: CLOUD_HOST_WORKLOADS,
              variables: { controllerId: 'ctrl-1' },
            },
            result: { data: { cloudHostWorkloads: workloads } },
          },
        ],
      },
    )

    await expect.element(page.getByText(LONG_NAME)).toBeVisible()
    await expect.element(page.getByText(LONG_KEY)).toBeVisible()
    await expect.element(page.getByText('已安装')).toBeVisible()
    const install = page.getByRole('button', { name: `安装 ${LONG_NAME}` }).element() as HTMLButtonElement
    expect(install.disabled).toBe(true)
    expectNoHorizontalOverflow()
  })

  it('T-WEB-DEP3 可读依赖长名称在窄视口展示且无横向溢出', async () => {
    const longDependency = `Long Dependency ${'d'.repeat(64)}`
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <CloudHostWorkloadsSection controllerId="ctrl-1" cloudHost={cloudHost} />,
      {
        mocks: [
          {
            request: {
              query: CLOUD_HOST_WORKLOADS,
              variables: { controllerId: 'ctrl-1' },
            },
            result: {
              data: {
                cloudHostWorkloads: [
                  {
                    workloadId: 'wl-dep',
                    name: 'Dep Host',
                    displayName: 'Dep Host',
                    workloadKind: 'STANDARD',
                    harnessKey: null,
                    containerKey: null,
                    paramSchema: [],
                    dependsOnWorkloadIds: ['wl-long'],
                    dependsOnWorkloads: [
                      {
                        workloadId: 'wl-long',
                        name: longDependency,
                        displayName: longDependency,
                        workloadKind: 'STANDARD',
                      },
                    ],
                    isPreset: false,
                    installed: false,
                    installedAt: null,
                    source: null,
                    presetKey: null,
                  },
                ],
              },
            },
          },
        ],
      },
    )

    const dependency = page.getByText(`依赖：${longDependency}`)
    await expect.element(dependency).toBeVisible()
    expect(parseFloat(getComputedStyle(dependency.element()).fontSize)).toBeGreaterThanOrEqual(12)
    expectNoHorizontalOverflow()
  })
})
