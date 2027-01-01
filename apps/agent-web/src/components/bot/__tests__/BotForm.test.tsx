import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BotForm from '../BotForm';
import type {
  BotToolGroupMetaData,
  ControllerData,
  ModelData,
  WorkingDirectoryData,
} from '@/graphql/types';

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({ data: undefined, loading: false }),
}));

const TOOL_GROUPS: BotToolGroupMetaData[] = [
  { key: 'control_plane', label: '平台控制面', description: '控制面能力说明', defaultEnabled: true, reserved: false },
  { key: 'knowledge_base', label: '工作区知识库', description: '知识库说明', defaultEnabled: true, reserved: false },
  { key: 'workflow_admin', label: '工作流管理', description: '工作流说明', defaultEnabled: true, reserved: false },
  { key: 'workgroup', label: '工作组', description: '工作组说明', defaultEnabled: true, reserved: false },
  { key: 'cloud_host', label: '云容器工作负载', description: '云容器说明', defaultEnabled: true, reserved: false },
  { key: 'valut', label: '密钥库名单', description: '密钥库说明', defaultEnabled: true, reserved: false },
  { key: 'custom_tools', label: '自定义工具', description: '自定义工具说明', defaultEnabled: true, reserved: false },
  { key: 'bot_memory', label: 'Bot 长期记忆', description: '记忆工具说明', defaultEnabled: false, reserved: false },
  { key: 'browser', label: '浏览器工具（预留）', description: '预留扩展位', defaultEnabled: false, reserved: true },
];

