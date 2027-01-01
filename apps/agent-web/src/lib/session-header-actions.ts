/**
 * 会话标题栏操作/元信息优先级模型（Issue #945）。
 *
 * 纯函数：输入由 SessionHeader 既有 props 与能力/状态门控派生出的布尔结果，
 * 输出各档位的顶栏常驻区与「更多操作」菜单分组；不读取 DOM、不新造权限。
 */

import type { LayoutTier } from './container-layout';

export type HeaderTier = LayoutTier;

export type HeaderMenuGroupId =
  | 'pinned-continue'
  | 'meta'
  | 'auxiliary'
  | 'split'
  | 'session';

export type HeaderActionId =
  | 'continue'
  | 'env-info'
  | 'forked-from'
  | 'handed-off-from'
  | 'auth-status'
  | 'archived'
  | 'takeover-active'
  | 'cli-attention'
  | 'model-badge'
  | 'takeover'
  | 'terminal'
  | 'capabilities'
  | 'app-preview'
  | 'checkpoints'
  | 'git-changes'
  | 'review-records'
  | 'fork'
  | 'handoff'
  | 'export'
  | 'archive'
  | 'split-chat'
  | 'split-vertical'
  | 'live-toggle'
  | 'logout'
  | 'close'
  | 'delete';

export interface SessionHeaderActionInput {
  layout: HeaderTier;
  isMobile: boolean;
  /** 当前是否存在可展示的环境信息（已排除 hosted / 无字段） */
  hasEnvInfo: boolean;
  showAuthMethods: boolean;
  authRequired: boolean;
  showModelBadge: boolean;
  cliAttentionMessage: boolean;
  /** 关注摘要是否可在单行内联宽度内完整展示（canInlineAttentionMessage 结果） */
  cliAttentionMessageCanInline: boolean;
  showArchived: boolean;
  showForkedFrom: boolean;
  showHandedOffFrom: boolean;
  showContinue: boolean;
  showTakeover: boolean;
  showTerminal: boolean;
  showAppPreview: boolean;
  checkpointUnsupported: boolean;
  showGitChanges: boolean;
  showReviewRecords: boolean;
  showFork: boolean;
  showHandoff: boolean;
  showExport: boolean;
  showArchive: boolean;
  showLogout: boolean;
  showClose: boolean;
  showDelete: boolean;
  /** 是否提供分屏切换（已含 onSplitModeChange && splitMode） */
  showSplitOptions: boolean;
  /** splitMode !== chat 且存在 onLiveChange */
  showLiveToggle: boolean;
  /** 能力清单入口（缺省 true） */
  showCapabilities?: boolean;
}

export interface HeaderMenuEntry {
  id: HeaderActionId;
  testId: string;
}

export interface HeaderMenuGroup {
  id: HeaderMenuGroupId;
  entries: HeaderMenuEntry[];
}

export interface SessionHeaderHeaderActions {
  envCapsule: boolean;
  envCompactTrigger: boolean;
  attentionMessage: boolean;
  archivedBadge: boolean;
  forkedFrom: boolean;
  handedOffFrom: boolean;
  authInteractive: boolean;
  authStatusBadge: boolean;
  modelBadge: boolean;
  continueButton: boolean;
  toolbar: boolean;
  desktopMore: boolean;
  overflowTrigger: boolean;
}

export interface SessionHeaderActions {
  header: SessionHeaderHeaderActions;
  menu: HeaderMenuGroup[];
}

function entry(id: HeaderActionId, testId: string): HeaderMenuEntry {
  return { id, testId };
}

/**
 * 宽档内联关注摘要的最大估算宽度（px）。
 * 超过阈值时不内联（避免 truncate 截断丢失信息），完整摘要转入桌面「更多操作」菜单。
 */
export const ATTENTION_INLINE_MAX_WIDTH = 108;

const WIDE_CHAR_PATTERN = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
/** Emoji 及默认 Emoji 呈现字形；字体回退宽度通常大于 1em，估算需保守放大 */
const EMOJI_GLYPH_PATTERN = /(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})/u;

function isEmojiOrAstralWideGlyph(char: string): boolean {
  const codePoint = char.codePointAt(0);
  if (codePoint === undefined) return false;
  // 非 BMP 字符统一按宽字形处理（Emoji / 扩展 CJK 等），避免代理对按窄字符低估
  if (codePoint > 0xffff) return true;
  if (EMOJI_GLYPH_PATTERN.test(char)) return true;
  // 变体选择符、组合用 enclosing keycap、ZWJ 组成的 Emoji 序列：按宽字形累加
  return (
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    codePoint === 0x20e3 ||
    codePoint === 0x200d
  );
}

/**
 * 保守估算 12px 字号下的单行文本宽度：
 * Emoji/非 BMP 宽字形按 16px、CJK 等宽字符按 12px、窄字符按 8.4px、空白按 4.2px。
 * 宁可低估内联容量（超阈值转入更多菜单），也不让内联文本溢出自身盒子或覆盖相邻入口。
 */
export function estimateAttentionMessageWidth(text: string): number {
  let width = 0;
  for (const char of Array.from(text)) {
    if (/\s/.test(char)) width += 4.2;
    else if (isEmojiOrAstralWideGlyph(char)) width += 16;
    else if (WIDE_CHAR_PATTERN.test(char)) width += 12;
    else width += 8.4;
  }
  return width;
}

