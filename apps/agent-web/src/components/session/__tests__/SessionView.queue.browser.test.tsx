import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport } from '@/test/browser';
import SessionView from '../SessionView';
import {
  GET_CONTROLLERS,
  GET_SESSION,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
  GET_SESSION_TERMINALS,
} from '../../../graphql/queries';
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

function buildMocks(session: SessionData) {
  return [
    {
      request: { query: GET_SESSION, variables: { id: 'session-1' } },
      result: { data: { session } },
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

function emitQueueChanged() {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  expect(source).toBeDefined();
  return act(async () => {
    source!.onmessage?.({
      data: JSON.stringify({
        type: 'queue:changed',
        data: { sessionId: 'session-1', queuedPrompts: [makePrompt('a'), makePrompt('b')] },
      }),
    } as MessageEvent);
  });
}

describe('SessionView 队列实时更新（browser）', () => {
  beforeEach(() => {
    localStorage.clear();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  it('T-PQWB3: SSE queue:changed 覆盖队列期间输入框不卸载、焦点与草稿保持', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(<SessionView sessionId="session-1" />, { mocks: buildMocks(makeSession()) });

    const textarea = page.getByRole('textbox');
    await expect.element(textarea).toBeVisible();
    await textarea.fill('运行中草稿内容');
    (textarea.element() as HTMLTextAreaElement).focus();
    expect(document.activeElement).toBe(textarea.element());

    await emitQueueChanged();

    // 队列条已更新为 2 条，但输入区未卸载、焦点与草稿保留
    await expect.element(page.getByTestId('queued-prompt-toggle')).toBeVisible();
    expect(document.body.textContent).toContain('待发 2 条');
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('运行中草稿内容');
    expect(document.activeElement).toBe(textarea.element());
  });
});
