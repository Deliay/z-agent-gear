import { describe, expect, it, vi } from 'vitest';
import {
  expectElementWithinViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import type { WorkgroupMemberData, WorkgroupMessageData } from '@/graphql/workgroup';
import WorkgroupMessagesTab from '../WorkgroupMessagesTab';

const LONG_BODY = `长正文${'a'.repeat(400)}`;

const members: WorkgroupMemberData[] = [
  {
    id: 'm-1',
    slug: 'orchestrator',
    kind: 'ORCHESTRATOR',
    subject: '编排者',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: 'MEMBER_ISOLATED',
    worktreePath: '/w/orchestrator',
    worktreeBranch: 'wg/orchestrator',
    createdAt: '2026-12-13T00:00:00.000Z',
    destroyedAt: null,
  },
];

const messages: WorkgroupMessageData[] = [
  {
    id: 'msg-1',
    slug: 'm1',
    subject: `超长主题${'b'.repeat(120)}`,
    description: `超长摘要${'c'.repeat(120)}`,
    sender: 'orchestrator',
    receivers: [],
    unreadForHuman: false,
    delivery: 'INTERRUPT',
    createdAt: '2026-12-13T00:01:00.000Z',
  },
];

describe('WorkgroupMessagesTab 窄视口布局（T-WGSTB-WEB-B2）', () => {
  it('375px 下投递单选可用、长正文换行、标记不溢出，切换不丢正文', async () => {
    await setViewport({ width: 375, height: 812 });

    const screen = await renderWithProviders(
      <div data-testid="messages-shell" className="w-[375px] max-w-full">
        <WorkgroupMessagesTab
          messages={messages}
          workgroupId="wg-1"
          members={members}
          onLoadBody={vi.fn(async () => LONG_BODY)}
        />
      </div>,
      { withToaster: false },
    );

    // 默认普通；切换紧急不丢已输入正文
    const textarea = screen.getByLabelText('消息正文');
    await textarea.fill('紧急：请立即停止当前动作');
    await screen.getByRole('radio', { name: /紧急/ }).click();
    await expect.element(screen.getByRole('radio', { name: /紧急/ })).toBeChecked();
    expect((textarea.element() as HTMLTextAreaElement).value).toBe(
      '紧急：请立即停止当前动作',
    );

    // 投递方式标记不溢出
    const badge = screen.getByTestId('workgroup-message-delivery-m1');
    await expect.element(badge).toHaveTextContent('紧急');
    expectElementWithinViewport(badge.element() as HTMLElement);

    // 展开长正文：可断行，不产生横向溢出
    await screen.getByTestId('workgroup-message-row-m1').click();
    await expect.element(screen.getByText(LONG_BODY)).toBeVisible();

    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(screen.getByTestId('messages-shell').element() as HTMLElement);
  });
});
