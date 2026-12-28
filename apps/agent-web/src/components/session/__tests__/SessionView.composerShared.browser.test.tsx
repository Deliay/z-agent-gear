import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryCache } from '@apollo/client';
import { Route, Routes } from 'react-router-dom';
import { cdp, page } from 'vitest/browser';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
  setAppViewportOverride,
  clearAppViewportOverride,
  expectElementWithinAppViewport,
} from '@/test/browser';
import SessionView from '../SessionView';
import InputBox from '../InputBox';
import SessionPage from '../../../pages/SessionPage';
import BotChatPage from '../../../pages/BotChatPage';
import WorkgroupPage from '../../../pages/WorkgroupPage';
import SessionSidePanel from '../../workflow/SessionSidePanel';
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
import { GET_BOT, OPEN_BOT_SESSION } from '../../../graphql/bot';
import { GET_WORKGROUP } from '../../../graphql/workgroup';
import type { BotData, BotSessionSummaryData, SessionData, SessionReadOnlyReason } from '../../../graphql/types';
import type { WorkgroupData } from '../../../graphql/workgroup';
import {
  getViewportKeyboardSnapshot,
  publishViewportKeyboardSnapshot,
  resetViewportKeyboardSignal,
} from '../../../lib/viewport-keyboard-signal';

type TestCdpClient = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };
function sendCdp(method: string, params?: Record<string, unknown>): Promise<unknown> {
  return (cdp() as unknown as TestCdpClient).send(method, params);
}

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

