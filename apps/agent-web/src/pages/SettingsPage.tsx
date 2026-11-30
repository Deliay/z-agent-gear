import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/stores/auth';
import { useTheme } from '@/contexts/ThemeContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import MobileBackButton from '../components/MobileBackButton';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { SETTINGS_OVERVIEW } from '@/graphql/queries';
import type { SettingsOverviewQuery } from '@/graphql/types';
import { SettingsOverviewContext } from '@/stores/settingsOverview';
import { mapOauthError } from '@/lib/auth-oauth';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import ProviderSection from '@/components/settings/ProviderSection';
import ModelSection from '@/components/settings/ModelSection';
import ControllerListSection from '@/components/settings/ControllerListSection';
import McpRegistrySection from '@/components/settings/McpRegistrySection';
import ValutSection from '@/components/settings/ValutSection';
import CustomMcpSection from '@/components/settings/CustomMcpSection';
import CustomToolSection from '@/components/settings/CustomToolSection';
import GithubBindingSection from '@/components/settings/GithubBindingSection';
import ExternalLoginBindingSection from '@/components/settings/ExternalLoginBindingSection';
import GitSettingsSection from '@/components/settings/GitSettingsSection';
import WorkflowSection from '@/components/settings/WorkflowSection';
import WorkspaceContextBanner from '@/components/settings/WorkspaceContextBanner';
import CloudStorageSection from '@/components/settings/CloudStorageSection';
import HarnessLoginSection from '@/components/settings/HarnessLoginSection';
import { hasHarnessLoginCandidate } from '@/lib/harness-login';
import { useHomeOverview } from '@/stores/homeOverview';
import ControllerConfigPage from './ControllerConfigPage';
import {
  User,
  GitBranch,
  Boxes,
  Server,
  Puzzle,
  Workflow,
  HardDrive,
  Monitor,
  ChevronDown,
} from 'lucide-react';

/** 设置工作室 7 大分类键（URL `?category=<key>`）。 */
export type SettingsCategoryKey =
  | 'account'
  | 'git'
  | 'models'
  | 'controllers'
  | 'mcp'
  | 'workflows'
  | 'storage';

interface CategoryDef {
  key: SettingsCategoryKey;
  label: string;
  description: string;
  icon: typeof User;
  /** 移动端（<768px）是否为重型桌面编辑器：折叠在桌面端引导之后 */
  heavyOnMobile: boolean;
}

export const SETTINGS_CATEGORIES: CategoryDef[] = [
  { key: 'account', label: '账号与安全', description: '个人资料、第三方登录绑定与 Harness 登录', icon: User, heavyOnMobile: false },
  { key: 'git', label: 'Git 与 GitHub', description: 'GitHub 账号绑定与提交者信息', icon: GitBranch, heavyOnMobile: false },
  { key: 'models', label: '模型与供应商', description: '供应商接入与可用模型管理', icon: Boxes, heavyOnMobile: true },
  { key: 'controllers', label: '控制器与云电脑', description: '本地控制器密钥与在线状态', icon: Server, heavyOnMobile: false },
  { key: 'mcp', label: 'MCP 与自定义工具', description: 'MCP 注册表、密钥库、自定义 MCP 与工具', icon: Puzzle, heavyOnMobile: true },
  { key: 'workflows', label: '工作流编排', description: '工作流模板与配置', icon: Workflow, heavyOnMobile: true },
  { key: 'storage', label: '云存储', description: '云存储的创建、详情与 Fork', icon: HardDrive, heavyOnMobile: true },
];

