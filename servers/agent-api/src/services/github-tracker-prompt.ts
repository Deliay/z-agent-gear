import {
  CHECK_LOG_TAIL_MAX_BYTES,
  FAILURE_EXCERPT_MAX_BYTES,
  truncateUtf8HeadWithMarker,
  truncateUtf8TailWithMarker,
  type RepoCheckRunData,
  type RepoIssueDetailResult,
  type RepoPullRequestDetailResult,
  type RepoReviewThreadData,
} from './github-tracker-types.js';

export const TRACKER_PROMPT_MAX_BYTES = 24576;
export const ISSUE_BODY_MAX_BYTES = 16384;
export const CHECK_DETAIL_MAX_BYTES = 8192;
export const THREAD_DETAIL_MAX_BYTES = 4096;
export const CUSTOM_INSTRUCTION_MAX_CHARS = 2000;
export const CUSTOM_INSTRUCTION_MAX_BYTES = 4096;

const ISSUE_BODY_TRUNCATED_MARKER = '…（Issue 正文已截断）';
const COMMENT_OMITTED_NOTE = '…（部分较早评论因长度上限已省略）';
const DETAIL_OMITTED_NOTE = '摘要因上下文长度上限省略，请分批发送';
const LOG_UNAVAILABLE_TEXT = '日志摘录不可用';
const LOG_HEAD_TRUNCATED_PREFIX = '…（日志前部已截断）\n';

function bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function truncateText(value: unknown, maxBytes: number): string {
  const text = typeof value === 'string' ? value : '';
  return truncateUtf8HeadWithMarker(text, maxBytes);
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

/** 清洗用户补充说明中的控制字符并限制在 2000 字符（code point）；空白归一 null。 */
export function sanitizeCustomInstruction(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!cleaned) return null;
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= CUSTOM_INSTRUCTION_MAX_CHARS) return cleaned;
  return codePoints.slice(0, CUSTOM_INSTRUCTION_MAX_CHARS).join('');
}

