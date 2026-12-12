import { describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import WorkloadTable from '../WorkloadTable'
import type { CloudWorkloadData } from '@/graphql/types'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_KEY = `custom_${'a'.repeat(23)}`
const LONG_NAME = `Long Harness Display Name ${'x'.repeat(48)}`

function workload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w1',
    name: 'workload',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'STANDARD',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('WorkloadTable（browser）', () => {
  it('T-WL-TABLE-B1 隐藏·N 个租户与超长 Harness 名称/key 在窄视口不溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <div className="w-full">
        <WorkloadTable
          workloads={[
            workload({
              id: 'w-harness',
              name: 'my-agent-workload',
              displayName: LONG_NAME,
              workloadKind: 'HARNESS',
              harnessKey: LONG_KEY,
              visibility: 'HIDDEN',
              visibleTenantIds: ['t1', 't2', 't3'],
            }),
            workload({ id: 'w-std', name: 'public-std' }),
          ]}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </div>,
    )

    await expect.element(page.getByText('隐藏 · 3 个租户')).toBeVisible()
    await expect.element(page.getByText('公开')).toBeVisible()
    await expect.element(page.getByText(LONG_KEY)).toBeVisible()
    expectNoHorizontalOverflow()
  })
})
