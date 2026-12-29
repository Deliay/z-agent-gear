import { describe, expect, it, vi, beforeEach } from 'vitest';
import { InMemoryCache } from '@apollo/client';
import { page } from 'vitest/browser';
import { waitFor } from '@testing-library/react';
import { renderWithProviders, setViewport } from '@/test/browser';
import SessionView from '../SessionView';
import {
  GET_CONTROLLERS,
  GET_GITHUB_ACCOUNTS,
  GET_SESSION,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
  GET_SESSION_TERMINALS,
  GET_QUEUED_PROMPT,
  SESSION_GIT_STATUS,
} from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import type { QueuedPromptData, SessionData } from '../../../graphql/types';


class MockEventSource {
  static instances: MockEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }
}

function makePrompt(id: string): QueuedPromptData {
  return {
    id,
    sessionId: 'session-1',
    content: `排队内容 ${id}`,
    parts: [{
      type: 'text',
      text: `排队内容 ${id}`,
      data: null,
      mimeType: null,
      name: null,
      uri: null,
      description: null,
      size: null,
      title: null,
    }],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
  };
}

function makeSsePrompt(id: string): QueuedPromptData {
  // 生产 SSE 摘要投影形状：text 片段仅保留实际存在的键（缺 data/mimeType/...）
  return { ...makePrompt(id), parts: [{ type: 'text', text: `排队内容 ${id}` }] };
}

function makeSession(): SessionData {
  return {
    id: 'session-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: '本机',
    controllerType: 'local',
    cloudHost: null,
    acpServerType: 'opencode',
    runtimeKind: 'ACP_CONTROLLER',
    botId: null,
    status: 'running',
    title: '会话一',
    externalSessionId: null,
    cwd: '/home/user/project',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    readOnlyReason: null,
    ptyAvailable: false,
    protocolMode: 'ACP',
    terminalTakeoverActive: false,
    tuiAttachAvailable: false,
    cliAttentionActive: false,
    cliAttentionMessage: null,
    queuedPrompts: [makePrompt('a')],
    modes: [],
    currentModeId: null,
    currentModel: null,
    availableModels: [],
    currentModelId: null,
    modelAccessMode: null,
    configOptions: [],
    agentCapabilities: null,
    features: [],
    plans: [],
    forkedFromSessionId: null,
    handedOffFromSessionId: null,
    workgroupInstanceId: null,
    workgroupMemberId: null,
    workingDirectoryId: null,
    systemPrompt: null,
    promptCapabilities: null,
    agentInfo: null,
    authRequired: false,
    authMethods: [],
    supportsAdditionalDirectories: false,
    workflowInstanceId: null,
    workflowNodeId: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
  };
}

function buildMocks(
  session: SessionData,
  reconnectSession?: SessionData,
  reconnectDelayMs?: number,
  queuedPromptDetail?: QueuedPromptData,
) {
  return [
    ...(queuedPromptDetail
      ? [{
        request: {
          query: GET_QUEUED_PROMPT,
          variables: { sessionId: 'session-1', queuedPromptId: queuedPromptDetail.id },
        },
        result: { data: { queuedPrompt: queuedPromptDetail } },
        maxUsageCount: 5,
      }]
      : []),
    {
      request: { query: GET_SESSION, variables: { id: 'session-1' } },
      result: { data: { session } },
      // 一次 queue:changed 不得触发额外 GetSession 网络重拉
      maxUsageCount: 1,
    },
    ...(reconnectSession
      ? [{
        request: { query: GET_SESSION, variables: { id: 'session-1' } },
        result: { data: { session: reconnectSession } },
        delay: reconnectDelayMs,
        maxUsageCount: 1,
      }]
      : []),
    {
      request: { query: GET_SESSION_REVIEWS, variables: { sessionId: 'session-1' } },
      result: { data: { sessionReviews: [] } },
      maxUsageCount: 5,
    },
    {
      request: { query: SESSION_GIT_STATUS, variables: { sessionId: 'session-1' } },
      result: {
        data: {
          sessionGitStatus: {
            __typename: 'SessionGitStatus',
            isGitRepo: false,
            currentBranch: null,
            baseBranch: null,
            ahead: 0,
            behind: 0,
            staged: [],
            unstaged: [],
            untracked: [],
            totalCount: 0,
          },
        },
      },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_CONTROLLERS },
      result: { data: { controllers: [] } },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_GITHUB_ACCOUNTS },
      result: { data: { githubAccounts: [] } },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_SESSION_INTERACTIONS, variables: { sessionId: 'session-1' } },
      result: { data: { sessionInteractions: [] } },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_SESSION_SUBAGENTS, variables: { sessionId: 'session-1' } },
      result: { data: { sessionSubagents: [] } },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_SESSION_TERMINALS, variables: { sessionId: 'session-1' } },
      result: { data: { sessionTerminals: [] } },
      maxUsageCount: 5,
    },
  ];
}

