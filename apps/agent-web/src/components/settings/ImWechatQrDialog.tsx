import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  GET_WECHAT_QR_AUTH_SESSION,
  START_WECHAT_QR_AUTH,
} from '@/graphql/im';
import type {
  GetWechatQrAuthSessionQuery,
  StartWechatQrAuthMutation,
  WechatQrAuthPayloadData,
  WechatQrAuthStatus,
} from '@/graphql/types';
import { formatDateTime } from '@/lib/format';
import {
  extractImErrorRaw,
  imErrorMessage,
  wechatQrFailureMessage,
  wechatQrStartErrorMessage,
} from '@/lib/im-errors';
import {
  isWechatQrTerminal,
  wechatQrStatusLabel,
  wechatQrStatusTone,
} from '@/lib/im-labels';

export interface ImWechatQrDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  appConnectionId: string;
  appName?: string | null;
  onBound?: () => void;
  /** 轮询间隔（默认 2000ms；测试可注入更短间隔） */
  pollIntervalMs?: number;
}

/**
 * 个人微信扫码授权弹窗（PRD 3.4 / 提案 §5.6）。
 *
 * - 打开时调用 `startWechatQrAuth` 获取二维码；
 * - 通过 `wechatQrAuthSession` 轮询状态（`notifyOnNetworkStatusChange: false`，仅 `loading && !data` 骨架，
 *   不因后台刷新卸载二维码/弹窗）；
 * - 过期/失败可重新生成；`CONFIRMED` 触发上层列表刷新并提示凭据仅本人保存。
 * - 关闭/重新生成会同步清空旧会话状态，并用 qrId 匹配过滤旧轮询响应，避免误判授权成功或旧状态覆盖新二维码。
 */
