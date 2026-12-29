import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import WorkspaceBotMemoryPanel from '../WorkspaceBotMemoryPanel';
import ProjectBotMemoryPanel from '../ProjectBotMemoryPanel';
import type { BotData } from '@/graphql/types';

const queryState: Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn>; fetchMore?: ReturnType<typeof vi.fn> }> = {};
const mutationState: Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }> = {};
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
      refetch: state.refetch ?? vi.fn(),
      fetchMore: state.fetchMore ?? vi.fn(),
    };
  },
  useMutation: (doc: unknown) => {
    const state = mutationState[docName(doc)] ?? { fn: vi.fn(), loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => vi.fn() };
});

const longText = `${'超长记忆内容'.repeat(80)}https://example.com/${'very-long-path-without-spaces/'.repeat(12)}`;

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

beforeEach(async () => {
  await setViewport('MOBILE_NARROW');
  for (const key of Object.keys(queryState)) delete queryState[key];
  for (const key of Object.keys(mutationState)) delete mutationState[key];
  queryState.GetWorkspaceBotMemory = {
    data: {
      workspaceBotMemory: {
        botId: 'bot-1',
        contentMarkdown: longText,
        version: 3,
        updatedAt: '2026-12-24T02:00:00Z',
      },
    },
    refetch: vi.fn(),
  };
  queryState.GetWorkspaceBotMemoryEvents = {
    data: {
      workspaceBotMemoryEvents: [
        {
          id: 'ev-3',
          botId: 'bot-1',
          version: 3,
          action: 'UPDATE',
          contentMarkdown: longText,
          actorName: '张三',
          summary: '超长摘要'.repeat(20),
          sourceSessionId: 'session-very-long-identifier-without-break-points-1234567890',
          createdAt: '2026-12-24T02:00:00Z',
        },
        {
          id: 'ev-1',
          botId: 'bot-1',
          version: 1,
          action: 'CREATE',
          contentMarkdown: '',
          actorName: '张三',
          summary: null,
          sourceSessionId: null,
          createdAt: '2026-12-24T01:00:00Z',
        },
      ],
    },
    refetch: vi.fn(),
    fetchMore: vi.fn(),
  };
  queryState.GetProjectBotMemory = {
    data: {
      projectBotMemory: {
        botId: 'bot-p',
        contentMarkdown: longText,
        sha256: 'a'.repeat(64),
        syncedAt: '2026-12-24T01:00:00Z',
        isOfflineSnapshot: true,
        notice: null,
      },
    },
    refetch: vi.fn(),
  };
  mutationState.UpdateWorkspaceBotMemory = { fn: vi.fn(), loading: false };
  mutationState.RevertWorkspaceBotMemory = { fn: vi.fn(), loading: false };
  mutationState.UpdateProjectBotMemory = { fn: vi.fn(), loading: false };
  mutationState.UpdateBot = { fn: vi.fn(), loading: false };
});

describe('Bot 记忆面板真实浏览器布局（L2 browser）', () => {
  it('工作区记忆长文本 + 历史 Diff 在窄视口无横向溢出', async () => {
    render(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <WorkspaceBotMemoryPanel bot={bot()} />
      </div>,
    );
    await expect.element(page.getByTestId('workspace-bot-memory-panel')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    await page.getByTestId('memory-event-view-1').click();
    await expect.element(page.getByTestId('memory-version-diff')).toBeVisible();
    await expect.element(page.getByTestId('diff-view')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('项目 Bot 离线快照横幅 + 长路径/diff 在窄视口无横向溢出', async () => {
    render(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <ProjectBotMemoryPanel
          bot={bot({ scope: 'PROJECT', runtimeMode: 'CONTROLLER', controllerOnline: false })}
        />
      </div>,
    );
    await expect.element(page.getByTestId('project-bot-offline-banner')).toBeVisible();
    await expect.element(page.getByTestId('project-bot-memory-view')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
