import { GraphQLError } from 'graphql';

/** 提示词片段（契约 PromptPartInput；type=text 时 text 必填、type=image 时 data/mimeType 必填） */
export interface PromptPartInput {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  name?: string;
  /** resource / resource_link 资源 URI */
  uri?: string;
  title?: string;
  description?: string;
  size?: number;
}

/** 附件输入（契约 MessageAttachmentInput）：image/audio/resource/resource_link 归一进 parts 链路 */
export interface MessageAttachmentInput {
  type: string;
  data?: string | null;
  mimeType?: string | null;
  uri?: string | null;
  text?: string | null;
  name?: string | null;
  description?: string | null;
  size?: number | null;
  title?: string | null;
}

export const SUPPORTED_ATTACHMENT_TYPES = new Set(['image', 'audio', 'resource', 'resource_link']);

/** 多片段载荷合计上限（Mongo 16MB 文档上限安全余量） */
export const PROMPT_PARTS_MAX_BYTES = 12 * 1024 * 1024;

/** 判断归一后的 parts 元素是否具备有效载荷（无效片段静默过滤，全空抛 BAD_USER_INPUT） */
export function isEffectivePromptPart(part: PromptPartInput): boolean {
  switch (part.type) {
    case 'image':
    case 'audio':
      return typeof part.data === 'string' && part.data.length > 0;
    case 'resource':
      return Boolean(
        (typeof part.uri === 'string' && part.uri.length > 0)
        || (typeof part.text === 'string' && part.text.trim() !== '')
        || (typeof part.data === 'string' && part.data.length > 0),
      );
    case 'resource_link':
      return typeof part.uri === 'string' && part.uri.length > 0;
    default:
      return typeof part.text === 'string' && part.text.trim() !== '';
  }
}

/** 附件归一为有序 parts 元素（与 PromptPartInput 同形） */
export function attachmentToPromptPart(attachment: MessageAttachmentInput): PromptPartInput {
  return {
    type: attachment.type,
    ...(typeof attachment.data === 'string' ? { data: attachment.data } : {}),
    ...(typeof attachment.mimeType === 'string' ? { mimeType: attachment.mimeType } : {}),
    ...(typeof attachment.uri === 'string' ? { uri: attachment.uri } : {}),
    ...(typeof attachment.text === 'string' ? { text: attachment.text } : {}),
    ...(typeof attachment.name === 'string' ? { name: attachment.name } : {}),
    ...(typeof attachment.description === 'string' ? { description: attachment.description } : {}),
    ...(typeof attachment.size === 'number' ? { size: attachment.size } : {}),
    ...(typeof attachment.title === 'string' ? { title: attachment.title } : {}),
  };
}

/**
 * 归一化附件为有序 parts 并做有效性/体积校验（`sendSessionMessage` 与待发队列共用同一口径）。
 * 过滤后全空抛 `BAD_USER_INPUT('empty prompt')`；合计 >12MB 抛 `prompt parts too large`。
 */
export function combinePromptParts(
  parts: PromptPartInput[] | undefined,
  attachments: MessageAttachmentInput[] | undefined,
): PromptPartInput[] {
  const attachmentParts = (attachments ?? []).map((attachment) => {
    if (!SUPPORTED_ATTACHMENT_TYPES.has(attachment.type)) {
      throw new GraphQLError(`unsupported attachment type: ${attachment.type}`, {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }
    return attachmentToPromptPart(attachment);
  });
  const kept = [...(parts ?? []), ...attachmentParts].filter(isEffectivePromptPart);
  if (kept.length === 0) {
    throw new GraphQLError('empty prompt', { extensions: { code: 'BAD_USER_INPUT' } });
  }
  const sizeBytes = Buffer.byteLength(JSON.stringify(kept), 'utf8');
  if (sizeBytes > PROMPT_PARTS_MAX_BYTES) {
    throw new GraphQLError('prompt parts too large', { extensions: { code: 'BAD_USER_INPUT' } });
  }
  return kept;
}

/** 片段列表的合并文本（仅文本片段，`'\n\n'` 拼接）——AcpMessage.content 与 QueuedPrompt.content 同口径 */
export function mergedPromptContent(parts: PromptPartInput[]): string {
  return parts
    .filter((part) => part.type === 'text')
    .map((part) => (part.text ?? '').trim())
    .join('\n\n');
}
