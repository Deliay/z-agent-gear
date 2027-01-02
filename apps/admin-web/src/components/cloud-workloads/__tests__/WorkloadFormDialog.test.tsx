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

function standardWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w-std',
    name: 'standard',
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

const ubuntuImage = containerWorkload({
  id: 'img-u',
  name: 'Ubuntu 镜像',
  containerKey: 'ubuntu-container',
  containerImage: 'ubuntu:22.04',
  displayName: 'Ubuntu 22.04',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
});
const nixosImage = containerWorkload({
  id: 'img-n',
  name: 'NixOS 镜像',
  containerKey: 'nixos-container',
  containerImage: 'nixos:latest',
  displayName: 'NixOS',
});

describe('WorkloadFormDialog 容器镜像表单裁剪与归一化', () => {
  it('T-WCVQ-FORM1: 选择容器镜像时隐藏脚本/参数/依赖区块与「至少一个脚本」提示，保存归一为空', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={onSave} />)

    fireEvent.click(screen.getByRole('radio', { name: '容器镜像' }))
    expect(screen.queryByLabelText('初始化脚本', { exact: true })).toBeNull()
    expect(screen.queryByLabelText('清理脚本', { exact: true })).toBeNull()
    expect(screen.queryByText('参数')).toBeNull()
    expect(screen.queryByText('依赖工作负载')).toBeNull()
    expect(screen.queryByText(/两个脚本至少填写一个/)).toBeNull()
    expect(screen.queryByText(/容器镜像工作负载不能配置脚本/)).toBeNull()

    // 初始空值：本地校验阻止保存并显示行内错误
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    expect(screen.getByText('镜像标识必填')).toBeDefined()
    expect(screen.getByText('容器镜像地址必填')).toBeDefined()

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

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toEqual({
      name: 'Ubuntu Image',
      initScript: null,
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
      containerImage: 'ubuntu:22.04',
      displayName: null,
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    })
  })

  it('T-WCVQ-FORM2: 编辑历史脏数据隐藏区块并说明保存时清空，隐藏脏数据不阻塞保存且归一提交', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={containerWorkload({
          initScript: 'echo legacy-init',
          postScript: 'echo legacy-cleanup',
          paramSchema: [
            { key: 'Bad Key', label: '', type: 'TEXT', options: [], defaultValue: '' },
          ],
          dependsOnWorkloadIds: ['img-u', 'img-n'],
        })}
        dependencyCandidates={[ubuntuImage, nixosImage]}
      />,
    )

    expect(screen.queryByLabelText('初始化脚本', { exact: true })).toBeNull()
    expect(screen.queryByLabelText('清理脚本', { exact: true })).toBeNull()
    expect(screen.queryByText('依赖工作负载')).toBeNull()
    expect(
      screen.getByText('容器镜像工作负载不支持脚本、参数与依赖，保存时将清空。'),
    ).toBeDefined()
    const keyInput = screen.getByLabelText('镜像标识（Slug）') as HTMLInputElement
    expect(keyInput.readOnly).toBe(true)
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()

    fireEvent.change(screen.getByLabelText('显示名称'), {
      target: { value: 'Ubuntu 更新' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const input = onSave.mock.calls[0][0]
    expect(input).toEqual({
      name: 'Ubuntu',
      initScript: null,
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      containerImage: 'ubuntu:22.04',
      displayName: 'Ubuntu 更新',
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    })
    expect(input).not.toHaveProperty('workloadKind')
    expect(input).not.toHaveProperty('containerKey')
  })

  it('T-WCVQ-FORM3: 历史超长脚本/非法参数/依赖环均不阻塞容器镜像保存', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const a = standardWorkload({ id: 'a', name: 'A', dependsOnWorkloadIds: ['w-container'] })
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={containerWorkload({
          initScript: 'x'.repeat(17 * 1024),
          paramSchema: [
            { key: 'INVALID', label: '', type: 'TEXT', options: [], defaultValue: '' },
          ],
          dependsOnWorkloadIds: ['a'],
        })}
        dependencyCandidates={[a]}
      />,
    )

    expect(
      screen.getByText('容器镜像工作负载不支持脚本、参数与依赖，保存时将清空。'),
    ).toBeDefined()
    expect(screen.queryByText(/检测到依赖环/)).toBeNull()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      initScript: null,
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
    })
  })

  it('T-WCVQ-FORM4: 容器镜像字段本地校验（key 格式/镜像地址长度与空白控制字符/显示名称上限）', () => {
    render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={vi.fn()} />)
    fireEvent.click(screen.getByRole('radio', { name: '容器镜像' }))
    fireEvent.change(screen.getByLabelText('名称', { exact: true }), {
      target: { value: 'Custom' },
    })

    const keyInput = screen.getByLabelText('镜像标识（Slug）')
    fireEvent.change(keyInput, { target: { value: 'Bad_Key' } })
    expect(screen.getByText(/镜像标识格式无效/)).toBeDefined()
    expect(keyInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(keyInput, { target: { value: 'custom-image' } })
    const imageInput = screen.getByLabelText('容器镜像地址')
    fireEvent.change(imageInput, { target: { value: 'a'.repeat(513) } })
    expect(screen.getByText(/容器镜像地址格式无效/)).toBeDefined()
    expect(imageInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(imageInput, { target: { value: 'registry.example.com/img:1\tbad' } })
    expect(screen.getByText(/容器镜像地址格式无效/)).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(imageInput, { target: { value: 'registry.example.com/img:1' } })
    const displayNameInput = screen.getByLabelText('显示名称')
    fireEvent.change(displayNameInput, { target: { value: 'x'.repeat(65) } })
    expect(screen.getByText('显示名称最多 64 个字符')).toBeDefined()
    expect(displayNameInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.change(displayNameInput, { target: { value: 'x'.repeat(64) } })
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
  })

  it('T-WCVQ-FORM5: 新建切回标准类型恢复脚本/参数/依赖区块与既有校验', () => {
    render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={vi.fn()} />)
    fireEvent.click(screen.getByRole('radio', { name: '容器镜像' }))
    expect(screen.queryByLabelText('初始化脚本', { exact: true })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '标准' }))
    expect(screen.getByLabelText('初始化脚本', { exact: true })).toBeDefined()
    expect(screen.getByText(/两个脚本至少填写一个/)).toBeDefined()
    fireEvent.change(screen.getByLabelText('名称', { exact: true }), {
      target: { value: 'std' },
    })
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
      target: { value: 'echo ok' },
    })
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
  })

  it('T-WCVQ-FORM6: 保存错误经共享错误映射为中文并保留动态后缀', async () => {
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new Error('container key already exists'))
      .mockRejectedValueOnce(new Error('container image is not available: nixos-container'))
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={containerWorkload()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('镜像标识已存在'))

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('容器镜像不可用：nixos-container'),
    )
  })
})

