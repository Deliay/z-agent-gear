import { describe, it, expect } from 'vitest';
import {
  HANDOFF_PACK_MAX_CHARS,
  HANDOFF_MESSAGE_TEXT_MAX,
  HANDOFF_SECTION_TITLES,
  HANDOFF_TRUNCATED_MARKER,
  groupIntoRecentTurns,
  renderHandoffPack,
  type HandoffMessageLike,
} from './session-handoff-context.js';

function textMessage(direction: 'input' | 'output', text: string, id: string): HandoffMessageLike {
  return {
    id,
    direction,
    type: 'text',
    content: { sessionUpdate: direction === 'input' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text } },
  };
}

function baseInput() {
  return {
    sourceTitle: '重构调度器',
    customNote: '请接手完成重构',
    strategy: 'HYBRID' as const,
    recentTurnsCount: 6,
    plans: [
      {
        planId: 'plan-1',
        entries: [
          { content: '拆分 scheduler', status: 'completed' },
          { content: '补齐测试', status: 'in_progress' },
        ],
      },
    ],
    messages: [
      textMessage('input', '先把调度器拆开', 'm1'),
      textMessage('output', '好的，已完成第一版拆分', 'm2'),
      textMessage('input', '继续补测试', 'm3'),
      textMessage('output', '测试已补齐', 'm4'),
    ],
    compactionSummary: '此前完成了调度器主体拆分。',
    keyTurnsSummary: 'User: 继续补测试\nAssistant: 测试已补齐',
    git: {
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 2,
      behind: 1,
      staged: [{ path: 'a.ts', additions: 3, deletions: 1 }],
      unstaged: [],
      untracked: [{ path: 'b.ts', additions: 2, deletions: 0 }],
    },
    includeGitDiff: true,
  };
}

describe('session-handoff-context（T-HOFX1 五节完整性与策略）', () => {
  it('HYBRID 五节标题逐字且顺序正确', () => {
    const { pack } = renderHandoffPack(baseInput());
    const positions = Object.values(HANDOFF_SECTION_TITLES).map((title) => pack.indexOf(title));
    for (const [index, position] of positions.entries()) {
      expect(position, Object.values(HANDOFF_SECTION_TITLES)[index]).toBeGreaterThanOrEqual(0);
    }
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(pack).toContain('请接手完成重构');
    expect(pack).toContain('重构调度器');
    expect(pack).toContain('拆分 scheduler');
  });

  it('SUMMARY 含第 3 节且不含第 4 节', () => {
    const { pack } = renderHandoffPack({ ...baseInput(), strategy: 'SUMMARY' });
    expect(pack).toContain(HANDOFF_SECTION_TITLES.summary);
    expect(pack).not.toContain(HANDOFF_SECTION_TITLES.recentTurns);
  });

  it('RECENT_TURNS 含第 4 节且不含第 3 节', () => {
    const { pack } = renderHandoffPack({ ...baseInput(), strategy: 'RECENT_TURNS' });
    expect(pack).toContain(HANDOFF_SECTION_TITLES.recentTurns);
    expect(pack).not.toContain(HANDOFF_SECTION_TITLES.summary);
  });

  it('无 Git 仓库时省略第 5 节', () => {
    const { pack, sectionFlags } = renderHandoffPack({
      ...baseInput(),
      git: { isGitRepo: false },
    });
    expect(pack).not.toContain(HANDOFF_SECTION_TITLES.git);
    expect(sectionFlags.git).toBe('omitted');
  });
});

describe('session-handoff-context（T-HOFX2 过滤与截断）', () => {
  it('工具输出仅保留「工具名 + 文件路径」摘要且单条 ≤2,000', () => {
    const huge = 'x'.repeat(HANDOFF_MESSAGE_TEXT_MAX + 500);
    const messages: HandoffMessageLike[] = [
      textMessage('input', '跑一下检查', 'm1'),
      {
        id: 'm2',
        direction: 'output',
        type: 'tool_result',
        content: { title: 'run tests', locations: [{ path: 'src/a.ts' }], output: huge },
      },
      textMessage('output', '完成', 'm3'),
    ];
    const { pack } = renderHandoffPack({ ...baseInput(), messages });
    expect(pack).toContain('[工具] run tests src/a.ts');
    expect(pack).not.toContain(huge);
    for (const line of pack.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(HANDOFF_MESSAGE_TEXT_MAX + 20);
    }
  });

  it('超长文本消息单条截断到 2,000', () => {
    const messages = [textMessage('input', 'A'.repeat(5_000), 'm1')];
    const { pack } = renderHandoffPack({ ...baseInput(), messages, strategy: 'RECENT_TURNS' });
    expect(pack).toContain('A'.repeat(HANDOFF_MESSAGE_TEXT_MAX));
    expect(pack).not.toContain('A'.repeat(HANDOFF_MESSAGE_TEXT_MAX + 1));
  });

  it('最近轮次只取最后 N 轮', () => {
    const messages: HandoffMessageLike[] = [];
    for (let index = 1; index <= 5; index += 1) {
      messages.push(textMessage('input', `问题${index}`, `i${index}`));
      messages.push(textMessage('output', `回答${index}`, `o${index}`));
    }
    const { pack } = renderHandoffPack({
      ...baseInput(),
      messages,
      strategy: 'RECENT_TURNS',
      recentTurnsCount: 2,
    });
    expect(pack).toContain('问题4');
    expect(pack).toContain('问题5');
    expect(pack).not.toContain('问题3');
    expect(groupIntoRecentTurns(messages)).toHaveLength(5);
  });
});