function fenceFor(content: string): string {
  const runs = content.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

function fenceBlock(content: string, language = ''): string {
  const fence = fenceFor(content);
  const normalized = content.endsWith('\n') ? content.slice(0, -1) : content;
  return `${fence}${language}\n${normalized}\n${fence}`;
}

function formatLogForBudget(raw: string, maxBytes: number): string {
  if (maxBytes <= 0) return truncateText(LOG_UNAVAILABLE_TEXT, 128);
  const normalized = normalizeNewlines(raw);
  if (bytes(normalized) <= maxBytes) return normalized;
  const withoutKnownPrefix = normalized.startsWith(LOG_HEAD_TRUNCATED_PREFIX)
    ? normalized.slice(LOG_HEAD_TRUNCATED_PREFIX.length)
    : normalized;
  return truncateUtf8TailWithMarker(withoutKnownPrefix, maxBytes, LOG_HEAD_TRUNCATED_PREFIX);
}

function appendWithinBudget(base: string, addition: string, maxBytes: number): string {
  if (bytes(base + addition) <= maxBytes) return base + addition;
  return base;
}

function buildIssueComments(
  detail: RepoIssueDetailResult,
  budgetBytes: number,
): string {
  if (detail.comments.length === 0) return '（暂无评论）';
  const comments = [...detail.comments].sort((a, b) => {
    const aTime = Date.parse(a.createdAt);
    const bTime = Date.parse(b.createdAt);
    return (Number.isNaN(bTime) ? 0 : bTime) - (Number.isNaN(aTime) ? 0 : aTime);
  });
  const reserveNote = detail.comments.length > 1 ? bytes(`\n${COMMENT_OMITTED_NOTE}`) : 0;
  const usable = Math.max(0, budgetBytes - reserveNote);
  let out = '';
  let omitted = false;
  for (let index = 0; index < comments.length; index += 1) {
    const comment = comments[index];
    const author = comment.authorLogin ?? 'unknown';
    const timestamp = comment.createdAt;
    const prefix = `${out ? '\n' : ''}### ${author} · ${timestamp}\n`;
    const body = normalizeNewlines(comment.body || '(无正文)');
    const full = `${prefix}${body}\n`;
    const remaining = usable - bytes(out);
    if (bytes(full) <= remaining) {
      out += full;
      continue;
    }
    if (index === 0 || out === '') {
      // 最新评论优先：即使正文超长，也截断后纳入，保留其关键内容
      const marker = '…（已截断）';
      const availableBody = remaining - bytes(prefix) - bytes(marker) - 2;
      if (availableBody > 0) {
        out += `${prefix}${truncateUtf8HeadWithMarker(body, availableBody + bytes(marker), marker)}\n`;
      } else {
        omitted = true;
      }
      continue;
    }
    omitted = true;
    break;
  }
  if (!out) out = '（评论内容超出预算已省略）';
  if (omitted && bytes(`${out}\n${COMMENT_OMITTED_NOTE}`) <= budgetBytes) {
    out += `\n${COMMENT_OMITTED_NOTE}`;
  }
  return out;
}

/**
 * 结构化 Issue 初始任务提示词：UTF-8 字节预算 ≤24KB；正文 >16KB 截断并标注；
 * 评论最新优先纳入剩余预算；链接与任务要求始终保留。
 */
export function buildIssueContextPrompt(detail: RepoIssueDetailResult): string {
  const issue = detail.issue;
  const stateLabel = issue.state === 'CLOSED' ? 'CLOSED（已关闭）' : 'OPEN';
  const labels = issue.labels.length > 0
    ? issue.labels.map((label) => label.name).join(', ')
    : '（无）';
  const header = [
    '[GitHub Issue 任务]',
    `仓库：${detail.repoFullName}`,
    `Issue：#${issue.number} ${truncateText(issue.title, 512)}`,
    `状态：${stateLabel}`,
    `作者：${issue.authorLogin ?? 'unknown'}`,
    `标签：${truncateText(labels, 1024)}`,
    `链接：${issue.url}`,
    '',
    '## Issue 正文',
  ].join('\n');
  const bodyText = detail.body && detail.body.trim()
    ? truncateUtf8HeadWithMarker(normalizeNewlines(detail.body), ISSUE_BODY_MAX_BYTES, ISSUE_BODY_TRUNCATED_MARKER)
    : '（无正文）';
  const footer = [
    '',
    '## 任务要求',
    '1. 理解问题并在当前 Worktree 中定位相关代码。',
    '2. 实现修复/功能，并运行相关验证与测试。',
    '3. 必要时按会话既有 Git 交付流程提交、推送并创建 PR；不要修改与 Issue 无关的内容。',
  ].join('\n');
  const commentsHeader = '\n\n## 评论区\n';
  const base = `${header}\n${bodyText}${commentsHeader}`;
  const usedBase = bytes(base + footer);
  if (usedBase > TRACKER_PROMPT_MAX_BYTES) {
    // 理论上 header(<=2KB)+body(16KB)+footer(<1KB) 不会触及 24KB；防御性保底
    const remainingBody = Math.max(64, TRACKER_PROMPT_MAX_BYTES - bytes(`${header}\n\n${commentsHeader}${footer}`) - 32);
    const safeBody = truncateUtf8HeadWithMarker(bodyText, remainingBody, ISSUE_BODY_TRUNCATED_MARKER);
    const safeCommentsBudget = Math.max(0, TRACKER_PROMPT_MAX_BYTES - bytes(`${header}\n${safeBody}${commentsHeader}${footer}`));
    const comments = buildIssueComments(detail, safeCommentsBudget);
    return `${header}\n${safeBody}${commentsHeader}${comments}${footer}`;
  }
  const commentsBudget = TRACKER_PROMPT_MAX_BYTES - usedBase;
  const comments = buildIssueComments(detail, commentsBudget);
  const result = `${header}\n${bodyText}${commentsHeader}${comments}${footer}`;
  return bytes(result) <= TRACKER_PROMPT_MAX_BYTES
    ? result
    : truncateUtf8HeadWithMarker(result, TRACKER_PROMPT_MAX_BYTES);
}

function buildCheckDetailBlock(
  check: RepoCheckRunData,
  logTail: string | null | undefined,
): string {
  const prefixLines = [
    `### [${truncateText(check.id, 80)}] ${truncateText(check.name, 120)}`,
    `- 结论：${check.conclusion ?? 'UNKNOWN'}`,
    `- 链接：${truncateText(check.url ?? '（无链接）', 300)}`,
    `- 摘要：${check.summary || check.failureExcerpt ? truncateText(check.summary || check.failureExcerpt, FAILURE_EXCERPT_MAX_BYTES) : '（无摘要）'}`,
  ];
  const prefix = prefixLines.join('\n');
  const logLabel = '\n- 日志尾部摘录：\n';
  const maxLogBudget = Math.max(
    64,
    CHECK_DETAIL_MAX_BYTES - bytes(prefix) - bytes(logLabel) - 64,
  );
  const rawLog = typeof logTail === 'string' && logTail.trim()
    ? formatLogForBudget(logTail, maxLogBudget)
    : LOG_UNAVAILABLE_TEXT;
  const logSection = fenceBlock(rawLog);
  let block = `${prefix}${logLabel}${logSection}`;
  if (bytes(block) > CHECK_DETAIL_MAX_BYTES) {
    // 极端 fence 膨胀兜底：进一步压缩日志内容
    const currentOverhead = bytes(block) - bytes(rawLog);
    const safeBudget = Math.max(32, CHECK_DETAIL_MAX_BYTES - currentOverhead - 64);
    const fallbackLog = formatLogForBudget(rawLog, safeBudget);
    block = `${prefix}${logLabel}${fenceBlock(fallbackLog)}`;
  }
  if (bytes(block) > CHECK_DETAIL_MAX_BYTES) {
    block = truncateUtf8HeadWithMarker(block, CHECK_DETAIL_MAX_BYTES);
  }
  return block;
}

function buildThreadDetailBlock(thread: RepoReviewThreadData): string {
  const lineLabel = thread.line === null || thread.line === undefined
    ? 'line unknown'
    : String(thread.line);
  const prefix = [
    `### [${truncateText(thread.id, 80)}] ${truncateText(thread.path, 200)}:${lineLabel}`,
    `- 作者：${truncateText(thread.authorLogin ?? 'unknown', 80)}`,
    `- 过时：${thread.isOutdated ? '是' : '否'}`,
  ].join('\n');
  const diffContent = truncateText(normalizeNewlines(thread.diffHunk || '（无 Diff Hunk）'), 1400);
  const diffSection = `\n- Diff Hunk：\n${fenceBlock(diffContent, 'diff')}`;
  const bodyText = truncateText(normalizeNewlines(thread.body || '（无评论正文）'), 1000);
  const bodySection = `\n- 评论正文：\n${bodyText}`;
  let replySection = '';
  if (thread.comments.length > 1) {
    const replies = thread.comments
      .slice(1)
      .map((comment) => `${comment.authorLogin ?? 'unknown'}: ${normalizeNewlines(comment.body)}`)
      .join('\n');
    const replyText = truncateText(replies, 700);
    replySection = `\n- 回复摘要：\n${replyText}`;
  }
  let block = `${prefix}${diffSection}${bodySection}${replySection}`;
  if (bytes(block) > THREAD_DETAIL_MAX_BYTES) {
    // 极端 fence 膨胀/超长路径兜底：压缩 diff 后重拼
    const fallbackDiff = truncateText(diffContent, 600);
    const fallbackBody = truncateText(bodyText, 500);
    const fallbackReply = replySection ? truncateText(replySection.replace(/^[\s\S]*?- 回复摘要：\n/, ''), 300) : '';
    block = `${prefix}\n- Diff Hunk：\n${fenceBlock(fallbackDiff, 'diff')}\n- 评论正文：\n${fallbackBody}${fallbackReply ? `\n- 回复摘要：\n${fallbackReply}` : ''}`;
  }
  if (bytes(block) > THREAD_DETAIL_MAX_BYTES) {
    block = truncateUtf8HeadWithMarker(block, THREAD_DETAIL_MAX_BYTES);
  }
  return block;
}

export interface BuildPrFeedbackPromptInput {
  pullRequestDetail: RepoPullRequestDetailResult;
  selectedCheckRuns: RepoCheckRunData[];
  selectedReviewThreads: RepoReviewThreadData[];
  checkLogTails: Record<string, string | null | undefined>;
  customInstruction?: string | null;
  generatedAt: string | Date;
}

/**
 * 结构化 PR 反馈修复提示词：
 * - 固定头部 + 用户补充要求（清洗控制字符、≤2000 字符，置于前部醒目）；
 * - 每条选中目标的最小标识行保底（Check 名称/结论/链接；Thread path:line/作者/outdated）；
 * - 单条 Check 摘录 ≤8KB、单条 Thread 摘录 ≤4KB、总预算 ≤24KB；
 * - 超预算项明确标注「摘要因上下文长度上限省略，请分批发送」；日志不可得降级标注不阻塞。
 */
export function buildPrFeedbackPrompt(input: BuildPrFeedbackPromptInput): string {
  const pr = input.pullRequestDetail.pullRequest;
  const generatedAt = typeof input.generatedAt === 'string'
    ? input.generatedAt
    : input.generatedAt.toISOString();
  const header = [
    '[GitHub PR 反馈修复]',
    `仓库：${input.pullRequestDetail.repoFullName}`,
    `PR：#${pr.number} ${truncateText(pr.title, 300)}`,
    `链接：${truncateText(pr.url, 300)}`,
    `分支：${truncateText(pr.headBranch, 120)} → ${truncateText(pr.baseBranch, 120)}`,
    `生成时间：${generatedAt}`,
    '目标：在当前会话工作区定位并修复以下问题；完成后运行相关测试验证；按会话既有 Git 流程提交/推送更新 PR（不强制推送）；若某项无需修改请说明原因。',
  ].join('\n');

  const instruction = sanitizeCustomInstruction(input.customInstruction ?? null);
  const instructionSection = instruction
    ? `\n\n## 用户补充要求\n${truncateUtf8HeadWithMarker(instruction, CUSTOM_INSTRUCTION_MAX_BYTES, '…（已截断）')}`
    : '';

  const minimalLines: string[] = [];
  for (const check of input.selectedCheckRuns) {
    minimalLines.push(
      `- Check [${truncateText(check.id, 80)}] ${truncateText(check.name, 120)} | ${check.conclusion ?? 'UNKNOWN'} | ${truncateText(check.url ?? '（无链接）', 300)}`,
    );
  }
  for (const thread of input.selectedReviewThreads) {
    const lineLabel = thread.line === null || thread.line === undefined ? 'line unknown' : String(thread.line);
    minimalLines.push(
      `- Thread [${truncateText(thread.id, 80)}] ${truncateText(thread.path, 200)}:${lineLabel} | 作者：${truncateText(thread.authorLogin ?? 'unknown', 80)} | ${thread.isOutdated ? 'outdated' : 'current'}`,
    );
  }

  const baseHeader = `${header}${instructionSection}`;
  let base = baseHeader;
  if (minimalLines.length > 0) {
    const heading = '\n\n## 选中反馈清单\n';
    const budgetForMinimal = TRACKER_PROMPT_MAX_BYTES - bytes(base + heading) - 256;
    let linesText = '';
    let omittedMinimal = 0;
    for (const line of minimalLines) {
      const candidate = `${linesText ? '\n' : ''}${line}`;
      if (bytes(candidate) <= budgetForMinimal - bytes(linesText)) {
        linesText += candidate;
      } else {
        omittedMinimal += 1;
      }
    }
    if (omittedMinimal > 0) {
      const note = `- 其余 ${omittedMinimal} 项因上下文长度上限省略，请分批发送`;
      if (bytes(linesText + (linesText ? '\n' : '') + note) <= budgetForMinimal) {
        linesText += `${linesText ? '\n' : ''}${note}`;
      }
    }
    base = `${base}${heading}${linesText || '（无）'}`;
  }

  const checkHeading = input.selectedCheckRuns.length > 0 ? '\n\n## 失败 CI Checks\n' : '';
  const threadHeading = input.selectedReviewThreads.length > 0 ? '\n\n## 未解决 Review Threads\n' : '';
  const headings = `${checkHeading}${threadHeading}`;
  const omissionReserve = bytes(`\n\n（${DETAIL_OMITTED_NOTE}）`);
  let used = bytes(base + headings);
  let detailBudget = Math.max(0, TRACKER_PROMPT_MAX_BYTES - used - omissionReserve);
  const detailParts: string[] = [];
  let omittedDetails = false;

  for (const check of input.selectedCheckRuns) {
    const block = buildCheckDetailBlock(check, input.checkLogTails[check.id] ?? null);
    if (bytes(block) <= detailBudget) {
      detailParts.push(block);
      detailBudget -= bytes(block) + 2;
    } else {
      omittedDetails = true;
    }
  }
  for (const thread of input.selectedReviewThreads) {
    const block = buildThreadDetailBlock(thread);
    if (bytes(block) <= detailBudget) {
      detailParts.push(block);
      detailBudget -= bytes(block) + 2;
    } else {
      omittedDetails = true;
    }
  }

  let result = base;
  if (input.selectedCheckRuns.length > 0) {
    const checkParts = detailParts.slice(0, input.selectedCheckRuns.length);
    result += `${checkHeading}${checkParts.length > 0 ? checkParts.join('\n\n') : '（摘要因上下文长度上限省略，请分批发送）'}`;
  } else {
    result += checkHeading;
  }
  if (input.selectedReviewThreads.length > 0) {
    const threadParts = detailParts.slice(input.selectedCheckRuns.length);
    result += `${threadHeading}${threadParts.length > 0 ? threadParts.join('\n\n') : '（摘要因上下文长度上限省略，请分批发送）'}`;
  } else {
    result += threadHeading;
  }
  if (omittedDetails) {
    const note = `\n\n（${DETAIL_OMITTED_NOTE}）`;
    if (bytes(result + note) <= TRACKER_PROMPT_MAX_BYTES) result += note;
  }
  if (bytes(result) > TRACKER_PROMPT_MAX_BYTES) {
    result = truncateUtf8HeadWithMarker(result, TRACKER_PROMPT_MAX_BYTES);
  }
  return result;
}
