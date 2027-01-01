import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BotFormPage from '../BotFormPage';

const { mockNavigate, mockParams, mockSearchParams, access } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockParams: { id: undefined as string | undefined },
  mockSearchParams: { value: 'WORKSPACE' },
  access: { readOnly: false },
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: mockParams.id }),
  useSearchParams: () => [new URLSearchParams(`scope=${mockSearchParams.value}`)],
  useNavigate: () => mockNavigate,
}));
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: access.readOnly }),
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

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockParams.id = undefined;
  mockSearchParams.value = 'WORKSPACE';
  access.readOnly = false;
  for (const key of Object.keys(queryState)) delete queryState[key];
  for (const key of Object.keys(mutationState)) delete mutationState[key];
  queryState.GetBotToolGroups = {
    data: {
      botToolGroups: [
        { key: 'control_plane', label: '平台控制面', description: '控制面', defaultEnabled: true, reserved: false },
        { key: 'knowledge_base', label: '工作区知识库', description: '知识库', defaultEnabled: true, reserved: false },
        { key: 'bot_memory', label: 'Bot 长期记忆', description: '记忆', defaultEnabled: false, reserved: false },
      ],
    },
  };
  queryState.GetControllers = { data: { controllers: [] } };
  queryState.GetVisibleWorkingDirectories = { data: { visibleWorkingDirectories: [] } };
  queryState.GetModels = { data: { models: [] } };
  queryState.GetBotModelCandidates = { data: { botModelCandidates: [] } };
  mutationState.CreateBot = vi.fn().mockResolvedValue({ data: { createBot: { id: 'bot-new' } } });
  mutationState.UpdateBot = vi.fn().mockResolvedValue({ data: { updateBot: { id: 'bot-1' } } });
});

describe('BotFormPage 路由 scope 变化重置表单', () => {
  it('searchParams scope 由 WORKSPACE 切到 PROJECT 时表单重挂载并同步 draftKey/scope', async () => {
    const { rerender } = render(<BotFormPage />);
    expect(screen.queryByTestId('project-bot-warning')).toBeNull();
    fireEvent.change(screen.getByTestId('bot-name-input'), { target: { value: '工作区草稿名' } });
    fireEvent.change(screen.getByTestId('bot-slug-input'), { target: { value: 'ws-draft' } });
    await waitFor(() =>
      expect(localStorage.getItem('bot-form-draft:create:WORKSPACE')).toContain('工作区草稿名'),
    );

    mockSearchParams.value = 'PROJECT';
    rerender(<BotFormPage />);
    // 表单已按新 scope 重建：渲染项目 Bot 强提示与固定控制器运行，旧输入不残留
    expect(screen.getByTestId('project-bot-warning')).toBeInTheDocument();
    expect(screen.getByTestId('bot-runtime-fixed')).toBeInTheDocument();
    expect(screen.getByTestId('bot-name-input')).toHaveValue('');
    expect(screen.getByTestId('bot-slug-input')).toHaveValue('');
    await waitFor(() => {
      const projectDraft = localStorage.getItem('bot-form-draft:create:PROJECT');
      expect(projectDraft).not.toBeNull();
      expect(projectDraft).toContain('"scope":"PROJECT"');
      expect(projectDraft).not.toContain('工作区草稿名');
    });
    const workspaceDraft = localStorage.getItem('bot-form-draft:create:WORKSPACE');
    expect(workspaceDraft).toContain('"scope":"WORKSPACE"');
    expect(workspaceDraft).toContain('工作区草稿名');
  });
});