/** 旧版 `?section=` 深链 → 新分类键（向后兼容 HarnessLoginNudge 与既有 E2E）。 */
const SECTION_TO_CATEGORY: Record<string, SettingsCategoryKey> = {
  account: 'account',
  'account-section': 'account',
  'external-login': 'account',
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
function sectionAnchor(section: string | null): string | null {
  if (!section) return null;
  if (section === 'harness-login') return 'harness-login-section';
  if (section.endsWith('-section')) return section;
  return null;
}

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isMobile = useIsMobile();
  const [mobileHeavyOpen, setMobileHeavyOpen] = useState(false);

  const controllerId = searchParams.get('controllerId');

  const [bindNotice, setBindNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  useEffect(() => {
    const bind = searchParams.get('bind');
    if (!bind) return;
    if (bind === 'success') {
      setBindNotice({ type: 'success', message: '第三方登录绑定成功' });
    } else if (bind === 'error') {
      const mapped = mapOauthError(searchParams.get('error')) || '绑定失败';
      setBindNotice({ type: 'error', message: `绑定失败：${mapped}` });
    }
    // 清理回跳参数（保留 controllerId 等其它参数）
    const next = new URLSearchParams(searchParams);
    next.delete('bind');
    next.delete('error');
    setSearchParams(next, { replace: true });
    // 仅在挂载时处理一次，避免清理参数触发循环
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 性能不变量（#584）：仅一次 SETTINGS_OVERVIEW 聚合查询，分类切换只在客户端过滤已取数据
  const { data: settingsData, loading: settingsLoading, error: settingsError, refetch: refetchSettings } =
    useQuery<SettingsOverviewQuery>(SETTINGS_OVERVIEW, {
      fetchPolicy: 'cache-and-network',
      // 控制器配置子页不渲染设置区块：跳过 14 分支聚合（避免 githubAppUrl 无谓签发 state）
      skip: Boolean(controllerId),
    });
  const settings = settingsData?.settingsOverview ?? null;
  const storageEnabled = settings?.cloudStorageCapabilities?.enabled === true;
  const { data: homeData } = useHomeOverview();
  const harnessLoginAvailable = hasHarnessLoginCandidate(homeData?.controllers);

  const requestedCategory = resolveSettingsCategory(searchParams);
  // 云存储为能力门控：数据到达前保留请求分类，已确认未开通则回退到账号分类
  const storageUnavailable = requestedCategory === 'storage' && !storageEnabled && !(settingsLoading && !settings);
  const activeCategory: SettingsCategoryKey = storageUnavailable ? 'account' : requestedCategory;

  const categories = useMemo(
    () =>
      SETTINGS_CATEGORIES.filter(
        (c) => c.key !== 'storage' || storageEnabled || requestedCategory === 'storage',
      ),
    [storageEnabled, requestedCategory],
  );
  const activeDef = SETTINGS_CATEGORIES.find((c) => c.key === activeCategory) ?? SETTINGS_CATEGORIES[0];

  // 旧版 ?section= 深链：分类渲染后滚动定位（冷加载时数据未到 → 有限重试）
  const sectionParam = searchParams.get('section');
  const anchorId = sectionAnchor(sectionParam);
  useEffect(() => {
    if (!anchorId) return;
    if (anchorId === 'harness-login-section' && !harnessLoginAvailable) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tryScroll = () => {
      if (cancelled) return;
      const el = document.getElementById(anchorId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      attempts += 1;
      if (attempts >= 20) return;
      timer = setTimeout(tryScroll, 100);
    };
    timer = setTimeout(tryScroll, 0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [anchorId, harnessLoginAvailable, activeCategory]);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  const selectCategory = (key: SettingsCategoryKey) => {
    setMobileHeavyOpen(false);
    setSearchParams({ category: key });
  };

  const handleNavigateToConfig = (id: string) => {
    setSearchParams({ controllerId: id });
  };

  const handleOpenStorage = () => {
    setSearchParams({ category: 'storage' });
  };

  if (controllerId) {
    return (
      <ControllerConfigPage
        controllerId={controllerId}
        onBack={() => setSearchParams({ category: 'controllers' })}
        onOpenStorage={handleOpenStorage}
      />
    );
  }

  const renderCategory = () => {
    switch (activeCategory) {
      case 'account':
        return (
          <div className="space-y-6">
            <section id="account-section">
              <Card>
                <CardHeader>
                  <CardTitle>个人资料</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <span className="block text-sm font-medium text-muted-foreground">用户名</span>
                    <p className="mt-1 text-foreground">{user?.name ?? ''}</p>
                  </div>
                  <div>
                    <span className="block text-sm font-medium text-muted-foreground">外观主题</span>
                    <SegmentedControl
                      className="mt-1.5"
                      size="sm"
                      aria-label="外观主题"
                      value={theme}
                      onValueChange={setTheme}
                      options={[
                        { value: 'light', label: '浅色' },
                        { value: 'dark', label: '深色' },
                        { value: 'system', label: '跟随系统' },
                      ]}
                    />
                  </div>
                  <Dialog>
                    <DialogTrigger render={<Button variant="destructive">退出登录</Button>} />
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>确认退出</DialogTitle>
                        <DialogDescription>确定要退出登录吗？</DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <DialogTrigger render={<Button variant="outline">取消</Button>} />
                        <Button variant="destructive" onClick={handleLogout}>
                          退出
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </CardContent>
              </Card>
              <div className="mt-4">
                <ExternalLoginBindingSection />
              </div>
            </section>
            <HarnessLoginSection />
          </div>
        );
      case 'git':
        return (
          <div className="space-y-6">
            <section id="github-section">
              <GithubBindingSection />
            </section>
            <section id="git-section">
              <GitSettingsSection />
            </section>
          </div>
        );
      case 'models':
        return (
          <div className="space-y-6">
            <section id="provider-section">
              <ProviderSection />
            </section>
            <section id="model-section">
              <ModelSection />
            </section>
          </div>
        );
      case 'controllers':
        return (
          <section id="controller-section">
            <ControllerListSection onNavigateToConfig={handleNavigateToConfig} />
          </section>
        );
      case 'mcp':
        return (
          <div className="space-y-6">
            <section id="mcp-section">
              <h2 className="mb-4 text-lg font-semibold text-foreground">MCP 管理</h2>
              <div className="space-y-4 md:space-y-6">
                <McpRegistrySection />
              </div>
            </section>
            {/* D11：Valut 与自定义 MCP 紧随 #mcp-section，供 /settings?section=valut 穿透定位 */}
            <ValutSection />
            <CustomMcpSection />
            <CustomToolSection />
          </div>
        );
      case 'workflows':
        return (
          <section id="workflow-section">
            <h2 className="mb-4 text-lg font-semibold text-foreground">工作流</h2>
            <WorkflowSection />
          </section>
        );
      case 'storage':
        if (settingsLoading && !settings) {
          return <Skeleton className="h-40 w-full" />;
        }
        return (
          <section id="storage-section">
            <CloudStorageSection />
          </section>
        );
    }
  };

  // 移动端最小核心：重型桌面编辑器折叠在引导之后（深链定位到锚点时自动展开）
  const collapseHeavy = isMobile && activeDef.heavyOnMobile && !anchorId;
  const stage = collapseHeavy ? (
    <div data-testid="settings-mobile-guidance" className="rounded-lg border bg-card p-4">
      <div className="flex items-start gap-3">
        <Monitor className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">「{activeDef.label}」建议在桌面端编辑</p>
          <p className="mt-1 text-sm text-muted-foreground">
            该分类包含较重的配置编辑器，移动端仅保留核心功能。请使用桌面浏览器获得完整体验。
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            aria-expanded={mobileHeavyOpen}
            onClick={() => setMobileHeavyOpen((v) => !v)}
          >
            {mobileHeavyOpen ? '收起' : '仍要在此查看'}
            <ChevronDown
              className={`ml-1 size-4 transition-transform ${mobileHeavyOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </Button>
        </div>
      </div>
      {mobileHeavyOpen && <div className="mt-4 min-w-0 overflow-x-hidden">{renderCategory()}</div>}
    </div>
  ) : (
    renderCategory()
  );

  return (
    <SettingsOverviewContext.Provider
      value={{
        data: settings,
        loading: settingsLoading,
        error: settingsError,
        refetch: refetchSettings,
      }}
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-3 md:hidden">
          <MobileBackButton to="/sessions" />
          <h1 className="text-lg font-semibold">设置</h1>
        </div>

        <div className="flex gap-1 overflow-x-auto border-b px-4 py-2 md:hidden" role="tablist" aria-label="设置分类">
          {categories.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={activeCategory === item.key}
              data-active={activeCategory === item.key ? 'true' : undefined}
              onClick={() => selectCategory(item.key)}
              className={`shrink-0 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                activeCategory === item.key ? 'bg-accent text-accent-foreground' : 'hover:bg-accent'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex min-h-0 flex-1 overflow-hidden md:grid md:grid-cols-[240px_1fr]">
          <nav
            className="hidden overflow-y-auto border-r bg-sidebar p-4 md:block"
            aria-label="设置导航"
            data-testid="settings-category-rail"
          >
            <h1 className="mb-3 px-3 text-xl font-semibold text-foreground">设置</h1>
            <div className="space-y-1">
              {categories.map((item) => {
                const isActive = activeCategory === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-category={item.key}
                    data-active={isActive ? 'true' : undefined}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => selectCategory(item.key)}
                    className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                    }`}
                  >
                    <item.icon className="size-4" aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </nav>

          <div
            data-testid="settings-scroll-container"
            data-category-stage={activeCategory}
            className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-background p-4 md:p-8"
          >
            <WorkspaceContextBanner />
            {bindNotice && (
              <div
                role={bindNotice.type === 'error' ? 'alert' : 'status'}
                className={`mb-4 rounded-md px-4 py-3 text-sm ${
                  bindNotice.type === 'success'
                    ? 'bg-success/10 text-success-text'
                    : 'bg-destructive/10 text-destructive-text'
                }`}
              >
                {bindNotice.message}
              </div>
            )}
            <header className="mb-6 hidden md:block">
              <h2 className="text-xl font-semibold text-foreground">{activeDef.label}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{activeDef.description}</p>
            </header>
            {stage}
          </div>
        </div>
      </div>
    </SettingsOverviewContext.Provider>
  );
}
