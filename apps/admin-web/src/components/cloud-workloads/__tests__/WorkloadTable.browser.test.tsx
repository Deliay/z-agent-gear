import { describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import WorkloadTable from '../WorkloadTable'
import type { CloudWorkloadData } from '@/graphql/types'
import type { HarnessConfigData } from '@/graphql/harness-config'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_KEY = `custom_${'a'.repeat(23)}`
const LONG_NAME = `Long Harness Display Name ${'x'.repeat(48)}`
const LONG_COMMAND = `claude-agent-acp --resume={{acpSessionId}} /opt/${'p'.repeat(120)}`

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
    protocolMode: 'ACP',
    ptyCliCommand: [],
    hookEnvName: null,
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function harnessConfig(overrides: Partial<HarnessConfigData> = {}): HarnessConfigData {
  return {
    harnessKey: LONG_KEY,
    displayName: LONG_NAME,
    source: 'CUSTOM',
    compactCommand: '/compact',
    protocolMode: 'ACP',
    tuiAttachCommand: ['claude-agent-acp', LONG_COMMAND],
    ptyCliCommand: [],
    hookEnvName: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('WorkloadTable（browser）', () => {
  it('T-WL-TABLE-B1 展示形态徽标与接管标记且超长名称/key/命令配置在窄视口不溢出', async () => {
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
              protocolMode: 'ACP',
              visibility: 'HIDDEN',
              visibleTenantIds: ['t1', 't2', 't3'],
            }),
            workload({
              id: 'w-pty',
              name: 'pty-harness-workload',
              displayName: 'PTY Harness',
              workloadKind: 'HARNESS',
              harnessKey: 'pty_harness',
              protocolMode: 'PTY_CLI',
              ptyCliCommand: ['fake-cli', '--cwd=/workspace/demo'],
              hookEnvName: 'CLI_HOOK',
            }),
            workload({ id: 'w-std', name: 'public-std' }),
          ]}
          harnessConfigs={[
            harnessConfig(),
            harnessConfig({
              harnessKey: 'pty_harness',
              displayName: 'PTY Harness',
              protocolMode: 'PTY_CLI',
              tuiAttachCommand: ['should-not-render-marker'],
              ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
              hookEnvName: 'CLI_HOOK',
            }),
          ]}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </div>,
    )

    await expect.element(page.getByText('隐藏 · 3 个租户')).toBeVisible()
    await expect.element(page.getByText('公开').first()).toBeVisible()
    await expect.element(page.getByText(LONG_KEY)).toBeVisible()
    await expect.element(page.getByText('结构化会话', { exact: true })).toBeVisible()
    await expect.element(page.getByText('终端 CLI', { exact: true })).toBeVisible()
    await expect.element(page.getByText('支持终端接管')).toBeVisible()
    // 不暴露原始命令文本
    expect(document.body.textContent).not.toContain('claude-agent-acp')
    expect(document.body.textContent).not.toContain('should-not-render-marker')
    expectNoHorizontalOverflow()
  })
})
