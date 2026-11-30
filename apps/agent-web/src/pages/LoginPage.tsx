import { useState } from 'react';
import { gql } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, GitBranch, MessageSquare, Server } from 'lucide-react';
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

const CAPABILITY_HIGHLIGHTS = [
  {
    icon: MessageSquare,
    title: '多端 Agent 会话',
    description: '支持代码 Diff、终端流式输出与实时权限审批',
  },
  {
    icon: GitBranch,
    title: '工作流 DAG 编排',
    description: '多节点并行协作、人工审批介入与 PR 自动关联',
  },
  {
    icon: Server,
    title: '云端容器与本地控制器',
    description: '统一管理工作区、Git Worktree 与端口转发网关',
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
      {/* 左侧品牌画布（桌面端 50%：Surface-0 bg-rail） */}
      <aside className="hidden border-r border-border bg-rail px-12 py-10 lg:flex lg:flex-col lg:justify-between">
        <div>
          <AgentGearLogo size={28} showWordmark />
        </div>

        <div className="max-w-md space-y-8">
          <div className="space-y-3">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              ZeroAsh&apos;s Agent Gear
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              面向高强度工程团队的多端 AI Agent 协作工作室，统一管理会话、工作流与云端工作环境。
            </p>
          </div>

          <ul className="space-y-4">
            {CAPABILITY_HIGHLIGHTS.map(({ icon: Icon, title, description }) => (
              <li key={title} className="flex items-start gap-3">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-primary">
                  <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">{title}</div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    {description}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Atelier Console</span>
          <ThemeToggle />
        </div>
      </aside>

      {/* 右侧登录卡片区 */}
      <main className="flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <div className="mb-6 flex items-center gap-3 lg:hidden">
          <AgentGearLogo size={28} showWordmark />
        </div>

        <Card className="w-full max-w-[400px] rounded-xl border border-border bg-card shadow-sm">
          <CardHeader className="space-y-1.5">
            <CardTitle className="text-xl font-semibold tracking-tight">欢迎回来</CardTitle>
            <CardDescription>登录你的 Agent Gear 工作台</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="username">用户名</Label>
                <Input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  spellCheck={false}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="输入用户名…"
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
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? '登录中…' : '登录'}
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
