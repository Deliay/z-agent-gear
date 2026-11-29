/**
 * 人类消息缺省兜底（提案 §3.2.2 / 计划 D8）。
 *
 * 人类仅填正文即可发送：slug 生成 `human-<ts>-<shortId>`（满足
 * `^[a-zA-Z0-9_-]{1,64}$`），subject / description 从正文截取，保持消息追加式不可变。
 */

export const HUMAN_SUBJECT_MAX_LENGTH = 80;
export const HUMAN_DESCRIPTION_MAX_LENGTH = 200;

export interface HumanMessageDefaults {
  slug: string;
  subject: string;
  description: string;
}

export interface HumanMessageDefaultsOptions {
  /** 时间戳（毫秒），测试可注入 */
  now?: number;
  /** 短随机段，测试可注入 */
  shortId?: string;
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function shortRandomId(): string {
  return Math.random().toString(36).slice(2, 8).padEnd(6, '0');
}

/** 由正文推导缺省 slug / subject / description；空正文抛错（服务层已先行校验） */
export function deriveHumanMessageDefaults(
  body: string,
  options: HumanMessageDefaultsOptions = {},
): HumanMessageDefaults {
  if (typeof body !== 'string' || body.trim() === '') {
    throw new Error('body 不能为空');
  }
  const normalized = singleLine(body);
  const subject = normalized.slice(0, HUMAN_SUBJECT_MAX_LENGTH);
  const description = normalized.slice(0, HUMAN_DESCRIPTION_MAX_LENGTH);
  const now = options.now ?? Date.now();
  const shortId = options.shortId ?? shortRandomId();
  return {
    slug: `human-${now}-${shortId}`,
    subject: subject || normalized.slice(0, HUMAN_SUBJECT_MAX_LENGTH),
    description: description || normalized.slice(0, HUMAN_DESCRIPTION_MAX_LENGTH),
  };
}
