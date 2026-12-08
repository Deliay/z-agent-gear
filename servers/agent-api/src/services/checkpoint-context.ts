/**
 * 前序轮次上下文装配（`CODE_AND_CONVERSATION` 回滚注入；P1-6 Handoff 复用）。
 *
 * 只取目标轮次**之前**且 `reverted=false` 的消息（目标轮次 input 不混入）；
 * 合并文本上限 32,000 字符，超限**从最旧轮次截断**（保留最近轮次）。
 */

/** 合并文本上限（对齐 Session.systemPrompt 既有口径，提案冻结值） */
export const CHECKPOINT_CONTEXT_MAX_CHARS = 32_000;

export interface CheckpointContextMessage {
  id: string;
  direction: 'input' | 'output' | string;
  type?: string;
  content?: unknown;
  createdAt?: Date | string;
}

export interface AssembledCheckpointContext {
  /** 装配后的上下文文本（空串 = 无可用前序消息） */
  text: string;
  /** 是否发生截断（从最旧轮次开始丢弃） */
  truncated: boolean;
  /** 实际纳入的消息 id（按时间升序） */
  includedMessageIds: string[];
}

/** 从 AcpMessage.content 提取可读文本（user_message_chunk / agent_message_chunk / 纯字符串）。 */
export function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!content || typeof content !== 'object') return '';
  const record = content as Record<string, unknown>;
  const direct = record.content;
  if (typeof direct === 'string') return direct.trim();
  if (direct && typeof direct === 'object') {
    const nested = direct as Record<string, unknown>;
    if (typeof nested.text === 'string') return nested.text.trim();
  }
  if (typeof record.text === 'string') return record.text.trim();
  return '';
}

function renderMessage(message: CheckpointContextMessage): string | null {
  const text = extractMessageText(message.content);
  if (!text) return null;
  const role = message.direction === 'input' ? 'User' : 'Assistant';
  return `${role}: ${text}`;
}

/**
 * 装配前序轮次上下文。入参消息须已按 createdAt 升序且已排除目标轮次及已回滚消息。
 */
export function assembleCheckpointContext(
  messages: CheckpointContextMessage[],
): AssembledCheckpointContext {
  const rendered: Array<{ id: string; text: string }> = [];
  for (const message of messages) {
    const text = renderMessage(message);
    if (!text) continue;
    rendered.push({ id: message.id, text });
  }
  if (rendered.length === 0) {
    return { text: '', truncated: false, includedMessageIds: [] };
  }

  // 从最近轮次向前累积；超限即停止（等价于「从最旧轮次截断」）
  const included: Array<{ id: string; text: string }> = [];
  let length = 0;
  let truncated = false;
  for (let index = rendered.length - 1; index >= 0; index -= 1) {
    const entry = rendered[index];
    const separator = included.length > 0 ? 1 : 0;
    const available = CHECKPOINT_CONTEXT_MAX_CHARS - length - separator;
    if (entry.text.length > available) {
      truncated = true;
      // 最近轮次本身超预算：保留尾部（最贴近回滚点的内容），旧轮次整体丢弃
      if (included.length === 0 && available > 0) {
        included.unshift({ id: entry.id, text: entry.text.slice(entry.text.length - available) });
        length += available;
      }
      break;
    }
    included.unshift(entry);
    length += separator + entry.text.length;
  }

  return {
    text: included.map((entry) => entry.text).join('\n'),
    truncated,
    includedMessageIds: included.map((entry) => entry.id),
  };
}
