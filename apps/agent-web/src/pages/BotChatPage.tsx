import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuickJumpRecentVisit } from '../hooks/useQuickJumpRecentVisit';
import { useMutation, useQuery } from '@apollo/client/react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import SessionView from '@/components/session/SessionView';
import { GET_BOT, OPEN_BOT_SESSION } from '@/graphql/bot';
import type {
  BotSessionSummaryData,
  GetBotQuery,
  BotOpenSessionErrorCodeValue,
  OpenBotSessionMutation,
} from '@/graphql/types';
import { botErrorMessage, botOpenSessionErrorMessage } from '@/lib/bot-error-messages';

interface OpenErrorState {
  errorCode: BotOpenSessionErrorCodeValue | null;
  errorMessage: string | null;
}

function formatOpenError(state: OpenErrorState): string {
  if (state.errorCode) return botOpenSessionErrorMessage(state.errorCode, state.errorMessage);
  if (state.errorMessage) return botErrorMessage(state.errorMessage, '打开 Bot 会话失败，请稍后重试');
  return '打开 Bot 会话失败，请稍后重试';
}

/** `/bots/:id/chat`：打开/复用 Bot 会话并渲染统一 SessionView（Bot 顶栏 + 记忆抽屉/沉淀弹窗）。 */
export default function BotChatPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data, loading, error, refetch: refetchBot } = useQuery<GetBotQuery>(GET_BOT, {
    variables: { id: id ?? '' },
    skip: !id,
    fetchPolicy: 'cache-and-network',
  });
  const [openBotSession] = useMutation<OpenBotSessionMutation>(OPEN_BOT_SESSION);
  const [session, setSession] = useState<BotSessionSummaryData | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<OpenErrorState | null>(null);
  const requestSeq = useRef(0);
  const refetchBotRef = useRef(refetchBot);
  useEffect(() => {
    refetchBotRef.current = refetchBot;
  }, [refetchBot]);
  const bot = data?.bot ?? null;
  useQuickJumpRecentVisit(
    bot && id ? { kind: 'BOT', id, title: bot.name, subtitle: bot.slug ?? null, route: `/bots/${id}` } : null,
  );
  const botId = bot?.id ?? null;

  const requestSession = useCallback(
    async (forceNew: boolean): Promise<BotSessionSummaryData | null> => {
      if (!botId) return null;
      const seq = requestSeq.current + 1;
      requestSeq.current = seq;
      setOpening(true);
      setOpenError(null);
      try {
        const result = await openBotSession({
          variables: { botId, forceNew },
        });
        if (seq !== requestSeq.current) return null;
        const payload = result.data?.openBotSession;
        if (!payload || !payload.session) {
          setOpenError({
            errorCode: payload?.errorCode ?? null,
            errorMessage: payload?.errorMessage ?? null,
          });
          return null;
        }
        setSession(payload.session);
        setOpenError(null);
        // 打开会话成功（含休眠云电脑唤醒/控制器上线）后刷新 Bot 派生状态，避免 controllerOnline 永久停留在旧值
        try {
          await refetchBotRef.current();
        } catch {
          // 刷新失败不阻断已就绪会话打开；下次操作仍可再次刷新
        }
        return payload.session;
      } catch (err) {
        if (seq !== requestSeq.current) return null;
        const message = err instanceof Error ? err.message : String(err ?? '');
        setOpenError({ errorCode: null, errorMessage: message });
        return null;
      } finally {
        if (seq === requestSeq.current) setOpening(false);
      }
    },
    [botId, openBotSession],
  );

  useEffect(() => {
    if (!botId) return;
    setSession(null);
    setOpenError(null);
    void requestSession(false);
  }, [botId, requestSession]);

  if (loading && !data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        加载中…
      </div>
    );
  }

  if (error || !bot) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 p-6"
        role="alert"
        data-testid="bot-chat-unavailable"
      >
        <p className="text-sm text-destructive-text">Bot 不存在或无权访问</p>
        <Button variant="outline" onClick={() => navigate('/bots')}>
          返回 Bot 列表
        </Button>
      </div>
    );
  }

  const wakingPossible =
    bot.scope === 'PROJECT' && bot.autoWakeCloudHost && bot.controllerOnline === false;
  const openingLabel = wakingPossible ? '正在唤醒云电脑…' : '正在打开 Bot 会话…';
  const preparingLabel = wakingPossible ? '正在唤醒云电脑…' : '正在准备 Bot 会话…';

  if (!session) {
    return (
      <div
        className="mx-auto flex h-full min-w-0 max-w-3xl flex-col items-center justify-center gap-4 p-6"
        data-testid="bot-chat-page"
      >
        <div className="flex min-w-0 items-center gap-2 text-base font-semibold text-foreground">
          <span className="min-w-0 wrap-anywhere">{bot.name}</span>
        </div>
        {opening ? (
          <output
            role="status"
            data-testid="bot-chat-opening"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <span
              aria-hidden="true"
              className="size-4 rounded-full border-2 border-muted border-t-primary motion-safe:animate-spin"
            />
            {openingLabel}
          </output>
        ) : openError ? (
          <div
            role="alert"
            data-testid="bot-chat-error"
            className="w-full min-w-0 rounded-lg border border-warning/30 border-l-4 border-l-warning bg-warning/10 p-4 text-sm text-warning-text"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="min-w-0 wrap-anywhere">{formatOpenError(openError)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="bot-chat-retry"
                    disabled={opening}
                    onClick={() => void requestSession(false)}
                  >
                    <RefreshCw className="size-3.5" />
                    重试
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate(`/bots/${bot.id}`)}
                  >
                    返回 Bot 详情
                  </Button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="bot-chat-page">
      {openError && (
        <div
          role="alert"
          data-testid="bot-chat-error"
          className="flex min-w-0 flex-wrap items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning-text"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 wrap-anywhere">{formatOpenError(openError)}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="bot-chat-retry"
            disabled={opening}
            onClick={() => void requestSession(false)}
          >
            <RefreshCw className="size-3.5" />
            重试
          </Button>
        </div>
      )}
      <SessionView
        key={session.id}
        sessionId={session.id}
        bot={bot}
        onBeforeSend={async (currentSessionId) => {
          const needsReopen =
            bot.runtimeMode === 'CONTROLLER' ||
            bot.scope === 'PROJECT' ||
            session.status === 'ended';
          if (!needsReopen) return currentSessionId;
          const next = await requestSession(false);
          return next ? next.id : null;
        }}
        onNewSession={() => {
          void requestSession(true);
        }}
        newSessionStarting={opening}
        sessionPreparing={opening}
        sessionPreparingLabel={preparingLabel}
        mobileBackTo="/bots"
        mapSendError={(err) => botErrorMessage(err, '发送消息失败，请重试')}
        onDeleted={() => navigate('/bots')}
      />
    </div>
  );
}