function makeSession(
  id = 'session-1',
  overrides: Partial<SessionData> = {},
): SessionData {
  return {
    id,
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

function buildSessionMocks(sessionId: string, session: SessionData) {
  return [
    {
      request: { query: GET_SESSION, variables: { id: sessionId } },
      result: { data: { session } },
      maxUsageCount: 20,
    },
    {
      request: { query: GET_SESSION_REVIEWS, variables: { sessionId } },
      result: { data: { sessionReviews: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: SESSION_GIT_STATUS, variables: { sessionId } },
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
      maxUsageCount: 10,
    },
    { request: { query: GET_CONTROLLERS }, result: { data: { controllers: [] } }, maxUsageCount: 10 },
    {
      request: { query: GET_GITHUB_ACCOUNTS },
      result: { data: { githubAccounts: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: GET_SESSION_INTERACTIONS, variables: { sessionId } },
      result: { data: { sessionInteractions: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: GET_SESSION_SUBAGENTS, variables: { sessionId } },
      result: { data: { sessionSubagents: [] } },
      maxUsageCount: 10,
    },
    {
      request: { query: GET_SESSION_TERMINALS, variables: { sessionId } },
      result: { data: { sessionTerminals: [] } },
      maxUsageCount: 10,
    },
  ];
}

function makeBot(): BotData {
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
  };
}

function makeBotSessionSummary(): BotSessionSummaryData {
  return {
    id: 'session-1',
    title: 'Bot 会话',
    status: 'idling',
    runtimeKind: 'HOSTED_TOOL_LOOP',
    botId: 'bot-1',
    controllerId: null,
    controllerName: null,
    acpServerType: null,
    archived: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    endedAt: null,
  };
}

function makeWorkgroup(): WorkgroupData {
  return {
    id: 'wg-1',
    name: '发布协作组',
    controllerId: 'ctrl-1',
    workspaceId: 'ws-1',
    status: 'ACTIVE',
    worktreeMode: 'PER_MEMBER',
    initNewWorktree: true,
    worktreePath: null,
    worktreeBranch: null,
    worktreeCleanupState: 'NONE',
    worktreeCleanupError: null,
    worktreeCleanupAttemptedAt: null,
    worktreeRemovedAt: null,
    unreadForHuman: 0,
    createdAt: '2026-11-30T00:00:00.000Z',
    goal: '',
    agentConfig: null,
    workingDirectory: null,
    resourceScope: null,
    resourceScopeRelation: null,
    isolationMode: null,
    resourceUnreleased: false,
    members: [
      {
        id: 'm-1',
        slug: 'orchestrator',
        kind: 'ORCHESTRATOR',
        subject: '编排者',
        statusSubject: '拆解任务',
        statusDescription: '正在协调',
        state: 'ACTIVE',
        sessionId: 'session-1',
        agentConfig: null,
        worktreeMode: 'INHERIT',
        worktreeScope: 'MEMBER_ISOLATED',
        worktreePath: '/home/worker/.zag/worktrees/ws/orchestrator',
        worktreeBranch: 'wg/orchestrator',
        createdAt: '2026-11-30T00:00:00.000Z',
        destroyedAt: null,
        failReason: null,
        statusUpdatedAt: null,
        sessionStatus: 'idling',
        lastSessionActivityAt: null,
        idleActionCount: 0,
        idleActionAt: null,
        idleStalled: false,
        effectiveModelId: null,
        effectiveModeId: null,
        availableModels: [],
        availableModes: [],
      },
    ],
    messages: [],
  };
}

function emitHistory(count: number) {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  expect(source).toBeDefined();
  const data = Array.from({ length: count }, (_, index) => ({
    id: `msg-${index}`,
    sessionId: 'session-1',
    direction: 'input',
    type: 'text',
    content: `历史消息 ${index} ` + '滚动内容'.repeat(12),
    metadata: null,
    createdAt: `2026-12-28T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
  }));
  source!.onmessage?.({
    data: JSON.stringify({ type: 'history', data }),
  } as MessageEvent);
}

async function waitTextareaEnabled() {
  await expect
    .poll(() => {
      const textarea = document.querySelector('textarea') as HTMLTextAreaElement | null;
      return Boolean(textarea && !textarea.disabled && document.querySelector('[data-testid="input-box"]'));
    })
    .toBe(true);
}

async function assertSharedEntryCollapsedAndExpand() {
  await waitTextareaEnabled();
  const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
  const inputBox = document.querySelector('[data-testid="input-box"]') as HTMLElement;
  await expect.element(page.elementLocator(textarea)).toBeVisible();
  expect(inputBox.getAttribute('data-presentation')).toBe('collapsed');
  expect(page.getByRole('button', { name: /发送/ }).query()).toBeNull();

  await page.elementLocator(textarea).click();
  await expect.poll(() => inputBox.getAttribute('data-presentation')).toBe('expanded');
  expect(document.activeElement).toBe(textarea);
  await expect.element(page.getByRole('button', { name: /发送/ })).toBeVisible();
  expectNoHorizontalOverflow(document.documentElement);
}

async function renderFramedSession() {
  const session = makeSession('session-1');
  await renderWithProviders(
    <div className="app-viewport-frame flex min-w-0 flex-col" data-testid="app-viewport-frame">
      <SessionView sessionId="session-1" />
    </div>,
    { mocks: buildSessionMocks('session-1', session), cache: new InMemoryCache() },
  );
}

describe('共享会话入口 InputBox 默认折叠与只读/禁用边界（browser）', () => {
  let originalTouchPoints: number;

  beforeEach(() => {
    localStorage.clear();
    MockEventSource.instances = [];
    mockWorkspaceAccess.readOnly = false;
    originalTouchPoints = navigator.maxTouchPoints;
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true });
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(async () => {
    clearAppViewportOverride();
    resetViewportKeyboardSignal({ transitionSeq: 0 });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: originalTouchPoints,
      configurable: true,
    });
    await sendCdp('Emulation.setEmulatedMedia', { features: [] });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('T-CSC-B10 SessionView 共享会话壳默认折叠，聚焦展开且 360px 无横向溢出', async () => {
    await setViewport({ width: 360, height: 800 });
    const session = makeSession('session-1');
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildSessionMocks('session-1', session),
      cache: new InMemoryCache(),
    });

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
    const session = makeSession('session-1', {
      readOnlyReason: 'WORKSPACE_MISSING' as SessionReadOnlyReason,
    });
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildSessionMocks('session-1', session),
      cache: new InMemoryCache(),
    });
    await expect.element(page.getByTestId('session-readonly-notice')).toBeVisible();
    expect(page.getByTestId('input-box').query()).toBeNull();
  });

  it('T-CSC-B12 非只读禁用态固定折叠展示原因不可展开', async () => {
    await setViewport('DESKTOP');
    const session = makeSession('session-1', { status: 'connecting' });
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildSessionMocks('session-1', session),
      cache: new InMemoryCache(),
    });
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
    const session = makeSession('session-1');
    await renderWithProviders(<SessionView sessionId="session-1" />, {
      mocks: buildSessionMocks('session-1', session),
      cache: new InMemoryCache(),
    });
    await expect.element(page.getByRole('textbox')).toBeVisible();
    const inputBox = document.querySelector('[data-testid="input-box"]') as HTMLElement;
    expect(inputBox.getAttribute('data-presentation')).toBe('collapsed');
    await page.getByRole('textbox').click();
    await expect.poll(() => inputBox.getAttribute('data-presentation')).toBe('expanded');
  });

  it('T-CSC-B17 SessionPage 共享入口默认折叠与聚焦展开继承', async () => {
    await setViewport({ width: 360, height: 800 });
    const session = makeSession('session-1');
    await renderWithProviders(
      <Routes>
        <Route path="/sessions/:id" element={<SessionPage />} />
      </Routes>,
      {
        initialEntries: ['/sessions/session-1'],
        mocks: buildSessionMocks('session-1', session),
        cache: new InMemoryCache(),
      },
    );
    await assertSharedEntryCollapsedAndExpand();
  });

  it('T-CSC-B18 BotChatPage 共享入口默认折叠与聚焦展开继承', async () => {
    await setViewport('DESKTOP');
    const session = makeSession('session-1', {
      runtimeKind: 'HOSTED_TOOL_LOOP',
      botId: 'bot-1',
      acpServerType: null,
    });
    const mocks = [
      {
        request: { query: GET_BOT, variables: { id: 'bot-1' } },
        result: { data: { bot: { __typename: 'Bot', ...makeBot() } } },
        maxUsageCount: 10,
      },
      {
        request: { query: OPEN_BOT_SESSION, variables: { botId: 'bot-1', forceNew: false } },
        result: {
          data: {
            openBotSession: {
              __typename: 'OpenBotSessionPayload',
              session: { __typename: 'Session', ...makeBotSessionSummary() },
              reused: true,
              errorCode: null,
              errorMessage: null,
            },
          },
        },
        maxUsageCount: 5,
      },
      ...buildSessionMocks('session-1', session),
    ];
    await renderWithProviders(
      <Routes>
        <Route path="/bots/:id/chat" element={<BotChatPage />} />
      </Routes>,
      {
        initialEntries: ['/bots/bot-1/chat'],
        mocks,
        cache: new InMemoryCache(),
      },
    );
    await assertSharedEntryCollapsedAndExpand();
  });

  it('T-CSC-B19 WorkgroupPage 共享入口默认折叠与聚焦展开继承', async () => {
    await setViewport('DESKTOP');
    const session = makeSession('session-1');
    const mocks = [
      {
        request: { query: GET_WORKGROUP, variables: { id: 'wg-1' } },
        result: {
          data: {
            workgroup: {
              __typename: 'Workgroup',
              ...makeWorkgroup(),
              members: makeWorkgroup().members.map((member) => ({
                __typename: 'WorkgroupMember',
                ...member,
              })),
            },
          },
        },
        maxUsageCount: 20,
      },
      ...buildSessionMocks('session-1', session),
    ];
    await renderWithProviders(
      <Routes>
        <Route path="/workgroups/:id" element={<WorkgroupPage />} />
      </Routes>,
      {
        initialEntries: ['/workgroups/wg-1'],
        mocks,
        cache: new InMemoryCache(),
      },
    );
    await assertSharedEntryCollapsedAndExpand();
  });

  it('T-CSC-B20 SessionSidePanel 共享入口默认折叠与聚焦展开继承', async () => {
    await setViewport('DESKTOP');
    const session = makeSession('session-1');
    await renderWithProviders(
      <Routes>
        <Route
          path="/"
          element={
            <SessionSidePanel
              sessionId="session-1"
              nodeName="执行节点"
              nodeStatus="RUNNING"
              onClose={() => {}}
            />
          }
        />
      </Routes>,
      {
        initialEntries: ['/'],
        mocks: buildSessionMocks('session-1', session),
        cache: new InMemoryCache(),
      },
    );
    await assertSharedEntryCollapsedAndExpand();
  });

  it('T-CSC-B21 注入有效视口帧与键盘 open：输入区落在 .app-viewport-frame 内，消息流收缩且可滚动', async () => {
    await setViewport('MOBILE');
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
    await renderFramedSession();
    await waitTextareaEnabled();

    emitHistory(24);
    await expect
      .poll(() => document.querySelectorAll('[data-testid="message-row"]').length)
      .toBeGreaterThan(10);

    const frame = document.querySelector('[data-testid="app-viewport-frame"]') as HTMLElement;
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    await page.elementLocator(textarea).click();
    await expect
      .poll(() => document.querySelector('[data-testid="input-box"]')?.getAttribute('data-presentation'))
      .toBe('expanded');

    const scroll = document.querySelector('[data-testid="message-scroll-container"]') as HTMLElement;
    expect(scroll).not.toBeNull();
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    const beforeHeight = scroll.clientHeight;

    setAppViewportOverride({ heightPx: 500, offsetTopPx: 24 });
    publishViewportKeyboardSnapshot({
      phase: 'open',
      source: 'visual-overlay',
      transitionSeq: 0,
    });
    await expect
      .poll(() => Math.round(frame.getBoundingClientRect().height))
      .toBe(500);
    await expect
      .poll(() => Math.round(frame.getBoundingClientRect().top))
      .toBe(24);
    expect(getViewportKeyboardSnapshot().phase).toBe('open');

    const island = document.querySelector('[data-testid="input-island"]') as HTMLElement;
    expectElementWithinAppViewport(island);
    expectElementWithinAppViewport(document.querySelector('[data-testid="input-box"]') as HTMLElement);
    expect(scroll.clientHeight).toBeLessThan(beforeHeight);
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    expect(window.getComputedStyle(scroll).overflowY).toBe('auto');
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-CSC-B22 键盘信号 dismissed：无草稿自动折叠、草稿保持展开', async () => {
    await setViewport('MOBILE');
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
    await renderFramedSession();
    await waitTextareaEnabled();

    const mode = () =>
      document.querySelector('[data-testid="input-box"]')?.getAttribute('data-presentation') ?? null;

    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    await page.elementLocator(textarea).click();
    await expect.poll(mode).toBe('expanded');

    publishViewportKeyboardSnapshot({
      phase: 'open',
      source: 'visual-overlay',
      transitionSeq: 0,
    });
    await expect.poll(() => getViewportKeyboardSnapshot().phase).toBe('open');
    publishViewportKeyboardSnapshot({
      phase: 'dismissed',
      source: 'visual-overlay',
      transitionSeq: 1,
    });
    await expect.poll(mode).toBe('collapsed');

    // 再次展开并输入草稿：真实 dismissed 边沿仍保持展开并保留草稿内容
    await page.elementLocator(document.querySelector('textarea') as HTMLTextAreaElement).click();
    await expect.poll(mode).toBe('expanded');
    const activeTextarea = document.querySelector('textarea') as HTMLTextAreaElement;
    await page.elementLocator(activeTextarea).fill('保护草稿内容');
    expect(activeTextarea.value).toBe('保护草稿内容');
    publishViewportKeyboardSnapshot({
      phase: 'open',
      source: 'visual-overlay',
      transitionSeq: 2,
    });
    await expect.poll(() => getViewportKeyboardSnapshot().phase).toBe('open');
    publishViewportKeyboardSnapshot({
      phase: 'dismissed',
      source: 'visual-overlay',
      transitionSeq: 3,
    });
    await expect.poll(() => getViewportKeyboardSnapshot().phase).toBe('dismissed');
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(mode()).toBe('expanded');
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('保护草稿内容');
    expect(document.querySelector('[data-testid="composer-draft-summary"]')).toBeNull();
  });

  it('T-CSC-B23 键盘信号 open→inactive 旋转复位不触发折叠，输入行仍位于有效视口帧内', async () => {
    await setViewport('MOBILE');
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
    await renderFramedSession();
    await waitTextareaEnabled();

    const mode = () =>
      document.querySelector('[data-testid="input-box"]')?.getAttribute('data-presentation') ?? null;
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    await page.elementLocator(textarea).click();
    await expect.poll(mode).toBe('expanded');

    setAppViewportOverride({ heightPx: 520, offsetTopPx: 16 });
    publishViewportKeyboardSnapshot({
      phase: 'open',
      source: 'visual-overlay',
      transitionSeq: 0,
    });
    await expect.poll(() => getViewportKeyboardSnapshot().phase).toBe('open');
    const island = document.querySelector('[data-testid="input-island"]') as HTMLElement;
    expectElementWithinAppViewport(island);

    // 旋转/复位：open -> inactive 且 seq 不递增，不产生 dismissed、不折叠
    publishViewportKeyboardSnapshot({
      phase: 'inactive',
      source: 'none',
      transitionSeq: 0,
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    expect(getViewportKeyboardSnapshot().phase).toBe('inactive');
    expect(mode()).toBe('expanded');
    expectElementWithinAppViewport(island);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-CSC-B24 prefers-reduced-motion 真实计算样式无过渡并即时切换', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);
    const textarea = page.getByRole('textbox');
    await textarea.click();
    const footer = document.querySelector('[data-testid="input-island-footer"]') as HTMLElement;
    const top = document.querySelector('[data-testid="input-island-top"]') as HTMLElement;
    await expect
      .poll(() => Number.parseFloat(window.getComputedStyle(footer).transitionDuration))
      .toBeGreaterThan(0);

    await sendCdp('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await expect
      .poll(() => Number.parseFloat(window.getComputedStyle(footer).transitionDuration))
      .toBeLessThan(0.001);
    expect(Number.parseFloat(window.getComputedStyle(top).transitionDuration)).toBeLessThan(0.001);

    await page.getByTestId('composer-collapse').click();
    expect(
      document.querySelector('[data-testid="input-box"]')?.getAttribute('data-presentation'),
    ).toBe('collapsed');
    expect(footer.getAttribute('aria-hidden')).toBe('true');
  });
});
