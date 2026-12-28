import { describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import HarnessConfigsPage from '../HarnessConfigsPage'
import { ADMIN_HARNESS_CONFIGS, UPSERT_HARNESS_CONFIG } from '@/graphql/harness-config'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_KEY = `custom_${'k'.repeat(23)}`
const LONG_NAME = `Custom Harness ${'n'.repeat(48)}`
const LONG_PATH = `/opt/${'very-long-unbroken-path-'.repeat(3)}bin/fake-cli`
const LONG_ERROR = `服务端错误：${'x'.repeat(180)}`

function configRow(overrides: Record<string, unknown> = {}) {
  return {
    harnessKey: 'opencode',
    displayName: 'OpenCode',
    source: 'BUILTIN',
    compactCommand: '/compact',
    protocolMode: 'ACP',
    tuiAttachCommand: [],
    ptyCliCommand: [],
    hookEnvName: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('HarnessConfigsPage（browser）', () => {
  it('T-HC-PAGE-B1 动态内置 + 自定义行、超长命令与错误文本在窄视口不溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(<HarnessConfigsPage />, {
      mocks: [
        {
          request: { query: ADMIN_HARNESS_CONFIGS },
          result: {
            data: {
              adminHarnessConfigs: [
                configRow({
                  tuiAttachCommand: ['claude-agent-acp', LONG_PATH],
                }),
                configRow({
                  harnessKey: LONG_KEY,
                  displayName: LONG_NAME,
                  source: 'CUSTOM',
                  compactCommand: '/ctx-compact',
                }),
              ],
            },
          },
        },
        {
          request: {
            query: UPSERT_HARNESS_CONFIG,
            variables: {
              harnessKey: 'opencode',
              compactCommand: '/compact',
              runtime: { tuiAttachCommand: ['claude-agent-acp', LONG_PATH] },
            },
          },
          error: new Error(LONG_ERROR),
        },
      ],
    })

    await expect.element(page.getByText('OpenCode', { exact: true })).toBeVisible()
    await expect.element(page.getByText(LONG_NAME, { exact: true })).toBeVisible()
    await expect.element(page.getByText(/^custom_/)).toBeVisible()
    await expect.element(page.getByText('支持终端接管', { exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '保存 OpenCode' })).toBeVisible()
    expectNoHorizontalOverflow()

    const saveButton = page.getByRole('button', { name: '保存 OpenCode' })
    await saveButton.click()
    await expect
      .poll(() => page.getByTestId('harness-row-error-opencode').element()?.textContent)
      .toContain(LONG_ERROR)
    expectNoHorizontalOverflow()
  })

  it('T-HC-PAGE-B2 PTY_CLI 禁用接管编辑器并显示禁用提示，窄视口无溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(<HarnessConfigsPage />, {
      mocks: [
        {
          request: { query: ADMIN_HARNESS_CONFIGS },
          result: {
            data: {
              adminHarnessConfigs: [
                configRow({
                  harnessKey: 'fake_cli',
                  displayName: LONG_NAME,
                  source: 'CUSTOM',
                  protocolMode: 'PTY_CLI',
                  ptyCliCommand: [LONG_PATH],
                  hookEnvName: 'CLI_HOOK',
                }),
              ],
            },
          },
        },
      ],
    })

    await expect.element(page.getByText('终端 CLI 形态不支持接管命令')).toBeVisible()
    await expect.element(page.getByText('终端 CLI', { exact: true })).toBeVisible()
    const editor = page.getByTestId('tui-attach-editor-fake_cli')
    expect(editor.element().getAttribute('aria-disabled')).toBe('true')
    const addButton = page.getByRole('button', { name: '添加命令项' })
    expect((addButton.element() as HTMLButtonElement).disabled).toBe(true)
    expectNoHorizontalOverflow()
  })
})
