/**
 * 跨 Harness 会话接力（Portable Handoff，#726）交接包装配。
 *
 * 纯函数层（无 I/O、不 touch DB/Redis）：把源会话的计划 / 消息 / 摘要 / Git 状态
 * 渲染为固定五节 Markdown，并在 24,000 字符预算内按 D3 确定性顺序裁剪。
 * 节标题与顺序为冻结口径（实现计划 D2），测试逐字断言。
 */

import { extractMessageText } from './checkpoint-context.js';

/** 交接包总长度上限（字符数） */
export const HANDOFF_PACK_MAX_CHARS = 24_000;
/** 单条消息渲染文本上限（字符数） */
export const HANDOFF_MESSAGE_TEXT_MAX = 2_000;
/** Git 文件清单初始/截断上限 */
export const HANDOFF_GIT_LIST_MAX = 50;
export const HANDOFF_GIT_LIST_TRUNCATED = 20;
/** 执行计划取前 N 个（按 updatedAt desc 已排序） */
export const HANDOFF_PLAN_MAX_SECTIONS = 2;
/** 单计划条目裁剪上限 */
export const HANDOFF_PLAN_MAX_ENTRIES = 10;
/** 最近轮次入参边界 */
export const HANDOFF_RECENT_TURNS_MIN = 1;
export const HANDOFF_RECENT_TURNS_MAX = 20;
/** 交接备注上限 */
export const HANDOFF_CUSTOM_NOTE_MAX = 2_000;

export const HANDOFF_SECTION_TITLES = {
  intro: '## 1. 交接说明与任务目标',
  plan: '## 2. 当前执行计划',
  summary: '## 3. 历史对话摘要',
  recentTurns: '## 4. 最近关键对话',
  git: '## 5. Git 状态与变更摘要',
} as const;

export const HANDOFF_TRUNCATED_MARKER = '（内容已按长度裁剪）';

export type HandoffContextStrategy = 'SUMMARY' | 'RECENT_TURNS' | 'HYBRID';

export interface HandoffMessageLike {
  id?: string;
  direction: 'input' | 'output' | string;
  type?: string;
  content?: unknown;
  createdAt?: Date | string;
}

export interface HandoffPlanEntryLike {
  content?: string | null;
  status?: string | null;
  priority?: string | null;
}

export interface HandoffPlanLike {
  planId: string;
  planType?: string | null;
  entries?: HandoffPlanEntryLike[] | null;
  content?: string | null;
}

export interface HandoffGitFileLike {
  path: string;
  changeType?: string | null;
  additions?: number | null;
  deletions?: number | null;
  binary?: boolean;
}

export interface HandoffGitStatusLike {
  isGitRepo?: boolean;
  currentBranch?: string | null;
  baseBranch?: string | null;
  ahead?: number;
  behind?: number;
  staged?: HandoffGitFileLike[];
  unstaged?: HandoffGitFileLike[];
  untracked?: HandoffGitFileLike[];
  totalCount?: number;
}

export interface RenderHandoffPackInput {
  sourceTitle: string;
  sourceSessionId?: string | null;
  customNote?: string | null;
  strategy: HandoffContextStrategy;
  recentTurnsCount: number;
  plans?: HandoffPlanLike[] | null;
  /** 已按 createdAt 升序、已过滤 reverted / 子会话的消息 */
  messages?: HandoffMessageLike[] | null;
  /** 最近一次 Compaction 摘要（原文） */
  compactionSummary?: string | null;
  /** 模型生成的增量摘要 */
  incrementalSummary?: string | null;
  /** 模型不可用时的确定性关键轮次摘要（用户意图 + 回复首段） */
  keyTurnsSummary?: string | null;
  git?: HandoffGitStatusLike | null;
  includeGitDiff?: boolean;
}

export interface HandoffPackSectionFlags {
  git: 'full' | 'truncated' | 'omitted';
  summaryTrimmed: boolean;
  turnsDropped: number;
  plansTrimmed: boolean;
  noteTruncated: boolean;
}

