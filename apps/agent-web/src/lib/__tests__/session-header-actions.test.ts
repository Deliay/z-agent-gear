import { describe, expect, it } from 'vitest';
import {
  ATTENTION_INLINE_MAX_WIDTH,
  canInlineAttentionMessage,
  estimateAttentionMessageWidth,
  resolveSessionHeaderActions,
  type SessionHeaderActionInput,
} from '../session-header-actions';
import type { HeaderMenuGroupId } from '../session-header-actions';

function baseInput(overrides: Partial<SessionHeaderActionInput> = {}): SessionHeaderActionInput {
  return {
    layout: 'wide',
    isMobile: false,
    hasEnvInfo: true,
    showAuthMethods: true,
    authRequired: false,
    showModelBadge: false,
    cliAttentionMessage: false,
    cliAttentionMessageCanInline: true,
    showArchived: false,
    showForkedFrom: false,
    showHandedOffFrom: false,
    showContinue: false,
    showTakeover: true,
    showTerminal: true,
    showAppPreview: true,
    checkpointUnsupported: false,
    showGitChanges: true,
    showReviewRecords: true,
    showFork: true,
    showHandoff: true,
    showExport: true,
    showArchive: true,
    showLogout: true,
    showClose: true,
    showDelete: true,
    showSplitOptions: true,
    showLiveToggle: true,
    ...overrides,
  };
}

function groupIds(input: SessionHeaderActionInput): HeaderMenuGroupId[] {
  return resolveSessionHeaderActions(input).menu.map((group) => group.id);
}

function allEntryIds(input: SessionHeaderActionInput): string[] {
  return resolveSessionHeaderActions(input)
    .menu.flatMap((group) => group.entries.map((entry) => entry.id));
}

