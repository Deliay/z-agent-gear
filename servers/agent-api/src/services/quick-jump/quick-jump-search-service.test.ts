import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../workspace-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-context.js')>();
  return { ...actual, getWorkspaceContext: vi.fn() };
});

vi.mock('../session.js', () => ({
  sessionService: { findAllByUser: vi.fn() },
}));

vi.mock('../bot/bot-service.js', () => ({
  botService: { listForQuickJump: vi.fn() },
}));

vi.mock('../controller.js', () => ({
  controllerService: { findAllByUser: vi.fn() },
}));

vi.mock('../working-directory.js', () => ({
  workingDirectoryService: { findAllByUser: vi.fn() },
}));

vi.mock('../workflow/instance.js', () => ({
  workflowInstanceService: { listLight: vi.fn() },
}));

vi.mock('../workgroup/summary.js', () => ({
  listActiveGroupsForQuickJump: vi.fn(),
}));

vi.mock('../knowledge-base-service.js', () => ({
  knowledgeBaseService: { listTreeForQuickJump: vi.fn() },
}));

import { getWorkspaceContext } from '../workspace-context.js';
import { sessionService } from '../session.js';
import { botService } from '../bot/bot-service.js';
import { controllerService } from '../controller.js';
import { workingDirectoryService } from '../working-directory.js';
import { workflowInstanceService } from '../workflow/instance.js';
import { listActiveGroupsForQuickJump } from '../workgroup/summary.js';
import { knowledgeBaseService } from '../knowledge-base-service.js';
import { QuickJumpSearchService } from './quick-jump-search-service.js';

const USER = 'user-1';
const WS_ID = '507f1f77bcf86cd799439013';
const ws = {
  id: WS_ID,
  tenantId: 'tenant-1',
  type: 'normal' as const,
  role: 'admin' as const,
  readOnly: false,
  globalWorkspaceId: 'global-1',
};

