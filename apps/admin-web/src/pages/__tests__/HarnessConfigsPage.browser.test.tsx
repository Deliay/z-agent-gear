import { describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import HarnessConfigsPage from '../HarnessConfigsPage'
import { ADMIN_HARNESS_CONFIGS } from '@/graphql/harness-config'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_KEY = `custom_${'k'.repeat(23)}`
const LONG_NAME = `Custom Harness ${'n'.repeat(48)}`

describe('HarnessConfigsPage（browser）', () => {
  it('T-HC-PAGE-B1 动态内置 + 自定义行与超长 displayName/key 在窄视口不溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(<HarnessConfigsPage />, {
      mocks: [
        {
          request: { query: ADMIN_HARNESS_CONFIGS },
          result: {
            data: {
              adminHarnessConfigs: [
                {
                  harnessKey: 'opencode',
                  displayName: 'OpenCode',
                  source: 'BUILTIN',
                  compactCommand: '/compact',
                  updatedAt: '2026-12-01T00:00:00.000Z',
                },
                {
                  harnessKey: LONG_KEY,
                  displayName: LONG_NAME,
                  source: 'CUSTOM',
                  compactCommand: '/ctx-compact',
                  updatedAt: '2026-12-01T00:00:00.000Z',
                },
              ],
            },
          },
        },
      ],
    })

    await expect.element(page.getByText('OpenCode', { exact: true })).toBeVisible()
    await expect.element(page.getByText(LONG_NAME, { exact: true })).toBeVisible()
    await expect.element(page.getByText(/^custom_/)).toBeVisible()
    await expect.element(page.getByRole('button', { name: '保存 OpenCode' })).toBeVisible()
    expectNoHorizontalOverflow()
  })
})