export interface RenderedHandoffPack {
  pack: string;
  truncated: boolean;
  sectionFlags: HandoffPackSectionFlags;
}

function clampText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** 工具类消息只保留「工具名 + 文件路径」摘要行（单条 ≤ HANDOFF_MESSAGE_TEXT_MAX）。 */
function extractToolSummary(content: unknown): string {
  if (typeof content === 'string') return clampText(content.trim(), HANDOFF_MESSAGE_TEXT_MAX);
  if (!content || typeof content !== 'object') return '';
  const record = content as Record<string, unknown>;
  const nameCandidates = [record.title, record.name, record.toolName, record.kind, record.tool];
  const name = nameCandidates.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const paths: string[] = [];
  const locations = record.locations;
  if (Array.isArray(locations)) {
    for (const entry of locations) {
      if (entry && typeof entry === 'object') {
        const candidate = (entry as Record<string, unknown>).path;
        if (typeof candidate === 'string' && candidate) paths.push(candidate);
      }
    }
  }
  for (const key of ['path', 'filePath', 'file']) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate) paths.push(candidate);
  }
  const parts = [name?.trim() || 'tool', ...paths];
  return clampText(parts.join(' '), HANDOFF_MESSAGE_TEXT_MAX);
}

function renderMessageLine(message: HandoffMessageLike): string | null {
  const type = message.type ?? 'text';
  const role = message.direction === 'input' ? 'User' : 'Assistant';
  if (type === 'tool_call' || type === 'tool_result') {
    const summary = extractToolSummary(message.content);
    if (!summary) return null;
    return `[工具] ${clampText(summary, HANDOFF_MESSAGE_TEXT_MAX)}`;
  }
  if (type === 'notice' || type === 'compaction') return null;
  const text = extractMessageText(message.content);
  if (!text) return null;
  return `${role}: ${clampText(text, HANDOFF_MESSAGE_TEXT_MAX)}`;
}

/**
 * 轮次分组：每条 input 开启新一轮，后续 output/tool 消息归属该轮；
 * 首部无 input 的 output 单独成一组（保证不丢内容）。
 */
export function groupIntoRecentTurns(messages: HandoffMessageLike[]): string[][] {
  const turns: string[][] = [];
  for (const message of messages) {
    const line = renderMessageLine(message);
    const startsTurn = message.direction === 'input';
    if (startsTurn || turns.length === 0) {
      turns.push(line ? [line] : []);
      continue;
    }
    if (line) turns[turns.length - 1].push(line);
  }
  return turns.filter((lines) => lines.length > 0);
}

function renderPlans(plans: HandoffPlanLike[], maxEntries: number): string {
  const sections = plans.slice(0, HANDOFF_PLAN_MAX_SECTIONS);
  if (sections.length === 0) return '（源会话暂无执行计划）';
  return sections
    .map((plan, index) => {
      const allEntries = (plan.entries ?? []).filter(
        (entry) => typeof entry.content === 'string' && entry.content.trim().length > 0,
      );
      const kept = allEntries.slice(0, maxEntries);
      const omitted = allEntries.length - kept.length;
      const lines = kept.map((entry) => {
        const status = entry.status ? `[${entry.status}] ` : '';
        return `- ${status}${clampText(String(entry.content).trim(), HANDOFF_MESSAGE_TEXT_MAX)}`;
      });
      if (omitted > 0) lines.push(`（其余 ${omitted} 条已省略）`);
      const content = (plan.content ?? '').trim();
      const body = lines.length > 0 ? lines.join('\n') : content ? clampText(content, HANDOFF_MESSAGE_TEXT_MAX) : '（空计划）';
      return `### 计划 ${index + 1}（${plan.planId}）\n${body}`;
    })
    .join('\n\n');
}

function renderSummarySection(
  compactionSummary: string | null,
  incrementalSummary: string | null,
): string {
  const parts: string[] = [];
  if (compactionSummary) parts.push(`### 最近一次压缩摘要\n${compactionSummary}`);
  if (incrementalSummary) parts.push(`### 增量摘要\n${incrementalSummary}`);
  if (parts.length === 0) parts.push('（源会话暂无可复用摘要）');
  return parts.join('\n\n');
}

