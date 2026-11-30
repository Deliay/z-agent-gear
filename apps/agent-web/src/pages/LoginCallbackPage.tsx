import { useEffect, useRef, useState } from 'react';
import { gql } from '@apollo/client';
import { useMutation } from '@apollo/client/react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useAuth, type User } from '@/stores/auth';
import { mapOauthError } from '@/lib/auth-oauth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AgentGearLogo } from '@/components/brand/AgentGearLogo';

const EXCHANGE_LOGIN_TICKET = gql`
  mutation ExchangeLoginTicket($ticket: String!) {
    exchangeLoginTicket(ticket: $ticket) {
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

interface ExchangeResult {
  exchangeLoginTicket: { token: string; user: User };
}

/**
 * OAuth 回调落地页：读 `ticket` → 兑换 AuthPayload → 存登录态 → 进入首页。
 * ticket 一次性（60s GETDEL）；刷新/失效引导重新登录，不循环重试。
 */
export default function LoginCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { login } = useAuth();
  const ticketRef = useRef(searchParams.get('ticket'));
  const errorRef = useRef(searchParams.get('error'));
  const [message, setMessage] = useState(() => mapOauthError(searchParams.get('error')));

  const [exchange] = useMutation(EXCHANGE_LOGIN_TICKET, {
    onCompleted: (data: unknown) => {
      const result = data as ExchangeResult;
      login(result.exchangeLoginTicket.token, result.exchangeLoginTicket.user);
      navigate('/', { replace: true });
    },
    onError: () => {
      setMessage('登录票据无效或已过期，请重新登录');
    },
  });

  useEffect(() => {
    // 立即清除 URL 中的 ticket（避免进入浏览器历史/日志）
    navigate('/login/callback', { replace: true });
  }, [navigate]);

  useEffect(() => {
    if (errorRef.current) return;
    if (!ticketRef.current) {
      setMessage('登录票据缺失，请重新登录');
      return;
    }
    exchange({ variables: { ticket: ticketRef.current } });
    // ticket 一次性：仅执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-10">
      <div className="mb-6">
        <AgentGearLogo size={28} showWordmark />
      </div>
      <Card className="w-full max-w-[420px] rounded-xl border border-border bg-card shadow-sm">
        <CardHeader>
          <CardTitle className="text-center text-xl font-semibold tracking-tight">
            {message ? '登录未完成' : '正在验证登录凭证…'}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-center">
          {message ? (
            <>
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-left text-sm text-destructive-text"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{message}</span>
              </div>
              <Button className="w-full" onClick={() => navigate('/login', { replace: true })}>
                返回登录
              </Button>
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-2">
              <Loader2 className="size-6 text-primary motion-safe:animate-spin" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">正在完成第三方登录，请稍候…</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
