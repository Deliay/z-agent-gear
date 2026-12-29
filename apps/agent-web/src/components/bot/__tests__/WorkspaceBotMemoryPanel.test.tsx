import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WorkspaceBotMemoryPanel from '../WorkspaceBotMemoryPanel';
import type {
  BotData,
  WorkspaceBotMemoryEventData,
} from '@/graphql/types';

const { mockToast } = vi.hoisted(() => ({
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: mockToast }));

const queryState: Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn>; fetchMore?: ReturnType<typeof vi.fn> }> = {};
const mutationState: Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }> = {};

function docName(doc: unknown): string {
  return (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value ?? 'unknown';
}

vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown) => {
    const name = docName(doc);
    const state = queryState[name] ?? {};
    return {
      data: state.data,
      loading: state.loading ?? false,
      error: state.error,
      refetch: state.refetch ?? vi.fn(),
      fetchMore: state.fetchMore ?? vi.fn(),
    };
  },
  useMutation: (doc: unknown) => {
    const name = docName(doc);
    const state = mutationState[name] ?? { fn: vi.fn(), loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot',
    name: '运维助手',
    description: null,
    avatar: null,
    soulMarkdown: '',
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
    enabledToolGroups: [],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    ...overrides,
  };
}

function event(overrides: Partial<WorkspaceBotMemoryEventData> = {}): WorkspaceBotMemoryEventData {
  return {
    id: 'ev-1',
    botId: 'bot-1',
    version: 1,
    action: 'CREATE',
    contentMarkdown: '',
    actorName: '张三',
    summary: null,
    sourceSessionId: null,
    createdAt: '2026-12-24T01:00:00Z',
    ...overrides,
  };
}

function setup(data: { version?: number; content?: string; events?: WorkspaceBotMemoryEventData[] } = {}) {
  queryState.GetWorkspaceBotMemory = {
    data: {
      workspaceBotMemory: {
        botId: 'bot-1',
        contentMarkdown: data?.content ?? '旧记忆',
        version: data?.version ?? 2,
        updatedAt: '2026-12-24T02:00:00Z',
      },
    },
    refetch: vi.fn().mockResolvedValue({}),
  };
  queryState.GetWorkspaceBotMemoryEvents = {
    data: {
      workspaceBotMemoryEvents: data?.events ?? [
        event({ id: 'ev-2', version: 2, action: 'UPDATE', contentMarkdown: '旧记忆', actorName: '李四', summary: '补充约定' }),
        event({ id: 'ev-1', version: 1, action: 'CREATE', contentMarkdown: '', actorName: '张三' }),
      ],
    },
    refetch: vi.fn().mockResolvedValue({}),
    fetchMore: vi.fn().mockResolvedValue({ data: { workspaceBotMemoryEvents: [] } }),
  };
  mutationState.UpdateWorkspaceBotMemory = {
    fn: vi.fn().mockResolvedValue({
      data: {
        updateWorkspaceBotMemory: {
          botId: 'bot-1',
          contentMarkdown: '新记忆',
          version: 3,
          updatedAt: '2026-12-24T03:00:00Z',
        },
      },
    }),
    loading: false,
  };
  mutationState.RevertWorkspaceBotMemory = {
    fn: vi.fn().mockResolvedValue({
      data: {
        revertWorkspaceBotMemory: {
          botId: 'bot-1',
          contentMarkdown: '',
          version: 4,
          updatedAt: '2026-12-24T04:00:00Z',
        },
      },
    }),
    loading: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(queryState)) delete queryState[key];
  for (const key of Object.keys(mutationState)) delete mutationState[key];
});

