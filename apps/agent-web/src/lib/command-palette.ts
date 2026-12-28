import type { QuickJumpItemData, QuickJumpKind } from '../graphql/types';
import { isInternalRoute } from './workbench-layout';
import { QUICK_JUMP_KINDS } from './quick-jump-recents';

/**
 * 全局命令面板纯函数（提案 §5.2 / 实现方案 F15）：
 * 本地快捷动作匹配、纯文本高亮分段、站内路由校验、陈旧工作区结果丢弃。
 */

export type CommandActionId =
  | 'new-session'
  | 'instantiate-workflow'
  | 'open-terminal'
  | 'open-app-preview'
  | 'switch-workspace'
  | 'toggle-theme';

export interface CommandAction {
  id: CommandActionId;
  label: string;
  description: string;
  keywords: string[];
  /** 是否需要处于会话上下文；非会话页置灰说明 */
  sessionScoped?: boolean;
}

export const COMMAND_ACTIONS: readonly CommandAction[] = [
  {
    id: 'new-session',
    label: '新建会话',
    description: '选择控制器、工作目录与 Harness 后开始对话',
    keywords: ['new', 'session', '创建', '聊天'],
  },
  {
    id: 'instantiate-workflow',
    label: '实例化工作流',
    description: '从已配置工作流 / 模板 / 空白图开始编排',
    keywords: ['workflow', 'create', '工作流', '运行', '实例'],
  },
  {
    id: 'open-terminal',
    label: '打开终端',
    description: '在当前会话预览区打开终端',
    keywords: ['terminal', 'pty', '终端', '命令行'],
    sessionScoped: true,
  },
  {
    id: 'open-app-preview',
    label: '打开应用预览',
    description: '在当前会话预览区打开应用预览',
    keywords: ['app', 'preview', '应用', '预览', 'iframe'],
    sessionScoped: true,
  },
  {
    id: 'switch-workspace',
    label: '切换工作区',
    description: '在当前用户可见工作区之间切换',
    keywords: ['workspace', 'switch', '工作区', '切换', '租户'],
  },
  {
    id: 'toggle-theme',
    label: '切换深浅色',
    description: '切换明亮 / 黑暗 / 跟随系统主题',
    keywords: ['theme', 'dark', 'light', '切换主题', '主题', '深浅', '暗色', '亮色'],
  },
];

export interface HighlightSegment {
  text: string;
  match: boolean;
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase();
}