function renderRecentTurns(turns: string[][]): string {
  if (turns.length === 0) return '（源会话暂无最近对话）';
  return turns.map((lines, index) => `### 第 ${index + 1} 轮\n${lines.join('\n')}`).join('\n\n');
}

function renderGitFileList(title: string, files: HandoffGitFileLike[]): string {
  if (files.length === 0) return `- ${title}（0）：无`;
  const shown = files.slice(0, HANDOFF_GIT_LIST_MAX);
  const lines = shown.map((file) => {
    if (file.binary) return `  - ${file.path}（binary）`;
    return `  - ${file.path} (+${file.additions ?? 0}/-${file.deletions ?? 0})`;
  });
  const omitted = files.length - shown.length;
  if (omitted > 0) lines.push(`  - （其余 ${omitted} 个文件已省略）`);
  return `- ${title}（${files.length}）：\n${lines.join('\n')}`;
}

function renderGitSection(git: HandoffGitStatusLike): string {
  const lines: string[] = [];
  lines.push(`- 当前分支：${git.currentBranch ?? '（未知）'}`);
  lines.push(`- 基线分支：${git.baseBranch ?? '（未知）'}`);
  lines.push(`- 领先/落后：+${git.ahead ?? 0}/-${git.behind ?? 0}`);
  lines.push(renderGitFileList('暂存改动', git.staged ?? []));
  lines.push(renderGitFileList('未暂存改动', git.unstaged ?? []));
  lines.push(renderGitFileList('未跟踪文件', git.untracked ?? []));
  return lines.join('\n');
}

interface PackState {
  intro: string;
  plans: string;
  summary: string;
  turns: string;
  git: string | null;
}

function compose(state: PackState): string {
  const blocks: string[] = [state.intro, state.plans];
  if (state.summary) blocks.push(state.summary);
  if (state.turns) blocks.push(state.turns);
  if (state.git) blocks.push(state.git);
  return blocks.join('\n\n');
}