describe('WorkloadFormDialog 基础镜像依赖分组、单选与冲突预检', () => {
  const depA = standardWorkload({ id: 'dep-a', name: 'Docker', initScript: 'echo a' })
  const depB = standardWorkload({ id: 'dep-b', name: '.NET', initScript: 'echo b' })

  it('T-WCVQ-DEP1: 容器镜像项独立基础镜像组单选，其他依赖多选，摘要不含容器项', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={onSave}
        initialData={standardWorkload({ id: 'w1', name: 'App' })}
        dependencyCandidates={[ubuntuImage, nixosImage, depA, depB]}
      />,
    )

    expect(screen.getByText(/基础镜像（最多选择 1 个）/)).toBeDefined()
    expect(screen.getByRole('radio', { name: /Ubuntu 22\.04（ubuntu-container）/ })).toBeDefined()
    expect(screen.getByRole('radio', { name: /NixOS（nixos-container）/ })).toBeDefined()
    expect(screen.getByRole('checkbox', { name: 'Docker' })).toBeDefined()
    expect(screen.getByRole('checkbox', { name: '.NET' })).toBeDefined()
    // 容器镜像节点不在其他依赖多选列表
    expect(screen.queryByRole('checkbox', { name: /Ubuntu 镜像/ })).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /Ubuntu 22\.04/ }))
    fireEvent.click(screen.getByRole('radio', { name: /NixOS/ }))
    // 单选替换：只保留一个容器依赖
    expect(screen.getByRole('radio', { name: /NixOS/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Ubuntu 22\.04/ })).not.toBeChecked()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }))
    const summary = screen.getByText(/已选依赖（按初始化顺序）/).textContent ?? ''
    expect(summary).toContain('Docker')
    expect(summary).not.toContain('NixOS')
    expect(summary).not.toContain('NixOS 镜像')

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0].dependsOnWorkloadIds).toEqual(['img-n', 'dep-a'])
  })

  it('T-WCVQ-DEP2: 不指定清空基础镜像；历史多容器 ID 选择/不指定一次性替换', () => {
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w1',
          name: 'App',
          dependsOnWorkloadIds: ['img-u', 'img-n', 'dep-a'],
        })}
        dependencyCandidates={[ubuntuImage, nixosImage, depA]}
      />,
    )

    // 历史多容器：不显示任何单个选中
    expect(screen.getByRole('radio', { name: /Ubuntu 22\.04/ })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: /NixOS/ })).not.toBeChecked()
    expect(screen.getByText('工作负载不能同时依赖多个容器镜像：App（Ubuntu 镜像、NixOS 镜像）')).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    fireEvent.click(screen.getByRole('radio', { name: /NixOS/ }))
    expect(screen.getByRole('radio', { name: /NixOS/ })).toBeChecked()
    expect(screen.queryByText(/工作负载不能同时依赖多个容器镜像/)).toBeNull()
    expect(screen.getByText('已选依赖（按初始化顺序）：Docker')).toBeDefined()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()

    fireEvent.click(screen.getByText('不指定').closest('label')!.querySelector('input')!)
    expect(screen.queryByRole('radio', { name: /NixOS/ })).not.toBeChecked()
    expect(screen.getByText('已选依赖（按初始化顺序）：Docker')).toBeDefined()
  })

  it('T-WCVQ-DEP3: 依赖上限 5 含基础镜像，已有基础镜像时替换不被误锁', () => {
    const extras = Array.from({ length: 4 }, (_, index) =>
      standardWorkload({ id: `e${index}`, name: `extra-${index}` }),
    )
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w1',
          name: 'App',
          dependsOnWorkloadIds: ['img-u', ...extras.map((item) => item.id)],
        })}
        dependencyCandidates={[ubuntuImage, nixosImage, ...extras]}
      />,
    )

    // 4 个其他依赖 + 1 个基础镜像 = 5，已选基础镜像仍可替换
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
    expect(screen.getByRole('radio', { name: /NixOS/ })).not.toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /NixOS/ }))
    expect(screen.getByRole('radio', { name: /NixOS/ })).toBeChecked()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
  })

  it('T-WCVQ-DEP4: 无基础镜像且已达 5 个其他依赖时禁用基础镜像新增', () => {
    const extras = Array.from({ length: 5 }, (_, index) =>
      standardWorkload({ id: `e${index}`, name: `extra-${index}` }),
    )
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w1',
          name: 'App',
          dependsOnWorkloadIds: extras.map((item) => item.id),
        })}
        dependencyCandidates={[ubuntuImage, nixosImage, ...extras]}
      />,
    )

    expect(screen.getByRole('radio', { name: /Ubuntu 22\.04/ })).toBeDisabled()
    expect(screen.getByRole('radio', { name: /NixOS/ })).toBeDisabled()
  })

  it('T-WCVQ-DEP5: 传递依赖形成多基础镜像冲突时提示并禁用保存', () => {
    const depWithUbuntu = standardWorkload({
      id: 'dep-u',
      name: '带 Ubuntu 的依赖',
      dependsOnWorkloadIds: ['img-u'],
    })
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w1',
          name: 'App',
          dependsOnWorkloadIds: ['dep-u', 'img-n'],
        })}
        dependencyCandidates={[ubuntuImage, nixosImage, depWithUbuntu]}
      />,
    )

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('工作负载不能同时依赖多个容器镜像')
    expect(alert.textContent).toContain('App')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()

    // 取消基础镜像 NixOS 后冲突消失
    fireEvent.click(screen.getByText('不指定').closest('label')!.querySelector('input')!)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
  })

  it('T-WCVQ-DEP6: 反向可达上游多容器冲突提示并禁用保存', () => {
    const upstream = standardWorkload({
      id: 'up',
      name: '上游工作负载',
      dependsOnWorkloadIds: ['w1', 'img-n'],
    })
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w1',
          name: '当前负载',
          dependsOnWorkloadIds: ['img-u'],
        })}
        dependencyCandidates={[ubuntuImage, nixosImage, upstream]}
      />,
    )

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('工作负载不能同时依赖多个容器镜像')
    expect(alert.textContent).toContain('上游工作负载')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
  })

  it('T-WCVQ-DEP7: 同镜像多路径允许，无关历史脏节点不阻断当前编辑', () => {
    const left = standardWorkload({
      id: 'left',
      name: 'Left',
      dependsOnWorkloadIds: ['img-u'],
    })
    const right = standardWorkload({
      id: 'right',
      name: 'Right',
      dependsOnWorkloadIds: ['img-u'],
    })
    const dirty = standardWorkload({
      id: 'dirty',
      name: '无关脏节点',
      dependsOnWorkloadIds: ['img-u', 'img-n'],
    })
    render(
      <WorkloadFormDialog
        open
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        initialData={standardWorkload({
          id: 'w1',
          name: 'App',
          dependsOnWorkloadIds: ['img-u', 'left', 'right'],
        })}
        dependencyCandidates={[ubuntuImage, nixosImage, left, right, dirty]}
      />,
    )

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled()
  })
})