describe('WorkspaceBotMemoryPanel', () => {
  it('展示当前版本/内容；保存携带 expectedVersion 与摘要并刷新版本历史', async () => {
    setup();
    render(<WorkspaceBotMemoryPanel bot={bot()} />);

    expect(screen.getByTestId('memory-version')).toHaveTextContent('v2');
    expect(screen.getByTestId('memory-editor')).toHaveValue('旧记忆');

    fireEvent.change(screen.getByTestId('memory-editor'), { target: { value: '新记忆' } });
    fireEvent.change(screen.getByTestId('memory-summary-input'), { target: { value: '补充发布约定' } });
    fireEvent.click(screen.getByTestId('memory-save-button'));

    await waitFor(() =>
      expect(mutationState.UpdateWorkspaceBotMemory.fn).toHaveBeenCalledWith({
        variables: {
          botId: 'bot-1',
          contentMarkdown: '新记忆',
          summary: '补充发布约定',
          expectedVersion: 2,
        },
      }),
    );
    expect(queryState.GetWorkspaceBotMemory.refetch).toHaveBeenCalled();
    expect(queryState.GetWorkspaceBotMemoryEvents.refetch).toHaveBeenCalled();
    expect(mockToast.success).toHaveBeenCalledWith('记忆已保存');
  });

  it('CAS 冲突提示刷新并保留未保存草稿', async () => {
    setup();
    mutationState.UpdateWorkspaceBotMemory.fn.mockRejectedValue(new Error('MEMORY_VERSION_CONFLICT'));
    render(<WorkspaceBotMemoryPanel bot={bot()} />);

    fireEvent.change(screen.getByTestId('memory-editor'), { target: { value: '未保存草稿' } });
    fireEvent.click(screen.getByTestId('memory-save-button'));

    expect(await screen.findByTestId('memory-conflict')).toHaveTextContent('记忆已被更新，请刷新后重试');
    expect(screen.getByTestId('memory-editor')).toHaveValue('未保存草稿');

    // 模拟服务端已更新到 v3，刷新后仍保留草稿
    queryState.GetWorkspaceBotMemory.data = {
      workspaceBotMemory: {
        botId: 'bot-1',
        contentMarkdown: '他人修改',
        version: 3,
        updatedAt: '2026-12-24T05:00:00Z',
      },
    };
    fireEvent.click(screen.getByTestId('memory-refresh-button'));
    await waitFor(() => expect(queryState.GetWorkspaceBotMemory.refetch).toHaveBeenCalled());
    expect(screen.getByTestId('memory-editor')).toHaveValue('未保存草稿');
  });

  it('超过 200000 字符禁止保存并提示上限', () => {
    setup();
    render(<WorkspaceBotMemoryPanel bot={bot()} />);
    fireEvent.change(screen.getByTestId('memory-editor'), {
      target: { value: 'a'.repeat(200001) },
    });
    expect(screen.getByTestId('memory-char-count')).toHaveTextContent('200001 / 200000');
    expect(screen.getByTestId('memory-save-button')).toBeDisabled();
    expect(screen.getByText('记忆正文超过 200,000 字符上限')).toBeInTheDocument();
  });

  it('版本历史展示动作/操作者/摘要，查看对比渲染 Diff，回滚需二次确认', async () => {
    setup();
    render(<WorkspaceBotMemoryPanel bot={bot()} />);

    expect(screen.getByTestId('memory-event-2')).toHaveTextContent('编辑');
    expect(screen.getByTestId('memory-event-2')).toHaveTextContent('李四');
    expect(screen.getByTestId('memory-event-2')).toHaveTextContent('补充约定');
    expect(screen.getByTestId('memory-event-2')).toHaveTextContent('v2');
    expect(screen.getByTestId('memory-event-1')).toHaveTextContent('创建');

    fireEvent.click(screen.getByTestId('memory-event-view-1'));
    expect(screen.getByTestId('memory-version-diff')).toHaveTextContent('版本 v1 → 当前 v2');
    expect(screen.getByTestId('diff-view')).toBeInTheDocument();

    // 当前版本不可回滚，历史版本可回滚并二次确认
    expect(screen.getByTestId('memory-event-rollback-2')).toBeDisabled();
    fireEvent.click(screen.getByTestId('memory-event-rollback-1'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('回滚到版本 v1？');
    fireEvent.click(screen.getByRole('button', { name: '确认回滚' }));

    await waitFor(() =>
      expect(mutationState.RevertWorkspaceBotMemory.fn).toHaveBeenCalledWith({
        variables: { botId: 'bot-1', targetVersion: 1 },
      }),
    );
    expect(mockToast.success).toHaveBeenCalledWith('已回滚到版本 v1');
  });

  it('历史分页按 before 游标加载更多', async () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      event({ id: `ev-${20 - index}`, version: 20 - index, action: 'UPDATE' }),
    );
    setup({ events });
    queryState.GetWorkspaceBotMemoryEvents.fetchMore = vi.fn().mockResolvedValue({
      data: { workspaceBotMemoryEvents: [event({ id: 'ev-old', version: 0 })] },
    });
    render(<WorkspaceBotMemoryPanel bot={bot()} />);

    fireEvent.click(screen.getByTestId('memory-history-load-more'));
    await waitFor(() =>
      expect(queryState.GetWorkspaceBotMemoryEvents.fetchMore).toHaveBeenCalledWith({
        variables: { botId: 'bot-1', limit: 20, before: 'ev-1' },
      }),
    );
    expect(await screen.findByTestId('memory-event-0')).toBeInTheDocument();
  });

  it('只读态隐藏编辑/回滚操作并展示只读提示', () => {
    setup();
    render(<WorkspaceBotMemoryPanel bot={bot()} readOnly />);
    expect(screen.getByTestId('memory-readonly-notice')).toHaveTextContent('只读');
    expect(screen.queryByTestId('memory-save-button')).toBeNull();
    expect(screen.queryByTestId('memory-event-rollback-2')).toBeNull();
    expect(screen.getByTestId('memory-editor')).toHaveAttribute('readonly');
  });

  it('末页不足 20 条后隐藏加载更多且不以同一 before 重复请求', async () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      event({ id: `ev-${20 - index}`, version: 20 - index, action: 'UPDATE' }),
    );
    setup({ events });
    queryState.GetWorkspaceBotMemoryEvents.fetchMore = vi.fn().mockResolvedValue({
      data: { workspaceBotMemoryEvents: [event({ id: 'ev-tail', version: 0 })] },
    });
    render(<WorkspaceBotMemoryPanel bot={bot()} />);
    expect(screen.getByTestId('memory-history-load-more')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('memory-history-load-more'));
    await waitFor(() => expect(queryState.GetWorkspaceBotMemoryEvents.fetchMore).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('memory-event-0')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('memory-history-load-more')).toBeNull());
    expect(queryState.GetWorkspaceBotMemoryEvents.fetchMore).toHaveBeenCalledTimes(1);
  });

  it('脏草稿 + 回滚成功：立即同步目标版本内容并清除脏标记', async () => {
    setup();
    mutationState.RevertWorkspaceBotMemory.fn.mockResolvedValue({
      data: {
        revertWorkspaceBotMemory: {
          botId: 'bot-1',
          contentMarkdown: '回滚目标内容',
          version: 4,
          updatedAt: '2026-12-24T04:00:00Z',
        },
      },
    });
    render(<WorkspaceBotMemoryPanel bot={bot()} />);
    fireEvent.change(screen.getByTestId('memory-editor'), { target: { value: '未保存草稿' } });
    fireEvent.click(screen.getByTestId('memory-event-rollback-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认回滚' }));
    await waitFor(() =>
      expect(mutationState.RevertWorkspaceBotMemory.fn).toHaveBeenCalledWith({
        variables: { botId: 'bot-1', targetVersion: 1 },
      }),
    );
    expect(screen.getByTestId('memory-editor')).toHaveValue('回滚目标内容');
  });

  it('脏草稿 + 回滚失败：展示可读错误并保留草稿与脏标记（刷新不覆盖）', async () => {
    setup();
    mutationState.RevertWorkspaceBotMemory.fn.mockRejectedValue(new Error('CONTROLLER_OFFLINE'));
    render(<WorkspaceBotMemoryPanel bot={bot()} />);
    fireEvent.change(screen.getByTestId('memory-editor'), { target: { value: '未保存草稿' } });
    fireEvent.click(screen.getByTestId('memory-event-rollback-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认回滚' }));
    expect(await screen.findByTestId('memory-action-error')).toHaveTextContent(
      '控制器离线，请启动控制器后重试',
    );
    expect(screen.getByTestId('memory-editor')).toHaveValue('未保存草稿');

    // 模拟服务端版本更新触发渲染：脏草稿不得被静默覆盖
    queryState.GetWorkspaceBotMemory.data = {
      workspaceBotMemory: {
        botId: 'bot-1',
        contentMarkdown: '服务端新内容',
        version: 5,
        updatedAt: '2026-12-24T06:00:00Z',
      },
    };
    fireEvent.click(screen.getByTestId('memory-event-view-2'));
    expect(screen.getByTestId('memory-editor')).toHaveValue('未保存草稿');
  });
});
