import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CloudWorkloadsPage from '@/pages/CloudWorkloadsPage';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  refetch: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@apollo/client', () => ({
  gql: (strings: TemplateStringsArray) => strings.join(''),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: (doc: unknown) => {
    const source = String(doc);
    if (source.includes('AdminCreateCloudWorkload')) return [mocks.create, { loading: false }];
    if (source.includes('AdminUpdateCloudWorkload')) return [mocks.update, { loading: false }];
    if (source.includes('AdminDeleteCloudWorkload')) return [mocks.remove, { loading: false }];
    return [vi.fn(), { loading: false }];
  },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: mocks.toastError, warning: vi.fn() },
}));

function workload(overrides: Record<string, unknown> = {}) {
  return {
    id: 'w1',
    name: 'setup-node',
    initScript: 'git clone repo && npm install',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-02T00:00:00Z',
    ...overrides,
  };
}

function setupWorkloads(
  workloads: unknown[],
  tenants: unknown[] = [],
  harnessConfigs: unknown[] = [],
) {
  mocks.useQuery.mockImplementation((doc: unknown) => {
    if (String(doc).includes('AdminHarnessConfigs')) {
      return {
        data: { adminHarnessConfigs: harnessConfigs },
        loading: false,
        error: undefined,
        refetch: mocks.refetch,
      };
    }
    return {
      data: { adminCloudWorkloads: workloads, adminTenants: tenants },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    };
  });
}

