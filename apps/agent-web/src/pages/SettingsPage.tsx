import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/stores/auth';
import MobileBackButton from '../components/MobileBackButton';
import { Button } from '@/components/ui/button';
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
  Cpu,
  Server,
  Puzzle,
  Workflow,
  HardDrive,
  KeyRound,
  Plug,
  Wrench,
} from 'lucide-react';

const NAV_ITEMS = [
  { id: 'account-section', label: '帐号', icon: User },
  { id: 'github-section', label: 'GitHub 绑定', icon: GitBranch },
  { id: 'git-section', label: 'Git', icon: GitBranch },
  { id: 'provider-section', label: '供应商设置', icon: Boxes },
  { id: 'model-section', label: '可用模型', icon: Cpu },
  { id: 'controller-section', label: '控制器管理', icon: Server },
  { id: 'mcp-section', label: 'MCP 管理', icon: Puzzle },
  { id: 'valut-section', label: 'Valut', icon: KeyRound },
  { id: 'custom-mcp-section', label: '自定义 MCP', icon: Plug },
  { id: 'custom-tool-section', label: '自定义工具', icon: Wrench },
  { id: 'workflow-section', label: '工作流', icon: Workflow },
];

const STORAGE_NAV_ITEM = { id: 'storage-section', label: '云存储', icon: HardDrive };

/** Harness 登录分区（Issue #633）：有可主动登录的控制器（≥2.26.0）时才出现导航项。 */
const HARNESS_NAV_ITEM = { id: 'harness-login-section', label: 'Harness 登录', icon: KeyRound };


export default function SettingsPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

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
  const navGroups = useMemo(
    () => [
      {
        label: '帐号',
        items: [NAV_ITEMS[0], ...(harnessLoginAvailable ? [HARNESS_NAV_ITEM] : [])],
      },
      { label: 'Git', items: [NAV_ITEMS[1], NAV_ITEMS[2]] },
      { label: '模型设置', items: [NAV_ITEMS[3], NAV_ITEMS[4]] },
      { label: '本地控制器', items: [NAV_ITEMS[5]] },
      // D5：「MCP 代理」入口移除后组名收敛为「MCP」（组内保留「MCP 管理」项）
      { label: 'MCP', items: [NAV_ITEMS[6], NAV_ITEMS[7], NAV_ITEMS[8], NAV_ITEMS[9]] },
      { label: '工作流', items: [NAV_ITEMS[10]] },
      ...(storageEnabled ? [{ label: '云存储', items: [STORAGE_NAV_ITEM] }] : []),
    ],
    [harnessLoginAvailable, storageEnabled],
  );
  // 导航项顺序必须与 DOM 区块顺序一致（scroll-spy 取「最后一个 top ≤ 容器顶 80px」的 id），
  // 由 navGroups 扁平化生成，避免手工追加导致高亮错位（Harness 登录位于「帐号」之后）。
  const navItems = useMemo(() => navGroups.flatMap((group) => group.items), [navGroups]);

  const [activeSectionId, setActiveSectionId] = useState<string>('account-section');
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // 会话页未登录提示深链：/settings?section=harness-login → 候选就绪、分区渲染后再滚动定位
  // （冷加载时 homeOverview 未到，一次性 setTimeout 会落空 → 有限重试）
  const harnessDeepLink = searchParams.get('section') === 'harness-login';
  useEffect(() => {
    if (!harnessDeepLink || !harnessLoginAvailable) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tryScroll = () => {
      if (cancelled) return;
      const el = document.getElementById('harness-login-section');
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
  }, [harnessDeepLink, harnessLoginAvailable]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const sectionIds = navItems.map((item) => item.id);
    const handleScroll = () => {
      const containerTop = container.getBoundingClientRect().top;
      let current = sectionIds[0];
      for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top - containerTop <= 80) {
          current = id;
        }
      }
      setActiveSectionId(current);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [navItems]);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  const scrollTo = (id: string) => {
    setActiveSectionId(id);
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleNavigateToConfig = (id: string) => {
    setSearchParams({ controllerId: id });
  };

  const handleOpenStorage = () => {
    setSearchParams({});
    setTimeout(() => {
      document.getElementById('storage-section')?.scrollIntoView({ behavior: 'smooth' });
    }, 0);
  };

  if (controllerId) {
    return (
      <ControllerConfigPage
        controllerId={controllerId}
        onBack={() => setSearchParams({})}
        onOpenStorage={handleOpenStorage}
      />
    );
  }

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

      <div className="flex gap-1 overflow-x-auto border-b px-4 py-2 md:hidden">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            data-active={activeSectionId === item.id ? 'true' : undefined}
            onClick={() => scrollTo(item.id)}
            className={`shrink-0 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              activeSectionId === item.id
                ? 'bg-accent text-accent-foreground'
                : 'hover:bg-accent'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="flex flex-1 overflow-hidden md:grid md:grid-cols-[200px_1fr]">
        <nav className="hidden border-r p-4 md:block" aria-label="设置导航">
          <h1 className="mb-3 px-3 text-xl font-semibold text-foreground">设置</h1>
          <div className="space-y-1">
            {navGroups.map((group) => (
              <div key={group.label} className="pt-2 first:pt-0">
                <div className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const isActive = activeSectionId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-active={isActive ? 'true' : undefined}
                      onClick={() => scrollTo(item.id)}
                      className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-left transition-colors ${
                        isActive
                          ? 'bg-accent text-accent-foreground'
                          : 'hover:bg-accent hover:text-accent-foreground'
                      }`}
                    >
                      <item.icon className="size-4 text-muted-foreground" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </nav>

        <div ref={scrollContainerRef} data-testid="settings-scroll-container" className="flex-1 overflow-y-auto p-4 md:p-8">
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
          <section id="account-section" className="mb-8 md:mb-10">
            <h2 className="mb-4 text-lg font-semibold md:mb-6 md:text-xl text-foreground">帐号</h2>
            <Card>
              <CardHeader>
                <CardTitle>个人资料</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <span className="block text-sm font-medium text-muted-foreground">用户名</span>
                  <p className="mt-1 text-foreground">{user?.name ?? ''}</p>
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

          <section id="github-section" className="mb-8 md:mb-10">
            <GithubBindingSection />
          </section>

          <section id="git-section" className="mb-8 md:mb-10">
            <GitSettingsSection />
          </section>

          <section id="provider-section" className="mb-8 md:mb-10">
            <ProviderSection />
          </section>

          <section id="model-section" className="mb-8 md:mb-10">
            <ModelSection />
          </section>

          <section id="controller-section" className="mb-8 md:mb-10">
            <ControllerListSection onNavigateToConfig={handleNavigateToConfig} />
          </section>

          <section id="mcp-section" className="mb-8 md:mb-10">
            <h2 className="mb-4 text-lg font-semibold md:mb-6 md:text-xl text-foreground">MCP 管理</h2>
            <div className="space-y-4 md:space-y-6">
              <McpRegistrySection />
            </div>
          </section>

          {/* D11：Valut 与自定义 MCP 紧随 #mcp-section，供 /settings?section=valut 穿透定位 */}
          <ValutSection />

          <CustomMcpSection />

          <CustomToolSection />

          <section id="workflow-section" className="mb-8 md:mb-10">
            <h2 className="mb-4 text-lg font-semibold md:mb-6 md:text-xl text-foreground">工作流</h2>
            <WorkflowSection />
          </section>

          {storageEnabled && (
            <section id="storage-section" className="mb-8 md:mb-10">
              <CloudStorageSection />
            </section>
          )}
        </div>
      </div>
    </div>
    </SettingsOverviewContext.Provider>
  );
}