function setupSources() {
  vi.mocked(sessionService.findAllByUser).mockResolvedValue([
    {
      id: 'sess-1',
      title: 'Fix login bug',
      cwd: '/work/app',
      worktreePath: '/work/app-wt',
      worktreeBranch: 'feature/login',
      controllerName: 'dev-controller',
      workspaceId: WS_ID,
      updatedAt: '2026-01-02T00:00:00.000Z',
    },
  ] as never);
  vi.mocked(botService.listForQuickJump).mockResolvedValue([
    {
      id: 'bot-1',
      name: 'Login Bot',
      slug: 'login-bot',
      description: 'assistant',
      scope: 'WORKSPACE',
      runtimeMode: 'HOSTED',
      updatedAt: '2026-01-03T00:00:00.000Z',
    },
  ] as never);
  vi.mocked(controllerService.findAllByUser).mockResolvedValue([
    {
      id: 'ctrl-1',
      name: 'login-controller',
      hostname: 'login-host',
      type: 'local',
      status: 'online',
      updatedAt: '2026-01-04T00:00:00.000Z',
    },
    {
      id: 'ctrl-off',
      name: 'login-offline',
      hostname: 'login-host',
      type: 'local',
      status: 'offline',
      updatedAt: '2026-01-04T00:00:00.000Z',
    },
  ] as never);
  vi.mocked(workingDirectoryService.findAllByUser).mockResolvedValue([
    { id: 'wd-1', name: 'login-repo', path: '/work/login', controllerId: 'ctrl-1' },
    { id: 'wd-2', name: 'other-repo', path: '/work/other', controllerId: 'ctrl-other' },
  ] as never);
  vi.mocked(workflowInstanceService.listLight).mockResolvedValue([
    {
      _id: 'wf-1',
      name: 'Login workflow',
      nodes: [
        { nodeId: 'n1', name: 'Login review', type: 'HUMAN', status: 'READY' },
        { nodeId: 'n2', name: 'Build', type: 'AI', status: 'DONE' },
      ],
      currentNodeNames: ['Login review'],
      lastNodeName: null,
      finishedAt: null,
      updatedAt: new Date('2026-01-05T00:00:00.000Z'),
    },
    {
      _id: 'wf-done',
      name: 'Login done',
      nodes: [],
      finishedAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  ] as never);
  vi.mocked(listActiveGroupsForQuickJump).mockResolvedValue([
    {
      id: 'wg-1',
      name: 'Login squad',
      goal: 'Improve login conversion',
      status: 'ACTIVE',
      updatedAt: '2026-01-06T00:00:00.000Z',
      memberCount: 3,
    },
  ]);
  vi.mocked(knowledgeBaseService.listTreeForQuickJump).mockResolvedValue([
    {
      knowledgeBaseId: 'kb-1',
      knowledgeBaseName: 'Engineering',
      path: '/docs/login.md',
      title: 'Login Guide',
      tags: ['login'],
      description: 'How login works',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-07T00:00:00.000Z',
    },
  ]);
}

describe('QuickJumpSearchService', () => {
  const service = new QuickJumpSearchService();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWorkspaceContext).mockReturnValue(ws);
    setupSources();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('有上下文：7 源并行调用既有可见性入口，SESSION 参数与 findAllByUser 唯一口径一致', async () => {
    const result = await service.search(USER, 'login', 20);

    expect(sessionService.findAllByUser).toHaveBeenCalledWith(USER, {
      includeWorkflowSessions: false,
      archived: false,
    });
    expect(botService.listForQuickJump).toHaveBeenCalledWith(USER);
    expect(controllerService.findAllByUser).toHaveBeenCalledWith(USER);
    expect(workingDirectoryService.findAllByUser).toHaveBeenCalledWith(USER);
    expect(workflowInstanceService.listLight).toHaveBeenCalledWith(USER, { archived: false });
    expect(listActiveGroupsForQuickJump).toHaveBeenCalledWith(USER);
    expect(knowledgeBaseService.listTreeForQuickJump).toHaveBeenCalledWith(USER);

    expect(result.partial).toBe(false);
    expect(result.truncated).toBe(false);
    const kinds = result.items.map((item) => item.kind).sort();
    expect(kinds).toEqual([
      'BOT',
      'CONTROLLER',
      'KNOWLEDGE_BASE_DOCUMENT',
      'SESSION',
      'WORKFLOW_INSTANCE',
      'WORKGROUP',
      'WORKING_DIRECTORY',
    ]);
    // 离线控制器与其下目录不出现
    expect(result.items.some((item) => item.id === 'ctrl-off')).toBe(false);
    const controller = result.items.find((item) => item.kind === 'CONTROLLER')!;
    expect(controller).toMatchObject({
      id: 'ctrl-1',
      title: 'login-controller',
      route: '/settings?controllerId=ctrl-1',
      workspaceId: WS_ID,
      updatedAt: '2026-01-04T00:00:00.000Z',
    });
    expect(controller.subtitle).toContain('local');
    const wd = result.items.find((item) => item.kind === 'WORKING_DIRECTORY')!;
    expect(wd).toMatchObject({
      id: 'wd-1',
      title: 'login-repo',
      route: '/sessions?workingDirectoryId=wd-1',
      workspaceId: WS_ID,
    });
    expect(wd.subtitle).toContain('login-controller');
    expect(wd.subtitle).toContain('/work/login');
    const wf = result.items.find((item) => item.kind === 'WORKFLOW_INSTANCE')!;
    expect(wf).toMatchObject({
      id: 'wf-1',
      title: 'Login workflow',
      route: '/workflows/wf-1',
      workspaceId: WS_ID,
    });
    expect(result.items.some((item) => item.id === 'wf-done')).toBe(false);
    const wg = result.items.find((item) => item.kind === 'WORKGROUP')!;
    expect(wg).toMatchObject({
      id: 'wg-1',
      title: 'Login squad',
      route: '/workgroups/wg-1',
      workspaceId: WS_ID,
      updatedAt: '2026-01-06T00:00:00.000Z',
    });
    expect(wg.subtitle).toContain('3');
    const kb = result.items.find((item) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT')!;
    expect(kb).toMatchObject({
      id: 'kb-1:/docs/login.md',
      title: 'Login Guide',
      route: '/knowledge-bases/kb-1/docs/login.md',
      workspaceId: WS_ID,
      updatedAt: '2026-01-07T00:00:00.000Z',
    });
    expect(kb.subtitle).toBe('Engineering · /docs/login.md');
    const session = result.items.find((item) => item.kind === 'SESSION')!;
    expect(session).toMatchObject({ id: 'sess-1', title: 'Fix login bug', route: '/sessions/sess-1' });
    const bot = result.items.find((item) => item.kind === 'BOT')!;
    expect(bot).toMatchObject({ id: 'bot-1', title: 'Login Bot', route: '/bots/bot-1' });
    expect(bot.subtitle).toContain('login-bot');
  });

  it('无上下文：Bot/KB 安全跳过且不调用服务，partial=true，workspaceId=null', async () => {
    vi.mocked(getWorkspaceContext).mockReturnValue(undefined);

    const result = await service.search(USER, 'login', 20);

    expect(botService.listForQuickJump).not.toHaveBeenCalled();
    expect(knowledgeBaseService.listTreeForQuickJump).not.toHaveBeenCalled();
    expect(sessionService.findAllByUser).toHaveBeenCalled();
    expect(result.partial).toBe(true);
    expect(result.items.every((item) => item.workspaceId === null)).toBe(true);
    expect(result.items.some((item) => item.kind === 'BOT')).toBe(false);
    expect(result.items.some((item) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT')).toBe(false);
  });

  it('单源异常/超时仅降级为空并置 partial=true，其余来源正常返回', async () => {
    vi.mocked(botService.listForQuickJump).mockRejectedValueOnce(new Error('bot query failed'));
    const result = await service.search(USER, 'login', 20);
    expect(result.partial).toBe(true);
    expect(result.items.some((item) => item.kind === 'BOT')).toBe(false);
    expect(result.items.some((item) => item.kind === 'SESSION')).toBe(true);

    vi.mocked(new QuickJumpSearchService().search.bind(service));
    const slowService = new QuickJumpSearchService();
    vi.mocked(sessionService.findAllByUser).mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    vi.useFakeTimers();
    const pending = slowService.search(USER, 'login', 20);
    await vi.advanceTimersByTimeAsync(200);
    const timedOut = await pending;
    expect(timedOut.partial).toBe(true);
    expect(timedOut.items.some((item) => item.kind === 'SESSION')).toBe(false);
    expect(timedOut.items.some((item) => item.kind === 'WORKFLOW_INSTANCE')).toBe(true);
  });

  it('空 query 返回空结果；候选上限/limit 截断与稳定排序', async () => {
    expect(await service.search(USER, '   ', 20)).toEqual({
      items: [],
      truncated: false,
      partial: false,
    });

    const sessions = Array.from({ length: 8 }, (_, index) => ({
      id: `sess-${index}`,
      title: `login item ${index}`,
      cwd: '/w',
      controllerName: 'dev',
      workspaceId: WS_ID,
      updatedAt: `2026-01-0${(index % 5) + 1}T00:00:00.000Z`,
    }));
    vi.mocked(sessionService.findAllByUser).mockResolvedValue(sessions as never);
    vi.mocked(botService.listForQuickJump).mockResolvedValue([]);
    vi.mocked(controllerService.findAllByUser).mockResolvedValue([]);
    vi.mocked(workingDirectoryService.findAllByUser).mockResolvedValue([]);
    vi.mocked(workflowInstanceService.listLight).mockResolvedValue([]);
    vi.mocked(listActiveGroupsForQuickJump).mockResolvedValue([]);
    vi.mocked(knowledgeBaseService.listTreeForQuickJump).mockResolvedValue([]);

    const limited = await service.search(USER, 'login', 3);
    expect(limited.items).toHaveLength(3);
    expect(limited.truncated).toBe(true);
    // 同分按 id 升序 + updatedAt 降序（同分同 updatedAt 时）
    const first = await service.search(USER, 'login', 20);
    const second = await service.search(USER, 'login', 20);
    expect(first.items.map((item) => item.id)).toEqual(second.items.map((item) => item.id));
    expect(first.truncated).toBe(false);

    // limit 10 → cap=30；创建 30 个匹配项触发来源候选上限
    const thirty = Array.from({ length: 30 }, (_, index) => ({
      id: `bulk-${String(index).padStart(2, '0')}`,
      title: `login bulk ${index}`,
      workspaceId: WS_ID,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    vi.mocked(sessionService.findAllByUser).mockResolvedValue(thirty as never);
    const capped = await service.search(USER, 'login', 10);
    expect(capped.truncated).toBe(true);
    expect(capped.items).toHaveLength(10);
  });

  it('匹配字段覆盖：SESSION cwd/worktreePath/worktreeBranch；WORKGROUP goal；KB title/path/tags/description', async () => {
    expect((await service.search(USER, '/work/app-wt', 20)).items.some((item) => item.kind === 'SESSION')).toBe(true);
    expect((await service.search(USER, 'feature/login', 20)).items.some((item) => item.kind === 'SESSION')).toBe(true);
    expect((await service.search(USER, 'conversion', 20)).items.some((item) => item.kind === 'WORKGROUP')).toBe(true);
    expect((await service.search(USER, 'How login works', 20)).items.some((item) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT')).toBe(true);
  });

  it('排序：score 降序 → kind 固定顺序 → updatedAt 降序（空值末尾）→ id asc', async () => {
    vi.mocked(sessionService.findAllByUser).mockResolvedValue([
      { id: 's-z', title: 'login', controllerName: 'c', updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 's-a', title: 'login', controllerName: 'c', updatedAt: '2026-01-01T00:00:00.000Z' },
    ] as never);
    vi.mocked(botService.listForQuickJump).mockResolvedValue([
      { id: 'b-prefix', name: 'login-bot', slug: 'x', description: '', scope: 'WORKSPACE', runtimeMode: 'HOSTED', updatedAt: null },
    ] as never);
    vi.mocked(controllerService.findAllByUser).mockResolvedValue([]);
    vi.mocked(workingDirectoryService.findAllByUser).mockResolvedValue([]);
    vi.mocked(workflowInstanceService.listLight).mockResolvedValue([]);
    vi.mocked(listActiveGroupsForQuickJump).mockResolvedValue([]);
    vi.mocked(knowledgeBaseService.listTreeForQuickJump).mockResolvedValue([]);

    const result = await service.search(USER, 'login', 20);
    // 精确 title=login 高于 bot 前缀 login-bot；同分 SESSION 按 id 升序
    expect(result.items.map((item) => item.id)).toEqual(['s-a', 's-z', 'b-prefix']);
  });
});
