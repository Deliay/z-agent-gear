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
import { CLOUD_HOST_CAPABILITIES, SETTINGS_OVERVIEW } from '@/graphql/queries';
import type {
  CloudHostCapabilitiesData,
  CloudHostData,
  GetCloudHostCapabilitiesQuery,
  SettingsOverviewQuery,
} from '@/graphql/types';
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
import PersonalAccessTokenSection from '@/components/settings/PersonalAccessTokenSection';
import GitSettingsSection from '@/components/settings/GitSettingsSection';
import WorkflowSection from '@/components/settings/WorkflowSection';
import WorkspaceContextBanner from '@/components/settings/WorkspaceContextBanner';
import CloudStorageSection from '@/components/settings/CloudStorageSection';
import HarnessLoginSection from '@/components/settings/HarnessLoginSection';
import NotificationSection from '@/components/settings/NotificationSection';
import ImIntegrationSection from '@/components/settings/ImIntegrationSection';
import SettingsCloudHostEntry from '@/components/settings/SettingsCloudHostEntry';
import { hasHarnessLoginCandidate } from '@/lib/harness-login';
import { imErrorMessage } from '@/lib/im-errors';
import { notifyImBindingRefresh } from '@/lib/im-events';
import { useHomeOverview } from '@/stores/homeOverview';
import { useWorkspaceAccess } from '@/stores/workspace';
import ControllerConfigPage from './ControllerConfigPage';
import { Boxes, ChevronDown, Monitor, Puzzle, ShieldAlert } from 'lucide-react';
import {
  SETTINGS_CATEGORIES,
  resolveSettingsCategory,
  sectionAnchor,
  type SettingsCategoryKey,
} from '@/lib/settings-categories';

