import { describe, expect, it } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import CompactionCard from '../CompactionCard';
import NoticeCard from '../NoticeCard';
import PlanCard from '../PlanCard';
import PlanFloatingCard from '../PlanFloatingCard';
import SessionHeader from '../SessionHeader';
import NewSessionDialog from '../NewSessionDialog';
import MessageList from '../MessageList';
import {
  GET_ACP_CAPABILITIES,
  GET_ACP_SERVER_OPTIONS,
  GET_ENABLED_WORKING_DIRECTORIES,
  GET_SESSION_CAPABILITY_SNAPSHOTS,
} from '../../../graphql/queries';
import type { AcpMessage } from '../group-messages';
import type { SessionPlanData } from '../../../graphql/types';

function message(id: string, content: Record<string, unknown>): AcpMessage {
  return {
    id,
    sessionId: 'session-1',
    direction: 'output',
    type: 'text',
    content,
    metadata: null,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

const LONG_TOKEN = 'https://example.com/' + 'a'.repeat(400);

const markdownPlan: SessionPlanData = {
  planId: 'long',
  planType: 'MARKDOWN',
  entries: [],
  content: `# 计划\n\n${LONG_TOKEN}`,
  path: `/repo/${'b'.repeat(200)}/plan.md`,
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('会话体验卡片（T-SXPW-OVF 真实浏览器溢出守卫）', () => {
  it('窄视口下通知卡片无横向溢出', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(
      <NoticeCard
        messages={[message('notice-1', {
          sessionUpdate: 'notice',
          severity: 'error',
          title: LONG_TOKEN,
          description: LONG_TOKEN,
        })]}
      />,
    );

    expectNoHorizontalOverflow();
  });

  it('窄视口下压缩摘要展开无横向溢出', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(
      <CompactionCard
        messages={[message('cmp-1', {
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-1',
          status: 'completed',
          summary: [{ type: 'text', text: LONG_TOKEN }],
        })]}
      />,
    );

    const expand = document.body.querySelector('button');
    expand?.click();
    expectNoHorizontalOverflow();
  });

  it('窄视口下 markdown 计划卡片无横向溢出', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(<PlanCard plan={markdownPlan} defaultCollapsed={false} />);

    expectNoHorizontalOverflow();
  });
});

describe('计划/改名/系统提示词（T-SXPW-OVF 扩展）', () => {
  const headerSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: '开发主机',
    title: '标'.repeat(200),
    acpServerType: 'opencode',
    status: 'idling',
    externalSessionId: null,
    cwd: '/repo/demo',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
  };

  const longPlan = (planId: string, label: string): SessionPlanData => ({
    planId,
    planType: 'ITEMS',
    entries: [{ content: label, priority: 'high', status: 'in_progress' }],
    content: null,
    path: null,
    updatedAt: '2026-01-01T00:00:00Z',
  });

  it('窄视口下多计划吸顶摘要（长计划标识/长条目）无横向溢出', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(
      <PlanFloatingCard
        plans={[
          longPlan('p'.repeat(120), '超长任务条目' + 'x'.repeat(180)),
          longPlan('q'.repeat(120), '第二条超长任务条目' + 'y'.repeat(180)),
        ]}
      />,
    );

    expectNoHorizontalOverflow();
  });

  it('窄视口下顶栏改名输入（200 字标题 + 校验错误）无横向溢出', async () => {
    await setViewport('MOBILE');
    const screen = await renderWithProviders(
      <SessionHeader
        session={headerSession}
        status="idling"
        onClose={() => undefined}
        onDelete={() => undefined}
        onRenameTitle={async () => ({ title: 'x', syncedToAgent: true })}
      />,
    );

    fireEvent.click(screen.getByText(headerSession.title).element());
    const input = document.body.querySelector('input[data-testid="session-title-input"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'z'.repeat(201) } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }).element());

    await waitFor(() => {
      if (!document.body.textContent?.includes('标题不能超过 200 个字符')) {
        throw new Error('inline error not rendered yet');
      }
    });
    expectNoHorizontalOverflow();
  });

  it('窄视口下系统提示词长无空格内容无横向溢出', async () => {
    await setViewport('MOBILE');
    const longText = 'w'.repeat(32000);
    const screen = await renderWithProviders(
      <NewSessionDialog
        controllers={[{ id: 'ctrl-1', name: '开发主机', status: 'online' }]}
        onClose={() => undefined}
        onCreate={() => undefined}
        existingWorktreePath="/repo/.worktrees/feat-a"
        existingControllerId="ctrl-1"
        existingWorkingDirectoryId="ws-1"
      />,
      {
        mocks: [
          {
            request: { query: GET_ENABLED_WORKING_DIRECTORIES, variables: { controllerId: 'ctrl-1' } },
            result: {
              data: {
                workingDirectories: [
                  { id: 'ws-1', controllerId: 'ctrl-1', path: '/repo', name: 'repo', isGitRepo: false, defaultBranch: null },
                ],
              },
            },
          },
          {
            request: { query: GET_ACP_CAPABILITIES, variables: { controllerId: 'ctrl-1' } },
            result: { data: { acpCapabilities: [] } },
          },
          {
            request: { query: GET_ACP_SERVER_OPTIONS, variables: { controllerId: 'ctrl-1', acpServerType: 'opencode' } },
            result: { data: { acpServerOptions: { modes: [], models: [], currentModeId: null, currentModelId: null, probedAt: null } } },
          },
          {
            request: { query: GET_SESSION_CAPABILITY_SNAPSHOTS, variables: { controllerId: 'ctrl-1' } },
            result: { data: { sessions: [] } },
          },
        ],
      },
    );

    const workingDirectorySelect = screen.getByRole('combobox', { name: '工作目录' });
    await expect.element(workingDirectorySelect).toBeVisible();
    await expect.element(workingDirectorySelect).toHaveTextContent('repo');
    const textarea = screen.getByTestId('system-prompt-input').element() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: longText } });

    expectNoHorizontalOverflow();
  });
});

