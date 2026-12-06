import { describe, it } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import CompactionCard from '../CompactionCard';
import NoticeCard from '../NoticeCard';
import PlanCard from '../PlanCard';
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
