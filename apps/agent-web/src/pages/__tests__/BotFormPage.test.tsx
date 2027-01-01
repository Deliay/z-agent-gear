import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BotFormPage from '../BotFormPage';
import type { BotData, ModelData } from '@/graphql/types';

const { mockNavigate, mockParams, mockSearchParams, access, capturedForm } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockParams: { id: undefined as string | undefined },
  mockSearchParams: { value: 'WORKSPACE' },
  access: { readOnly: false },
  capturedForm: { props: null as null | Record<string, unknown> },
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: mockParams.id }),
  useSearchParams: () => [new URLSearchParams(`scope=${mockSearchParams.value}`)],
  useNavigate: () => mockNavigate,
}));
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: access.readOnly }),
}));
vi.mock('@/components/bot/BotForm', () => ({
  default: (props: Record<string, unknown>) => {
    capturedForm.props = props;
    return <div data-testid="bot-form-stub" />;
  },
}));

const queryState: Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn> }> = {};
const mutationState: Record<string, ReturnType<typeof vi.fn>> = {};
function docName(doc: unknown): string {
  return (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value ?? 'unknown';
}
vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown) => {
    const state = queryState[docName(doc)] ?? {};
    return {
      data: state.data,
      loading: state.loading ?? false,
      error: state.error,
      refetch: state.refetch ?? vi.fn().mockResolvedValue({}),
    };
  },
  useMutation: (doc: unknown) => [mutationState[docName(doc)] ?? vi.fn(), { loading: false }],
}));

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot',
    name: '运维助手',
    description: '管家',
    avatar: null,
    soulMarkdown: '人设',
    runtimeMode: 'HOSTED',
    controllerId: null,
    workingDirectoryId: null,
    controllerName: null,
    workingDirectoryName: null,
    controllerOnline: null,
    soulSyncedAt: null,
    memorySyncedAt: null,
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: ['control_plane'],
    autoDistillMemory: true,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    ...overrides,
  };
}

