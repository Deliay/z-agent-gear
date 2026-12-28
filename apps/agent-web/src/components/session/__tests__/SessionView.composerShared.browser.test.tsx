import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryCache } from '@apollo/client';
import { page } from 'vitest/browser';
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
import type { SessionData, SessionReadOnlyReason } from '../../../graphql/types';

const mockWorkspaceAccess = vi.hoisted(() => ({ readOnly: false }));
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
      readOnly: mockWorkspaceAccess.readOnly,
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
    title: '会话一',
    externalSessionId: null,
    cwd: '/home/user/project',
    worktreePath: null,
    worktreeBranch: null,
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
      request: { query: GET_SESSION, variables: { id: 'session-1' } },
      result: { data: { session } },
      maxUsageCount: 5,
    },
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
    { request: { query: GET_CONTROLLERS }, result: { data: { controllers: [] } }, maxUsageCount: 5 },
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

async function renderSession(session: SessionData) {
  await renderWithProviders(<SessionView sessionId="session-1" />, {
    mocks: buildMocks(session),
    cache: new InMemoryCache(),
  });
}

describe('共享会话入口 InputBox 默认折叠与只读/禁用边界（browser）', () => {
  beforeEach(() => {
    localStorage.clear();
    MockEventSource.instances = [];
    mockWorkspaceAccess.readOnly = false;
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('T-CSC-B10 SessionView 共享会话壳默认折叠，聚焦展开且 360px 无横向溢出', async () => {
    await setViewport({ width: 360, height: 800 });
    await renderSession(makeSession());

    await expect.element(page.getByRole('textbox')).toBeVisible();
    const inputBox = document.querySelector('[data-testid="input-box"]') as HTMLElement;
    expect(inputBox.getAttribute('data-presentation')).toBe('collapsed');
    expect(page.getByRole('button', { name: /发送/ }).query()).toBeNull();

    await page.getByRole('textbox').click();
    await expect.poll(() => inputBox.getAttribute('data-presentation')).toBe('expanded');
    await expect.element(page.getByRole('button', { name: /发送/ })).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-CSC-B11 服务端只读会话沿用顶部只读提示且不渲染底部输入区', async () => {
    await setViewport('DESKTOP');
    await renderSession(
      makeSession({ readOnlyReason: 'WORKSPACE_MISSING' as SessionReadOnlyReason }),
    );
    await expect.element(page.getByTestId('session-readonly-notice')).toBeVisible();
    expect(page.getByTestId('input-box').query()).toBeNull();
  });

  it('T-CSC-B12 非只读禁用态固定折叠展示原因不可展开', async () => {
    await setViewport('DESKTOP');
    await renderSession(makeSession({ status: 'connecting' }));
    await expect.element(page.getByRole('textbox')).toBeVisible();
    const inputBox = document.querySelector('[data-testid="input-box"]') as HTMLElement;
    const textarea = page.getByRole('textbox').element() as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(textarea.placeholder).toBe('会话未激活，暂不可发送');
    expect(inputBox.getAttribute('data-presentation')).toBe('collapsed');

    textarea.focus();
    textarea.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(inputBox.getAttribute('data-presentation')).toBe('collapsed');
    expect(page.getByRole('button', { name: /发送/ }).query()).toBeNull();
  });

  it('T-CSC-B13 只读工作区不整体显示/禁用输入区（保留折叠与聚焦展开）', async () => {
    await setViewport('DESKTOP');
    mockWorkspaceAccess.readOnly = true;
    await renderSession(makeSession());
    await expect.element(page.getByRole('textbox')).toBeVisible();
    const inputBox = document.querySelector('[data-testid="input-box"]') as HTMLElement;
    expect(inputBox.getAttribute('data-presentation')).toBe('collapsed');
    await page.getByRole('textbox').click();
    await expect.poll(() => inputBox.getAttribute('data-presentation')).toBe('expanded');
  });
});