describe('计划摘要吸顶（T-SXPW-STICKY 真实滚动守卫）', () => {
  const manyMessages = Array.from({ length: 60 }, (_, index) => ({
    id: `msg-${index}`,
    sessionId: 'session-1',
    direction: 'output',
    type: 'text',
    content: {
      sessionUpdate: 'agent_message_chunk',
      messageId: `m-${index}`,
      content: { type: 'text', text: `第 ${index + 1} 条消息内容，用于撑高滚动区域。` },
    },
    metadata: null,
    createdAt: `2026-01-01T00:${String(index % 60).padStart(2, '0')}:00Z`,
  }));

  const itemsPlan: SessionPlanData = {
    planId: 'default',
    planType: 'ITEMS',
    entries: [{ content: '吸顶计划任务', priority: 'high', status: 'in_progress' }],
    content: null,
    path: null,
    updatedAt: '2026-01-01T00:00:00Z',
  };

  const markdownPlan: SessionPlanData = {
    planId: 'long-plan',
    planType: 'MARKDOWN',
    entries: [],
    content: `# 长计划\n\n${'细节说明'.repeat(500)}`,
    path: '/repo/plan.md',
    updatedAt: '2026-01-01T00:00:00Z',
  };

  async function scrollToBottomAndCheckSticky(plan: SessionPlanData) {
    const screen = await renderWithProviders(
      <div style={{ height: 500, display: 'flex', flexDirection: 'column' }}>
        <MessageList messages={manyMessages} plans={[plan]} />
      </div>,
    );
    expect(screen.getByTestId('message-scroll-container')).toBeDefined();

    const scroller = document.querySelector('[data-testid="message-scroll-container"]') as HTMLElement;
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);

    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const sticky = document.querySelector('[data-testid="plan-floating-card"]') as HTMLElement;
    const scrollerRect = scroller.getBoundingClientRect();
    const stickyRect = sticky.getBoundingClientRect();
    // 滚动到底后吸顶摘要仍需处于滚动容器可视区内（sticky 包含块 = message-reading-column）
    expect(stickyRect.bottom).toBeGreaterThan(scrollerRect.top);
    expect(stickyRect.top).toBeLessThan(scrollerRect.bottom);
  }

  it('ITEMS 计划滚动到底后吸顶摘要仍可见', async () => {
    await setViewport({ width: 1024, height: 800 });
    await scrollToBottomAndCheckSticky(itemsPlan);
  });

  it('markdown 折叠计划滚动到底后吸顶摘要仍可见', async () => {
    await setViewport({ width: 1024, height: 800 });
    await scrollToBottomAndCheckSticky(markdownPlan);
  });
});