function candidateModel(overrides: Partial<ModelData> = {}): ModelData {
  return {
    id: 'model-1',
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

beforeEach(() => {
  vi.clearAllMocks();
  mockParams.id = undefined;
  mockSearchParams.value = 'WORKSPACE';
  access.readOnly = false;
  capturedForm.props = null;
  for (const key of Object.keys(queryState)) delete queryState[key];
  for (const key of Object.keys(mutationState)) delete mutationState[key];
  queryState.GetBotToolGroups = {
    data: { botToolGroups: [{ key: 'control_plane', label: '平台控制面', description: '说明', defaultEnabled: true, reserved: false }] },
  };
  queryState.GetControllers = { data: { controllers: [] } };
  queryState.GetVisibleWorkingDirectories = { data: { visibleWorkingDirectories: [] } };
  queryState.GetModels = { data: { models: [] } };
  queryState.GetBotModelCandidates = { data: { botModelCandidates: [] } };
  mutationState.CreateBot = vi.fn().mockResolvedValue({ data: { createBot: { id: 'bot-new' } } });
  mutationState.UpdateBot = vi.fn().mockResolvedValue({ data: { updateBot: { id: 'bot-1' } } });
});

describe('BotFormPage', () => {
  it('创建模式按 query scope 预填并提交 createBot 后跳转详情', async () => {
    mockSearchParams.value = 'PROJECT';
    render(<BotFormPage />);
    await waitFor(() => expect(capturedForm.props).not.toBeNull());
    expect(capturedForm.props?.mode).toBe('create');
    expect(capturedForm.props?.initialValues).toMatchObject({ scope: 'PROJECT' });
    expect(capturedForm.props?.draftKey).toBe('bot-form-draft:create:PROJECT');
    await (capturedForm.props?.onSubmit as (input: unknown) => Promise<void>)({
      scope: 'PROJECT',
      slug: 'p',
      name: 'n',
      repoWriteAcknowledged: true,
    });
    expect(mutationState.CreateBot).toHaveBeenCalledWith({
      variables: { input: { scope: 'PROJECT', slug: 'p', name: 'n', repoWriteAcknowledged: true } },
      refetchQueries: expect.any(Array),
    });
    expect(mockNavigate).toHaveBeenCalledWith('/bots/bot-new');
  });

  it('编辑模式加载 bot(id) 并提交 updateBot 后返回详情', async () => {
    mockParams.id = 'bot-1';
    queryState.GetBot = {
      data: { bot: bot() },
      loading: false,
    };
    render(<BotFormPage />);
    await waitFor(() => expect(capturedForm.props).not.toBeNull());
    expect(capturedForm.props?.mode).toBe('edit');
    expect(capturedForm.props?.initialValues).toMatchObject({
      id: 'bot-1',
      slug: 'ops-bot',
      soulMarkdown: '人设',
      enabledToolGroups: ['control_plane'],
    });
    expect(capturedForm.props?.draftKey).toBe('bot-form-draft:edit:WORKSPACE:bot-1');
    await (capturedForm.props?.onSubmit as (input: unknown) => Promise<void>)({
      name: '新名称',
      soulMarkdown: '新人设',
      repoWriteAcknowledged: false,
    });
    expect(mutationState.UpdateBot).toHaveBeenCalledWith({
      variables: { id: 'bot-1', input: { name: '新名称', soulMarkdown: '新人设', repoWriteAcknowledged: false } },
      refetchQueries: expect.any(Array),
    });
    expect(mockNavigate).toHaveBeenCalledWith('/bots/bot-1');
  });

  it('编辑加载失败/不存在展示友好错误且不泄露存在性', () => {
    mockParams.id = 'missing';
    queryState.GetBot = { data: { bot: null }, loading: false };
    render(<BotFormPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('Bot 不存在或无权访问');
  });

  it('只读态透传 readOnly 给表单且加载分支使用 loading && !data', () => {
    mockParams.id = 'bot-1';
    access.readOnly = true;
    queryState.GetBot = { data: undefined, loading: true };
    render(<BotFormPage />);
    expect(screen.getByText('加载中…')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-form-stub')).toBeNull();
  });

  it('工具组元数据加载失败：展示可读错误与重试，且不渲染可提交表单（避免空默认工具组提交）', () => {
    const refetchToolGroups = vi.fn().mockResolvedValue({});
    queryState.GetBotToolGroups = {
      data: undefined,
      loading: false,
      error: new Error('boom'),
      refetch: refetchToolGroups,
    };
    render(<BotFormPage />);
    expect(screen.getByTestId('bot-form-tool-groups-error')).toHaveTextContent('工具组配置加载失败');
    expect(screen.queryByTestId('bot-form-stub')).toBeNull();
    fireEvent.click(screen.getByTestId('bot-form-tool-groups-retry'));
    expect(refetchToolGroups).toHaveBeenCalled();
  });

  it('默认模型候选通过 botModelCandidates 查询并按服务端顺序透传给表单', async () => {
    const refetchModels = vi.fn().mockResolvedValue({});
    const candidates = [
      candidateModel({ id: 'cand-global', name: '全局模型' }),
      candidateModel({
        id: 'cand-user',
        name: '用户模型',
        scope: 'user',
        workspaceId: 'ws-1',
        providerId: 'provider-2',
        provider: { id: 'provider-2', name: '我的供应商', type: 'OpenAI', isEnabled: true },
        isCustom: true,
      }),
    ];
    queryState.GetBotModelCandidates = {
      data: { botModelCandidates: candidates },
      loading: false,
      refetch: refetchModels,
    };
    render(<BotFormPage />);
    await waitFor(() => expect(capturedForm.props).not.toBeNull());
    expect(capturedForm.props?.models).toEqual(candidates);
    expect(capturedForm.props?.modelsLoading).toBe(false);
    expect(capturedForm.props?.modelsReady).toBe(true);
    expect(capturedForm.props).not.toHaveProperty('onRetryModels');
  });

  it('模型候选加载中时 modelsLoading=true、modelsReady=false，且保留表单渲染', async () => {
    const candidates = [candidateModel()];
    queryState.GetBotModelCandidates = {
      data: { botModelCandidates: candidates },
      loading: true,
    };
    render(<BotFormPage />);
    await waitFor(() => expect(capturedForm.props).not.toBeNull());
    expect(capturedForm.props?.models).toEqual(candidates);
    expect(capturedForm.props?.modelsLoading).toBe(true);
    expect(capturedForm.props?.modelsReady).toBe(false);
  });

  it('编辑态旧 defaultModelId 交由表单在候选就绪后归一，不提前改写初始值', async () => {
    mockParams.id = 'bot-1';
    queryState.GetBot = {
      data: { bot: bot({ defaultModelId: 'legacy-model' }) },
      loading: false,
    };
    queryState.GetBotModelCandidates = {
      data: { botModelCandidates: [candidateModel({ id: 'cand-1', name: '可用模型' })] },
      loading: false,
    };
    render(<BotFormPage />);
    await waitFor(() => expect(capturedForm.props).not.toBeNull());
    expect(capturedForm.props?.initialValues).toMatchObject({ defaultModelId: 'legacy-model' });
    expect(capturedForm.props?.modelsReady).toBe(true);
    expect(capturedForm.props?.models).toHaveLength(1);
  });

  it('控制器/工作目录/模型候选查询失败时展示内联错误提示与重试入口', () => {
    const refetchControllers = vi.fn().mockResolvedValue({});
    const refetchDirs = vi.fn().mockResolvedValue({});
    const refetchModels = vi.fn().mockResolvedValue({});
    queryState.GetControllers = { data: undefined, error: new Error('c'), refetch: refetchControllers };
    queryState.GetVisibleWorkingDirectories = { data: undefined, error: new Error('d'), refetch: refetchDirs };
    queryState.GetBotModelCandidates = {
      data: undefined,
      loading: false,
      error: new Error('m'),
      refetch: refetchModels,
    };
    render(<BotFormPage />);
    const notice = screen.getByTestId('bot-form-metadata-errors');
    expect(notice).toHaveTextContent('控制器列表加载失败');
    expect(notice).toHaveTextContent('工作目录列表加载失败');
    expect(notice).toHaveTextContent('模型候选加载失败，可稍后重试选择默认模型');
    expect(notice.querySelectorAll('button')).toHaveLength(3);
    expect(capturedForm.props?.modelsLoading).toBe(false);
    expect(capturedForm.props?.modelsReady).toBe(false);
    expect(capturedForm.props?.models).toEqual([]);
    expect(capturedForm.props).not.toHaveProperty('onRetryModels');
    fireEvent.click(notice.querySelectorAll('button')[0]);
    fireEvent.click(notice.querySelectorAll('button')[1]);
    fireEvent.click(notice.querySelectorAll('button')[2]);
    expect(refetchControllers).toHaveBeenCalled();
    expect(refetchDirs).toHaveBeenCalled();
    expect(refetchModels).toHaveBeenCalled();
  });

  it('仅模型候选查询失败时页面内联错误条只展示一处文案与一个重试入口', () => {
    const refetchModels = vi.fn().mockResolvedValue({});
    queryState.GetBotModelCandidates = {
      data: undefined,
      loading: false,
      error: new Error('m'),
      refetch: refetchModels,
    };
    render(<BotFormPage />);
    const notice = screen.getByTestId('bot-form-metadata-errors');
    expect(notice).toHaveTextContent('模型候选加载失败，可稍后重试选择默认模型');
    expect(notice.querySelectorAll('button')).toHaveLength(1);
    expect(capturedForm.props?.modelsReady).toBe(false);
    fireEvent.click(notice.querySelector('button') as HTMLButtonElement);
    expect(refetchModels).toHaveBeenCalledTimes(1);
  });
});