describe('session-header-actions 动作/分组模型（T-SHC-AM）', () => {
  it('T-SHC-AM1 wide：仅完整工具栏与桌面更多菜单，无 overflow 菜单', () => {
    const actions = resolveSessionHeaderActions(baseInput({ layout: 'wide' }));
    expect(actions.header.toolbar).toBe(true);
    expect(actions.header.desktopMore).toBe(true);
    expect(actions.header.overflowTrigger).toBe(false);
    expect(actions.header.envCapsule).toBe(true);
    expect(actions.header.envCompactTrigger).toBe(false);
    expect(actions.menu).toEqual([]);
  });

  it('T-SHC-AM2 compact：顶栏保留继续与环境紧凑图标，无 overflow 分屏/预设，menu 无 horizontal/preset', () => {
    const actions = resolveSessionHeaderActions(baseInput({ layout: 'compact', showContinue: true }));
    expect(actions.header.toolbar).toBe(false);
    expect(actions.header.overflowTrigger).toBe(true);
    expect(actions.header.continueButton).toBe(true);
    expect(actions.header.envCompactTrigger).toBe(true);
    expect(actions.header.envCapsule).toBe(false);
    expect(actions.menu.find((g) => g.id === 'pinned-continue')).toBeUndefined();
    expect(actions.menu.find((g) => g.id === 'meta')?.entries.some((e) => e.id === 'env-info')).toBe(false);
    const ids = allEntryIds(baseInput({ layout: 'compact', showContinue: true }));
    expect(ids).not.toContain('continue');
    expect(ids).not.toContain('split-horizontal');
    expect(ids.some((id) => id.startsWith('preset-'))).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(['split-chat', 'split-vertical', 'live-toggle']));
  });

  it('T-SHC-AM3 narrow：继续仅置顶一次，不在会话组重复；环境信息进入 meta', () => {
    const input = baseInput({ layout: 'narrow', showContinue: true, showLogout: true, showClose: true });
    const actions = resolveSessionHeaderActions(input);
    expect(actions.header.continueButton).toBe(false);
    expect(actions.menu[0]).toEqual({
      id: 'pinned-continue',
      entries: [{ id: 'continue', testId: 'overflow-continue' }],
    });
    const continueEntries = actions.menu.flatMap((g) => g.entries).filter((e) => e.id === 'continue');
    expect(continueEntries).toHaveLength(1);
    expect(actions.menu.find((g) => g.id === 'session')?.entries.map((e) => e.id)).toEqual([
      'logout',
      'close',
      'delete',
    ]);
    expect(actions.menu.find((g) => g.id === 'meta')?.entries.some((e) => e.id === 'env-info')).toBe(true);
    expect(actions.header.envCompactTrigger).toBe(false);
  });

  it('T-SHC-AM4 同档位同一操作只出现一次（不重复入口）', () => {
    for (const layout of ['compact', 'narrow'] as const) {
      const actions = resolveSessionHeaderActions(baseInput({ layout, showContinue: true }));
      const ids = actions.menu.flatMap((group) => group.entries.map((entry) => entry.id));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('T-SHC-AM5 空分组/空分隔线不输出；无任何可见项时不渲染 overflow', () => {
    const actions = resolveSessionHeaderActions(baseInput({
      layout: 'narrow',
      isMobile: false,
      hasEnvInfo: false,
      showAuthMethods: false,
      authRequired: false,
      showModelBadge: false,
      cliAttentionMessage: false,
      showArchived: false,
      showForkedFrom: false,
      showHandedOffFrom: false,
      showContinue: false,
      showTakeover: false,
      showTerminal: false,
      showAppPreview: false,
      checkpointUnsupported: false,
      showGitChanges: false,
      showReviewRecords: false,
      showFork: false,
      showHandoff: false,
      showExport: false,
      showArchive: false,
      showLogout: false,
      showClose: false,
      showDelete: false,
      showSplitOptions: false,
      showLiveToggle: false,
      showCapabilities: false,
    }));
    expect(actions.menu.every((g) => g.entries.length > 0)).toBe(true);
    expect(actions.menu).toEqual([]);
    expect(actions.header.overflowTrigger).toBe(false);
  });

  it('T-SHC-AM6 菜单分组顺序为 pinned-continue / meta / auxiliary / split / session', () => {
    expect(
      groupIds(baseInput({
        layout: 'narrow',
        showContinue: true,
        showForkedFrom: true,
        showHandedOffFrom: true,
        showArchived: true,
        cliAttentionMessage: true,
        showModelBadge: true,
      })),
    ).toEqual(['pinned-continue', 'meta', 'auxiliary', 'split', 'session']);
  });

  it('T-SHC-AM7 移动端不提供终端与分屏切换；窄档仍按 D6 精简', () => {
    const compactMobile = resolveSessionHeaderActions(baseInput({
      layout: 'compact',
      isMobile: true,
      showTerminal: true,
      showSplitOptions: true,
      showLiveToggle: true,
    }));
    expect(allEntryIds({
      ...baseInput({ layout: 'compact', isMobile: true, showTerminal: true, showSplitOptions: true, showLiveToggle: true }),
    })).not.toContain('terminal');
    expect(compactMobile.menu.find((g) => g.id === 'split')).toBeUndefined();

    const narrowMobile = resolveSessionHeaderActions(baseInput({
      layout: 'narrow',
      isMobile: true,
      showTerminal: true,
      showSplitOptions: true,
      showLiveToggle: true,
      showContinue: true,
    }));
    expect(narrowMobile.menu.flatMap((g) => g.entries).some((e) => e.id === 'terminal')).toBe(false);
    expect(narrowMobile.menu.find((g) => g.id === 'split')).toBeUndefined();
    expect(narrowMobile.menu[0].id).toBe('pinned-continue');
  });

  it('T-SHC-AM8 认证：authRequired=true 永不进菜单且顶栏常驻交互；false 仅静态项进 meta', () => {
    for (const layout of ['wide', 'compact', 'narrow'] as const) {
      const interactive = resolveSessionHeaderActions(baseInput({ layout, authRequired: true }));
      expect(interactive.header.authInteractive).toBe(true);
      expect(interactive.header.authStatusBadge).toBe(false);
      expect(interactive.menu.flatMap((g) => g.entries).some((e) => e.id === 'auth-status')).toBe(false);
    }
    const authedWide = resolveSessionHeaderActions(baseInput({ layout: 'wide', authRequired: false }));
    expect(authedWide.header.authStatusBadge).toBe(true);
    expect(authedWide.header.authInteractive).toBe(false);
    for (const layout of ['compact', 'narrow'] as const) {
      const authed = resolveSessionHeaderActions(baseInput({ layout, authRequired: false }));
      expect(authed.header.authStatusBadge).toBe(false);
      expect(authed.menu.find((g) => g.id === 'meta')?.entries.some((e) => e.id === 'auth-status')).toBe(true);
    }
  });

  it('T-SHC-AM9 来源语义：分叉自只读、接力自可点击，均在 meta 组', () => {
    const actions = resolveSessionHeaderActions(baseInput({
      layout: 'narrow',
      showForkedFrom: true,
      showHandedOffFrom: true,
    }));
    const meta = actions.menu.find((g) => g.id === 'meta');
    expect(meta?.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(['forked-from', 'handed-off-from']),
    );
    expect(meta?.entries.find((e) => e.id === 'forked-from')?.testId).toBe('overflow-forked-from');
    expect(meta?.entries.find((e) => e.id === 'handed-off-from')?.testId).toBe('overflow-handed-off-from');
  });

  it('T-SHC-AM10 已归档/关注摘要/模型徽标按档位落位', () => {
    const wide = resolveSessionHeaderActions(baseInput({
      layout: 'wide',
      showArchived: true,
      cliAttentionMessage: true,
      showModelBadge: true,
    }));
    expect(wide.header.archivedBadge).toBe(true);
    expect(wide.header.attentionMessage).toBe(true);
    expect(wide.header.modelBadge).toBe(true);

    const compact = resolveSessionHeaderActions(baseInput({
      layout: 'compact',
      showArchived: true,
      cliAttentionMessage: true,
      showModelBadge: true,
    }));
    expect(compact.header.archivedBadge).toBe(false);
    expect(compact.header.attentionMessage).toBe(true);
    expect(compact.header.modelBadge).toBe(false);
    const compactMeta = compact.menu.find((g) => g.id === 'meta')?.entries.map((e) => e.id) ?? [];
    expect(compactMeta).toEqual(expect.arrayContaining(['archived', 'model-badge']));
    expect(compactMeta).not.toContain('cli-attention');

    // compact 不可完整内联（超长/Emoji 宽字形）时不渲染顶栏摘要，完整转入元信息区
    const compactOverflow = resolveSessionHeaderActions(baseInput({
      layout: 'compact',
      cliAttentionMessage: true,
      cliAttentionMessageCanInline: false,
    }));
    expect(compactOverflow.header.attentionMessage).toBe(false);
    const compactOverflowMeta = compactOverflow.menu.find((g) => g.id === 'meta')
      ?.entries.find((e) => e.id === 'cli-attention');
    expect(compactOverflowMeta?.testId).toBe('overflow-cli-attention');

    const narrow = resolveSessionHeaderActions(baseInput({
      layout: 'narrow',
      showArchived: true,
      cliAttentionMessage: true,
      showModelBadge: true,
    }));
    expect(narrow.header.attentionMessage).toBe(false);
    expect(narrow.menu.find((g) => g.id === 'meta')?.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(['archived', 'cli-attention', 'model-badge']),
    );
  });

  it('T-SHC-AM12 关注摘要内联宽度阈值：短文本可完整内联，长文本降级进菜单', () => {
    expect(ATTENTION_INLINE_MAX_WIDTH).toBe(108);
    expect(canInlineAttentionMessage('')).toBe(false);
    expect(canInlineAttentionMessage(null)).toBe(false);
    expect(canInlineAttentionMessage('CLI 等待输入确认')).toBe(true);
    expect(canInlineAttentionMessage('需要确认部署')).toBe(true);
    const longMessage = 'CLI 正在等待确认：请选择部署目标环境并输入发布审批令牌，此提示文本较长用于验证完整收纳';
    expect(estimateAttentionMessageWidth(longMessage)).toBeGreaterThan(ATTENTION_INLINE_MAX_WIDTH);
    expect(canInlineAttentionMessage(longMessage)).toBe(false);
  });

  it('T-SHC-AM13 关注摘要宽度估算对 Emoji/非 BMP 宽字形保守：12 个 Emoji 不可内联，6 个 Emoji 可内联', () => {
    const emojiOverflow = '😀'.repeat(12);
    expect(estimateAttentionMessageWidth(emojiOverflow)).toBeGreaterThan(ATTENTION_INLINE_MAX_WIDTH);
    expect(canInlineAttentionMessage(emojiOverflow)).toBe(false);
    expect(canInlineAttentionMessage('😀'.repeat(6))).toBe(true);
    const nonBmpWide = '𠀀'.repeat(12);
    expect(estimateAttentionMessageWidth(nonBmpWide)).toBeGreaterThan(ATTENTION_INLINE_MAX_WIDTH);
    expect(canInlineAttentionMessage(nonBmpWide)).toBe(false);
    const variationEmoji = '❤️'.repeat(8);
    expect(estimateAttentionMessageWidth(variationEmoji)).toBeGreaterThan(ATTENTION_INLINE_MAX_WIDTH);
    expect(canInlineAttentionMessage(variationEmoji)).toBe(false);
  });

  it('T-SHC-AM11 窄档仅桌面（!isMobile）保留分屏三态/实况，不含左右分栏与预设', () => {
    const actions = resolveSessionHeaderActions(baseInput({
      layout: 'narrow',
      splitMode: undefined,
    } as Partial<SessionHeaderActionInput> as SessionHeaderActionInput));
    const split = actions.menu.find((g) => g.id === 'split');
    expect(split?.entries.map((e) => e.id)).toEqual(['split-chat', 'split-vertical', 'live-toggle']);
    expect(split?.entries.some((e) => (e.id as string) === 'split-horizontal')).toBe(false);
    expect(split?.entries.some((e) => (e.id as string).startsWith('preset-'))).toBe(false);
  });
});