/** 宽档关注摘要是否可完整内联（不截断）；过长时返回 false 由菜单完整承载 */
export function canInlineAttentionMessage(text: string | null | undefined): boolean {
  if (!text) return false;
  return estimateAttentionMessageWidth(text) <= ATTENTION_INLINE_MAX_WIDTH;
}

export function resolveSessionHeaderActions(
  input: SessionHeaderActionInput,
): SessionHeaderActions {
  const isWide = input.layout === 'wide';
  const isCompact = input.layout === 'compact';
  const isNarrow = input.layout === 'narrow';

  const header: SessionHeaderHeaderActions = {
    envCapsule: isWide && input.hasEnvInfo && !input.isMobile,
    envCompactTrigger: isCompact && input.hasEnvInfo && !input.isMobile,
    // wide 始终由顶层决定是否内联（超长/空间不足时进桌面更多菜单）；compact 仅在可完整内联时渲染摘要
    attentionMessage: input.cliAttentionMessage
      && (isWide || (isCompact && input.cliAttentionMessageCanInline)),
    archivedBadge: input.showArchived && isWide,
    forkedFrom: input.showForkedFrom && isWide,
    handedOffFrom: input.showHandedOffFrom && isWide,
    authInteractive: input.showAuthMethods && input.authRequired,
    authStatusBadge: input.showAuthMethods && !input.authRequired && isWide,
    modelBadge: input.showModelBadge && isWide,
    continueButton: input.showContinue && (isWide || isCompact),
    toolbar: isWide,
    desktopMore: isWide,
    overflowTrigger: false,
  };

  const menu: HeaderMenuGroup[] = [];

  if (!isWide) {
    if (isNarrow && input.showContinue) {
      menu.push({
        id: 'pinned-continue',
        entries: [entry('continue', 'overflow-continue')],
      });
    }

    const metaEntries: HeaderMenuEntry[] = [];
    if (isNarrow && input.hasEnvInfo) {
      metaEntries.push(entry('env-info', 'overflow-env-info'));
    }
    if (input.showForkedFrom) {
      metaEntries.push(entry('forked-from', 'overflow-forked-from'));
    }
    if (input.showHandedOffFrom) {
      metaEntries.push(entry('handed-off-from', 'overflow-handed-off-from'));
    }
    if (input.showAuthMethods && !input.authRequired) {
      metaEntries.push(entry('auth-status', 'overflow-auth-status'));
    }
    if (input.showArchived) {
      metaEntries.push(entry('archived', 'overflow-archived'));
    }
    // narrow 始终由菜单承载摘要；compact 仅在超长/宽字形不可完整内联时收入元信息区
    if (
      input.cliAttentionMessage
      && (isNarrow || (isCompact && !input.cliAttentionMessageCanInline))
    ) {
      metaEntries.push(entry('cli-attention', 'overflow-cli-attention'));
    }
    if (input.showModelBadge) {
      metaEntries.push(entry('model-badge', 'overflow-model-badge'));
    }
    if (metaEntries.length > 0) {
      menu.push({ id: 'meta', entries: metaEntries });
    }

    const auxiliaryEntries: HeaderMenuEntry[] = [];
    if (input.showTakeover) {
      auxiliaryEntries.push(entry('takeover', 'overflow-terminal-takeover'));
    }
    if (input.showTerminal && !input.isMobile) {
      auxiliaryEntries.push(entry('terminal', 'overflow-terminal'));
    }
    if (input.showCapabilities !== false) {
      auxiliaryEntries.push(entry('capabilities', 'overflow-capabilities'));
    }
    if (input.showAppPreview) {
      auxiliaryEntries.push(entry('app-preview', 'overflow-app-preview'));
    }
    if (input.checkpointUnsupported) {
      auxiliaryEntries.push(entry('checkpoints', 'overflow-checkpoints'));
    }
    if (input.showGitChanges) {
      auxiliaryEntries.push(entry('git-changes', 'overflow-git-changes'));
    }
    if (input.showReviewRecords) {
      auxiliaryEntries.push(entry('review-records', 'overflow-review-records'));
    }
    if (input.showFork) {
      auxiliaryEntries.push(entry('fork', 'overflow-fork'));
    }
    if (input.showHandoff) {
      auxiliaryEntries.push(entry('handoff', 'overflow-handoff'));
    }
    if (input.showExport) {
      auxiliaryEntries.push(entry('export', 'overflow-export'));
    }
    if (input.showArchive) {
      auxiliaryEntries.push(entry('archive', 'overflow-archive'));
    }
    if (auxiliaryEntries.length > 0) {
      menu.push({ id: 'auxiliary', entries: auxiliaryEntries });
    }

    if (!input.isMobile && input.showSplitOptions) {
      const splitEntries: HeaderMenuEntry[] = [
        entry('split-chat', 'overflow-split-mode-chat'),
        entry('split-vertical', 'overflow-split-mode-vertical'),
      ];
      if (input.showLiveToggle) {
        splitEntries.push(entry('live-toggle', 'overflow-live-toggle'));
      }
      menu.push({ id: 'split', entries: splitEntries });
    }

    const sessionEntries: HeaderMenuEntry[] = [];
    if (input.showLogout) {
      sessionEntries.push(entry('logout', 'overflow-logout'));
    }
    if (input.showClose) {
      sessionEntries.push(entry('close', 'overflow-close'));
    }
    if (input.showDelete) {
      sessionEntries.push(entry('delete', 'overflow-delete'));
    }
    if (sessionEntries.length > 0) {
      menu.push({ id: 'session', entries: sessionEntries });
    }
  }

  header.overflowTrigger = !isWide && menu.length > 0;

  return { header, menu };
}
