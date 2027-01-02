import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import StartContainerDialog from '@/components/cloud-containers/StartContainerDialog';
import type { CloudWorkloadData } from '@/graphql/types';

function workload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w',
    name: 'workload',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

const docker = workload({ id: 'd1', name: 'Docker' });
const dotnet = workload({ id: 'd2', name: '.NET' });
const aspire = workload({ id: 'd3', name: 'Aspire', dependsOnWorkloadIds: ['d1', 'd2'] });
const node = workload({
  id: 'd4',
  name: 'Node.js',
  paramSchema: [
    { key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '22' },
    {
      key: 'package_manager',
      label: '包管理器',
      type: 'MULTI_SELECT',
      options: ['npm', 'pnpm', 'bun', 'yarn'],
      defaultValue: ['npm'],
    },
  ],
});
const app = workload({ id: 'd5', name: 'App', dependsOnWorkloadIds: ['d4'] });

const allWorkloads = [docker, dotnet, aspire, node, app];

function renderDialog(onStart = vi.fn().mockResolvedValue(undefined)) {
  render(
    <StartContainerDialog
      open
      onOpenChange={() => {}}
      workloads={allWorkloads}
      onStart={onStart}
    />,
  );
  return onStart;
}

describe('StartContainerDialog (T-FP5/T-FP6/T-FP7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-FP5: expands a param form with defaults for a workload that has params', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Node.js' }));

    expect((screen.getByLabelText('版本') as HTMLInputElement).value).toBe('22');
    expect(screen.getByRole('checkbox', { name: 'npm' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'pnpm' })).not.toBeChecked();
  });

  it('T-FP5: shows a "no params" hint for a workload without params', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));
    expect(screen.getByText('无参数')).toBeDefined();
  });

  it('T-FP6: hints implicit dependencies and previews the init order', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aspire' }));

    expect(screen.getByText('将自动初始化 Docker、.NET（默认参数）')).toBeDefined();

    const previewSection = screen.getByText('初始化顺序预览').closest('div');
    const order = within(previewSection as HTMLElement)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(order).toEqual(['Docker隐式', '.NET隐式', 'Aspire']);
  });

  it('T-FP7: submits explicit dependency params and passes defaults for the dependent', async () => {
    const onStart = renderDialog();
    // 先显式选择依赖方 App，再显式选择依赖 Node.js 并调整参数
    fireEvent.click(screen.getByRole('checkbox', { name: 'App' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Node.js' }));
    fireEvent.change(screen.getByLabelText('版本'), { target: { value: '20' } });

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [
        { workloadId: 'd5', params: {} },
        { workloadId: 'd4', params: { version: '20', package_manager: ['npm'] } },
      ]),
    );
  });

  it('T-FP5: submits an empty selection when nothing is checked', async () => {
    const onStart = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() => expect(onStart).toHaveBeenCalledWith('IDLE', []));
  });

  it('T-FP6: blocks starting when expanded dependencies exceed the mount limit', () => {
    const many = Array.from({ length: 10 }, (_, i) => workload({ id: `m${i}`, name: `dep-${i}` }));
    const boss = workload({
      id: 'boss',
      name: 'Boss',
      dependsOnWorkloadIds: many.map((item) => item.id),
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={() => {}}
        workloads={[...many, boss]}
        onStart={onStart}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Boss' }));

    expect(
      screen.getByText('展开依赖后超过单次挂载上限（10 个），无法启动。'),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: '确认启动' })).toBeDisabled();
  });

  it('T-FP7: submits a BOOLEAN false default through the whole start flow (key presence)', async () => {
    const flag = workload({
      id: 'd6',
      name: 'Flag',
      paramSchema: [{ key: 'enabled', label: '启用', type: 'BOOLEAN', options: [], defaultValue: false }],
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog open onOpenChange={() => {}} workloads={[flag]} onStart={onStart} />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Flag' }));
    expect(screen.getByRole('switch')).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [
        { workloadId: 'd6', params: { enabled: false } },
      ]),
    );
  });

  it('T-FP7: keeps same-named params of different workloads independent', async () => {
    const first = workload({
      id: 'd7',
      name: 'First',
      paramSchema: [{ key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '18' }],
    });
    const second = workload({
      id: 'd8',
      name: 'Second',
      paramSchema: [{ key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '22' }],
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={() => {}}
        workloads={[first, second]}
        onStart={onStart}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'First' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Second' }));

    const versionInputs = screen.getAllByLabelText('版本') as HTMLInputElement[];
    fireEvent.change(versionInputs[0], { target: { value: '20' } });

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [
        { workloadId: 'd7', params: { version: '20' } },
        { workloadId: 'd8', params: { version: '22' } },
      ]),
    );
  });

  it('T-FP7: normalizes MULTI_SELECT params to option order for a stable snapshot', async () => {
    const onStart = renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Node.js' }));
    // 取消默认 npm；先勾 yarn 再勾 bun（可选项顺序为 npm,pnpm,bun,yarn）
    fireEvent.click(screen.getByRole('checkbox', { name: 'npm' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'yarn' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'bun' }));

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [
        { workloadId: 'd4', params: { version: '22', package_manager: ['bun', 'yarn'] } },
      ]),
    );
  });

  it('T-FP6: blocks starting on a dependency cycle', () => {
    const a = workload({ id: 'c1', name: 'Cyc-A', dependsOnWorkloadIds: ['c2'] });
    const b = workload({ id: 'c2', name: 'Cyc-B', dependsOnWorkloadIds: ['c1'] });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog open onOpenChange={() => {}} workloads={[a, b]} onStart={onStart} />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Cyc-A' }));

    expect(screen.getByText(/检测到依赖环/)).toBeDefined();
    expect(screen.getByRole('button', { name: '确认启动' })).toBeDisabled();
  });

  it('T-FP6: blocks starting when a dependency no longer exists', () => {
    const orphan = workload({ id: 'o1', name: 'Orphan', dependsOnWorkloadIds: ['gone'] });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog open onOpenChange={() => {}} workloads={[orphan]} onStart={onStart} />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Orphan' }));

    expect(screen.getByText(/依赖的工作负载不存在：gone/)).toBeDefined();
    expect(screen.getByRole('button', { name: '确认启动' })).toBeDisabled();
  });

  it('T-FP11: the 必须 switch appears only for selected workloads with an initScript', () => {
    const noScript = workload({ id: 'ns', name: 'NoScript', initScript: null });
    render(
      <StartContainerDialog
        open
        onOpenChange={() => {}}
        workloads={[docker, noScript]}
        onStart={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    // 未勾选：无开关
    expect(screen.queryByRole('checkbox', { name: 'Docker 必须' })).toBeNull();
    // 勾选但无 initScript：不展示开关
    fireEvent.click(screen.getByRole('checkbox', { name: 'NoScript' }));
    expect(screen.queryByRole('checkbox', { name: 'NoScript 必须' })).toBeNull();
    // 勾选且有 initScript：展示开关（默认关）
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));
    expect(screen.getByRole('checkbox', { name: 'Docker 必须' })).not.toBeChecked();
  });

  it('T-FP12: 必须 is set independently; unchecking clears it and re-checking resets to default', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '.NET' }));

    const dockerReq = screen.getByRole('checkbox', { name: 'Docker 必须' });
    const dotnetReq = screen.getByRole('checkbox', { name: '.NET 必须' });
    fireEvent.click(dockerReq);
    fireEvent.click(dotnetReq);
    expect(dockerReq).toBeChecked();
    expect(dotnetReq).toBeChecked();

    // 取消勾选 → 清除必须设置（开关随行消失）
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));
    expect(screen.queryByRole('checkbox', { name: 'Docker 必须' })).toBeNull();

    // 重新勾选 → 回到默认（非必须）
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));
    expect(screen.getByRole('checkbox', { name: 'Docker 必须' })).not.toBeChecked();
  });

  it('T-FP13: the order preview marks required items (implicit deps unaffected)', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aspire' }));
    // Aspire 依赖 Docker/.NET（隐式），先标记 Docker 必须需要显式勾选
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker 必须' }));

    const previewSection = screen.getByText('初始化顺序预览').closest('div') as HTMLElement;
    const order = within(previewSection)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(order).toEqual(['Docker必须', '.NET隐式', 'Aspire']);
  });

  it('T-FP14: submits required=true only for marked workloads', async () => {
    const onStart = renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Node.js' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Node.js 必须' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Docker' }));

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [
        { workloadId: 'd4', params: { version: '22', package_manager: ['npm'] }, required: true },
        { workloadId: 'd1', params: {} },
      ]),
    );
  });

  it('T-CCT-DIALOG1: renders 运行环境（standard） and Harness（harness） groups without the old title', () => {
    const standard = workload({ id: 's1', name: 'Docker', workloadKind: 'STANDARD' });
    const harness = workload({ id: 'h1', name: 'OpenCode', workloadKind: 'HARNESS' });
    render(
      <StartContainerDialog
        open
        onOpenChange={() => {}}
        workloads={[standard, harness]}
        onStart={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText('运行环境（standard）')).toBeDefined();
    expect(screen.getByText('Harness（harness）')).toBeDefined();
    expect(screen.queryByText('容器运行时实例（harness）')).toBeNull();
  });

  it('T-CCT-DIALOG1: does not render the Harness heading when only standard workloads exist', () => {
    renderDialog();
    expect(screen.getByText('运行环境（standard）')).toBeDefined();
    expect(screen.queryByText('Harness（harness）')).toBeNull();
    expect(screen.queryByText('容器运行时实例（harness）')).toBeNull();
  });

  it('T-WCVQ-DLG1: 10 executable workloads depending on one CONTAINER node start without over-limit', async () => {
    const image = workload({
      id: 'img-u',
      name: 'Ubuntu 镜像',
      workloadKind: 'CONTAINER',
      initScript: null,
    });
    const executables = Array.from({ length: 10 }, (_, i) =>
      workload({
        id: `e${i}`,
        name: `Exec-${i}`,
        workloadKind: 'STANDARD',
        dependsOnWorkloadIds: ['img-u'],
      }),
    );
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={() => {}}
        workloads={[image, ...executables]}
        onStart={onStart}
      />,
    );

    // 容器镜像分组不进入显式选择列表
    expect(screen.queryByRole('checkbox', { name: 'Ubuntu 镜像' })).toBeNull();
    for (const item of executables) {
      fireEvent.click(screen.getByRole('checkbox', { name: item.name }));
    }

    expect(screen.queryByText('展开依赖后超过单次挂载上限（10 个），无法启动。')).toBeNull();
    expect(screen.queryByText(/将自动初始化/)).toBeNull();
    const previewSection = screen.getByText('初始化顺序预览').closest('div') as HTMLElement;
    const order = within(previewSection)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(order).toEqual(executables.map((item) => item.name));
    expect(order.some((text) => text?.includes('Ubuntu 镜像'))).toBe(false);

    const confirm = screen.getByRole('button', { name: '确认启动' });
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith(
        'IDLE',
        executables.map((item) => ({ workloadId: item.id, params: {} })),
      ),
    );
  });

  it('T-WCVQ-DLG1: 11 executable workloads (including CONTAINER dependency) are still over-limit', () => {
    const image = workload({
      id: 'img-u',
      name: 'Ubuntu 镜像',
      workloadKind: 'CONTAINER',
      initScript: null,
    });
    const many = Array.from({ length: 10 }, (_, i) =>
      workload({
        id: `m${i}`,
        name: `dep-${i}`,
        workloadKind: 'STANDARD',
        dependsOnWorkloadIds: ['img-u'],
      }),
    );
    const boss = workload({
      id: 'boss',
      name: 'Boss',
      workloadKind: 'STANDARD',
      dependsOnWorkloadIds: [...many.map((item) => item.id), 'img-u'],
    });
    render(
      <StartContainerDialog
        open
        onOpenChange={() => {}}
        workloads={[image, ...many, boss]}
        onStart={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Boss' }));

    expect(
      screen.getByText('展开依赖后超过单次挂载上限（10 个），无法启动。'),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: '确认启动' })).toBeDisabled();
  });

  it('T-CPSA-DIALOG1: 任务类型仅提供 idle 选项，不开放 Harness 或其他用途启动入口', async () => {
    const onStart = renderDialog();
    const trigger = screen.getByLabelText('任务类型');
    expect(trigger).toHaveTextContent('idle');

    fireEvent.click(trigger);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['idle']);
    expect(screen.queryByRole('option', { name: 'Harness' })).toBeNull();
    expect(screen.queryByRole('option', { name: '后台任务' })).toBeNull();
    expect(screen.queryByRole('option', { name: '工作流' })).toBeNull();
    expect(screen.queryByRole('option', { name: '独立会话' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() => expect(onStart).toHaveBeenCalledWith('IDLE', []));
  });

});

function containerWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return workload({
    id: 'img-u',
    name: 'ubuntu-container',
    workloadKind: 'CONTAINER',
    initScript: null,
    displayName: 'Ubuntu 22.04',
    containerKey: 'ubuntu-container',
    containerImage: 'ubuntu:22.04',
    ...overrides,
  });
}

const ubuntuContainer = containerWorkload();
const nixosContainer = containerWorkload({
  id: 'img-n',
  name: 'nixos-container',
  displayName: 'NixOS',
  containerKey: 'nixos-container',
  containerImage: 'nixos:latest',
});

async function chooseBaseImage(name: RegExp) {
  const trigger = screen.getByLabelText('基础镜像');
  fireEvent.click(trigger);
  const option = await screen.findByRole('option', { name });
  fireEvent.pointerDown(option, { pointerType: 'mouse' });
  fireEvent.click(option);
}

describe('StartContainerDialog 基础镜像选择与兼容过滤', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-AWCI-DLG1: 默认选中 ubuntu-container，仅显示兼容可执行负载，提交携带 containerKey', async () => {
    const ubuntuStd = workload({
      id: 'u1',
      name: 'Ubuntu Workload',
      dependsOnWorkloadIds: ['img-u'],
    });
    const genericStd = workload({ id: 'g1', name: 'Generic Workload' });
    const nixosStd = workload({
      id: 'n1',
      name: 'NixOS Workload',
      dependsOnWorkloadIds: ['img-n'],
    });
    const multiStd = workload({
      id: 'm1',
      name: 'Multi Conflict',
      dependsOnWorkloadIds: ['img-u', 'img-n'],
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer, nixosContainer, ubuntuStd, genericStd, nixosStd, multiStd]}
        onStart={onStart}
      />,
    );

    expect(screen.getByLabelText('基础镜像').textContent).toContain('Ubuntu 22.04');
    expect(screen.getByText('镜像地址：ubuntu:22.04')).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'Ubuntu Workload' })).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'Generic Workload' })).toBeDefined();
    expect(screen.queryByRole('checkbox', { name: 'NixOS Workload' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Multi Conflict' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'ubuntu-container' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'nixos-container' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Generic Workload' }));
    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith(
        'IDLE',
        [{ workloadId: 'g1', params: {} }],
        'ubuntu-container',
      ),
    );
  });

  it('T-AWCI-DLG2: Ubuntu 缺失时默认首个可用镜像；无镜像地址项不进入目录', async () => {
    const custom = containerWorkload({
      id: 'img-c',
      name: 'custom-container',
      displayName: 'Custom',
      containerKey: 'custom-container',
      containerImage: 'custom:v1',
    });
    const missingImage = containerWorkload({
      id: 'img-empty',
      name: 'missing-image',
      displayName: 'Missing',
      containerKey: 'missing-container',
      containerImage: '   ',
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[nixosContainer, missingImage, custom]}
        onStart={onStart}
      />,
    );

    expect(screen.getByLabelText('基础镜像').textContent).toContain('NixOS');
    fireEvent.click(screen.getByLabelText('基础镜像'));
    const options = await screen.findAllByRole('option');
    expect(options.map((item) => item.textContent)).toEqual([
      expect.stringContaining('NixOS'),
      expect.stringContaining('Custom'),
    ]);
    fireEvent.keyDown(screen.getByLabelText('基础镜像'), { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [], 'nixos-container'),
    );
  });

  it('T-AWCI-DLG3: 无可用目录时回退旧行为：不展示选择器、展示全部可执行负载、两参调用', async () => {
    const noImageContainer = containerWorkload({
      id: 'img-empty',
      name: 'no-image',
      containerKey: 'no-image',
      containerImage: null,
    });
    const ubuntuStd = workload({ id: 'u1', name: 'Ubuntu Workload' });
    const nixosStd = workload({ id: 'n1', name: 'NixOS Workload' });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[noImageContainer, ubuntuStd, nixosStd]}
        onStart={onStart}
      />,
    );

    expect(screen.queryByLabelText('基础镜像')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Ubuntu Workload' })).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'NixOS Workload' })).toBeDefined();
    expect(screen.queryByRole('checkbox', { name: 'no-image' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Ubuntu Workload' }));
    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith('IDLE', [
        { workloadId: 'u1', params: {} },
      ]),
    );
  });

  it('T-AWCI-DLG4: 切换基础镜像清理不兼容已选/参数/必须项并提示，保留兼容项参数', async () => {
    const ubuntuWorkload = workload({
      id: 'u1',
      name: 'Ubuntu Workload',
      dependsOnWorkloadIds: ['img-u'],
      paramSchema: [{ key: 'ver', label: '版本', type: 'TEXT', options: [], defaultValue: '22' }],
    });
    const genericWorkload = workload({
      id: 'g1',
      name: 'Generic Workload',
      paramSchema: [{ key: 'tag', label: '标签', type: 'TEXT', options: [], defaultValue: 'v1' }],
    });
    const nixosWorkload = workload({
      id: 'n1',
      name: 'NixOS Workload',
      dependsOnWorkloadIds: ['img-n'],
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[
          ubuntuContainer,
          nixosContainer,
          ubuntuWorkload,
          genericWorkload,
          nixosWorkload,
        ]}
        onStart={onStart}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Ubuntu Workload' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ubuntu Workload 必须' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Generic Workload' }));
    fireEvent.change(screen.getByLabelText('版本'), { target: { value: '24' } });
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: 'v2' } });

    await chooseBaseImage(/NixOS/);
    expect(screen.getByLabelText('基础镜像').textContent).toContain('NixOS');
    expect(
      screen.getByRole('status').textContent,
    ).toContain('已取消与所选基础镜像不兼容的工作负载：Ubuntu Workload');
    expect(screen.queryByRole('checkbox', { name: 'Ubuntu Workload' })).toBeNull();
    expect(screen.queryByLabelText('版本')).toBeNull();
    expect((screen.getByLabelText('标签') as HTMLInputElement).value).toBe('v2');
    expect(screen.getByRole('checkbox', { name: 'Generic Workload' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'NixOS Workload' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith(
        'IDLE',
        [{ workloadId: 'g1', params: { tag: 'v2' } }],
        'nixos-container',
      ),
    );
  });

  it('T-AWCI-DLG5: 首次初始化与异步数据就绪自动写入默认镜像且不提示、不清理', async () => {
    const ubuntuStd = workload({
      id: 'u1',
      name: 'Ubuntu Workload',
      dependsOnWorkloadIds: ['img-u'],
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[]}
        workloadsLoading
        onStart={onStart}
      />,
    );
    expect(screen.getByText('加载中...')).toBeDefined();
    expect(screen.queryByLabelText('基础镜像')).toBeNull();

    rerender(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer, ubuntuStd]}
        workloadsLoading={false}
        onStart={onStart}
      />,
    );
    expect(screen.getByLabelText('基础镜像').textContent).toContain('Ubuntu 22.04');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Ubuntu Workload' })).toBeDefined();
  });

  it('T-AWCI-DLG6: 过滤后无兼容可执行负载时展示空态', () => {
    const nixosStd = workload({
      id: 'n1',
      name: 'NixOS Workload',
      dependsOnWorkloadIds: ['img-n'],
    });
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer, nixosContainer, nixosStd]}
        onStart={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText('当前基础镜像暂无兼容的工作负载')).toBeDefined();
  });

  it('T-AWCI-DLG7: 启动失败错误经共享映射为中文并保留动态后缀', async () => {
    const onStart = vi
      .fn()
      .mockRejectedValueOnce(new Error('container image is not available: ghost-container'))
      .mockRejectedValueOnce(
        new Error('workload is incompatible with selected container: Ubuntu Workload'),
      );
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer]}
        onStart={onStart}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        '容器镜像不可用：ghost-container',
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        '工作负载与所选基础镜像不兼容：Ubuntu Workload',
      ),
    );
  });

  it('T-AWCI-DLG8: 有基础镜像目录时 10 条兼容可执行负载依赖容器仍可启动且不超限', async () => {
    const ubuntuStd = Array.from({ length: 10 }, (_, index) =>
      workload({
        id: `e${index}`,
        name: `Exec-${index}`,
        dependsOnWorkloadIds: ['img-u'],
      }),
    );
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer, ...ubuntuStd]}
        onStart={onStart}
      />,
    );

    for (const item of ubuntuStd) {
      fireEvent.click(screen.getByRole('checkbox', { name: item.name }));
    }
    expect(screen.queryByText(/超过单次挂载上限/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith(
        'IDLE',
        ubuntuStd.map((item) => ({ workloadId: item.id, params: {} })),
        'ubuntu-container',
      ),
    );
  });

  it('T-AWCI-DLG9: 刷新目录当前所选不存在时回退默认且不误提示', async () => {
    const custom = containerWorkload({
      id: 'img-c',
      name: 'custom-container',
      displayName: 'Custom',
      containerKey: 'custom-container',
      containerImage: 'custom:v1',
    });
    const { rerender } = render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer, nixosContainer]}
        onStart={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await chooseBaseImage(/NixOS/);
    expect(screen.getByLabelText('基础镜像').textContent).toContain('NixOS');
    expect(screen.queryByRole('status')).toBeNull();

    rerender(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntuContainer, custom]}
        onStart={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByLabelText('基础镜像').textContent).toContain('Ubuntu 22.04');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
