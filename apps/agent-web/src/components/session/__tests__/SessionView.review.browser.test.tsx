import { describe, expect, it, vi, beforeEach } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor } from '@testing-library/react';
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
import { GET_SESSION_FILE_CONTENT, GET_SESSION_REVIEW, GET_SESSION_REVIEWS } from '../../../graphql/preview';
import type { SessionData } from '../../../graphql/types';
import { emitUserEvent } from '../../../lib/user-event-bus';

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
  };
}

const longFiles = Array.from({ length: 42 }, (_, index) => `src/features/review/deeply/nested/file-${index}.ts`);

function buildMocks() {
  return [
    { request: { query: GET_SESSION, variables: { id: 'session-1' } }, result: { data: { session: makeSession() } }, maxUsageCount: 3 },
    { request: { query: GET_SESSION_REVIEWS, variables: { sessionId: 'session-1' } }, result: { data: { sessionReviews: [] } }, maxUsageCount: 5 },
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
    { request: { query: GET_GITHUB_ACCOUNTS }, result: { data: { githubAccounts: [] } }, maxUsageCount: 5 },
    { request: { query: GET_SESSION_INTERACTIONS, variables: { sessionId: 'session-1' } }, result: { data: { sessionInteractions: [] } }, maxUsageCount: 5 },
    { request: { query: GET_SESSION_SUBAGENTS, variables: { sessionId: 'session-1' } }, result: { data: { sessionSubagents: [] } }, maxUsageCount: 5 },
    { request: { query: GET_SESSION_TERMINALS, variables: { sessionId: 'session-1' } }, result: { data: { sessionTerminals: [] } }, maxUsageCount: 5 },
    {
      request: { query: GET_SESSION_REVIEW, variables: { id: 'rev-b3' } },
      result: {
        data: {
          sessionReview: {
            __typename: 'SessionReview',
            id: 'rev-b3',
            sessionId: 'session-1',
            files: longFiles,
            summary: '移动端评审背景',
            status: 'PENDING',
            fileReviews: null,
            comment: null,
            cancelReason: null,
            createdAt: '2026-12-14T00:00:00Z',
            resolvedAt: null,
          },
        },
      },
      maxUsageCount: 5,
    },
    {
      request: { query: GET_SESSION_FILE_CONTENT, variables: { sessionId: 'session-1', path: longFiles[0] } },
      result: {
        data: {
          sessionFileContent: {
            __typename: 'SessionFileContent',
            path: longFiles[0],
            content: 'export const a = 1;\n',
            truncated: false,
            sizeBytes: 20,
          },
        },
      },
      maxUsageCount: 5,
    },
  ];
}

describe('SessionView · 移动端评审触达（browser，T-RXP-WEB-B3）', () => {
  beforeEach(() => {
    localStorage.clear();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
  });

  it('375px 当前会话收到评审只出现引导条，不遮挡输入；查看进入单屏；超长文件数不溢出', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(<SessionView sessionId="session-1" />, { mocks: buildMocks() });

    await expect.element(page.getByRole('textbox')).toBeVisible();

    emitUserEvent('session-review', {
      reviewId: 'rev-b3',
      sessionId: 'session-1',
      status: 'PENDING',
      files: longFiles,
    });

    await expect.element(page.getByTestId('review-nudge-bar')).toBeVisible();
    expect(page.getByTestId('review-nudge-text').element().textContent).toContain('42 个文件');
    // 引导条出现但对话输入仍在（不遮挡/不抢占布局）
    await expect.element(page.getByRole('textbox')).toBeVisible();
    expect(page.getByTestId('mobile-review-takeover').query()).toBeNull();
    expectNoHorizontalOverflow(document.documentElement);

    await page.getByTestId('review-nudge-view').click();

    await expect.element(page.getByTestId('mobile-review-takeover')).toBeVisible();
    await expect.element(page.getByTestId('mobile-review-file-select')).toBeVisible();
    // 打开评审后引导条隐藏（PRD 功能点 1）
    await waitFor(() => expect(page.getByTestId('review-nudge-bar').query()).toBeNull());
    expectNoHorizontalOverflow(document.documentElement);
  });
});
