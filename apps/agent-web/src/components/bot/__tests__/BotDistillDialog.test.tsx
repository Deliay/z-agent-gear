import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BotDistillDialog from '../BotDistillDialog';
import type { BotData } from '@/graphql/types';

const mutationState = {
  fn: vi.fn(),
  loading: false,
};

function docName(doc: unknown): string {
  return (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value ?? 'unknown';
}

vi.mock('@apollo/client/react', () => ({
  useMutation: (doc: unknown) => {
    expect(docName(doc)).toBe('DistillBotMemory');
    return [mutationState.fn, { loading: mutationState.loading }];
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

const previewPayload = {
  proposalId: 'proposal-1',
  previewOnly: true,
  applied: false,
  target: 'WORKSPACE' as const,
  baseVersion: 2,
  proposedContentMarkdown: '旧记忆\n新增约定',
  diff: '@@ -1,1 +1,2 @@\n 旧记忆\n+新增约定',
  notice: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mutationState.loading = false;
  mutationState.fn.mockResolvedValue({ data: { distillBotMemory: previewPayload } });
});

describe('BotDistillDialog', () => {
  it('打开即生成预览（loading → Diff 渲染）并提供取消/确认', async () => {
    let resolvePreview: (value: unknown) => void = () => {};
    mutationState.fn.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePreview = resolve;
      }),
    );
    const onOpenChange = vi.fn();
    render(
      <BotDistillDialog open onOpenChange={onOpenChange} sessionId="sess-1" bot={bot()} />,
    );

    expect(screen.getByTestId('bot-distill-loading')).toHaveTextContent('正在生成记忆差异预览');
    expect(mutationState.fn).toHaveBeenCalledWith({
      variables: { sessionId: 'sess-1', botId: 'bot-1', previewOnly: true },
    });

    resolvePreview({ data: { distillBotMemory: previewPayload } });
    expect(await screen.findByTestId('bot-distill-preview')).toBeInTheDocument();
    expect(screen.getByTestId('unified-diff-view')).toBeInTheDocument();
    expect(screen.getByTestId('bot-distill-preview')).toHaveTextContent('旧记忆');
    expect(screen.queryByTestId('bot-distill-regenerate')).toBeNull();

    fireEvent.click(screen.getByTestId('bot-distill-cancel'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mutationState.fn).toHaveBeenCalledTimes(1);
  });

  it('确认保存携带 proposalId 与 summary，成功后展示完成态并回调', async () => {
    mutationState.fn
      .mockResolvedValueOnce({ data: { distillBotMemory: previewPayload } })
      .mockResolvedValueOnce({
        data: {
          distillBotMemory: {
            ...previewPayload,
            previewOnly: false,
            applied: true,
            notice: '已写入 .zag/bots/ops-bot/MEMORY.md，请视需要自行提交到 Git',
          },
        },
      });
    const onApplied = vi.fn();
    render(
      <BotDistillDialog
        open
        onOpenChange={vi.fn()}
        sessionId="sess-1"
        bot={bot({ scope: 'PROJECT', slug: 'ops-bot', controllerOnline: true, runtimeMode: 'CONTROLLER' })}
        onApplied={onApplied}
      />,
    );
    expect(await screen.findByTestId('bot-distill-preview')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('bot-distill-summary'), {
      target: { value: '沉淀排错经验' },
    });
    fireEvent.click(screen.getByTestId('bot-distill-confirm'));

    await waitFor(() =>
      expect(mutationState.fn).toHaveBeenLastCalledWith({
        variables: {
          sessionId: 'sess-1',
          botId: 'bot-1',
          previewOnly: false,
          proposalId: 'proposal-1',
          summary: '沉淀排错经验',
        },
      }),
    );
    expect(await screen.findByTestId('bot-distill-success')).toHaveTextContent(
      '已写入 .zag/bots/ops-bot/MEMORY.md，请视需要自行提交到 Git',
    );
    expect(onApplied).toHaveBeenCalledWith(
      expect.objectContaining({ applied: true, previewOnly: false }),
    );
  });

  it('应用失败（预览过期）保留预览与弹窗，并可重新生成预览', async () => {
    mutationState.fn
      .mockResolvedValueOnce({ data: { distillBotMemory: previewPayload } })
      .mockRejectedValueOnce(new Error('distill proposal expired'));
    render(
      <BotDistillDialog open onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />,
    );
    expect(await screen.findByTestId('bot-distill-preview')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bot-distill-confirm'));
    expect(await screen.findByTestId('bot-distill-error')).toHaveTextContent('重新生成预览');
    // 弹窗未关闭、预览内容未丢弃
    expect(screen.getByTestId('bot-distill-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('unified-diff-view')).toBeInTheDocument();

    mutationState.fn.mockResolvedValueOnce({ data: { distillBotMemory: previewPayload } });
    fireEvent.click(screen.getByTestId('bot-distill-regenerate'));
    await waitFor(() => expect(mutationState.fn).toHaveBeenCalledTimes(3));
  });

  it('预览生成失败展示可读中文错误且不写入', async () => {
    mutationState.fn.mockRejectedValueOnce(new Error('INSUFFICIENT_BALANCE'));
    render(
      <BotDistillDialog open onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />,
    );
    expect(await screen.findByTestId('bot-distill-error')).toHaveTextContent('余额不足');
    expect(mutationState.fn).toHaveBeenCalledTimes(1);
  });

  it('关闭/重开竞态：旧 preview 请求晚返回不覆盖新预览', async () => {
    let resolveOld: (value: unknown) => void = () => {};
    let resolveNew: (value: unknown) => void = () => {};
    mutationState.fn
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveNew = resolve;
        }),
      );
    const { rerender } = render(
      <BotDistillDialog open onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />,
    );
    rerender(<BotDistillDialog open={false} onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />);
    rerender(<BotDistillDialog open onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />);
    expect(mutationState.fn).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('bot-distill-loading')).toBeInTheDocument();

    resolveOld({
      data: {
        distillBotMemory: {
          ...previewPayload,
          proposalId: 'old-proposal',
          proposedContentMarkdown: '旧预览',
          diff: '@@ -1,1 +1,2 @@\n 旧\n+旧预览',
        },
      },
    });
    // 旧请求返回被忽略：仍停留在新请求加载态
    expect(screen.getByTestId('bot-distill-loading')).toBeInTheDocument();
    expect(screen.queryByText('旧预览')).toBeNull();

    resolveNew({
      data: {
        distillBotMemory: {
          ...previewPayload,
          proposalId: 'new-proposal',
          proposedContentMarkdown: '新预览',
          diff: '@@ -1,1 +1,2 @@\n 旧\n+新预览',
        },
      },
    });
    const previews = await screen.findAllByText('新预览');
    expect(previews.length).toBeGreaterThan(0);
    expect(previews.every((node) => node.textContent?.includes('新预览'))).toBe(true);
    expect(screen.queryByText('旧预览')).toBeNull();
  });

  it.each([
    ['MEMORY_VERSION_CONFLICT', '记忆已被更新，请刷新后重试'],
    ['sha256_mismatch', '记忆文件已被修改，请刷新后重试'],
  ])('应用冲突（%s）展示可读错误与「重新生成预览」并可重新请求预览', async (code, mapped) => {
    mutationState.fn
      .mockResolvedValueOnce({ data: { distillBotMemory: previewPayload } })
      .mockRejectedValueOnce(new Error(code))
      .mockResolvedValueOnce({
        data: {
          distillBotMemory: { ...previewPayload, proposalId: 'proposal-2', proposedContentMarkdown: '再生预览' },
        },
      });
    render(<BotDistillDialog open onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />);
    await expect(screen.findByTestId('bot-distill-preview')).resolves.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bot-distill-confirm'));
    expect(await screen.findByTestId('bot-distill-error')).toHaveTextContent(mapped);
    expect(screen.getByTestId('bot-distill-preview')).toBeInTheDocument();
    const regenerate = screen.getByTestId('bot-distill-regenerate');
    fireEvent.click(regenerate);
    await waitFor(() =>
      expect(mutationState.fn).toHaveBeenLastCalledWith({
        variables: { sessionId: 'sess-1', botId: 'bot-1', previewOnly: true },
      }),
    );
    expect(mutationState.fn).toHaveBeenCalledTimes(3);
  });
});
