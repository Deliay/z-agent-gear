import { describe, expect, it } from 'vitest';
import type { SessionInteractionData, SubagentNodeData } from '../../graphql/types';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import InteractionCard from './InteractionCard';
import SubagentAnchorCard from './SubagentAnchorCard';
import SubagentTreeNav from './SubagentTreeNav';

const LONG_UNBREAKABLE = 'A'.repeat(220);

function node(overrides: Partial<SubagentNodeData> = {}): SubagentNodeData {
  return {
    id: 'row-1',
    sessionId: 'sess-1',
    subagentId: 'sub-1',
    parentSubagentId: null,
    path: ['sub-1'],
    title: `子会话-${LONG_UNBREAKABLE}`,
    description: `描述-${LONG_UNBREAKABLE}`,
    state: 'running',
    stopReason: null,
    cancelSupported: false,
    toolCallId: 'tc-1',
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: '2026-12-06T10:00:05.000Z',
    updatedAt: '2026-12-06T10:00:05.000Z',
    ...overrides,
  };
}

function interaction(overrides: Partial<SessionInteractionData> = {}): SessionInteractionData {
  return {
    id: 'i-1',
    sessionId: 'sess-1',
    interactionId: 'el-1',
    kind: 'ELICITATION',
    status: 'ACCEPTED',
    mode: 'form',
    message: '已完成选择',
    requestedSchema: null,
    url: null,
    elicitationId: 'el-1',
    toolCallId: null,
    subagentId: 'sub-1',
    toolCall: null,
    options: null,
    response: null,
    expiresAt: null,
    createdAt: '2026-12-06T10:00:00.000Z',
    respondedAt: '2026-12-06T10:00:01.000Z',
    resolvedAt: '2026-12-06T10:00:01.000Z',
    history: [],
    ...overrides,
  };
}

describe('原生子会话界面布局溢出守卫（real Chromium）', () => {
  it('320px 窄视口下锚点卡片超长名称/描述不撑破容器', async () => {
    await setViewport('MOBILE_NARROW');
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <div data-testid="anchor-wrap" className="w-full min-w-0">
          <SubagentAnchorCard node={node()} ordinal={1} />
        </div>
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByText(/子会话-/)).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('anchor-wrap').element() as HTMLElement,
    );
  });

  it('320px 窄视口下交互卡「来自子会话」超长名称不撑破卡片', async () => {
    await setViewport('MOBILE_NARROW');
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <div data-testid="interaction-wrap" className="w-full min-w-0">
          <InteractionCard
            interaction={interaction()}
            subagentName={`子会话-${LONG_UNBREAKABLE}`}
          />
        </div>
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('interaction-subagent-source')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('interaction-wrap').element() as HTMLElement,
    );
  });

  it('窄面板内树导航长名称截断，不产生横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const nodes = [
      node({ subagentId: 'a', path: ['a'], title: `A-${LONG_UNBREAKABLE}` }),
      node({
        subagentId: 'b',
        parentSubagentId: 'a',
        path: ['a', 'b'],
        title: `B-${LONG_UNBREAKABLE}`,
      }),
    ];
    const screen = await renderWithProviders(
      <div className="flex min-h-dvh bg-background p-3">
        <aside data-testid="tree-wrap" className="w-[260px] min-w-0 shrink-0 rounded-lg border border-border p-2">
          <SubagentTreeNav nodes={nodes} currentSubagentId="b" onSelect={() => undefined} />
        </aside>
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('subagent-tree-node-a')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('tree-wrap').element() as HTMLElement,
    );
  });
});
