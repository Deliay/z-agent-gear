/** Bot 头像格式与预设（与后端 validateAvatar 口径一致：http(s) URL 或 preset:<key>）。 */

export const BOT_AVATAR_MAX_LENGTH = 2048;

export const BOT_AVATAR_PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'preset:bot', label: '默认 Bot' },
  { value: 'preset:ops', label: '运维' },
  { value: 'preset:assistant', label: '助手' },
];

const BOT_AVATAR_REGEX = /^(?:https?:\/\/.+|preset:[a-z0-9][a-z0-9_-]{0,63})$/i;

export function normalizeBotAvatar(value: string | null | undefined): string {
  return (value ?? '').trim();
}

export function isValidBotAvatar(value: string | null | undefined): boolean {
  const trimmed = normalizeBotAvatar(value);
  if (!trimmed) return true;
  return trimmed.length <= BOT_AVATAR_MAX_LENGTH && BOT_AVATAR_REGEX.test(trimmed);
}

/** 仅 http(s) URL 作为图片渲染；preset:* 走本地图标占位，避免 broken img。 */
export function isImageAvatar(value: string | null | undefined): value is string {
  return /^https?:\/\/.+/i.test(normalizeBotAvatar(value));
}

export function avatarPresetLabel(value: string | null | undefined): string | null {
  const trimmed = normalizeBotAvatar(value);
  if (!trimmed.startsWith('preset:')) return null;
  return BOT_AVATAR_PRESETS.find((preset) => preset.value === trimmed)?.label ?? trimmed.slice('preset:'.length);
}
