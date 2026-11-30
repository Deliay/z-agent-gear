import { useState } from 'react';
import { gql } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  GitBranch,
  MessageSquare,
  Monitor,
  Network,
  ShieldCheck,
} from 'lucide-react';
import { useAuth, type User } from '@/stores/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { AgentGearLogo } from '@/components/brand/AgentGearLogo';
import ThemeToggle from '@/components/ThemeToggle';
import { mapOauthError, oauthAuthorizeUrl } from '@/lib/auth-oauth';

const LOGIN_MUTATION = gql`
  mutation Login($username: String!, $password: String!) {
    login(username: $username, password: $password) {
      token
      user {
        id
        name
        tenant {
          id
          name
          type
          memberCount
        }
      }
    }
  }
`;

const AUTH_PROVIDERS_QUERY = gql`
  query AuthProviders {
    authProviders {
      id
      type
      displayName
    }
  }
`;

interface LoginResult {
  login: { token: string; user: User };
}

interface AuthProviderInfo {
  id: string;
  type: string;
  displayName: string;
}

/** 登录页顶部版本胶囊文案（来源：Stitch 01 登录桌面视觉稿，装饰性展示，非运行时版本） */
const APP_VERSION_LABEL = 'v0.9.4-preview';

const CAPABILITY_HIGHLIGHTS = [
  {
    icon: MessageSquare,
    title: 'ACP 协议会话',
    description: '双向安全事件总线架构',
  },
  {
    icon: GitBranch,
    title: '多节点工作流 DAG',
    description: '确定性状态机与调度拓扑',
  },
  {
    icon: ShieldCheck,
    title: '端到端权限审批',
    description: 'Human-in-the-Loop 实时裁决',
  },
] as const;

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const oauthError = mapOauthError(searchParams.get('error'));

  const { data: providersData } = useQuery<{ authProviders: AuthProviderInfo[] }>(AUTH_PROVIDERS_QUERY);
  const providers = providersData?.authProviders ?? [];

  const [doLogin, { loading }] = useMutation(LOGIN_MUTATION, {
    onCompleted: (data: unknown) => {
      const result = data as LoginResult;
      login(result.login.token, result.login.user);
      navigate('/', { replace: true });
    },
    onError: (err: Error) => {
      setError(err.message);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    doLogin({ variables: { username, password } });
  };

  const handleOauthLogin = (providerId: string) => {
    window.location.href = oauthAuthorizeUrl(providerId, 'front');
  };

  return (
    <div className="grid min-h-dvh grid-cols-1 bg-background lg:grid-cols-2">
      {/* 左侧品牌画布（桌面端 50%：点阵暖石背景 Surface-0 bg-rail） */}
      <aside className="hidden border-r border-border bg-rail bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:20px_20px] px-12 py-10 lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AgentGearLogo size={28} showWordmark />
            <span className="rounded-full border border-border bg-card/70 px-2 py-0.5 font-mono text-xs tabular-nums text-muted-foreground backdrop-blur-sm">
              {APP_VERSION_LABEL}
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2.5 py-1 text-xs font-medium tracking-wider text-success-text">
            <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
            MESH READY
          </span>
        </div>

        <div className="max-w-lg space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card/80 px-3 py-1 text-xs font-medium tracking-wider text-muted-foreground backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
            <span>ORCHESTRATION CONSOLE · 多端协同系统</span>
          </div>

          <div className="space-y-3">
            <h1 className="text-3xl font-semibold tracking-tight text-foreground">
              多端 Agent 协同指挥台
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              统一编排本地控制器、云端工作环境与自动化工作流，构建端到端可执行闭环。
            </p>
          </div>

          <div className="rounded-xl border border-border/70 bg-card/70 p-4 shadow-xs backdrop-blur-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <Network className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
                <span>节点实时拓扑</span>
                <span className="font-normal tracking-wider text-muted-foreground">
                  (ACTIVE TOPOLOGY)
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                <span>TLS 1.3 双向认证</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">8 活跃会话</span>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="min-w-0 rounded-lg border border-border/70 bg-background/60 p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <Monitor className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className="rounded bg-muted/70 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                    18ms
                  </span>
                </div>
                <div className="mt-1.5 truncate text-xs font-medium text-foreground">
                  MacBook Pro 宿主
                </div>
                <div className="truncate font-mono text-xs text-muted-foreground">local-runner-01</div>
              </div>

              <div className="min-w-0 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <Network className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
                  <span className="rounded bg-primary px-1.5 py-0.5 text-xs font-medium text-primary-foreground">
                    ACP 桥接
                  </span>
                </div>
                <div className="mt-1.5 truncate text-xs font-medium text-foreground">ACP 协议网桥</div>
                <div className="truncate font-mono text-xs text-muted-foreground">acp://gw-shanghai</div>
              </div>

              <div className="min-w-0 rounded-lg border border-border/70 bg-background/60 p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <Boxes className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className="rounded bg-muted/70 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                    4 容器组
                  </span>
                </div>
                <div className="mt-1.5 truncate text-xs font-medium text-foreground">Cloud Runner #04</div>
                <div className="truncate font-mono text-xs text-muted-foreground">k8s-pod-sg-c92</div>
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 font-mono text-xs tabular-nums text-muted-foreground">
              <span>DAG 调度通道: READY</span>
              <span>PACKETS: 142.8K/s</span>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {CAPABILITY_HIGHLIGHTS.map(({ icon: Icon, title, description }) => (
              <li
                key={title}
                className="rounded-xl border border-border/70 bg-card/65 p-3.5 shadow-xs backdrop-blur-sm"
              >
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Icon className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{title}</span>
                </div>
                <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  {description}
                </div>
              </li>
            ))}
          </ul>

          <div className="text-xs text-muted-foreground">
            <span>© 2025 ZeroAsh · Precision Atelier Engineering</span>
          </div>
        </div>
      </aside>

      {/* 右侧登录卡片区 */}
      <main className="relative flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <div className="absolute right-6 top-6">
          <ThemeToggle className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card/80 text-muted-foreground transition-colors hover:text-foreground" />
        </div>

        <div className="mb-6 flex items-center gap-3 lg:hidden">
          <AgentGearLogo size={28} showWordmark />
        </div>

        <Card className="w-full max-w-[400px] rounded-2xl border border-border bg-card shadow-sm">
          <CardHeader className="space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <CardTitle className="text-xl font-semibold tracking-tight">登录工作台</CardTitle>
              <span className="mt-0.5 shrink-0 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs font-medium tracking-wider text-muted-foreground">
                AUTH v2
              </span>
            </div>
            <CardDescription>使用个人帐号或企业统一身份认证进入系统</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="username">用户名 / 邮箱</Label>
                <Input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  spellCheck={false}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="输入用户名或邮箱…"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">密码</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入密码…"
                  required
                />
              </div>
              {(error || oauthError) && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{error || oauthError}</span>
                </div>
              )}
              <Button type="submit" className="w-full gap-1.5" disabled={loading}>
                <span>{loading ? '登录中…' : '登录控制台'}</span>
                {!loading && <ArrowRight className="size-4" aria-hidden="true" />}
              </Button>
            </form>

            {providers.length > 0 && (
              <div className="mt-5 space-y-2.5 border-t border-border pt-4">
                <p className="text-center text-xs text-muted-foreground">或使用第三方帐号登录</p>
                {providers.map((provider) => (
                  <Button
                    key={provider.id}
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => handleOauthLogin(provider.id)}
                  >
                    使用 {provider.type === 'github_oauth' ? 'GitHub' : provider.displayName} 登录
                  </Button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