function controller(overrides: Partial<ControllerData> = {}): ControllerData {
  return {
    id: 'ctrl-1',
    name: '开发机',
    hostname: 'dev-host',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function directory(overrides: Partial<WorkingDirectoryData> = {}): WorkingDirectoryData {
  return {
    id: 'wd-1',
    userId: 'u-1',
    controllerId: 'ctrl-1',
    name: '主仓库',
    path: '/repo',
    isEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function model(overrides: Partial<ModelData> = {}): ModelData {
  return {
    id: 'model-global',
    providerId: null,
    provider: { id: 'provider-1', name: '平台供应商', type: 'OpenAI', isEnabled: true },
    name: '全局模型',
    isCustom: false,
    isEnabled: true,
    sortOrder: 0,
    contextLength: null,
    scope: 'global',
    workspaceId: null,
    createdAt: '2026-12-29T00:00:00Z',
    updatedAt: '2026-12-29T00:00:00Z',
    ...overrides,
  };
}

function baseProps(overrides: Partial<React.ComponentProps<typeof BotForm>> = {}) {
  return {
    mode: 'create' as const,
    toolGroups: TOOL_GROUPS,
    controllers: [controller()],
    workingDirectories: [directory()],
    models: [],
    harnessOptions: ['opencode'],
    modeOptions: [{ id: 'build', name: '构建模式' }],
    draftKey: 'bot-form-test-draft',
    onSubmit: vi.fn(),
    ...overrides,
  };
}

function fillRequired(name = '发布助手', slug = 'release-helper') {
  fireEvent.change(screen.getByTestId('bot-name-input'), { target: { value: name } });
  fireEvent.change(screen.getByTestId('bot-slug-input'), { target: { value: slug } });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('BotForm', () => {
  it('创建工作区 Bot：默认服务端托管并自动启用 bot_memory，工具组由元数据驱动', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<BotForm {...baseProps({ onSubmit })} />);

    expect(screen.getByTestId('bot-tool-groups')).toHaveTextContent('平台控制面');
    expect(screen.getByTestId('bot-tool-groups')).toHaveTextContent('预留扩展位');
    expect(screen.getByTestId('bot-tool-groups')).toHaveTextContent('预留');
    const botMemory = screen.getByTestId('bot-tool-group-bot_memory');
    expect(botMemory.querySelector('[role="checkbox"]')).toBeChecked();
    expect(botMemory.querySelector('[role="checkbox"]')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByTestId('bot-runtime-fixed')).toBeNull();

    fillRequired();
    fireEvent.click(screen.getByTestId('bot-form-submit'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      scope: 'WORKSPACE',
      slug: 'release-helper',
      name: '发布助手',
      description: null,
      avatar: null,
      soulMarkdown: '',
      runtimeMode: 'HOSTED',
      controllerId: null,
      workingDirectoryId: null,
      defaultHarnessKey: null,
      defaultModelId: null,
      defaultModeId: null,
      enabledToolGroups: [
        'control_plane',
        'knowledge_base',
        'workflow_admin',
        'workgroup',
        'cloud_host',
        'valut',
        'custom_tools',
        'bot_memory',
      ],
      autoDistillMemory: false,
      autoWakeCloudHost: false,
      repoWriteAcknowledged: false,
    });
  });

  it('短标识非法时内联提示且不提交，保留已填内容', async () => {
    const onSubmit = vi.fn();
    render(<BotForm {...baseProps({ onSubmit })} />);
    fillRequired('发布助手', 'Bad_Slug');
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(await screen.findByTestId('bot-slug-error')).toHaveTextContent('仅允许小写字母、数字与连字符');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByTestId('bot-name-input')).toHaveValue('发布助手');
  });

  it('创建项目 Bot：强提示 + 必选确认 + 在线控制器校验与 payload 强确认', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<BotForm {...baseProps({ onSubmit })} />);

    fireEvent.click(screen.getByRole('radio', { name: '项目 Bot' }));
    expect(screen.getByTestId('project-bot-warning')).toBeInTheDocument();
    expect(screen.getByTestId('bot-runtime-fixed')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /控制器运行/ })).toBeNull();
    expect(screen.getByTestId('bot-auto-wake-switch')).toBeInTheDocument();

    fillRequired('项目助手', 'project-helper');
    fireEvent.change(screen.getByTestId('bot-controller-select'), { target: { value: 'ctrl-1' } });
    fireEvent.change(screen.getByTestId('bot-working-directory-select'), { target: { value: 'wd-1' } });
    // 未勾选确认：提交禁用
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('project-bot-ack'));
    expect(screen.getByTestId('bot-form-submit')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('bot-form-submit'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const payload = onSubmit.mock.calls[0][0];
    expect(payload).toMatchObject({
      scope: 'PROJECT',
      slug: 'project-helper',
      runtimeMode: 'CONTROLLER',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      repoWriteAcknowledged: true,
      autoWakeCloudHost: false,
    });
    expect(payload.enabledToolGroups).not.toContain('bot_memory');
  });

  it('项目 Bot 绑定离线控制器时禁用提交并给出提示', () => {
    const offline = controller({ status: 'offline', name: '离线主机' });
    render(
      <BotForm
        {...baseProps({
          controllers: [offline],
          initialValues: { scope: 'PROJECT', controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' },
        })}
      />,
    );
    expect(screen.getByTestId('bot-controller-unavailable')).toHaveTextContent('控制器离线');
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
  });

  it('项目 Bot 绑定休眠云电脑时禁用提交并提示先启动云电脑', () => {
    const sleeping = controller({
      type: 'cloud',
      name: '云容器',
      cloudHost: {
        id: 'ch-1',
        controllerId: 'ctrl-1',
        name: '云容器',
        status: 'STOPPED',
        harnessTypes: [],
        activeSessionCount: 0,
      },
    });
    render(
      <BotForm
        {...baseProps({
          controllers: [sleeping],
          initialValues: { scope: 'PROJECT', controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' },
        })}
      />,
    );
    expect(screen.getByTestId('bot-controller-unavailable')).toHaveTextContent('云电脑');
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
  });

  it('编辑工作区 Bot：slug 只读；切换为控制器运行要求绑定并移除 bot_memory', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          onSubmit,
          initialValues: {
            id: 'bot-1',
            scope: 'WORKSPACE',
            slug: 'ops-bot',
            name: '运维助手',
            runtimeMode: 'HOSTED',
          },
        })}
      />,
    );
    expect(screen.getByTestId('bot-slug-input')).toBeDisabled();
    expect(screen.getByTestId('bot-slug-input')).toHaveValue('ops-bot');

    fireEvent.click(screen.getByRole('radio', { name: '控制器运行' }));
    // 未选控制器与工作目录：提交拦截
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(await screen.findByTestId('bot-controller-error')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('bot-controller-select'), { target: { value: 'ctrl-1' } });
    fireEvent.change(screen.getByTestId('bot-working-directory-select'), { target: { value: 'wd-1' } });
    fireEvent.click(screen.getByTestId('bot-form-submit'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const payload = onSubmit.mock.calls[0][0];
    expect(payload).toMatchObject({
      runtimeMode: 'CONTROLLER',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      soulMarkdown: '',
    });
    expect(payload.enabledToolGroups).not.toContain('bot_memory');
    expect(payload).not.toHaveProperty('slug');
    expect(payload).not.toHaveProperty('scope');
  });

  it('编辑项目 Bot：修改人设会重置确认并再次要求勾选，提交携带 repoWriteAcknowledged=true', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          onSubmit,
          draftKey: 'bot-form-edit-project',
          initialValues: {
            id: 'bot-p',
            scope: 'PROJECT',
            slug: 'proj-bot',
            name: '项目助手',
            runtimeMode: 'CONTROLLER',
            controllerId: 'ctrl-1',
            workingDirectoryId: 'wd-1',
            soulMarkdown: '旧人设',
            enabledToolGroups: ['control_plane'],
          },
        })}
      />,
    );
    // 未修改人设/绑定时不要求确认即可保存（不携带 soulMarkdown）
    expect(screen.getByTestId('bot-form-submit')).not.toBeDisabled();
    fireEvent.change(screen.getByTestId('bot-soul-input'), { target: { value: '新人设内容' } });
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('project-bot-ack'));
    expect(screen.getByTestId('bot-form-submit')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      soulMarkdown: '新人设内容',
      repoWriteAcknowledged: true,
    });
  });

  it('草稿持久化并保留输入（确认状态不持久化），保存失败映射中文错误', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('Bot slug already exists'));
    const { unmount } = render(<BotForm {...baseProps({ onSubmit, draftKey: 'draft-1' })} />);
    fireEvent.change(screen.getByTestId('bot-name-input'), { target: { value: '草稿名称' } });
    fireEvent.change(screen.getByTestId('bot-slug-input'), { target: { value: 'draft-bot' } });
    unmount();

    render(<BotForm {...baseProps({ onSubmit, draftKey: 'draft-1' })} />);
    expect(screen.getByTestId('bot-name-input')).toHaveValue('草稿名称');
    expect(screen.getByTestId('bot-slug-input')).toHaveValue('draft-bot');

    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(await screen.findByTestId('bot-form-error')).toHaveTextContent('短标识已被占用');
    expect(screen.getByTestId('bot-name-input')).toHaveValue('草稿名称');
  });

  it('只读态隐藏提交并展示只读提示', () => {
    render(<BotForm {...baseProps({ draftKey: 'draft-3', readOnly: true })} />);
    expect(screen.getByTestId('bot-form-readonly')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-form-submit')).toBeNull();
  });

  it('保存中禁用重复提交', async () => {
    let resolveSubmit: () => void = () => {};
    const onSubmit = vi.fn().mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    render(<BotForm {...baseProps({ onSubmit, draftKey: 'draft-4' })} />);
    fillRequired();
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
    expect(screen.getByTestId('bot-form-submit')).toHaveTextContent('保存中…');
    resolveSubmit();
    await waitFor(() => expect(screen.getByTestId('bot-form-submit')).not.toBeDisabled());
  });

  it('离线项目 Bot 编辑非绑定字段（名称/描述/开关/工具组）可保存，修改人设仍阻断', async () => {
    const offline = controller({ status: 'offline', name: '离线主机' });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          onSubmit,
          controllers: [offline],
          draftKey: 'offline-edit-draft',
          initialValues: {
            id: 'bot-offline',
            scope: 'PROJECT',
            slug: 'proj-bot',
            name: '项目助手',
            runtimeMode: 'CONTROLLER',
            controllerId: 'ctrl-1',
            workingDirectoryId: 'wd-1',
            soulMarkdown: '旧人设',
            enabledToolGroups: ['control_plane'],
          },
        })}
      />,
    );
    expect(screen.getByTestId('bot-controller-unavailable')).toHaveTextContent('控制器离线');
    expect(screen.getByTestId('bot-form-submit')).not.toBeDisabled();
    fireEvent.change(screen.getByTestId('bot-name-input'), { target: { value: '离线改名' } });
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      name: '离线改名',
      runtimeMode: 'CONTROLLER',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      repoWriteAcknowledged: false,
    });
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('soulMarkdown');

    // 修改人设需要仓库写入确认且离线阻断
    fireEvent.change(screen.getByTestId('bot-soul-input'), { target: { value: '新人设' } });
    fireEvent.click(screen.getByTestId('project-bot-ack'));
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
  });

  it('跨形态草稿隔离：工作区与项目 Bot 创建草稿 key 独立且恢复时清理不兼容字段', async () => {
    localStorage.setItem(
      'bot-form-draft:create:WORKSPACE:new',
      JSON.stringify({
        scope: 'WORKSPACE',
        slug: 'ws-draft',
        name: '工作区草稿',
        runtimeMode: 'HOSTED',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
        defaultHarnessKey: 'opencode',
        defaultModeId: 'build',
        enabledToolGroups: ['control_plane'],
      }),
    );
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <BotForm
        {...baseProps({
          onSubmit,
          draftKey: 'bot-form-draft:create:WORKSPACE:new',
          initialValues: { scope: 'WORKSPACE' },
        })}
      />,
    );
    expect(screen.getByTestId('bot-name-input')).toHaveValue('工作区草稿');
    expect(screen.queryByTestId('bot-controller-select')).toBeNull();
    const botMemory = screen.getByTestId('bot-tool-group-bot_memory');
    expect(botMemory.querySelector('[role="checkbox"]')).toBeChecked();
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      scope: 'WORKSPACE',
      runtimeMode: 'HOSTED',
      controllerId: null,
      workingDirectoryId: null,
      defaultHarnessKey: null,
      defaultModeId: null,
    });
    expect(onSubmit.mock.calls[0][0].enabledToolGroups).toContain('bot_memory');
    unmount();

    localStorage.setItem(
      'bot-form-draft:create:PROJECT:new',
      JSON.stringify({
        scope: 'PROJECT',
        slug: 'proj-draft',
        name: '项目草稿',
        runtimeMode: 'HOSTED',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
        enabledToolGroups: ['control_plane', 'bot_memory'],
        autoWakeCloudHost: true,
      }),
    );
    const onProjectSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          onSubmit: onProjectSubmit,
          draftKey: 'bot-form-draft:create:PROJECT:new',
          initialValues: { scope: 'PROJECT' },
        })}
      />,
    );
    expect(screen.getByTestId('bot-name-input')).toHaveValue('项目草稿');
    expect(screen.getByTestId('bot-runtime-fixed')).toBeInTheDocument();
    const projectBotMemory = screen.getByTestId('bot-tool-group-bot_memory');
    expect(projectBotMemory.querySelector('[role="checkbox"]')).not.toBeChecked();
    expect(screen.getByTestId('bot-form-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('project-bot-ack'));
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onProjectSubmit).toHaveBeenCalledTimes(1));
    expect(onProjectSubmit.mock.calls[0][0]).toMatchObject({
      scope: 'PROJECT',
      runtimeMode: 'CONTROLLER',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      repoWriteAcknowledged: true,
    });
    expect(onProjectSubmit.mock.calls[0][0].enabledToolGroups).not.toContain('bot_memory');
  });

  it('描述上限 2000 与头像格式/预设校验', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<BotForm {...baseProps({ onSubmit, draftKey: 'bounds-draft' })} />);
    fillRequired();
    fireEvent.change(screen.getByTestId('bot-description-input'), {
      target: { value: '描'.repeat(2000) },
    });
    fireEvent.click(screen.getByTestId('bot-avatar-preset-preset:bot'));
    expect(screen.getByTestId('bot-avatar-input')).toHaveValue('preset:bot');
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      description: '描'.repeat(2000),
      avatar: 'preset:bot',
    });

    onSubmit.mockClear();
    fireEvent.change(screen.getByTestId('bot-description-input'), {
      target: { value: '描'.repeat(2001) },
    });
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(await screen.findByTestId('bot-form-error')).toHaveTextContent('描述不能超过 2000');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('bot-description-input'), { target: { value: '正常描述' } });
    fireEvent.change(screen.getByTestId('bot-avatar-input'), { target: { value: 'ftp://bad-avatar' } });
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(await screen.findByTestId('bot-avatar-error')).toHaveTextContent('预设');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('bot-avatar-input'), {
      target: { value: 'https://example.com/avatar.png' },
    });
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].avatar).toBe('https://example.com/avatar.png');
  });

  it('恢复草稿时 draft.scope 与当前 scope 不一致：清理绑定/Harness/模式与自动唤醒等不兼容字段', async () => {
    localStorage.setItem(
      'bot-form-draft:create:WORKSPACE',
      JSON.stringify({
        scope: 'PROJECT',
        slug: 'poisoned',
        name: '污染草稿',
        runtimeMode: 'CONTROLLER',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
        defaultHarnessKey: 'opencode',
        defaultModeId: 'build',
        enabledToolGroups: ['control_plane', 'bot_memory'],
        autoWakeCloudHost: true,
      }),
    );
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          onSubmit,
          draftKey: 'bot-form-draft:create:WORKSPACE',
          initialValues: { scope: 'WORKSPACE' },
        })}
      />,
    );
    expect(screen.getByTestId('bot-name-input')).toHaveValue('污染草稿');
    expect(screen.queryByTestId('bot-controller-select')).toBeNull();
    expect(screen.queryByTestId('bot-auto-wake-switch')).toBeNull();
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      scope: 'WORKSPACE',
      runtimeMode: 'HOSTED',
      controllerId: null,
      workingDirectoryId: null,
      defaultHarnessKey: null,
      defaultModeId: null,
      autoWakeCloudHost: false,
    });
    expect(onSubmit.mock.calls[0][0].enabledToolGroups).toContain('bot_memory');
  });

  it('默认模型仅渲染传入候选并按服务端顺序展示，保留「使用默认模型」空选项', () => {
    const models = [
      model({ id: 'cand-global', name: '全局模型', scope: 'global' }),
      model({
        id: 'cand-user',
        name: '用户模型',
        scope: 'user',
        workspaceId: 'ws-1',
        providerId: 'provider-2',
        provider: { id: 'provider-2', name: '我的供应商', type: 'OpenAI', isEnabled: true },
        isCustom: true,
      }),
    ];
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          models,
          modelsLoading: false,
          modelsReady: true,
          initialValues: {
            id: 'bot-1',
            scope: 'WORKSPACE',
            name: '旧 Bot',
            runtimeMode: 'HOSTED',
            defaultModelId: 'legacy-model',
          },
        })}
      />,
    );
    const select = screen.getByTestId('bot-model-select') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      '使用默认模型',
      '全局模型',
      '用户模型',
    ]);
    expect(select.querySelector('option[value="legacy-model"]')).toBeNull();
  });

  it('无可用候选时展示空态提示，保留「使用默认模型」并可正常保存 null', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          onSubmit,
          models: [],
          modelsLoading: false,
          modelsReady: true,
          draftKey: 'empty-models-draft',
        })}
      />,
    );
    expect(screen.getByTestId('bot-model-empty')).toHaveTextContent(
      '当前工作区没有可用模型，请检查模型与供应商配置',
    );
    const select = screen.getByTestId('bot-model-select') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['使用默认模型']);
    expect(select).toHaveAttribute('aria-describedby', 'bot-model-empty-hint');
    fillRequired();
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultModelId: null });
  });

  it('模型候选未就绪（loading/error）时保留旧默认模型与草稿，不触发归一清空', async () => {
    const cases = [
      { modelsLoading: true, modelsReady: false, placeholder: '模型加载中…' },
      { modelsLoading: false, modelsReady: false, placeholder: '模型候选加载失败' },
    ];
    for (const item of cases) {
      localStorage.clear();
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const draftKey = `bot-form-draft:edit:WORKSPACE:not-ready-${String(item.modelsLoading)}`;
      const { unmount } = render(
        <BotForm
          {...baseProps({
            mode: 'edit',
            onSubmit,
            draftKey,
            models: [model({ id: 'cand-1', name: '可用模型' })],
            modelsLoading: item.modelsLoading,
            modelsReady: item.modelsReady,
            initialValues: {
              id: 'bot-1',
              scope: 'WORKSPACE',
              name: '旧 Bot',
              runtimeMode: 'HOSTED',
              defaultModelId: 'legacy-model',
            },
          })}
        />,
      );
      expect(screen.getByTestId('bot-model-select')).toHaveTextContent(item.placeholder);
      expect(screen.getByTestId('bot-model-select')).toBeDisabled();
      expect(screen.queryByTestId('bot-model-load-error')).toBeNull();
      expect(screen.queryByTestId('bot-model-retry')).toBeNull();
      expect(screen.queryByTestId('bot-model-unavailable-notice')).toBeNull();
      expect(localStorage.getItem(draftKey)).toContain('legacy-model');
      fireEvent.click(screen.getByTestId('bot-form-submit'));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultModelId: 'legacy-model' });
      unmount();
    }
  });

  it('候选加载完成后才判定旧默认模型不可用：提示并归一为空，保存提交 null 或新候选 id', async () => {
    const draftKey = 'bot-form-draft:edit:WORKSPACE:ready-normalize';
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const props = baseProps({
      mode: 'edit',
      onSubmit,
      draftKey,
      models: [model({ id: 'cand-1', name: '可用模型' })],
      modelsLoading: true,
      modelsReady: false,
      initialValues: {
        id: 'bot-1',
        scope: 'WORKSPACE',
        name: '旧 Bot',
        runtimeMode: 'HOSTED',
        defaultModelId: 'legacy-model',
      },
    });
    const { rerender } = render(<BotForm {...props} />);
    expect(screen.getByTestId('bot-model-select')).toHaveTextContent('模型加载中…');
    expect(screen.queryByTestId('bot-model-unavailable-notice')).toBeNull();
    expect(localStorage.getItem(draftKey)).toContain('legacy-model');

    rerender(<BotForm {...props} modelsLoading={false} modelsReady />);
    await waitFor(() =>
      expect(screen.getByTestId('bot-model-unavailable-notice')).toHaveTextContent(
        '当前默认模型已不可用，请重新选择可用的模型或改为「使用默认模型」',
      ),
    );
    expect(screen.getByTestId('bot-model-select')).toHaveValue('');
    expect(screen.getByTestId('bot-model-select')).toHaveAttribute(
      'aria-describedby',
      'bot-model-unavailable-hint',
    );
    await waitFor(() => expect(localStorage.getItem(draftKey)).toContain('"defaultModelId":""'));

    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultModelId: null });

    fireEvent.change(screen.getByTestId('bot-model-select'), { target: { value: 'cand-1' } });
    expect(screen.queryByTestId('bot-model-unavailable-notice')).toBeNull();
    expect(screen.getByTestId('bot-model-select')).not.toHaveAttribute('aria-describedby');
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][0]).toMatchObject({ defaultModelId: 'cand-1' });
  });

  it('草稿已持久化空 defaultModelId 后重新挂载编辑页仍提示旧默认模型不可用并提交 null', async () => {
    const draftKey = 'bot-form-draft:edit:WORKSPACE:empty-draft-remount';
    localStorage.setItem(
      draftKey,
      JSON.stringify({
        scope: 'WORKSPACE',
        slug: 'old-bot',
        name: '旧 Bot',
        runtimeMode: 'HOSTED',
        defaultModelId: '',
        enabledToolGroups: ['control_plane'],
      }),
    );
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          onSubmit,
          draftKey,
          models: [model({ id: 'cand-1', name: '可用模型' })],
          modelsLoading: false,
          modelsReady: true,
          initialValues: {
            id: 'bot-1',
            scope: 'WORKSPACE',
            slug: 'old-bot',
            name: '旧 Bot',
            runtimeMode: 'HOSTED',
            defaultModelId: 'legacy-model',
            enabledToolGroups: ['control_plane'],
          },
        })}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('bot-model-unavailable-notice')).toHaveTextContent(
        '当前默认模型已不可用，请重新选择可用的模型或改为「使用默认模型」',
      ),
    );
    expect(screen.getByTestId('bot-model-select')).toHaveValue('');
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultModelId: null });
  });

  it('服务端默认模型可用但草稿残留不可用 id 时不误报提示，并归一无效草稿值', async () => {
    const draftKey = 'bot-form-draft:edit:WORKSPACE:stale-invalid-draft';
    localStorage.setItem(
      draftKey,
      JSON.stringify({
        scope: 'WORKSPACE',
        slug: 'ops-bot',
        name: '运维助手',
        runtimeMode: 'HOSTED',
        defaultModelId: 'stale-model',
        enabledToolGroups: ['control_plane'],
      }),
    );
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          onSubmit,
          draftKey,
          models: [model({ id: 'cand-1', name: '可用模型' })],
          modelsLoading: false,
          modelsReady: true,
          initialValues: {
            id: 'bot-1',
            scope: 'WORKSPACE',
            slug: 'ops-bot',
            name: '运维助手',
            runtimeMode: 'HOSTED',
            defaultModelId: 'cand-1',
            enabledToolGroups: ['control_plane'],
          },
        })}
      />,
    );
    await waitFor(() => expect(localStorage.getItem(draftKey)).toContain('"defaultModelId":""'));
    expect(screen.queryByTestId('bot-model-unavailable-notice')).toBeNull();
    expect(screen.getByTestId('bot-model-select')).toHaveValue('');
    expect(
      screen.getByTestId('bot-model-select').getAttribute('aria-describedby') ?? '',
    ).not.toContain('bot-model-unavailable-hint');
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultModelId: null });
  });

  it('只读态展示不可用旧默认模型时改为联系管理员提示，不引导重新选择且无保存入口', async () => {
    render(
      <BotForm
        {...baseProps({
          mode: 'edit',
          readOnly: true,
          draftKey: 'bot-form-draft:edit:WORKSPACE:readonly-model',
          models: [model({ id: 'cand-1', name: '可用模型' })],
          modelsLoading: false,
          modelsReady: true,
          initialValues: {
            id: 'bot-1',
            scope: 'WORKSPACE',
            name: '旧 Bot',
            runtimeMode: 'HOSTED',
            defaultModelId: 'legacy-model',
          },
        })}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('bot-model-unavailable-notice')).toHaveTextContent(
        '当前默认模型已不可用，请联系工作区管理员调整',
      ),
    );
    expect(screen.getByTestId('bot-model-unavailable-notice')).not.toHaveTextContent('请重新选择');
    expect(screen.queryByTestId('bot-form-submit')).toBeNull();
  });

  it('保存返回 MODEL_UNAVAILABLE / model not found 时展示中文可读提示', async () => {
    const onSubmit = vi
      .fn()
      .mockRejectedValueOnce(new Error('MODEL_UNAVAILABLE'))
      .mockRejectedValueOnce(new Error('model not found'));
    render(
      <BotForm
        {...baseProps({ onSubmit, models: [model()], modelsReady: true, draftKey: 'save-model-error' })}
      />,
    );
    fillRequired();
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    expect(await screen.findByTestId('bot-form-error')).toHaveTextContent(
      '模型不可用，请检查模型配置后重试',
    );
    await waitFor(() => expect(screen.getByTestId('bot-form-submit')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('bot-form-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-form-error')).toHaveTextContent('模型不存在或无权访问'),
    );
  });
});