describe('CloudWorkloadsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-FW1: shows empty state with create guidance', () => {
    setupWorkloads([]);
    render(<CloudWorkloadsPage />);

    expect(screen.getByText('暂无工作负载')).toBeDefined();
    expect(screen.getByRole('button', { name: '新建工作负载' })).toBeDefined();
  });

  it('T-FW1: lists name, script summary and updated time', () => {
    setupWorkloads([workload()]);
    render(<CloudWorkloadsPage />);

    expect(screen.getByText('setup-node')).toBeDefined();
    expect(screen.getByText('git clone repo && npm install')).toBeDefined();
    expect(screen.getByText('初始化脚本')).toBeDefined();
    expect(screen.getByText('更新时间')).toBeDefined();
  });

  it('T-ADM-WEB4: 列表展示 STANDARD/HARNESS 分类徽标，历史缺省按 STANDARD', () => {
    setupWorkloads([
      workload({ id: 'w1', name: 'Docker', workloadKind: 'STANDARD' }),
      workload({ id: 'w2', name: 'OpenCode', workloadKind: 'HARNESS', harnessType: 'opencode' }),
      workload({ id: 'w3', name: 'legacy' }),
    ]);
    render(<CloudWorkloadsPage />);

    expect(screen.getAllByText('标准')).toHaveLength(2);
    expect(screen.getByText('Harness')).toBeDefined();
  });

  it('T-FW1: renders an error state with retry instead of the empty state', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('cloudWorkloads boom'),
      refetch: mocks.refetch,
    });
    render(<CloudWorkloadsPage />);

    expect(screen.getByRole('alert').textContent).toContain('cloudWorkloads boom');
    expect(screen.queryByText('暂无工作负载')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it('T-FW1: keeps loaded data and toasts when a refresh fails', () => {
    mocks.useQuery.mockReturnValue({
      data: { adminCloudWorkloads: [workload()] },
      loading: false,
      error: new Error('refresh boom'),
      refetch: mocks.refetch,
    });
    render(<CloudWorkloadsPage />);

    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining('refresh boom'));
    expect(screen.getByText('setup-node')).toBeDefined();
  });

  it('T-FW2: creates a workload through the dialog with correct variables', async () => {
    setupWorkloads([]);
    mocks.create.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'init-env' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo init' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: {
              name: 'init-env',
              initScript: 'echo init',
              postScript: null,
              paramSchema: [],
              dependsOnWorkloadIds: [],
              workloadKind: 'STANDARD',
              visibility: 'PUBLIC',
              visibleTenantIds: [],
            },
          },
        }),
      ),
    );
  });

  it('T-FW2: blocks save when name is empty or both scripts are empty', () => {
    setupWorkloads([]);
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    const save = screen.getByRole('button', { name: '保存' });

    // 名称空 + 双空脚本
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'only-name' } });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText('清理脚本'), { target: { value: ' ' } });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });
    expect(save).not.toBeDisabled();
  });

  it('T-FW2: blocks save when name exceeds 64 chars or a script exceeds 16 KiB', () => {
    setupWorkloads([]);
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    const save = screen.getByRole('button', { name: '保存' });

    // 名称超长（65 字符）
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'n'.repeat(65) } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });
    expect(save).toBeDisabled();
    expect(screen.getByText(/名称最多 64 个字符/)).toBeDefined();

    // 名称合法但脚本超过 16 KiB
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'ok-name' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'x'.repeat(16 * 1024 + 1) } });
    expect(save).toBeDisabled();
    expect(screen.getByText(/脚本超过 16 KiB 上限/)).toBeDefined();

    // 恰好 16 KiB 允许保存
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'x'.repeat(16 * 1024) } });
    expect(save).not.toBeDisabled();
  });

  it('T-FW2: edits an existing workload and submits its id', async () => {
    setupWorkloads([workload()]);
    mocks.update.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '编辑 setup-node' }));
    expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('setup-node');

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'setup-node-v2' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            id: 'w1',
            input: {
              name: 'setup-node-v2',
              initScript: 'git clone repo && npm install',
              postScript: null,
              paramSchema: [],
              dependsOnWorkloadIds: [],
              visibility: 'PUBLIC',
              visibleTenantIds: [],
            },
          },
        }),
      ),
    );
  });

  it('T-FW2: surfaces a duplicate-name save error', async () => {
    setupWorkloads([]);
    mocks.create.mockRejectedValue(new Error('Workload name already exists'));
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'dup' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Workload name already exists'),
    );
  });

  it('T-FW3: delete asks for confirmation and can be cancelled', () => {
    setupWorkloads([workload()]);
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '删除 setup-node' }));
    expect(screen.getByText('删除工作负载')).toBeDefined();
    expect(screen.getByText('确定要删除工作负载「setup-node」吗？此操作不可撤销。')).toBeDefined();
    expect(mocks.remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('T-FW3: delete confirmation triggers the mutation', async () => {
    setupWorkloads([workload()]);
    mocks.remove.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '删除 setup-node' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));

    await waitFor(() =>
      expect(mocks.remove).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { id: 'w1' } }),
      ),
    );
  });

  it('T-FP8: shows the preset badge, param count and dependency names', () => {
    setupWorkloads([
      workload({
        id: 'w1',
        name: 'Aspire',
        isPreset: true,
        paramSchema: [
          { key: 'a', label: 'A', type: 'TEXT', options: [], defaultValue: '' },
          { key: 'b', label: 'B', type: 'BOOLEAN', options: [], defaultValue: false },
        ],
        dependsOnWorkloadIds: ['w2'],
      }),
      workload({ id: 'w2', name: 'Docker', initScript: null, postScript: 'echo clean' }),
    ]);
    render(<CloudWorkloadsPage />);

    expect(screen.getByText('预制')).toBeDefined();
    expect(screen.getByText('2')).toBeDefined();
    // 依赖名称按 ID 映射列表：Aspire 行展示 Docker（名称列 + 依赖标签）
    expect(screen.getAllByText('Docker').length).toBeGreaterThanOrEqual(2);
    // 无参数/依赖的行展示「-」
    expect(screen.getAllByText('-').length).toBeGreaterThan(0);
  });

  it('T-FP4: dependency multi-select excludes self, preserves order and submits ids', async () => {
    setupWorkloads([
      workload({ id: 'w1', name: 'setup-node' }),
      workload({ id: 'w2', name: 'dep-a' }),
      workload({ id: 'w3', name: 'dep-b' }),
    ]);
    mocks.update.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '编辑 setup-node' }));
    // 排除自身
    expect(screen.queryByRole('checkbox', { name: 'setup-node' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'dep-b' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'dep-a' }));
    expect(screen.getByText(/dep-b → dep-a/)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            id: 'w1',
            input: expect.objectContaining({ dependsOnWorkloadIds: ['w3', 'w2'] }),
          }),
        }),
      ),
    );
  });

  it('T-FP4: blocks save and hints when a dependency cycle is introduced', () => {
    setupWorkloads([
      workload({ id: 'w1', name: 'A' }),
      workload({ id: 'w2', name: 'B', dependsOnWorkloadIds: ['w1'] }),
    ]);
    render(<CloudWorkloadsPage />);

    // 让 A 依赖 B，而 B 已依赖 A => 环
    fireEvent.click(screen.getByRole('button', { name: '编辑 A' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'B' }));

    expect(screen.getByText(/检测到依赖环/)).toBeDefined();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('T-FP2: saves a configured param schema (normalized) with the workload', async () => {
    setupWorkloads([]);
    mocks.create.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'with-params' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });
    fireEvent.click(screen.getByRole('button', { name: /添加参数/ }));
    fireEvent.change(screen.getByLabelText('参数标识'), { target: { value: 'mode' } });
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '模式' } });
    fireEvent.change(screen.getByLabelText('字段类型'), { target: { value: 'SELECT' } });
    fireEvent.change(screen.getByLabelText('可选项'), { target: { value: 'dev\nprod' } });
    fireEvent.change(screen.getByLabelText('默认值'), { target: { value: 'dev' } });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: {
              name: 'with-params',
              initScript: 'echo ok',
              postScript: null,
              paramSchema: [
                {
                  key: 'mode',
                  label: '模式',
                  type: 'SELECT',
                  options: ['dev', 'prod'],
                  defaultValue: 'dev',
                },
              ],
              dependsOnWorkloadIds: [],
              workloadKind: 'STANDARD',
              visibility: 'PUBLIC',
              visibleTenantIds: [],
            },
          },
        }),
      ),
    );
  });

  it('T-FP3: blocks save and locates param errors', () => {
    setupWorkloads([]);
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo' } });
    fireEvent.click(screen.getByRole('button', { name: /添加参数/ }));

    expect(screen.getByText('参数标识必填')).toBeDefined();
    expect(screen.getByText('显示名称必填')).toBeDefined();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('T-WL-FORM1: 新建时选择 Harness 展示专属字段并提交 harnessKey/acp 命令', async () => {
    setupWorkloads([]);
    mocks.create.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    // 默认为标准，Harness 字段不渲染
    expect(screen.queryByLabelText('Harness 标识')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Harness' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'My Agent Workload' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo init' } });
    fireEvent.change(screen.getByLabelText('Harness 标识'), { target: { value: 'my_agent' } });
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'My Agent' } });
    fireEvent.change(screen.getByLabelText('ACP 启动命令'), { target: { value: 'my-agent' } });
    fireEvent.change(screen.getByLabelText('ACP 参数（每行一个）'), {
      target: { value: '--acp\n--stdio' },
    });
    fireEvent.change(screen.getByLabelText('探测命令'), {
      target: { value: 'my-agent --version' },
    });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: {
              name: 'My Agent Workload',
              initScript: 'echo init',
              postScript: null,
              paramSchema: [],
              dependsOnWorkloadIds: [],
              workloadKind: 'HARNESS',
              harnessKey: 'my_agent',
              displayName: 'My Agent',
              protocolMode: 'ACP',
              acpCommand: 'my-agent',
              acpArgs: ['--acp', '--stdio'],
              ptyCliCommand: [],
              hookEnvName: null,
              probeCommand: 'my-agent --version',
              compactCommand: '/compact',
              visibility: 'PUBLIC',
              visibleTenantIds: [],
            },
          },
        }),
      ),
    );
  });

  it('T-WL-FORM2: key 格式非法/保留字时禁用保存并提示', () => {
    setupWorkloads([]);
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Harness' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'My Agent' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });
    fireEvent.change(screen.getByLabelText('ACP 启动命令'), { target: { value: 'my-agent' } });

    const key = screen.getByLabelText('Harness 标识');
    fireEvent.change(key, { target: { value: 'My_Agent' } });
    // 提示文案与错误文案都包含「小写字母开头」，此处仅断言阻断与保留字提示
    expect(screen.getAllByText(/小写字母开头/).length).toBeGreaterThan(1);
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.change(key, { target: { value: 'opencode' } });
    expect(screen.getByText(/保留标识/)).toBeDefined();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.change(key, { target: { value: 'my_agent' } });
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled();
  });

  it('T-WL-FORM3: 未填 ACP 启动命令不可保存 Harness', () => {
    setupWorkloads([]);
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Harness' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'My Agent' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });
    fireEvent.change(screen.getByLabelText('Harness 标识'), { target: { value: 'my_agent' } });

    expect(screen.getByText('ACP 启动命令必填')).toBeDefined();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('T-WL-FORM4: 隐藏可见性展示租户选择器并提交名单；切回公开清空', async () => {
    setupWorkloads([], [{ id: 't1', name: '租户 A' }]);
    mocks.create.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'hidden-only' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo ok' } });

    expect(screen.queryByLabelText('搜索租户')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: '隐藏' }));
    expect(screen.getByLabelText('搜索租户')).toBeDefined();
    fireEvent.click(screen.getByRole('checkbox', { name: '租户 A' }));

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            input: expect.objectContaining({
              visibility: 'HIDDEN',
              visibleTenantIds: ['t1'],
            }),
          }),
        }),
      ),
    );
  });

  it('T-WL-FORM5: 内置 Harness 编辑时 key/命令只读且无删除入口，保存仍可用', async () => {
    setupWorkloads([
      workload({
        id: 'w-harness',
        name: 'OpenCode',
        workloadKind: 'HARNESS',
        harnessKey: 'opencode',
        displayName: 'OpenCode',
        acpCommand: 'opencode',
        acpArgs: ['acp'],
        probeCommand: 'opencode -v',
        isPreset: true,
      }),
    ]);
    mocks.update.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    expect(screen.queryByRole('button', { name: '删除 OpenCode' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '编辑 OpenCode' }));

    expect(screen.getByLabelText('Harness 标识')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('ACP 启动命令')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('ACP 参数（每行一个）')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('探测命令')).toHaveAttribute('readonly');
    expect(screen.getByText('内置 Harness 的标识与 ACP 命令不可修改。')).toBeDefined();
    // P0 回归：内置保留 key 不参与编辑校验，修改显示名/脚本后仍可保存
    expect(screen.queryByText(/保留标识/)).toBeNull();
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'OpenCode Builtin' } });
    fireEvent.change(screen.getByLabelText('初始化脚本'), { target: { value: 'echo changed' } });
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            id: 'w-harness',
            input: expect.objectContaining({
              displayName: 'OpenCode Builtin',
              initScript: 'echo changed',
            }),
          }),
        }),
      ),
    );
    const input = mocks.update.mock.calls[0][0].variables.input;
    expect(input).not.toHaveProperty('harnessKey');
    expect(input).not.toHaveProperty('acpCommand');
    expect(input).not.toHaveProperty('acpArgs');
    expect(input).not.toHaveProperty('probeCommand');
    expect(input).not.toHaveProperty('protocolMode');
    expect(input).not.toHaveProperty('ptyCliCommand');
    expect(input).not.toHaveProperty('hookEnvName');
  });

  it('T-WL-FORM6: 从隐藏切回公开保存时清空可见租户名单', async () => {
    setupWorkloads(
      [
        workload({
          id: 'w-hidden',
          name: 'tenant-agent',
          workloadKind: 'HARNESS',
          harnessKey: 'tenant_agent',
          displayName: 'Tenant Agent',
          acpCommand: 'tenant-agent',
          visibility: 'HIDDEN',
          visibleTenantIds: ['t1'],
        }),
      ],
      [{ id: 't1', name: '租户 A' }],
    );
    mocks.update.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '编辑 tenant-agent' }));
    expect(screen.getByRole('checkbox', { name: '租户 A' })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: '公开' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            input: expect.objectContaining({ visibility: 'PUBLIC', visibleTenantIds: [] }),
          }),
        }),
      ),
    );
  });

  it('T-WL-TABLE1: 列表展示可见性与 Harness key/显示名', () => {
    setupWorkloads([
      workload({
        id: 'w1',
        name: 'my-agent-workload',
        workloadKind: 'HARNESS',
        harnessKey: 'my_agent',
        displayName: 'My Agent',
        visibility: 'HIDDEN',
        visibleTenantIds: ['t1', 't2'],
      }),
      workload({ id: 'w2', name: 'public-std' }),
    ]);
    render(<CloudWorkloadsPage />);

    expect(screen.getByText('My Agent')).toBeDefined();
    expect(screen.getByText('my_agent')).toBeDefined();
    expect(screen.getByText('隐藏 · 2 个租户')).toBeDefined();
    expect(screen.getByText('公开')).toBeDefined();
  });

  it('T-WL-TABLE2: 通过 ADMIN_HARNESS_CONFIGS 映射 ACP Harness 的「支持终端接管」标记且不暴露命令原文', () => {
    setupWorkloads(
      [
        workload({
          id: 'w-acp',
          name: 'acp-workload',
          workloadKind: 'HARNESS',
          harnessKey: 'acp_harness',
          displayName: 'ACP Harness',
          protocolMode: 'ACP',
          ptyCliCommand: [],
          hookEnvName: null,
        }),
        workload({
          id: 'w-pty',
          name: 'pty-workload',
          workloadKind: 'HARNESS',
          harnessKey: 'pty_harness',
          displayName: 'PTY Harness',
          protocolMode: 'PTY_CLI',
          ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
          hookEnvName: 'CLI_HOOK',
        }),
        workload({ id: 'w-std', name: 'std-workload' }),
      ],
      [],
      [
        {
          harnessKey: 'acp_harness',
          displayName: 'ACP Harness',
          source: 'CUSTOM',
          compactCommand: '/compact',
          protocolMode: 'ACP',
          tuiAttachCommand: ['claude-agent-acp', '--resume={{acpSessionId}}'],
          ptyCliCommand: [],
          hookEnvName: null,
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
          harnessKey: 'pty_harness',
          displayName: 'PTY Harness',
          source: 'CUSTOM',
          compactCommand: '/compact',
          protocolMode: 'PTY_CLI',
          tuiAttachCommand: ['should-not-show-marker'],
          ptyCliCommand: ['fake-cli'],
          hookEnvName: 'CLI_HOOK',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    );
    render(<CloudWorkloadsPage />);

    expect(screen.getAllByText('结构化会话')).toHaveLength(1);
    expect(screen.getAllByText('终端 CLI')).toHaveLength(1);
    expect(screen.getAllByText('支持终端接管')).toHaveLength(1);
    expect(screen.queryByText(/claude-agent-acp/)).toBeNull();
    expect(screen.queryByText(/should-not-show-marker/)).toBeNull();
  });

  it('T-WL-FORM7: 页面透传 PTY_CLI Harness 表单并刷新工作负载与 Harness 配置', async () => {
    setupWorkloads([]);
    mocks.create.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Harness' }));
    fireEvent.change(screen.getByLabelText('名称', { exact: true }), {
      target: { value: 'Fake CLI Workload' },
    });
    fireEvent.change(screen.getByLabelText('初始化脚本', { exact: true }), {
      target: { value: 'echo init' },
    });
    fireEvent.change(screen.getByLabelText('Harness 标识'), {
      target: { value: 'fake_cli' },
    });
    fireEvent.change(screen.getByLabelText('显示名称'), {
      target: { value: 'Fake CLI' },
    });
    fireEvent.click(screen.getByRole('radio', { name: '终端 CLI（PTY_CLI）' }));
    fireEvent.click(screen.getByRole('button', { name: '添加命令行' }));
    fireEvent.change(screen.getByLabelText('终端 CLI 启动命令 第 1 项'), {
      target: { value: 'fake-cli' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加命令行' }));
    fireEvent.change(screen.getByLabelText('终端 CLI 启动命令 第 2 项'), {
      target: { value: '--cwd={{cwd}}' },
    });
    fireEvent.change(screen.getByLabelText('Hook 环境变量名'), {
      target: { value: 'CLI_HOOK' },
    });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            input: expect.objectContaining({
              workloadKind: 'HARNESS',
              harnessKey: 'fake_cli',
              protocolMode: 'PTY_CLI',
              acpCommand: '',
              ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
              hookEnvName: 'CLI_HOOK',
            }),
          }),
        }),
      ),
    );
    expect(mocks.create.mock.calls[0][0].refetchQueries).toHaveLength(2);
  });

  it('T-WL-ERR1: 刷新错误 toast 映射已知服务端错误为中文', () => {
    mocks.useQuery.mockReturnValue({
      data: { adminCloudWorkloads: [workload()] },
      loading: false,
      error: new Error('command contains shell metacharacters'),
      refetch: mocks.refetch,
    });
    render(<CloudWorkloadsPage />);

    expect(mocks.toastError).toHaveBeenCalledWith(
      '命令不能包含 shell 元字符（; | & $ ` > <）',
    );
  });

  it('T-AWCI-WPAGE1: 页面级新建容器镜像工作负载：隐藏脚本/参数/依赖，提交归一为空', async () => {
    setupWorkloads([]);
    mocks.create.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '新建工作负载' }));
    fireEvent.click(screen.getByRole('radio', { name: '容器镜像' }));
    expect(screen.queryByLabelText('初始化脚本', { exact: true })).toBeNull();
    expect(screen.queryByLabelText('清理脚本', { exact: true })).toBeNull();
    expect(screen.queryByText('依赖工作负载')).toBeNull();

    fireEvent.change(screen.getByLabelText('名称', { exact: true }), {
      target: { value: 'custom-image' },
    });
    fireEvent.change(screen.getByLabelText('镜像标识（Slug）'), {
      target: { value: 'custom-container' },
    });
    fireEvent.change(screen.getByLabelText('容器镜像地址'), {
      target: { value: 'registry.example.com/custom:v1' },
    });
    fireEvent.change(screen.getByLabelText('显示名称'), {
      target: { value: 'Custom Image' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: {
              name: 'custom-image',
              initScript: null,
              postScript: null,
              paramSchema: [],
              dependsOnWorkloadIds: [],
              workloadKind: 'CONTAINER',
              containerKey: 'custom-container',
              containerImage: 'registry.example.com/custom:v1',
              displayName: 'Custom Image',
              visibility: 'PUBLIC',
              visibleTenantIds: [],
            },
          },
        }),
      ),
    );
  });

  it('T-AWCI-WPAGE2: 页面级编辑历史脏容器镜像：说明保存时清空并归一提交', async () => {
    setupWorkloads([
      workload({
        id: 'w-container',
        name: 'legacy-container',
        workloadKind: 'CONTAINER',
        containerKey: 'legacy-container',
        containerImage: 'legacy:1',
        displayName: 'Legacy',
        initScript: 'echo legacy',
        postScript: 'echo cleanup',
        paramSchema: [
          { key: 'p', label: 'P', type: 'TEXT', options: [], defaultValue: 'x' },
        ],
        dependsOnWorkloadIds: ['other'],
      }),
    ]);
    mocks.update.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '编辑 legacy-container' }));
    expect(
      screen.getByText('容器镜像工作负载不支持脚本、参数与依赖，保存时将清空。'),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            id: 'w-container',
            input: {
              name: 'legacy-container',
              initScript: null,
              postScript: null,
              paramSchema: [],
              dependsOnWorkloadIds: [],
              containerImage: 'legacy:1',
              displayName: 'Legacy',
              visibility: 'PUBLIC',
              visibleTenantIds: [],
            },
          },
        }),
      ),
    );
  });

  it('T-AWCI-WPAGE3: 页面级基础镜像单选与其他依赖多选提交 dependsOnWorkloadIds', async () => {
    setupWorkloads([
      workload({ id: 'w-app', name: 'app' }),
      workload({ id: 'w-dep', name: 'dep-a' }),
      workload({
        id: 'img-u',
        name: 'ubuntu-container',
        workloadKind: 'CONTAINER',
        containerKey: 'ubuntu-container',
        containerImage: 'ubuntu:22.04',
        displayName: 'Ubuntu 22.04',
        initScript: null,
      }),
    ]);
    mocks.update.mockResolvedValue({});
    render(<CloudWorkloadsPage />);

    fireEvent.click(screen.getByRole('button', { name: '编辑 app' }));
    fireEvent.click(screen.getByRole('radio', { name: /Ubuntu 22\.04/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'dep-a' }));
    expect(screen.getByText('已选依赖（按初始化顺序）：dep-a')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            id: 'w-app',
            input: expect.objectContaining({
              dependsOnWorkloadIds: ['img-u', 'w-dep'],
            }),
          }),
        }),
      ),
    );
  });

  it('T-AWCI-WPAGE4: 列表刷新/删除错误经 mapWorkloadError 映射为中文', async () => {
    setupWorkloads([workload()]);
    const initial = render(<CloudWorkloadsPage />);
    // 刷新错误
    mocks.useQuery.mockImplementation((doc: unknown) => {
      if (String(doc).includes('AdminHarnessConfigs')) {
        return { data: { adminHarnessConfigs: [] }, loading: false, refetch: mocks.refetch };
      }
      return {
        data: { adminCloudWorkloads: [workload()] },
        loading: false,
        error: new Error('container workload cannot have scripts'),
        refetch: mocks.refetch,
      };
    });
    // 重新渲染以触发错误 effect（先移除首屏实例）
    initial.unmount();
    const refreshRender = render(<CloudWorkloadsPage />);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('容器镜像工作负载不能配置脚本'),
    );
    refreshRender.unmount();

    // 删除错误
    setupWorkloads([workload()]);
    mocks.remove.mockRejectedValue(new Error('workload cannot depend on multiple containers'));
    render(<CloudWorkloadsPage />);
    fireEvent.click(screen.getByRole('button', { name: '删除 setup-node' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('工作负载不能同时依赖多个容器镜像'),
    );
  });
});
