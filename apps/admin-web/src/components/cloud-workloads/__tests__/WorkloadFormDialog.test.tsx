import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import WorkloadFormDialog from '../WorkloadFormDialog'
import type { CloudWorkloadData } from '@/graphql/types'

function harnessWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w-harness',
    name: 'OpenCode',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'HARNESS',
    harnessKey: 'my_agent',
    displayName: 'My Agent',
    acpCommand: 'my-agent',
    acpArgs: ['--acp'],
    protocolMode: 'ACP',
    ptyCliCommand: [],
    hookEnvName: null,
    probeCommand: 'my-agent -v',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function fillBaseHarnessFields() {
  fireEvent.click(screen.getByRole('radio', { name: 'Harness' }))
  fireEvent.change(screen.getByLabelText('名称', { exact: true }), {
    target: { value: 'My Agent Workload' },
  })
  fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
    target: { value: 'echo init' },
  })
  fireEvent.change(screen.getByLabelText('Harness 标识'), {
    target: { value: 'my_agent' },
  })
  fireEvent.change(screen.getByLabelText('显示名称'), {
    target: { value: 'My Agent' },
  })
}

describe('WorkloadFormDialog 运行形态与命令模板', () => {
  it('T-WL-DLG1: 默认 ACP 形态展示既有字段并隐藏 PTY_CLI 字段，必填校验阻止保存', () => {
    render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={vi.fn()} />)
    fillBaseHarnessFields()

    expect(screen.getByRole('radio', { name: '结构化会话（ACP）' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '终端 CLI（PTY_CLI）' })).not.toBeChecked()
    expect(screen.getByLabelText('ACP 启动命令')).toBeDefined()
    expect(screen.getByLabelText('ACP 参数（每行一个）')).toBeDefined()
    expect(screen.getByLabelText('探测命令')).toBeDefined()
    expect(screen.queryByLabelText('Hook 环境变量名')).toBeNull()
    expect(screen.queryByTestId('pty-cli-command-editor')).toBeNull()
    expect(screen.getByText('ACP 启动命令必填')).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('ACP 启动命令'), {
      target: { value: 'my-agent' },
    })
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
    expect(
      screen.getByText('原生终端接管命令请在「Harness 配置」页维护。'),
    ).toBeDefined()
  })

  it('T-WL-DLG2: 新建 ACP Harness 提交 protocolMode 与清空的 pty 字段', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={onSave} />)
    fillBaseHarnessFields()
    fireEvent.change(screen.getByLabelText('ACP 启动命令'), {
      target: { value: 'my-agent' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      workloadKind: 'HARNESS',
      harnessKey: 'my_agent',
      protocolMode: 'ACP',
      acpCommand: 'my-agent',
      ptyCliCommand: [],
      hookEnvName: null,
    })
  })

  it('T-WL-DLG3: 切换到 PTY_CLI 展示动态字段，按形态校验并提交 argv/hook', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={harnessWorkload({
          acpCommand: '',
          acpArgs: [],
          ptyCliCommand: [],
          hookEnvName: null,
        })}
      />,
    )

    fireEvent.click(screen.getByRole('radio', { name: '终端 CLI（PTY_CLI）' }))
    expect(screen.getByTestId('pty-cli-command-editor')).toBeDefined()
    expect(screen.getByLabelText('Hook 环境变量名')).toHaveAttribute(
      'placeholder',
      'ZAG_HOOK_ENDPOINT',
    )
    expect(screen.queryByLabelText('ACP 参数（每行一个）')).toBeNull()
    expect(screen.getByText('终端 CLI 形态下结构化启动命令不参与启动，可留空。')).toBeDefined()
    expect(screen.getByText(/可用占位符：\{\{cwd\}\}/)).toBeDefined()
    expect(screen.getByText('终端 CLI 启动命令必填')).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '添加命令行' }))
    fireEvent.change(screen.getByLabelText('终端 CLI 启动命令 第 1 项'), {
      target: { value: 'fake-cli' },
    })
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '添加命令行' }))
    fireEvent.change(screen.getByLabelText('终端 CLI 启动命令 第 2 项'), {
      target: { value: '--cwd={{cwd}}' },
    })
    fireEvent.change(screen.getByLabelText('Hook 环境变量名'), {
      target: { value: ' CLI_HOOK ' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      protocolMode: 'PTY_CLI',
      acpCommand: '',
      ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
      hookEnvName: 'CLI_HOOK',
    })
  })

  it('T-WL-DLG4: PTY_CLI 空项/非法占位符/非法 Hook 环境变量名行内提示', () => {
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={harnessWorkload({
          protocolMode: 'PTY_CLI',
          acpCommand: '',
          acpArgs: [],
          ptyCliCommand: ['fake-cli'],
          hookEnvName: 'bad-name',
        })}
      />,
    )

    expect(screen.getByText(/Hook 环境变量名需以大写字母开头/)).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Hook 环境变量名'), {
      target: { value: 'ZAG_HOOK_TOKEN' },
    })
    expect(screen.getByText(/不能使用保留变量名/)).toBeDefined()

    fireEvent.change(screen.getByLabelText('终端 CLI 启动命令 第 1 项'), {
      target: { value: '{{acpSessionId}}' },
    })
    expect(screen.getByText(/占位符仅支持 \{\{cwd\}\}/)).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
  })

  it('T-WL-DLG5: 内置预设锁定 ACP 只读并显示不可变提示，不提交形态字段', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={harnessWorkload({ isPreset: true, harnessKey: 'opencode' })}
      />,
    )

    const acpRadio = screen.getByRole('radio', { name: '结构化会话（ACP）' }) as HTMLInputElement
    const ptyRadio = screen.getByRole('radio', { name: '终端 CLI（PTY_CLI）' }) as HTMLInputElement
    expect(acpRadio.disabled).toBe(true)
    expect(ptyRadio.disabled).toBe(true)
    expect(acpRadio.checked).toBe(true)
    expect(screen.getByText('内置 Harness 的运行形态固定为结构化会话（ACP），不可修改。')).toBeDefined()
    expect(screen.getByText('内置 Harness 的标识与 ACP 命令不可修改。')).toBeDefined()
    expect(screen.getByLabelText('ACP 启动命令')).toHaveAttribute('readonly')

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const input = onSave.mock.calls[0][0]
    expect(input).not.toHaveProperty('protocolMode')
    expect(input).not.toHaveProperty('ptyCliCommand')
    expect(input).not.toHaveProperty('hookEnvName')
    expect(input).not.toHaveProperty('acpCommand')
  })

  it('T-WL-DLG6: 服务端新错误映射为中文行内提示', async () => {
    const onSave = vi
      .fn()
      .mockRejectedValue(new Error('tui attach command is not allowed for pty cli mode'))
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={harnessWorkload()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        '终端 CLI（PTY_CLI）形态不支持配置原生终端接管命令',
      ),
    )
  })
})

function containerWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w-container',
    name: 'Ubuntu',
    initScript: null,
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'CONTAINER',
    containerKey: 'ubuntu-container',
    containerImage: 'ubuntu:22.04',
    displayName: 'Ubuntu',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('WorkloadFormDialog 容器镜像脚本约束', () => {
  it('T-WCVQ-FORM1: 容器镜像可无脚本保存；填写非空脚本时行内提示并阻止提交', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={onSave} />)

    fireEvent.click(screen.getByRole('radio', { name: '容器镜像' }))
    expect(screen.getByText(/容器镜像工作负载不能配置脚本，请保持为空/)).toBeDefined()
    expect(screen.queryByText(/两个脚本至少填写一个/)).toBeNull()

    fireEvent.change(screen.getByLabelText('名称', { exact: true }), {
      target: { value: 'Ubuntu Image' },
    })
    fireEvent.change(screen.getByLabelText('镜像标识（Slug）'), {
      target: { value: 'ubuntu-container' },
    })
    fireEvent.change(screen.getByLabelText('容器镜像地址'), {
      target: { value: 'ubuntu:22.04' },
    })
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()

    fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
      target: { value: 'echo init' },
    })
    expect(screen.getByRole('alert').textContent).toContain('容器镜像工作负载不能配置脚本')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
      target: { value: 'echo init' },
    })
    fireEvent.change(screen.getByLabelText('清理脚本', { exact: true }), {
      target: { value: 'echo cleanup' },
    })
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    // 清空脚本或仅保留空白均视为空，可保存
    fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
      target: { value: '   ' },
    })
    fireEvent.change(screen.getByLabelText('清理脚本', { exact: true }), {
      target: { value: '  \n ' },
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
      containerImage: 'ubuntu:22.04',
      initScript: null,
      postScript: null,
    })
  })

  it('T-WCVQ-FORM2: 编辑历史脏数据预填脚本时阻止保存，清空后可保存并提交空脚本', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={containerWorkload({
          initScript: 'echo legacy-init',
          postScript: 'echo legacy-cleanup',
        })}
      />,
    )

    expect((screen.getByLabelText('初始化脚本', { exact: true }) as HTMLTextAreaElement).value).toBe(
      'echo legacy-init',
    )
    expect((screen.getByLabelText('清理脚本', { exact: true }) as HTMLTextAreaElement).value).toBe(
      'echo legacy-cleanup',
    )
    expect(screen.getByRole('alert').textContent).toContain('容器镜像工作负载不能配置脚本')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
      target: { value: '' },
    })
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('清理脚本', { exact: true }), {
      target: { value: '' },
    })

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const input = onSave.mock.calls[0][0]
    expect(input).toMatchObject({
      containerImage: 'ubuntu:22.04',
      displayName: 'Ubuntu',
      initScript: null,
      postScript: null,
    })
    expect(input).not.toHaveProperty('workloadKind')
    expect(input).not.toHaveProperty('containerKey')
  })
})
