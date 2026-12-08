import { describe, expect, it, vi, beforeEach } from 'vitest';
import { InMemoryCache } from '@apollo/client';
import { page } from 'vitest/browser';
import { waitFor } from '@testing-library/react';
import { renderWithProviders, setViewport } from '@/test/browser';
import SessionView from '../SessionView';
import {
  GET_CONTROLLERS,
  GET_SESSION,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
  GET_SESSION_TERMINALS,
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
    status: 'running',
    title: '会话一',
    externalSessionId: null,
    cwd: '/home/user/project',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    readOnlyReason: null,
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

function buildMocks(session: SessionData, reconnectSession?: SessionData) {
  return [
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
        maxUsageCount: 1,
      }]
      : []),
    {
      request: { query: GET_SESSION_REVIEWS, variables: { sessionId: 'session-1' } },
      result: { data: { sessionReviews: [] } },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_CONTROLLERS },
      result: { data: { controllers: [] } },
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
});