export default function ImWechatQrDialog({
  open,
  onOpenChange,
  appConnectionId,
  appName,
  onBound,
  pollIntervalMs = 2000,
}: ImWechatQrDialogProps) {
  const [startAuth, { loading: starting }] = useMutation<StartWechatQrAuthMutation>(
    START_WECHAT_QR_AUTH,
  );
  const [payload, setPayload] = useState<WechatQrAuthPayloadData | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [observedStatus, setObservedStatus] = useState<WechatQrAuthStatus | null>(null);
  const [pollErrorFor, setPollErrorFor] = useState<{
    qrId: string;
    terminalCode: string | null;
    message: string | null;
  } | null>(null);
  const [qrImageFailedFor, setQrImageFailedFor] = useState<string | null>(null);
  const notifiedQrRef = useRef<string | null>(null);
  const activeQrIdRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const lastPollErrorRef = useRef<unknown>(null);

  const start = useCallback(async () => {
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    activeQrIdRef.current = null;
    notifiedQrRef.current = null;
    setStartError(null);
    setPayload(null);
    setObservedStatus(null);
    setPollErrorFor(null);
    setQrImageFailedFor(null);
    try {
      const result = await startAuth({ variables: { appConnectionId } });
      if (requestSeqRef.current !== requestId) return;
      const next = result.data?.startWechatQrAuth ?? null;
      if (!next) {
        setStartError('生成授权二维码失败，请稍后重试');
        return;
      }
      activeQrIdRef.current = next.qrId;
      setPayload(next);
      setObservedStatus(next.status);
    } catch (error) {
      if (requestSeqRef.current !== requestId) return;
      setStartError(wechatQrStartErrorMessage(error));
    }
  }, [appConnectionId, startAuth]);

  useEffect(() => {
    if (!open || !appConnectionId) {
      requestSeqRef.current += 1;
      activeQrIdRef.current = null;
      notifiedQrRef.current = null;
      setStartError(null);
      setPayload(null);
      setObservedStatus(null);
      setPollErrorFor(null);
      setQrImageFailedFor(null);
      return;
    }
    notifiedQrRef.current = null;
    activeQrIdRef.current = null;
    void start();
    return () => {
      requestSeqRef.current += 1;
      activeQrIdRef.current = null;
    };
  }, [open, appConnectionId, start]);

  const effectivePollingStatus = observedStatus ?? payload?.status ?? null;
  const terminalPollErrorActive = Boolean(
    pollErrorFor &&
      payload &&
      pollErrorFor.qrId === payload.qrId &&
      pollErrorFor.terminalCode,
  );
  const shouldPoll = Boolean(
    open &&
      !startError &&
      payload?.qrId &&
      effectivePollingStatus &&
      !isWechatQrTerminal(effectivePollingStatus) &&
      !terminalPollErrorActive,
  );

  const {
    data: pollData,
    loading: pollLoading,
    error: pollError,
  } = useQuery<GetWechatQrAuthSessionQuery>(GET_WECHAT_QR_AUTH_SESSION, {
    variables: { qrId: payload?.qrId ?? '' },
    skip: !shouldPoll,
    pollInterval: pollIntervalMs,
    notifyOnNetworkStatusChange: false,
    fetchPolicy: 'no-cache',
  });

  useEffect(() => {
    const polled = pollData?.wechatQrAuthSession ?? null;
    if (!polled || !payload || polled.qrId !== payload.qrId) return;
    setObservedStatus(polled.status);
  }, [pollData, payload]);

  useEffect(() => {
    if (!pollError) {
      lastPollErrorRef.current = null;
      setPollErrorFor((prev) =>
        prev && payload && prev.qrId === payload.qrId && !prev.terminalCode ? null : prev,
      );
      return;
    }
    if (pollError === lastPollErrorRef.current) return;
    lastPollErrorRef.current = pollError;
    if (!payload?.qrId) return;
    const raw = extractImErrorRaw(pollError);
    const terminalCode = raw.includes('IM_QR_AUTH_EXPIRED')
      ? 'IM_QR_AUTH_EXPIRED'
      : raw.includes('IM_QR_AUTH_NOT_FOUND')
        ? 'IM_QR_AUTH_NOT_FOUND'
        : null;
    setPollErrorFor({
      qrId: payload.qrId,
      terminalCode,
      message: terminalCode
        ? imErrorMessage(terminalCode, '扫码授权会话已失效，请重新生成二维码')
        : null,
    });
  }, [pollError, payload]);

  const polledSession = pollData?.wechatQrAuthSession ?? null;
  const polledMatches = Boolean(
    polledSession && payload && polledSession.qrId === payload.qrId,
  );
  const session =
    polledSession && payload && polledMatches
      ? isWechatQrTerminal(polledSession.status)
        ? {
            ...polledSession,
            // 终态隐藏并清空二维码展示字段，不回填初始值
            qrContent: null,
            qrImageDataUrl: null,
          }
        : {
            ...polledSession,
            // 契约：qrContent/qrImageDataUrl 仅 PENDING 返回；SCANNED 等非终态沿用初始二维码，避免节点卸载
            qrContent: polledSession.qrContent ?? payload.qrContent ?? null,
            qrImageDataUrl: polledSession.qrImageDataUrl ?? payload.qrImageDataUrl ?? null,
          }
      : payload;
  const status = session?.status ?? null;
  const activePollError =
    pollErrorFor && payload && pollErrorFor.qrId === payload.qrId ? pollErrorFor : null;
  const terminalPollError = Boolean(activePollError?.terminalCode);
  const terminalPollErrorMessage = terminalPollError
    ? activePollError?.message ?? '扫码授权会话已失效，请重新生成二维码'
    : null;
  const genericPollError = Boolean(activePollError && !terminalPollError);
  const terminal =
    Boolean(status && isWechatQrTerminal(status)) || terminalPollError;
  const qrImageFailed = Boolean(
    session && !terminal && (qrImageFailedFor === session.qrId || !session.qrImageDataUrl),
  );

  useEffect(() => {
    if (!open || starting || status !== 'CONFIRMED' || !payload?.qrId) return;
    if (activeQrIdRef.current !== payload.qrId) return;
    if (notifiedQrRef.current === payload.qrId) return;
    notifiedQrRef.current = payload.qrId;
    onBound?.();
  }, [open, starting, status, payload?.qrId, onBound]);

  const showSkeleton = !session && !startError && (starting || pollLoading);
  const failed = status === 'EXPIRED' || status === 'FAILED' || terminalPollError;
  const statusErrorText = terminalPollError
    ? terminalPollErrorMessage
    : status === 'EXPIRED'
      ? '二维码已过期，请重新生成'
      : status === 'FAILED'
        ? wechatQrFailureMessage(session?.errorCode, '授权失败，请重新生成二维码')
        : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 sm:max-w-md" data-testid="im-wechat-qr-dialog">
        <DialogHeader>
          <DialogTitle>扫码绑定个人微信</DialogTitle>
          <DialogDescription className="break-words">
            {appName ? `使用个人微信扫描二维码，绑定「${appName}」` : '使用个人微信扫描二维码完成授权绑定'}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          {showSkeleton ? (
            <div className="space-y-3" data-testid="im-wechat-qr-skeleton">
              <Skeleton className="mx-auto h-40 w-40" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : null}

          {startError ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
            >
              {startError}
            </div>
          ) : null}

          {session ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {terminalPollError ? (
                  <Badge variant="warning" data-testid="im-wechat-qr-status">
                    授权会话失效
                  </Badge>
                ) : (
                  <Badge variant={wechatQrStatusTone(session.status)} data-testid="im-wechat-qr-status">
                    {wechatQrStatusLabel(session.status)}
                  </Badge>
                )}
                <span className="text-xs tabular-nums text-muted-foreground">有效期至 {formatDateTime(session.expiresAt)}</span>
              </div>

              {!terminal ? (
                <div className="flex min-w-0 flex-col items-center gap-2 rounded-lg border border-border bg-card p-3">
                  {session.qrImageDataUrl && !qrImageFailed ? (
                    <img
                      src={session.qrImageDataUrl}
                      alt="个人微信授权二维码"
                      className="size-44 max-w-full rounded-md bg-card object-contain"
                      data-testid="im-wechat-qr-image"
                      onError={() => setQrImageFailedFor(session.qrId)}
                    />
                  ) : (
                    <p
                      role="status"
                      className="min-w-0 break-all text-center text-sm text-muted-foreground"
                      data-testid="im-wechat-qr-image-error"
                    >
                      二维码加载失败，请重新生成
                    </p>
                  )}
                  {session.qrContent ? (
                    <p
                      className="min-w-0 break-all text-center font-mono text-xs text-muted-foreground"
                      data-testid="im-wechat-qr-content"
                    >
                      {session.qrContent}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {session.status === 'CONFIRMED' ? (
                <div
                  role="status"
                  className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success-text"
                  data-testid="im-wechat-qr-confirmed"
                >
                  个人微信已授权，凭据仅保存于你本人的绑定记录，不会展示给管理员，也不影响其他成员。
                </div>
              ) : null}

              {failed ? (
                <div
                  role="alert"
                  className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-text"
                  data-testid="im-wechat-qr-error"
                >
                  {statusErrorText}
                </div>
              ) : null}

              {!terminal ? (
                <p className="text-xs text-muted-foreground">
                  {session.status === 'SCANNED'
                    ? '已扫码，请在手机个人微信中确认授权。'
                    : '请在有效期内使用个人微信扫码；二维码过期后可重新生成。'}
                </p>
              ) : null}

              {genericPollError ? (
                <p className="text-xs text-destructive-text" role="status">
                  状态刷新失败，正在重试…
                </p>
              ) : null}
            </>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {failed || startError || qrImageFailed ? (
            <Button
              variant="outline"
              disabled={starting}
              onClick={() => void start()}
              data-testid="im-wechat-qr-regenerate"
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              {starting ? '生成中…' : '重新生成'}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
