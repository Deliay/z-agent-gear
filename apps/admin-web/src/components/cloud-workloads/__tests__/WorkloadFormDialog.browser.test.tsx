import { describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import WorkloadFormDialog from '../WorkloadFormDialog'
import { ADMIN_TENANTS } from '@/graphql/queries'
import type { CloudWorkloadData } from '@/graphql/types'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_UNBROKEN = 'agent'.repeat(8)

function harnessWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w-harness',
    name: 'OpenCode',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: true,
    workloadKind: 'HARNESS',
    harnessKey: 'opencode',
    displayName: 'OpenCode',
    protocolMode: 'ACP',
    acpCommand: 'opencode',
    acpArgs: ['acp'],
    ptyCliCommand: [],
    hookEnvName: null,
    probeCommand: 'opencode -v',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function saveButton() {
  return page.getByRole('button', { name: '保存' })
}

function isSaveDisabled(): boolean {
  return (saveButton().element() as HTMLButtonElement).disabled
}

describe('WorkloadFormDialog（browser）', () => {
  it('T-WL-FORM-B1 新建 Harness：超长输入在 320px 视口无横向溢出，校验收紧保存', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <WorkloadFormDialog open onOpenChange={vi.fn()} onSave={vi.fn()} />,
    )

    await page.getByRole('radio', { name: 'Harness' }).click()
    await expect.element(page.getByText('Harness 配置', { exact: true })).toBeVisible()
    expect(isSaveDisabled()).toBe(true)

    await page.getByLabelText('名称', { exact: true }).fill('My Agent')
    await page.getByLabelText('初始化脚本', { exact: true }).fill(LONG_UNBROKEN.repeat(5))
    await page.getByLabelText('Harness 标识').fill('a'.repeat(32))
    await page.getByLabelText('显示名称').fill(LONG_UNBROKEN)
    await page.getByLabelText('ACP 启动命令').fill(`my-agent ${LONG_UNBROKEN}`)
    await page.getByLabelText('ACP 参数（每行一个）').fill(`--acp\n${LONG_UNBROKEN}`)
    await page.getByLabelText('探测命令').fill(`my-agent --version ${LONG_UNBROKEN}`)

    await expect.poll(isSaveDisabled).toBe(false)
    expectNoHorizontalOverflow()
    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expectNoHorizontalOverflow(dialog)
  })

  it('T-WL-FORM-B2 编辑内置 Harness：保留 key 不阻断保存（P0 回归）', async () => {
    await setViewport('MOBILE_NARROW')
    const onSave = vi.fn().mockResolvedValue(undefined)
    await renderWithProviders(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        initialData={harnessWorkload()}
        onSave={onSave}
      />,
    )

    await expect.element(page.getByText('内置 Harness 的标识与 ACP 命令不可修改。')).toBeVisible()
    await expect
      .element(page.getByText('内置 Harness 的运行形态固定为结构化会话（ACP），不可修改。'))
      .toBeVisible()
    const acpRadio = page.getByRole('radio', { name: '结构化会话（ACP）' })
    const ptyRadio = page.getByRole('radio', { name: '终端 CLI（PTY_CLI）' })
    expect((acpRadio.element() as HTMLInputElement).disabled).toBe(true)
    expect((acpRadio.element() as HTMLInputElement).checked).toBe(true)
    expect((ptyRadio.element() as HTMLInputElement).disabled).toBe(true)
    expect(isSaveDisabled()).toBe(false)

    await page.getByLabelText('显示名称', { exact: true }).fill('OpenCode Builtin')
    await page.getByLabelText('初始化脚本', { exact: true }).fill('echo changed')
    await expect.poll(isSaveDisabled).toBe(false)

    await saveButton().click()
    await expect.poll(() => onSave.mock.calls.length).toBe(1)
    expect(onSave.mock.calls[0][0]).toMatchObject({
      displayName: 'OpenCode Builtin',
      initScript: 'echo changed',
    })
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('harnessKey')
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('acpCommand')
    expectNoHorizontalOverflow()
  })

  it('T-WL-FORM-B3 隐藏可见性展开租户选择器，长租户名在窄视口不溢出', async () => {
    await setViewport('MOBILE_NARROW')
    const tenantId = 'tenant-very-long-id'
    await renderWithProviders(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        initialData={harnessWorkload({
          visibility: 'HIDDEN',
          visibleTenantIds: [tenantId],
        })}
        onSave={vi.fn()}
      />,
      {
        mocks: [
          {
            request: {
              query: ADMIN_TENANTS,
              variables: { keyword: null, page: 1, pageSize: 20 },
            },
            result: {
              data: {
                adminTenants: [
                  { id: tenantId, name: LONG_UNBROKEN, type: 'team', memberCount: 1, balance: 0, createdAt: '' },
                ],
              },
            },
          },
        ],
      },
    )

    await expect.element(page.getByLabelText('搜索租户')).toBeVisible()
    await expect.element(page.getByText('可见租户')).toBeVisible()
    expectNoHorizontalOverflow()
    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expectNoHorizontalOverflow(dialog)
  })

  it('T-WL-FORM-B4 自定义 Harness 切换 PTY_CLI：动态字段、长路径/错误文本折行、提交 payload 且窄视口无溢出', async () => {
    await setViewport('MOBILE_NARROW')
    const onSave = vi.fn().mockResolvedValue(undefined)
    await renderWithProviders(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={harnessWorkload({
          id: 'w-custom',
          isPreset: false,
          harnessKey: 'fake_cli',
          name: 'Fake CLI Workload',
          displayName: 'Fake CLI',
          protocolMode: 'PTY_CLI',
          acpCommand: '',
          acpArgs: [],
          ptyCliCommand: ['fake-cli'],
          hookEnvName: 'bad-name',
        })}
      />,
    )

    await expect.element(page.getByLabelText('终端 CLI 启动命令 第 1 项')).toBeVisible()
    await expect
      .element(page.getByText('终端 CLI 形态下结构化启动命令不参与启动，可留空。'))
      .toBeVisible()
    await expect.element(page.getByText(/Hook 环境变量名需以大写字母开头/)).toBeVisible()
    expect(isSaveDisabled()).toBe(true)

    const longArg = `--path=/${'a'.repeat(180)}`
    await page.getByLabelText('终端 CLI 启动命令 第 1 项').fill(`${LONG_UNBROKEN}${'b'.repeat(80)}`)
    await page.getByRole('button', { name: '添加命令行' }).click()
    await page.getByLabelText('终端 CLI 启动命令 第 2 项').fill(longArg)
    await expect.element(page.getByText(/终端 CLI 启动命令格式无效/)).toBeVisible()
    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expectNoHorizontalOverflow(dialog)
    expectNoHorizontalOverflow()

    await page.getByLabelText('终端 CLI 启动命令 第 1 项').fill(LONG_UNBROKEN)
    await page.getByLabelText('终端 CLI 启动命令 第 2 项').fill('--cwd={{cwd}}')
    await page.getByLabelText('Hook 环境变量名').fill('CLI_HOOK')
    await expect.poll(isSaveDisabled).toBe(false)

    await saveButton().click()
    await expect.poll(() => onSave.mock.calls.length).toBe(1)
    expect(onSave.mock.calls[0][0]).toMatchObject({
      protocolMode: 'PTY_CLI',
      ptyCliCommand: [LONG_UNBROKEN, '--cwd={{cwd}}'],
      hookEnvName: 'CLI_HOOK',
      acpCommand: '',
    })
    expectNoHorizontalOverflow()
    expectNoHorizontalOverflow(dialog)
  })
})

function containerWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'img-u',
    name: 'ubuntu-container',
    initScript: null,
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: true,
    workloadKind: 'CONTAINER',
    containerKey: 'ubuntu-container',
    containerImage: 'ubuntu:22.04',
    displayName: 'Ubuntu 22.04',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function standardWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    ...harnessWorkload(),
    id: 'w-std',
    name: 'standard',
    workloadKind: 'STANDARD',
    harnessKey: null,
    initScript: 'echo init',
    isPreset: false,
    ...overrides,
  };
}

describe('WorkloadFormDialog 容器镜像与基础镜像（browser）', () => {
  it('T-WCVQ-FORM-B1 容器镜像表单隐藏脚本/参数/依赖，长镜像地址与错误折行且窄视口不溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <WorkloadFormDialog open onOpenChange={vi.fn()} onSave={vi.fn()} />,
    )

    await page.getByRole('radio', { name: '容器镜像' }).click()
    await expect.element(page.getByText('容器镜像配置', { exact: true })).toBeVisible()
    expect(document.body.textContent).not.toContain('两个脚本至少填写一个')
    expect(document.body.textContent).not.toContain('依赖工作负载')
    expect(document.body.textContent).not.toContain('参数表单可以为空')

    await page.getByLabelText('名称', { exact: true }).fill('Custom Image')
    await page.getByLabelText('镜像标识（Slug）').fill('custom-container')
    const longImage = `registry.example.com/${'a'.repeat(520)}:latest`
    await page.getByLabelText('容器镜像地址').fill(longImage)
    await expect.element(page.getByText(/容器镜像地址格式无效/)).toBeVisible()
    await expect.poll(isSaveDisabled).toBe(true)

    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expectNoHorizontalOverflow(dialog)
    expectNoHorizontalOverflow()

    await page.getByLabelText('容器镜像地址').fill(`registry.example.com/${'a'.repeat(120)}:latest`)
    await expect.poll(isSaveDisabled).toBe(false)
    expectNoHorizontalOverflow(dialog)
  })

  it('T-WCVQ-FORM-B2 基础镜像分组长展示名/地址/错误提示在窄视口折行且无横向溢出', async () => {
    await setViewport('MOBILE_NARROW')
    const longDisplay = `Ubuntu 超级长显示名称 ${LONG_UNBROKEN}`
    const longImage = `registry.example.com/zero-tools/${LONG_UNBROKEN}:latest`
    const container = containerWorkload({
      id: 'img-u',
      displayName: longDisplay,
      containerImage: longImage,
      containerKey: 'ubuntu-container',
    })
    const nixos = containerWorkload({
      id: 'img-n',
      name: 'nixos-container',
      containerKey: 'nixos-container',
      containerImage: `registry.example.com/zero-tools/${LONG_UNBROKEN}:nixos`,
      displayName: `NixOS ${LONG_UNBROKEN}`,
    })
    await renderWithProviders(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w-std',
          name: 'App',
          dependsOnWorkloadIds: ['img-u', 'img-n'],
        })}
        dependencyCandidates={[container, nixos]}
      />,
    )

    await expect
      .element(page.getByText(/工作负载不能同时依赖多个容器镜像/))
      .toBeVisible()
    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expectNoHorizontalOverflow(dialog)
    expectNoHorizontalOverflow()

    await page.getByRole('radio', { name: new RegExp('NixOS') }).click()
    await expect.element(page.getByText(/工作负载不能同时依赖多个容器镜像/)).not.toBeInTheDocument()
    expectNoHorizontalOverflow(dialog)
    expectNoHorizontalOverflow()
  })
})