function tokenize(query: string): string[] {
  return normalize(query)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 动作 label/keywords 与输入 query 本地做同口径分 token 子串匹配并排序。 */
export function matchCommandActions(query: string): CommandAction[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [...COMMAND_ACTIONS];
  const scored = COMMAND_ACTIONS.map((action, index) => {
    // 动作仅按 label + keywords 匹配；description 仅用于说明，避免长描述抢占搜索实体结果
    const haystack = normalize([action.label, ...action.keywords].join(' '));
    if (!tokens.every((token) => haystack.includes(token))) return null;
    const label = normalize(action.label);
    let score = 0;
    for (const token of tokens) {
      if (label === token) score += 100;
      else if (label.startsWith(token)) score += 40;
      else if (label.includes(token)) score += 20;
      else if (action.keywords.some((keyword) => normalize(keyword).includes(token))) score += 8;
      else score += 2;
    }
    return { action, score, index };
  })
    .filter((item): item is { action: CommandAction; score: number; index: number } => item !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((item) => item.action);
}

/**
 * 标题/副信息命中高亮分段（按 query tokens，纯文本分段，不解析 HTML）。
 */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const tokens = tokenize(query);
  if (tokens.length === 0) return [{ text, match: false }];
  const normalizedText = normalize(text);
  // 归一化后长度可能与原文不同（NFKC），逐字符定位退化时仅在等长场景精确分段
  if (normalizedText.length !== text.length) {
    const lower = text.toLocaleLowerCase();
    const pattern = new RegExp(`(${tokens.map(escapeRegex).join('|')})`, 'gi');
    const segments: HighlightSegment[] = [];
    let last = 0;
    for (const match of lower.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (index > last) segments.push({ text: text.slice(last, index), match: false });
      segments.push({ text: text.slice(index, index + match[0].length), match: true });
      last = index + match[0].length;
    }
    if (last < text.length) segments.push({ text: text.slice(last), match: false });
    return segments.length > 0 ? segments : [{ text, match: false }];
  }
  const lower = normalizedText;
  const marks = new Array<boolean>(text.length).fill(false);
  for (const token of tokens) {
    let from = 0;
    while (from <= lower.length - token.length) {
      const found = lower.indexOf(token, from);
      if (found < 0) break;
      for (let index = found; index < found + token.length; index += 1) marks[index] = true;
      from = found + Math.max(1, token.length);
    }
  }
  const segments: HighlightSegment[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const match = marks[index];
    const last = segments[segments.length - 1];
    if (last && last.match === match) last.text += text[index];
    else segments.push({ text: text[index], match });
  }
  return segments;
}

/** 跳转前校验：仅允许站内相对路径（拒绝外链/协议/协议相对 URL）。 */
export function isSameOriginRoute(route: unknown): route is string {
  return typeof route === 'string' && isInternalRoute(route);
}

/** 校验快速跳转结果可见/可跳转；非法项丢弃，不渲染外链。 */
export function resolveQuickJumpItem(item: QuickJumpItemData): QuickJumpItemData | null {
  if (!item || typeof item.id !== 'string' || !item.id) return null;
  if (typeof item.title !== 'string' || !item.title.trim()) return null;
  if (!QUICK_JUMP_KINDS.includes(item.kind)) return null;
  if (!isSameOriginRoute(item.route)) return null;
  return item;
}

/**
 * 防陈旧权限/工作区响应：
 * - workspaceId 非空必须等于当前工作区；
 * - workspaceId 为 null 仅在当前工作区尚未确定（无上下文回退）时接受。
 */
export function shouldAcceptWorkspaceResult(
  resultWorkspaceId: string | null | undefined,
  currentWorkspaceId: string | null | undefined,
): boolean {
  if (resultWorkspaceId) {
    return Boolean(currentWorkspaceId) && resultWorkspaceId === currentWorkspaceId;
  }
  return !currentWorkspaceId;
}

/** 快捷键事件是否因输入法组合而应忽略。 */
export function shouldIgnoreComposition(
  event: { isComposing?: boolean; keyCode?: number; key?: string },
): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229 || event.key === 'Process';
}

export function quickJumpKindLabel(kind: QuickJumpKind): string {
  switch (kind) {
    case 'SESSION':
      return '会话';
    case 'BOT':
      return 'Bot';
    case 'CONTROLLER':
      return '控制器';
    case 'WORKING_DIRECTORY':
      return '工作目录';
    case 'WORKFLOW_INSTANCE':
      return '工作流';
    case 'WORKGROUP':
      return '工作群组';
    case 'KNOWLEDGE_BASE_DOCUMENT':
      return '知识库文档';
  }
}

/** 生成安全 DOM option id：实体 key 含 `/`、空格等字符时仍满足 aria-activedescendant 引用。 */
export function optionDomId(key: string): string {
  const safe = Array.from(key)
    .map((char) => (/[a-zA-Z0-9_-]/.test(char) ? char : `_${char.codePointAt(0)?.toString(16) ?? '0'}_`))
    .join('');
  return `command-palette-option-${safe}`;
}

/** 结果/最近访问 updatedAt 展示格式（本地时间 MM-DD HH:mm）；无效返回 null。 */
export function formatQuickJumpUpdatedAt(updatedAt: string | null | undefined): string | null {
  if (!updatedAt) return null;
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