/** 设置主视图页头长描述（D-10，对齐 Stitch 04） */
const SETTINGS_MESH_DESCRIPTION =
  '管理本地开发机控制器与云端隔离执行环境，为 Agent 协同提供双向加密的安全运行容器。';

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
    const imBind = searchParams.get('imBind');
    if (!bind && !imBind) return;
    if (bind === 'success') {
      setBindNotice({ type: 'success', message: '第三方登录绑定成功' });
    } else if (bind === 'error') {
      const mapped = mapOauthError(searchParams.get('error')) || '绑定失败';
      setBindNotice({ type: 'error', message: `绑定失败：${mapped}` });
    }
    if (imBind === 'success') {
      setBindNotice({ type: 'success', message: 'IM 账号绑定成功' });
      notifyImBindingRefresh();
    } else if (imBind === 'error') {
      const mapped = imErrorMessage(searchParams.get('imError'), '绑定 IM 账号失败');
      setBindNotice({ type: 'error', message: `IM 账号绑定失败：${mapped}` });
    }
    // 清理回跳参数（保留 category / controllerId 等其它参数）
    const next = new URLSearchParams(searchParams);
    next.delete('bind');
    next.delete('error');
    next.delete('imBind');
    next.delete('imError');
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
  const { data: capabilitiesData } = useQuery<GetCloudHostCapabilitiesQuery>(CLOUD_HOST_CAPABILITIES, {
    skip: Boolean(controllerId),
  });
  const cloudHostCapabilities: CloudHostCapabilitiesData | undefined =
    capabilitiesData?.cloudHostCapabilities;
  const { data: homeData, refetch: refetchHome } = useHomeOverview();
  const { workspace } = useWorkspaceAccess();
  const harnessLoginAvailable = hasHarnessLoginCandidate(homeData?.controllers);

  // 快捷枢纽计数（复用单次 SETTINGS_OVERVIEW 聚合数据）
  const providerCount = settings?.providers?.length ?? 0;
  const modelCount = settings?.models?.length ?? 0;
  const enabledMcpCount = (settings?.mcpServers ?? []).filter((server) => server.enabled).length;
  const valutEntryCount = (settings?.valutEntries ?? []).reduce(
    (total, group) => total + (group.entries?.length ?? 0),
    0,
  );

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

  const handleCloudHostCreated = (cloudHost: CloudHostData) => {
    void refetchHome();
    if (cloudHost.controllerId) {
      setSearchParams({ controllerId: cloudHost.controllerId });
      return;
    }
    setSearchParams({ category: 'controllers' });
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
                <PersonalAccessTokenSection />
              </div>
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
            <ControllerListSection
              onNavigateToConfig={handleNavigateToConfig}
              cloudHostEnabled={cloudHostCapabilities?.enabled === true}
            />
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
      case 'notifications':
        return (
          <section id="notification-section">
            <NotificationSection />
          </section>
        );
      case 'im':
        return (
          <section id="im-section">
            <ImIntegrationSection />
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
            className="hidden overflow-y-auto border-r border-border bg-sidebar p-4 md:block"
            aria-label="设置导航"
            data-testid="settings-category-rail"
          >
            <div className="mb-3 px-2">
              <h1 className="text-lg font-semibold tracking-tight text-foreground">设置中心</h1>
              {workspace && (
                <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-border/80 bg-card/70 px-2.5 py-1.5 text-xs font-medium text-foreground">
                  <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
                  <span className="min-w-0 truncate">{workspace.name}</span>
                </div>
              )}
            </div>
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
                    className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm transition-colors ${
                      isActive
                        ? 'bg-primary/10 font-medium text-primary'
                        : 'font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    }`}
                  >
                    <item.icon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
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
            <div className="mx-auto max-w-4xl">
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
              <header className="mb-6 hidden items-start justify-between gap-4 md:flex">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-2xl font-semibold tracking-tight text-foreground">{activeDef.label}</h2>
                    {activeCategory === 'controllers' && (
                      <span className="shrink-0 rounded-full border border-border bg-card/80 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                        ACP Mesh
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {activeCategory === 'controllers'
                      ? SETTINGS_MESH_DESCRIPTION
                      : activeDef.description}
                  </p>
                </div>
                {activeCategory === 'controllers' && (
                  <SettingsCloudHostEntry
                    capabilities={cloudHostCapabilities}
                    onCreated={handleCloudHostCreated}
                  />
                )}
              </header>
              {stage}

              {!isMobile && activeCategory === 'controllers' && (
                <div className="mt-8 space-y-4" data-testid="settings-quick-hub">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-medium text-foreground">关联合同与基础设施快捷枢纽</h3>
                    <span className="text-xs text-muted-foreground">跨模块联动状态正常</span>
                  </div>
                  <div className="grid gap-4 lg:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => selectCategory('models')}
                      className="group flex items-center gap-4 rounded-[10px] border border-border bg-card p-4 text-left shadow-xs transition-colors hover:border-primary/40"
                    >
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Boxes className="size-5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-foreground">
                          LLM 供应商与模型
                        </span>
                        <span className="mt-0.5 block truncate text-xs tabular-nums text-muted-foreground">
                          {providerCount} 个已配置供应商 · {modelCount} 个可用模型
                        </span>
                      </span>
                      <span className="shrink-0 text-xs font-medium text-primary">前往管理 →</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => selectCategory('mcp')}
                      className="group flex items-center gap-4 rounded-[10px] border border-border bg-card p-4 text-left shadow-xs transition-colors hover:border-primary/40"
                    >
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-info/10 text-info-text">
                        <Puzzle className="size-5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-foreground">
                          MCP 服务与 Valut
                        </span>
                        <span className="mt-0.5 block truncate text-xs tabular-nums text-muted-foreground">
                          {enabledMcpCount} 个已启用 MCP · {valutEntryCount} 项加密密钥
                        </span>
                      </span>
                      <span className="shrink-0 text-xs font-medium text-primary">前往管理 →</span>
                    </button>
                  </div>

                  <div className="flex items-start gap-2.5 rounded-lg border border-warning/35 bg-warning/10 px-4 py-3">
                    <ShieldAlert
                      className="mt-0.5 size-4 shrink-0 text-warning-text"
                      aria-hidden="true"
                    />
                    <p className="text-sm leading-relaxed text-warning-text">
                      所有运行在控制器上的自动化 Agent 代码执行均受 Human-in-the-Loop
                      策略限制与审计日志追踪。
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </SettingsOverviewContext.Provider>
  );
}