describe('session-handoff-context（T-HOFX3 摘要与预算裁剪）', () => {
  it('Compaction 摘要与增量摘要同时呈现', () => {
    const { pack } = renderHandoffPack(baseInput());
    expect(pack).toContain('此前完成了调度器主体拆分。');
    expect(pack).toContain('继续补测试');
  });

  it('无增量摘要时回退确定性关键轮次摘要', () => {
    const { pack } = renderHandoffPack({
      ...baseInput(),
      incrementalSummary: null,
      keyTurnsSummary: '关键轮次：User 决定拆分调度器',
    });
    expect(pack).toContain('关键轮次：User 决定拆分调度器');
  });

  it('超过 24,000 字符时确定性裁剪且包尾标记', () => {
    const bigPlans = Array.from({ length: 3 }, (_, planIndex) => ({
      planId: `plan-${planIndex}`,
      entries: Array.from({ length: 40 }, (_, entryIndex) => ({
        content: `任务 ${planIndex}-${entryIndex} ${'P'.repeat(400)}`,
        status: 'pending',
      })),
    }));
    const bigMessages: HandoffMessageLike[] = [];
    for (let index = 0; index < 40; index += 1) {
      bigMessages.push(textMessage('input', `问题${index} ${'Q'.repeat(900)}`, `i${index}`));
      bigMessages.push(textMessage('output', `回答${index} ${'R'.repeat(900)}`, `o${index}`));
    }
    const { pack, truncated, sectionFlags } = renderHandoffPack({
      ...baseInput(),
      plans: bigPlans,
      messages: bigMessages,
      recentTurnsCount: 20,
      compactionSummary: 'S'.repeat(10_000),
      git: {
        isGitRepo: true,
        currentBranch: 'feat/x',
        staged: Array.from({ length: 60 }, (_, index) => ({ path: `s${index}.ts`, additions: 1, deletions: 1 })),
        unstaged: Array.from({ length: 60 }, (_, index) => ({ path: `u${index}.ts`, additions: 1, deletions: 1 })),
        untracked: Array.from({ length: 60 }, (_, index) => ({ path: `n${index}.ts`, additions: 1, deletions: 1 })),
      },
    });
    expect(pack.length).toBeLessThanOrEqual(HANDOFF_PACK_MAX_CHARS);
    expect(truncated).toBe(true);
    expect(pack.endsWith(HANDOFF_TRUNCATED_MARKER)).toBe(true);
    // 保底最近 1 轮：最后一条消息仍在包内
    expect(pack).toContain('问题39');
    expect(sectionFlags.turnsDropped).toBeGreaterThan(0);
  });

  it('customNote 超 2,000 时首次即硬截断', () => {
    const { pack } = renderHandoffPack({ ...baseInput(), customNote: 'N'.repeat(5_000) });
    expect(pack).toContain('N'.repeat(2_000));
    expect(pack).not.toContain('N'.repeat(2_001));
  });
});

describe('session-handoff-context（T-HOFX4 Git 清单裁剪顺序）', () => {
  const files = (prefix: string) =>
    Array.from({ length: 60 }, (_, index) => ({
      path: `${prefix}${index}.ts`,
      additions: 1,
      deletions: 1,
    }));

  it('超预算时 Git 清单先 50→20 再整节移除，且标注省略', () => {
    const { pack } = renderHandoffPack({
      ...baseInput(),
      plans: [],
      messages: [textMessage('input', 'x'.repeat(2_000), 'm1')],
      strategy: 'HYBRID',
      compactionSummary: 'S'.repeat(20_000),
      git: {
        isGitRepo: true,
        currentBranch: 'feat/x',
        baseBranch: 'main',
        ahead: 1,
        behind: 0,
        staged: files('s'),
        unstaged: files('u'),
        untracked: files('n'),
      },
    });
    expect(pack.length).toBeLessThanOrEqual(HANDOFF_PACK_MAX_CHARS);
    if (pack.includes(HANDOFF_SECTION_TITLES.git)) {
      const gitBlock = pack.split(HANDOFF_SECTION_TITLES.git)[1] ?? '';
      for (const group of gitBlock.split(/- (暂存改动|未暂存改动|未跟踪文件)/).filter((part) => part.startsWith('（'))) {
        const entries = group.split('\n').filter((line) => line.startsWith('  - '));
        expect(entries.length).toBeLessThanOrEqual(20);
      }
      expect(gitBlock).toContain('已截断');
    }
  });
});
