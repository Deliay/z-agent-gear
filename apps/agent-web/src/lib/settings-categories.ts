import {
  User,
  GitBranch,
  Boxes,
  Server,
  Puzzle,
  Workflow,
  HardDrive,
  Bell,
  MessagesSquare,
} from 'lucide-react';

/** 设置工作室 9 大分类键（URL `?category=<key>`）。 */
export type SettingsCategoryKey =
  | 'account'
  | 'git'
  | 'models'
  | 'controllers'
  | 'mcp'
  | 'workflows'
  | 'storage'
  | 'notifications'
  | 'im';

export interface CategoryDef {
  key: SettingsCategoryKey;
  label: string;
  description: string;
  icon: typeof User;
  /** 移动端（<768px）是否为重型桌面编辑器：折叠在桌面端引导之后 */
  heavyOnMobile: boolean;
}

export const SETTINGS_CATEGORIES: CategoryDef[] = [
  { key: 'account', label: '账号与安全', description: '个人资料、访问令牌、第三方登录绑定与 Harness 登录', icon: User, heavyOnMobile: false },
  { key: 'git', label: 'Git 与 GitHub', description: 'GitHub 账号绑定与提交者信息', icon: GitBranch, heavyOnMobile: false },
  { key: 'models', label: '模型与供应商', description: '供应商接入与可用模型管理', icon: Boxes, heavyOnMobile: true },
  { key: 'controllers', label: '控制器与云容器', description: '本地控制器密钥与在线状态', icon: Server, heavyOnMobile: false },
  { key: 'mcp', label: 'MCP 与自定义工具', description: 'MCP 注册表、密钥库、自定义 MCP 与工具', icon: Puzzle, heavyOnMobile: true },
  { key: 'workflows', label: '工作流编排', description: '工作流模板与配置', icon: Workflow, heavyOnMobile: true },
  { key: 'storage', label: '云存储', description: '云存储的创建、详情与 Fork', icon: HardDrive, heavyOnMobile: true },
  { key: 'notifications', label: '通知', description: '浏览器推送、事件偏好、免打扰与 Webhook', icon: Bell, heavyOnMobile: true },
  { key: 'im', label: 'IM 集成', description: 'IM 平台接入、账号绑定与 Bot 频道绑定', icon: MessagesSquare, heavyOnMobile: false },
];

/** 旧版 `?section=` 深链 → 新分类键（向后兼容 HarnessLoginNudge 与既有 E2E）。 */
const SECTION_TO_CATEGORY: Record<string, SettingsCategoryKey> = {
  account: 'account',
  'account-section': 'account',
  'external-login': 'account',
  'access-token': 'account',
  'access-token-section': 'account',
  'harness-login': 'account',
  'harness-login-section': 'account',
  github: 'git',
  'github-section': 'git',
  git: 'git',
  'git-section': 'git',
  providers: 'models',
  provider: 'models',
  'provider-section': 'models',
  models: 'models',
  model: 'models',
  'model-section': 'models',
  controllers: 'controllers',
  controller: 'controllers',
  'controller-section': 'controllers',
  mcp: 'mcp',
  'mcp-section': 'mcp',
  valut: 'mcp',
  'valut-section': 'mcp',
  'custom-mcp': 'mcp',
  'custom-mcp-section': 'mcp',
  'custom-tool': 'mcp',
  'custom-tool-section': 'mcp',
  workflows: 'workflows',
  workflow: 'workflows',
  'workflow-section': 'workflows',
  'cloud-storage': 'storage',
  storage: 'storage',
  'storage-section': 'storage',
  notifications: 'notifications',
  notification: 'notifications',
  'notification-section': 'notifications',
  im: 'im',
  'im-section': 'im',
  'im-integration': 'im',
  'im-integration-section': 'im',
};

const CATEGORY_KEYS = new Set<string>(SETTINGS_CATEGORIES.map((c) => c.key));

/** 解析当前分类：`?category=` 优先，其次旧版 `?section=` 映射，默认 account。 */
export function resolveSettingsCategory(params: URLSearchParams): SettingsCategoryKey {
  const category = params.get('category');
  if (category && CATEGORY_KEYS.has(category)) return category as SettingsCategoryKey;
  const section = params.get('section');
  if (section && SECTION_TO_CATEGORY[section]) return SECTION_TO_CATEGORY[section];
  return 'account';
}

/** 分类内需要滚动定位的锚点（来自旧版 `?section=`）。 */
export function sectionAnchor(section: string | null): string | null {
  if (!section) return null;
  if (section === 'harness-login') return 'harness-login-section';
  if (section === 'access-token') return 'access-token-section';
  if (section.endsWith('-section')) return section;
  return null;
}