/** 24,000 字符确定性裁剪（实现计划 D3 顺序）。 */
export function renderHandoffPack(input: RenderHandoffPackInput): RenderedHandoffPack {
  const note = (input.customNote ?? '').trim();
  const noteClamped = clampText(note, HANDOFF_CUSTOM_NOTE_MAX);
  const strategy = input.strategy;
  const includeSummary = strategy === 'SUMMARY' || strategy === 'HYBRID';
  const includeTurns = strategy === 'RECENT_TURNS' || strategy === 'HYBRID';

  const intro = `${HANDOFF_SECTION_TITLES.intro}\n\n- 源会话：${input.sourceTitle}\n- 交接备注：${noteClamped || '（无）'}`;

  const plansFull = `${HANDOFF_SECTION_TITLES.plan}\n\n${renderPlans(input.plans ?? [], Number.MAX_SAFE_INTEGER)}`;
  const plansCapped = `${HANDOFF_SECTION_TITLES.plan}\n\n${renderPlans(input.plans ?? [], HANDOFF_PLAN_MAX_ENTRIES)}`;

  const compaction = (input.compactionSummary ?? '').trim() || null;
  const incremental =
    (input.incrementalSummary ?? '').trim() || (input.keyTurnsSummary ?? '').trim() || null;
  let summaryBody = includeSummary ? renderSummarySection(compaction, incremental) : '';
  const summary = includeSummary ? `${HANDOFF_SECTION_TITLES.summary}\n\n${summaryBody}` : '';

  const allTurns = includeTurns
    ? groupIntoRecentTurns(input.messages ?? []).slice(
        -Math.max(HANDOFF_RECENT_TURNS_MIN, Math.min(HANDOFF_RECENT_TURNS_MAX, input.recentTurnsCount)),
      )
    : [];
  const turnsList = [...allTurns];
  let turns = includeTurns
    ? `${HANDOFF_SECTION_TITLES.recentTurns}\n\n${renderRecentTurns(turnsList)}`
    : '';

  const gitEnabled =
    input.includeGitDiff !== false && Boolean(input.git) && input.git?.isGitRepo !== false;
  let git: string | null = gitEnabled
    ? `${HANDOFF_SECTION_TITLES.git}\n\n${renderGitSection(input.git as HandoffGitStatusLike)}`
    : null;

  const flags: HandoffPackSectionFlags = {
    git: git ? 'full' : 'omitted',
    summaryTrimmed: false,
    turnsDropped: 0,
    plansTrimmed: false,
    noteTruncated: false,
  };

  const state: PackState = { intro, plans: plansFull, summary, turns, git };
  let truncated = false;
  const over = () => compose(state).length > HANDOFF_PACK_MAX_CHARS;
  const finish = (): RenderedHandoffPack => {
    let body = compose(state);
    if (!truncated) {
      return { pack: body, truncated: false, sectionFlags: flags };
    }
    const marker = `\n\n${HANDOFF_TRUNCATED_MARKER}`;
    if (body.length + marker.length > HANDOFF_PACK_MAX_CHARS) {
      body = body.slice(0, HANDOFF_PACK_MAX_CHARS - marker.length);
    }
    return { pack: `${body}${marker}`, truncated: true, sectionFlags: flags };
  };

  if (!over()) return finish();
  truncated = true;

  // ⑤ Git 文件清单 50→20→整节移除
  if (state.git && input.git) {
    const source = input.git;
    const cap = (files: HandoffGitFileLike[], limit: number) => files.slice(0, limit);
    state.git = `${HANDOFF_SECTION_TITLES.git}\n\n${renderGitSection({
      ...source,
      staged: cap(source.staged ?? [], HANDOFF_GIT_LIST_TRUNCATED),
      unstaged: cap(source.unstaged ?? [], HANDOFF_GIT_LIST_TRUNCATED),
      untracked: cap(source.untracked ?? [], HANDOFF_GIT_LIST_TRUNCATED),
    })}\n（文件清单已截断至 ${HANDOFF_GIT_LIST_TRUNCATED} 条/组）`;
    flags.git = 'truncated';
    if (!over()) return finish();
    state.git = null;
    flags.git = 'omitted';
    if (!over()) return finish();
  }

  // ③ 摘要保留尾部 60%
  if (state.summary && summaryBody) {
    const budget = Math.max(1, Math.floor(summaryBody.length * 0.6));
    summaryBody = `…前文已省略\n${summaryBody.slice(summaryBody.length - budget)}`;
    state.summary = `${HANDOFF_SECTION_TITLES.summary}\n\n${summaryBody}`;
    flags.summaryTrimmed = true;
    if (!over()) return finish();
  }

  // ④ 从最旧轮次整轮移除（保底最近 1 轮）
  while (turnsList.length > 1 && over()) {
    turnsList.shift();
    flags.turnsDropped += 1;
    state.turns = `${HANDOFF_SECTION_TITLES.recentTurns}\n\n${renderRecentTurns(turnsList)}`;
  }
  if (!over()) return finish();

  // ② 计划条目裁剪到前 10 条 + 「其余 N 条已省略」
  state.plans = plansCapped;
  flags.plansTrimmed = true;
  if (!over()) return finish();

  // ① customNote 硬截断（标题行永不裁）
  if (noteClamped.length > 0) {
    let low = 0;
    let high = noteClamped.length;
    let best = '';
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = noteClamped.slice(0, mid);
      state.intro = `${HANDOFF_SECTION_TITLES.intro}\n\n- 源会话：${input.sourceTitle}\n- 交接备注：${candidate}`;
      if (!over()) {
        best = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    state.intro = `${HANDOFF_SECTION_TITLES.intro}\n\n- 源会话：${input.sourceTitle}\n- 交接备注：${best}`;
    flags.noteTruncated = true;
  }

  return finish();
}