async function flushUpdates() {
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
}

async function emitQueueChanged() {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  expect(source).toBeDefined();
  source!.onmessage?.({
    data: JSON.stringify({
      type: 'queue:changed',
      data: { sessionId: 'session-1', queuedPrompts: [makeSsePrompt('a'), makeSsePrompt('b')] },
    }),
  } as MessageEvent);
  await flushUpdates();
}

describe('SessionView 队列实时更新（browser）', () => {
  beforeEach(() => {
    localStorage.clear();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  it('T-PQWB3: SSE queue:changed 覆盖队列期间输入框不卸载、焦点与草稿保持', async () => {
    await setViewport('DESKTOP');
    const cache = new InMemoryCache();
    await renderWithProviders(<SessionView sessionId="session-1" />, { mocks: buildMocks(makeSession()), cache });

    const textarea = page.getByRole('textbox');
    await expect.element(textarea).toBeVisible();

    const readCache = () => cache.readQuery<{ session: SessionData }>({
      query: GET_SESSION,
      variables: { id: 'session-1' },
    });
    expect(readCache()?.session?.queuedPrompts?.length).toBe(1);
    await textarea.fill('运行中草稿内容');
    (textarea.element() as HTMLTextAreaElement).focus();
    expect(document.activeElement).toBe(textarea.element());

    await emitQueueChanged();

    // 队列条已更新为 2 条，但输入区未卸载、焦点与草稿保留
    await expect.element(page.getByTestId('queued-prompt-toggle')).toBeVisible();
    expect(document.body.textContent).toContain('待发 2 条');
    // 真实 InMemoryCache 回归：SSE 摘要投影不得写入 GET_SESSION 缓存（否则 readQuery 变 null
    // 并触发额外网络重拉）；缓存保持可读且队列仍为初始 GraphQL 快照
    expect(readCache()?.session?.queuedPrompts?.length).toBe(1);
    expect(document.querySelector('[data-testid="session-load-error"]')).toBeNull();
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('运行中草稿内容');
    expect(document.activeElement).toBe(textarea.element());
  });

  it('P2 返工: 重连后以 GraphQL 快照重新对齐队列（断线期间事件不永久丢失）', async () => {
    await setViewport('DESKTOP');
    const reconnectSession = { ...makeSession(), queuedPrompts: [makePrompt('c')] };
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildMocks(makeSession(), reconnectSession),
    });

    await expect.element(page.getByRole('textbox')).toBeVisible();
    const acquire = () => MockEventSource.instances[MockEventSource.instances.length - 1]!;
    // 首连（标记 opened，不触发快照重拉）
    acquire().onopen?.();
    await flushUpdates();

    await emitQueueChanged();
    await expect.element(page.getByTestId('queued-prompt-toggle')).toBeVisible();
    expect(document.body.textContent).toContain('待发 2 条');

    // 断线重连：SSE 不重推队列快照，前端必须 network-only 重新对齐
    acquire().onerror?.();
    acquire().onopen?.();
    await flushUpdates();

    await waitFor(() => expect(document.body.textContent).toContain('待发 1 条'));
    expect(document.body.textContent).toContain('排队内容 c');
  });

  it('P3 返工: 重连网络快照返回前收到更新 SSE，最终以 SSE 为准（no-cache 防反向覆盖）', async () => {
    await setViewport('DESKTOP');
    const reconnectSession = { ...makeSession(), queuedPrompts: [makePrompt('c')] };
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildMocks(makeSession(), reconnectSession, 80),
    });

    await expect.element(page.getByRole('textbox')).toBeVisible();
    const acquire = () => MockEventSource.instances[MockEventSource.instances.length - 1]!;
    acquire().onopen?.();
    await flushUpdates();

    // 首连后收到更新快照 [a,b]
    await emitQueueChanged();
    await expect.element(page.getByTestId('queued-prompt-toggle')).toBeVisible();

    // 重连发起延迟 80ms 的旧网络快照请求，随即 SSE 推送更新快照 [d]
    acquire().onerror?.();
    acquire().onopen?.();
    const source = acquire();
    source.onmessage?.({
      data: JSON.stringify({
        type: 'queue:changed',
        data: { sessionId: 'session-1', queuedPrompts: [makeSsePrompt('d')] },
      }),
    } as MessageEvent);

    await new Promise<void>((resolve) => { setTimeout(resolve, 150); });
    await waitFor(() => expect(document.body.textContent).toContain('待发 1 条'));
    // 未被延迟返回的旧网络快照 c 覆盖
    expect(document.body.textContent).toContain('排队内容 d');
    expect(document.body.textContent).not.toContain('排队内容 c');
  });

  it('P1 返工: 编辑既有图片队列项（GET_QUEUED_PROMPT）不丢 SSE 新增成员，最终以最后 SSE 为准', async () => {
    await setViewport('DESKTOP');
    const imagePart = {
      type: 'image',
      text: null,
      data: null,
      mimeType: 'image/png',
      name: 'shot.png',
      uri: null,
      description: null,
      size: 2048,
      title: null,
    };
    const promptA = {
      ...makePrompt('a'),
      parts: [
        { type: 'text', text: '带图消息 a', data: null, mimeType: null, name: null, uri: null, description: null, size: null, title: null },
        imagePart,
      ],
    };
    const detailA = { ...promptA, parts: [{ ...promptA.parts[0] }, { ...imagePart, data: 'BASE64DATA' }] };
    const initial = { ...makeSession(), queuedPrompts: [promptA] };
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildMocks(initial, undefined, undefined, detailA),
      cache: new InMemoryCache(),
    });

    await expect.element(page.getByRole('textbox')).toBeVisible();
    const acquire = () => MockEventSource.instances[MockEventSource.instances.length - 1]!;
    acquire().onopen?.();
    await flushUpdates();

    // SSE 新增 b → 2 条
    await emitQueueChanged();
    await expect.element(page.getByTestId('queued-prompt-toggle')).toBeVisible();
    expect(document.body.textContent).toContain('待发 2 条');

    // 打开 a 的编辑弹窗（单条全量查询）后关闭：不得把队列回退为仅 a
    await page.getByTestId('queued-prompt-toggle').click();
    await page.getByTestId('queued-prompt-edit').first().click();
    await expect.element(page.getByTestId('queued-prompt-edit-content')).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    await waitFor(() => expect(document.body.textContent).toContain('待发 2 条'));
    expect(document.body.textContent).toContain('排队内容 b');

    // 最后一条 SSE 快照为唯一事实源
    const source = acquire();
    source.onmessage?.({
      data: JSON.stringify({
        type: 'queue:changed',
        data: { sessionId: 'session-1', queuedPrompts: [makeSsePrompt('b')] },
      }),
    } as MessageEvent);
    await waitFor(() => expect(document.body.textContent).toContain('待发 1 条'));
    expect(document.body.textContent).not.toContain('带图消息 a');
  });
});
