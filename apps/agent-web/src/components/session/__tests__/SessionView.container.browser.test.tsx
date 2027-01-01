import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { InMemoryCache } from '@apollo/client';
import { page, userEvent } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import SessionView from '../SessionView';
import {
  GET_CONTROLLERS,
  GET_GITHUB_ACCOUNTS,
  GET_SESSION,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
  GET_SESSION_TERMINALS,
  SESSION_GIT_STATUS,
} from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import type { SessionData } from '../../../graphql/types';

vi.mock('@/stores/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/workspace')>();
  return {
    ...actual,
    useWorkspaceAccess: () => ({
      workspace: null,
      tenant: null,
      role: null,
      isAdmin: false,
      isDeveloper: false,
      isGlobal: false,
      isTeamTenant: false,
      readOnly: false,
      tenantId: null,
    }),
  };
});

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

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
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
    status: 'idling',
    protocolMode: 'ACP',
    terminalTakeoverActive: false,
    tuiAttachAvailable: false,
    cliAttentionActive: false,
    cliAttentionMessage: null,
    title: '容器自适应会话标题 ' + 'x'.repeat(120),
    externalSessionId: null,
    cwd: '/home/user/project',
    worktreePath: '/home/user/.worktrees/wt-1',
    worktreeBranch: 'feature/branch-945',
    archived: false,
    readOnlyReason: null,
    ptyAvailable: false,
    queuedPrompts: [],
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
    ...overrides,
  };
}

function buildMocks(session: SessionData) {
  return [
    {
      request: { query: GET_SESSION, variables: { id: session.id } },
      result: { data: { session } },
      maxUsageCount: 20,
    },
    {
      request: { query: GET_SESSION_REVIEWS, variables: { sessionId: session.id } },
      result: { data: { sessionReviews: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: SESSION_GIT_STATUS, variables: { sessionId: session.id } },
      result: {
        data: {
          sessionGitStatus: {
            __typename: 'SessionGitStatus',
            isGitRepo: true,
            currentBranch: 'main',
            baseBranch: 'main',
            ahead: 0,
            behind: 0,
            staged: [],
            unstaged: [],
            untracked: [],
            totalCount: 2,
          },
        },
      },
      maxUsageCount: 10,
    },
    { request: { query: GET_CONTROLLERS }, result: { data: { controllers: [] } }, maxUsageCount: 10 },
    {
      request: { query: GET_GITHUB_ACCOUNTS },
      result: { data: { githubAccounts: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: GET_SESSION_INTERACTIONS, variables: { sessionId: session.id } },
      result: { data: { sessionInteractions: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: GET_SESSION_SUBAGENTS, variables: { sessionId: session.id } },
      result: { data: { sessionSubagents: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: GET_SESSION_TERMINALS, variables: { sessionId: session.id } },
      result: { data: { sessionTerminals: [] } },
      maxUsageCount: 10,
    },
  ];
}

function ResizableSessionHost() {
  const [width, setWidth] = useState(800);
  return (
    <div>
      <button type="button" data-testid="set-width-800" onClick={() => setWidth(800)}>800</button>
      <button type="button" data-testid="set-width-1104" onClick={() => setWidth(1104)}>1104</button>
      <div style={{ width: `${width}px`, height: '640px' }} data-testid="session-host" data-width={width}>
        <SessionView sessionId="session-1" />
      </div>
    </div>
  );
}

async function waitRootWidth(expected: number) {
  await expect
    .poll(() => {
      const root = document.querySelector('[data-testid="session-split-root"]') as HTMLElement | null;
      if (!root) return null;
      return Math.round(root.getBoundingClientRect().width);
    })
    .toBe(expected);
}

describe('SessionView 容器门控与分屏偏好保护（browser，T-SHC-B31~38）', () => {
  beforeEach(() => {
    localStorage.clear();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('800 容器偏好 horizontal 自动回落 vertical 且不改写 localStorage；拉宽 1104 恢复 horizontal 与入口', async () => {
    await setViewport({ width: 1600, height: 900 });
    localStorage.setItem('session-split-mode:session-1', 'horizontal');
    const session = makeSession();
    await renderWithProviders(<ResizableSessionHost />, {
      mocks: buildMocks(session),
      cache: new InMemoryCache(),
    });
    await waitRootWidth(800);
    const root = document.querySelector('[data-testid="session-split-root"]') as HTMLElement;
    await expect.poll(() => root.getAttribute('data-split-mode')).toBe('vertical');
    expect(localStorage.getItem('session-split-mode:session-1')).toBe('horizontal');
    const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
    expect(header.dataset.layout).toBe('compact');
    expect(document.querySelector('[data-testid="session-header-toolbar"]')).toBeNull();
    expectNoHorizontalOverflow(root);

    // 菜单只有 chat/vertical/live，不含左右分栏与预设
    await page.getByTestId('session-header-overflow').click();
    await expect.element(page.getByTestId('overflow-split-mode-chat')).toBeVisible();
    await expect.element(page.getByTestId('overflow-split-mode-vertical')).toBeVisible();
    expect(document.querySelector('[data-testid="overflow-split-mode-horizontal"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-preset-coding"]')).toBeNull();
    await userEvent.keyboard('{Escape}');

    const sseCountBefore = MockEventSource.instances.length;
    await page.getByTestId('set-width-1104').click();
    await waitRootWidth(1104);
    await expect.poll(() => root.getAttribute('data-split-mode')).toBe('horizontal');
    expect(localStorage.getItem('session-split-mode:session-1')).toBe('horizontal');
    await expect.poll(() => (document.querySelector('[data-testid="session-header"]') as HTMLElement).dataset.layout).toBe('wide');
    await expect.element(page.getByTestId('split-mode-horizontal')).toBeVisible();
    await expect.element(page.getByTestId('session-presets')).toBeVisible();
    expect(MockEventSource.instances.length).toBe(sseCountBefore);

    // 再次收窄后恢复回落，偏好仍不被改写
    await page.getByTestId('set-width-800').click();
    await waitRootWidth(800);
    await expect.poll(() => root.getAttribute('data-split-mode')).toBe('vertical');
    expect(localStorage.getItem('session-split-mode:session-1')).toBe('horizontal');
    expectNoHorizontalOverflow(root);
  });
});
