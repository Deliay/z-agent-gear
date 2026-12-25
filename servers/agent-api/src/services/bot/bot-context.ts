export const BOT_MEMORY_CONTEXT_MAX = 12_000;
export const BOT_CONTEXT_MAX_LENGTH = 32_000;

export const BOT_MEMORY_TRUNCATION_HINT =
  '当前长期记忆已截断，请调用 `bot_memory_read` 查看完整记忆后再决策';

const BOT_SOUL_TRUNCATION_HINT = '\n\n[提示：人设内容超出上下文预算，已截断]';

const PLATFORM_SAFETY_INSTRUCTION = [
  '你是一个运行在 ZeroAsh Agent Gear 平台上的常驻 Bot。',
  '权限与安全准则：',
  '- 所有平台工具调用均严格按当前对话用户的真实工作区权限与只读策略执行；不得尝试越权或伪造身份。',
  '- 若当前工作区处于只读状态，任何写操作会被拒绝，请如实说明原因。',
  '- 严禁泄露密钥、令牌、凭据、系统内部地址或未授权的跨工作区信息。',
].join('\n');

export interface AssembleBotContextInput {
  name: string;
  description?: string | null;
  soulMarkdown?: string | null;
  memoryMarkdown?: string | null;
  scope?: 'WORKSPACE' | 'PROJECT';
  memoryTruncationHint?: string;
}

export function truncateMemoryForContext(
  memoryMarkdown: string,
  hint = BOT_MEMORY_TRUNCATION_HINT,
): string {
  const trimmed = memoryMarkdown ?? '';
  if (trimmed.length <= BOT_MEMORY_CONTEXT_MAX) return trimmed;
  return `${trimmed.slice(0, BOT_MEMORY_CONTEXT_MAX)}\n\n${hint}`;
}

/**
 * 装配 Bot 系统提示词 / 控制器 `context.botContext` 快照（纯函数，总长恒 ≤ 32,000 字符）。
 * 优先级：平台安全指令 + Bot 身份 > 长期记忆摘要（≤12,000）> 人设正文（按剩余预算截断）。
 */
export function assembleBotContext(input: AssembleBotContextInput): string {
  const headerLines = [
    PLATFORM_SAFETY_INSTRUCTION,
    '',
    `## Bot 身份`,
    `- 名称：${input.name.trim()}`,
  ];
  if (input.description && input.description.trim()) {
    headerLines.push(`- 简介：${input.description.trim().slice(0, 500)}`);
  }
  const header = headerLines.join('\n');

  const rawMemory = (input.memoryMarkdown ?? '').trim();
  const memoryHint =
    input.memoryTruncationHint ??
    (input.scope === 'PROJECT'
      ? '当前长期记忆已截断，请读取仓库 `.zag/bots/` 下完整 MEMORY.md 后再决策'
      : BOT_MEMORY_TRUNCATION_HINT);
  const memorySection = rawMemory
    ? `\n\n## 长期记忆\n${truncateMemoryForContext(rawMemory, memoryHint)}`
    : '';

  const soulHeader = '\n\n## 人设与行为准则\n';
  const rawSoul = (input.soulMarkdown ?? '').trim();

  const fixedLength = header.length + memorySection.length;
  if (!rawSoul) {
    return (header + memorySection).slice(0, BOT_CONTEXT_MAX_LENGTH);
  }

  const remainingForSoul = BOT_CONTEXT_MAX_LENGTH - fixedLength - soulHeader.length;
  if (remainingForSoul <= 0) {
    return (header + memorySection).slice(0, BOT_CONTEXT_MAX_LENGTH);
  }

  let soulText = rawSoul;
  if (soulText.length > remainingForSoul) {
    const keep = Math.max(0, remainingForSoul - BOT_SOUL_TRUNCATION_HINT.length);
    soulText = `${soulText.slice(0, keep)}${BOT_SOUL_TRUNCATION_HINT}`;
  }

  const assembled = `${header}${soulHeader}${soulText}${memorySection}`;
  return assembled.length <= BOT_CONTEXT_MAX_LENGTH
    ? assembled
    : assembled.slice(0, BOT_CONTEXT_MAX_LENGTH);
}
