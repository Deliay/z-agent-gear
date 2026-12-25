import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import {
  AppWindow,
  ChevronDown,
  ExternalLink,
  Monitor,
  Plus,
  RefreshCw,
  Settings,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { CREATE_GATEWAY_PREVIEW_TOKEN } from '../../../graphql/mutations';
import type {
  CreateGatewayPreviewTokenMutation,
  CreateGatewayPreviewTokenVariables,
  GatewayData,
  GatewayPreviewTokenData,
} from '../../../graphql/types';
import type { PreviewAppTab } from '../../../stores/preview';
import type {
  AnnotationBatch,
  AppElementScreenshot,
  AppScreenshotStatus,
  ReviewComment,
} from '../../../lib/preview/types';
import {
  buildEnvelope,
  isSelectorInvalidReason,
  isZagEvent,
  validateElementPickedPayload,
  validateRouteChangePayload,
  type ZagElementPickedPayload,
  type ZagPreviewCommandType,
  type ZagPreviewEnvelope,
} from '../../../lib/preview/html-protocol';
import { captureElementScreenshot } from '../../../lib/preview/element-screenshot';
import {
  PREVIEW_EVENTS,
  logPreviewEvent,
} from '../../../lib/preview/preview-events';
import {
  APP_READY_TIMEOUT_MS,
  PREVIEW_TOKEN_REFRESH_LEAD_MS,
  PREVIEW_TOKEN_RETRY_DELAY_MS,
  buildGatewayExternalUrl,
  buildGatewayPreviewUrl,
  extractAppRouteFromIframeLocation,
  isPreviewTokenUsable,
  normalizeAppRoutePath,
} from '../../../lib/preview/app-preview-url';
import { annotationAnchorLabel } from '../../../lib/preview/annotation-label';
import { logger } from '../../../lib/logger';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Switch } from '../../ui/switch';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuPopup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../../ui/dropdown-menu';
import { ConfirmDialog } from '../../ui/confirm-dialog';
import GatewayDialog from '../../GatewayDialog';
import { AnnotationPopup } from './AnnotationPopup';
import { AnnotationList } from './AnnotationList';
import { useLocateFeedback } from './useLocateFeedback';

/**
 * 会话分屏「应用预览」页签（PRD F1–F5 / 提案 §2.3、§3.4 / 实现方案 §3.3.1）。
 *
 * - 严格同源 postMessage（origin + source + v + previewNonce）；
 * - 零重载拾取模式切换（zag:setInspectMode），父级为选区/已批注高亮唯一权威；
 * - 确认保存批注时按需采集元素局部截图（≤1MB），跨域/超限优雅降级纯文本；
 * - 切换网关存在未插入批注时二次确认，关闭页签由 PreviewPane 卸载清理临时状态。
 */

const LOCATE_TIMEOUT_MS = 3000;

type FrameErrorKind = 'invalid-token' | 'forbidden' | 'gateway-inactive' | 'proxy';

function frameErrorCopy(kind: FrameErrorKind): { title: string; description: string } {
  switch (kind) {
    case 'invalid-token':
      return {
        title: '预览凭证无效或已过期',
        description: '预览凭证校验未通过，请点击重试加载重新签发预览凭证。',
      };
    case 'forbidden':
      return {
        title: '无法访问该应用预览',
        description: '当前账号无权访问该端口映射，或登录态已失效，请确认权限后重试。',
      };
    case 'gateway-inactive':
      return {
        title: '端口映射不存在或未激活',
        description: '该端口映射可能已被删除或暂停，请切换其他活跃端口映射。',
      };
    default:
      return {
        title: '无法连接到目标端口',
        description: '本地服务未启动或代理请求超时，请确认开发服务已启动并在目标端口监听。',
      };
  }
}

type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_OPTIONS: Array<{ value: ViewportPreset; label: string; width: number | null }> = [
  { value: 'desktop', label: '桌面', width: null },
  { value: 'tablet', label: '平板', width: 768 },
  { value: 'mobile', label: '手机', width: 390 },
];

export interface AppPreviewProps {
  sessionId: string;
  controllerId: string;
  tab: PreviewAppTab;
  controllerOnline?: boolean;
  activeGateways: GatewayData[];
  gatewaysLoading?: boolean;
  onGatewaysChanged?: () => void | Promise<unknown>;
  onUpdateTab: (patch: { gatewayName?: string | null; path?: string }) => void;
  onInsert: (batch: AnnotationBatch) => void;
  readOnly?: boolean;
  imageBlocked?: boolean;
  insertDisabled?: boolean;
  insertDisabledReason?: string;
  /** 只读会话 / 已结束 / 只读工作区：禁用新建端口映射的准确原因 */
  newGatewayDisabledReason?: string;
  onManageGateways?: () => void;
  /** 测试 seam：缺省 buildGatewayPreviewUrl（同源代理 URL 构造） */
  previewUrlBuilder?: (basePath: string, routePath: string, token: string) => string;
}

function gatewayPortLabel(gateway: GatewayData): string {
  return `${gateway.name} · :${gateway.port}`;
}

function gatewaySummaryLabel(gateway: GatewayData): string {
  return `${gateway.name}：${gateway.port}`;
}
function annotatedSelectorsOf(comments: ReviewComment[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const comment of comments) {
    if (comment.anchor.kind !== 'app') continue;
    if (seen.has(comment.anchor.selector)) continue;
    seen.add(comment.anchor.selector);
    result.push(comment.anchor.selector);
  }
  return result;
}

interface PendingLocate {
  commentId: string;
  timer: ReturnType<typeof setTimeout>;
}

let appCommentSeq = 0;
function nextAppCommentId(): string {
  appCommentSeq += 1;
  return `app-${Date.now()}-${appCommentSeq}`;
}

export function AppPreview({
  sessionId,
  controllerId,
  tab,
  controllerOnline,
  activeGateways,
  gatewaysLoading = false,
  onGatewaysChanged,
  onUpdateTab,
  onInsert,
  readOnly = false,
  imageBlocked = false,
  insertDisabled = false,
  insertDisabledReason,
  newGatewayDisabledReason,
  onManageGateways,
  previewUrlBuilder,
}: AppPreviewProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [issuePreviewToken] = useMutation<
    CreateGatewayPreviewTokenMutation,
    CreateGatewayPreviewTokenVariables
  >(CREATE_GATEWAY_PREVIEW_TOKEN);

  const [previewToken, setPreviewToken] = useState<GatewayPreviewTokenData | null>(null);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [frameError, setFrameError] = useState<FrameErrorKind | null>(null);
  const [nonHtmlContentType, setNonHtmlContentType] = useState<string | null>(null);
  const [gatewayMenuOpen, setGatewayMenuOpen] = useState(false);

  const [routeInput, setRouteInput] = useState(() => normalizeAppRoutePath(tab.path));
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [inspectMode, setInspectMode] = useState(false);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [bridgeWarning, setBridgeWarning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [selection, setSelection] = useState<ZagElementPickedPayload[]>([]);
  const [popupOpen, setPopupOpen] = useState(false);
  const [annotations, setAnnotations] = useState<ReviewComment[]>([]);
  const [summary, setSummary] = useState('');
  const [attachScreenshot, setAttachScreenshot] = useState(true);
  const [pendingGateway, setPendingGateway] = useState<string | null>(null);
  const [gatewayDialogOpen, setGatewayDialogOpen] = useState(false);
  const [screenshotBusy, setScreenshotBusy] = useState(false);

  const { locateFailedIds, markLocated, markFailed, reset: resetLocateFeedback } =
    useLocateFeedback(annotations.map((comment) => comment.id));

  const previewNonceRef = useRef<string | null>(null);
  const previewTokenRef = useRef<GatewayPreviewTokenData | null>(null);
  const routeRef = useRef(normalizeAppRoutePath(tab.path));
  const selectionRef = useRef<ZagElementPickedPayload[]>([]);
  const annotationsRef = useRef<ReviewComment[]>([]);
  const inspectModeRef = useRef(false);
  const bridgeReadyRef = useRef(false);
  const bridgeDocRef = useRef<Document | null>(null);
  const frameLoadedRef = useRef(false);
  const currentFrameKeyRef = useRef(0);
  const authRetryCountRef = useRef(0);
  const nonHtmlRef = useRef<string | null>(null);
  const tabGatewayNameRef = useRef(tab.gatewayName);
  const onUpdateTabRef = useRef(onUpdateTab);
  const previewUrlBuilderRef = useRef(previewUrlBuilder ?? buildGatewayPreviewUrl);
  const pendingLocatesRef = useRef<Map<string, PendingLocate>>(new Map());
  const readyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef(0);
  const locateSeqRef = useRef(0);

  // 同步最新回调/令牌/模式到 ref（供消息监听与异步回调读取，不在渲染期写 ref）
  useEffect(() => {
    onUpdateTabRef.current = onUpdateTab;
    previewUrlBuilderRef.current = previewUrlBuilder ?? buildGatewayPreviewUrl;
    tabGatewayNameRef.current = tab.gatewayName;
  }, [onUpdateTab, previewUrlBuilder, tab.gatewayName]);

  useEffect(() => {
    previewTokenRef.current = previewToken;
  }, [previewToken]);

  const selectedGateway = useMemo(
    () => activeGateways.find((gateway) => gateway.name === tab.gatewayName) ?? null,
    [activeGateways, tab.gatewayName],
  );

  const gatewayCreationDisabledReason = newGatewayDisabledReason ?? (
    readOnly
      ? '会话只读，无法新建端口映射'
      : controllerOnline === false
        ? '控制器已离线，无法新建端口映射'
        : null
  );

  const postToIframe = useCallback(
    <T,>(type: ZagPreviewCommandType, payload?: T, requestId?: string): void => {
      const nonce = previewNonceRef.current;
      const targetWindow = iframeRef.current?.contentWindow;
      if (!nonce || !targetWindow) return;
      const envelope = buildEnvelope(nonce, type, payload, requestId);
      try {
        targetWindow.postMessage(envelope, window.location.origin);
      } catch (error) {
        logger.debug({ err: error }, 'Failed to post message to app preview iframe');
      }
    },
    [],
  );

  const syncRouteFromBridge = useCallback((routeUrl: string): void => {
    const normalized = normalizeAppRoutePath(routeUrl);
    routeRef.current = normalized;
    setRouteInput(normalized);
    onUpdateTabRef.current({ path: normalized });
  }, []);

  const clearPendingLocates = useCallback((): void => {
    for (const pending of pendingLocatesRef.current.values()) clearTimeout(pending.timer);
    pendingLocatesRef.current.clear();
  }, []);

  const clearReadyTimeout = useCallback((): void => {
    if (readyTimeoutRef.current !== null) {
      clearTimeout(readyTimeoutRef.current);
      readyTimeoutRef.current = null;
    }
  }, []);

  const armReadyTimeout = useCallback((): void => {
    clearReadyTimeout();
    readyTimeoutRef.current = setTimeout(() => {
      readyTimeoutRef.current = null;
      if (bridgeReadyRef.current || nonHtmlRef.current) return;
      setBridgeWarning(true);
      logPreviewEvent(PREVIEW_EVENTS.appNotReady, { reason: 'ready-timeout' });
    }, APP_READY_TIMEOUT_MS);
  }, [clearReadyTimeout]);

  const issueToken = useCallback(
    async (
      gatewayName: string | null,
      options: { path?: string; silent?: boolean } = {},
    ): Promise<boolean> => {
      const silent = options.silent === true;
      const reload = !silent;
      if (!gatewayName) {
        setPreviewToken(null);
        setFrameUrl(null);
        setTokenLoading(false);
        setTokenError(null);
        return false;
      }
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      if (!silent) {
        setTokenLoading(true);
        setTokenError(null);
        setLoadError(false);
        setFrameError(null);
        setNonHtmlContentType(null);
        nonHtmlRef.current = null;
      }
      try {
        const { data } = await issuePreviewToken({
          variables: { sessionId, controllerId, gatewayName },
        });
        const payload = data?.createGatewayPreviewToken;
        if (!payload) throw new Error('未返回应用预览令牌');
        if (seq !== requestSeqRef.current) return false;
        previewTokenRef.current = payload;
        setPreviewToken(payload);
        if (reload) {
          previewNonceRef.current = payload.previewNonce;
          const path = normalizeAppRoutePath(options.path ?? routeRef.current);
          frameLoadedRef.current = false;
          setFrameUrl(previewUrlBuilderRef.current(payload.basePath, path, payload.token));
          setFrameKey((value) => value + 1);
          setBridgeReady(false);
          setBridgeWarning(false);
        }
        setTokenLoading(false);
        setTokenError(null);
        if (silent) {
          logPreviewEvent(PREVIEW_EVENTS.appTokenRefreshed, {});
        }
        return true;
      } catch (error) {
        if (seq !== requestSeqRef.current) return false;
        logger.error({ err: error, controllerId, gatewayName }, 'Failed to issue app preview token');
        if (!silent) {
          setTokenLoading(false);
          setTokenError(error instanceof Error ? error.message : '加载应用预览失败');
          setFrameUrl(null);
        } else {
          logger.warn({ controllerId, gatewayName }, 'Silent preview token refresh failed');
        }
        return false;
      }
    },
    [controllerId, issuePreviewToken, sessionId],
  );

  // 当前控制器已有活跃网关且尚未选择目标：默认选中第一个活跃网关并加载根路径
  useEffect(() => {
    if (tab.gatewayName != null) return;
    if (gatewaysLoading) return;
    const first = activeGateways[0];
    if (!first) return;
    const path = normalizeAppRoutePath(tab.path);
    routeRef.current = path;
    setRouteInput(path);
    onUpdateTabRef.current({ gatewayName: first.name, path });
  }, [activeGateways, gatewaysLoading, tab.gatewayName, tab.path]);

  // 外部路径变化（深链/恢复）与输入框同步
  useEffect(() => {
    const next = normalizeAppRoutePath(tab.path);
    if (next === routeRef.current) return;
    routeRef.current = next;
    setRouteInput(next);
  }, [tab.path]);

  // 选中网关时签发/续签预览令牌
  useEffect(() => {
    authRetryCountRef.current = 0;
    frameLoadedRef.current = false;
    nonHtmlRef.current = null;
    setNonHtmlContentType(null);
    setFrameError(null);
    if (!tab.gatewayName) {
      requestSeqRef.current += 1;
      previewNonceRef.current = null;
      setPreviewToken(null);
      setFrameUrl(null);
      setTokenLoading(false);
      setTokenError(null);
      return;
    }
    if (controllerOnline === false) {
      requestSeqRef.current += 1;
      setPreviewToken(null);
      setFrameUrl(null);
      setTokenLoading(false);
      setTokenError(null);
      return;
    }
    void issueToken(tab.gatewayName);
  }, [controllerOnline, issueToken, tab.gatewayName]);

  // 令牌到期前静默续签（不重载当前运行态 iframe，仅刷新后续导航/重连可用凭证；失败按间隔重试）
  useEffect(() => {
    if (!previewToken || !tab.gatewayName) return;
    const expiresAt = Date.parse(previewToken.expiresAt);
    if (!Number.isFinite(expiresAt)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay: number): void => {
      timer = setTimeout(() => {
        if (cancelled) return;
        void issueToken(tab.gatewayName, { silent: true }).then((ok) => {
          if (cancelled || ok) return;
          schedule(PREVIEW_TOKEN_RETRY_DELAY_MS);
        });
      }, delay);
    };
    const delay = Math.max(1000, expiresAt - Date.now() - PREVIEW_TOKEN_REFRESH_LEAD_MS);
    schedule(delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [issueToken, previewToken, tab.gatewayName]);

  // iframe 重新加载后：桥接脚本 ready 超时提示（非 HTML 页面或跳转后脱离）
  useEffect(() => {
    currentFrameKeyRef.current = frameKey;
    frameLoadedRef.current = false;
    if (!frameUrl) {
      clearReadyTimeout();
      return;
    }
    bridgeReadyRef.current = false;
    bridgeDocRef.current = null;
    setBridgeReady(false);
    setBridgeWarning(false);
    setLoadError(false);
    setFrameError(null);
    nonHtmlRef.current = null;
    setNonHtmlContentType(null);
    armReadyTimeout();
    return () => clearReadyTimeout();
  }, [armReadyTimeout, clearReadyTimeout, frameKey, frameUrl]);

  // 桥接就绪后：下发拾取模式开关；关闭时清空临时选区（保留已加入列表的批注）
  useEffect(() => {
    inspectModeRef.current = inspectMode;
    if (!bridgeReady) return;
    postToIframe('zag:setInspectMode', { enabled: inspectMode });
    if (!inspectMode) {
      postToIframe('zag:clearSelection');
      if (selectionRef.current.length > 0) {
        selectionRef.current = [];
        setSelection([]);
      }
      setPopupOpen(false);
    }
  }, [bridgeReady, inspectMode, postToIframe]);

  // 父级权威同步选中态与已批注态高亮
  useEffect(() => {
    if (!bridgeReady) return;
    postToIframe('zag:syncHighlights', {
      selected: selection.map((entry) => entry.selector),
      annotated: annotatedSelectorsOf(annotations),
    });
  }, [annotations, bridgeReady, postToIframe, selection]);

  // 同源 postMessage 桥接：严格校验 origin / source / v / previewNonce
  useEffect(() => {
    const handleMessage = (event: MessageEvent): void => {
      const raw = event.data as unknown;
      const looksLikeZag = Boolean(
        raw && typeof raw === 'object' && (raw as Record<string, unknown>).zagPreview === true,
      );
      if (event.origin !== window.location.origin) {
        if (looksLikeZag) logPreviewEvent(PREVIEW_EVENTS.appMessageDropped, { reason: 'origin-mismatch' });
        return;
      }
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) {
        if (looksLikeZag) logPreviewEvent(PREVIEW_EVENTS.appMessageDropped, { reason: 'source-mismatch' });
        return;
      }
      const nonce = previewNonceRef.current;
      if (!nonce || !isZagEvent(raw, nonce)) {
        if (looksLikeZag) logPreviewEvent(PREVIEW_EVENTS.appMessageDropped, { reason: 'token-or-type-mismatch' });
        return;
      }
      const envelope = raw as ZagPreviewEnvelope<unknown>;
      switch (envelope.type) {
        case 'zag:ready': {
          const payload = (envelope.payload ?? {}) as Record<string, unknown>;
          clearReadyTimeout();
          bridgeReadyRef.current = true;
          bridgeDocRef.current = iframeRef.current?.contentDocument ?? null;
          setBridgeReady(true);
          setBridgeWarning(false);
          if (typeof payload.routeUrl === 'string' && payload.routeUrl.length > 0) {
            syncRouteFromBridge(payload.routeUrl);
          }
          break;
        }
        case 'zag:element-picked': {
          const validation = validateElementPickedPayload(envelope.payload);
          if (!validation.ok) {
            logPreviewEvent(PREVIEW_EVENTS.appMessageDropped, { reason: validation.reason });
            return;
          }
          const picked = validation.payload;
          const current = selectionRef.current;
          const next = picked.selected
            ? [...current.filter((entry) => entry.selector !== picked.selector), picked]
            : current.filter((entry) => entry.selector !== picked.selector);
          selectionRef.current = next;
          setSelection(next);
          setNotice(null);
          break;
        }
        case 'zag:route-change': {
          const validation = validateRouteChangePayload(envelope.payload);
          if (!validation.ok) {
            logPreviewEvent(PREVIEW_EVENTS.appMessageDropped, { reason: validation.reason });
            return;
          }
          syncRouteFromBridge(validation.payload.routeUrl);
          break;
        }
        case 'zag:locate-result': {
          const payload = (envelope.payload ?? {}) as Record<string, unknown>;
          const requestId =
            typeof payload.requestId === 'string' ? payload.requestId : envelope.requestId ?? '';
          const status = payload.status === 'located' ? 'located' : payload.status === 'not-found' ? 'not-found' : null;
          if (!requestId || !status) return;
          const pending = pendingLocatesRef.current.get(requestId);
          if (!pending) return;
          clearTimeout(pending.timer);
          pendingLocatesRef.current.delete(requestId);
          if (status === 'located') markLocated(pending.commentId);
          else markFailed(pending.commentId);
          break;
        }
        case 'zag:selector-invalid': {
          const payload = (envelope.payload ?? {}) as Record<string, unknown>;
          const reason = isSelectorInvalidReason(payload.reason) ? payload.reason : 'syntax-error';
          logPreviewEvent(PREVIEW_EVENTS.htmlSelectorInvalid, { reason });
          setNotice('该元素暂不支持拾取，请尝试点选其父级或更具体的可见元素');
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [clearReadyTimeout, markFailed, markLocated, syncRouteFromBridge]);

  useEffect(
    () => () => {
      clearPendingLocates();
      clearReadyTimeout();
    },
    [clearPendingLocates, clearReadyTimeout],
  );

  // iframe load：同步整页跳转/重定向后的实际路由；识别代理错误响应与非 HTML 响应
  const handleIframeLoad = useCallback(
    (key: number, iframe: HTMLIFrameElement): void => {
      if (key !== currentFrameKeyRef.current) return;
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!win || !doc) return;
      frameLoadedRef.current = true;
      // 仅当当前文档尚未建立桥接（含整页跳转/服务端重定向的新文档）时重置 ready；
      // 初始页面可能脚本先 postMessage(zag:ready) 再触发 load，此时保留同文档的 ready 状态
      const bridgeStillValid = bridgeReadyRef.current && bridgeDocRef.current === doc;
      if (!bridgeStillValid) {
        bridgeReadyRef.current = false;
        bridgeDocRef.current = null;
        setBridgeReady(false);
        setBridgeWarning(false);
      }
      clearReadyTimeout();
      const route = extractAppRouteFromIframeLocation(
        { pathname: win.location.pathname, search: win.location.search, hash: win.location.hash },
        previewTokenRef.current?.basePath,
      );
      if (route !== routeRef.current) {
        routeRef.current = route;
        setRouteInput(route);
        onUpdateTabRef.current({ path: route });
      }

      const contentType = (doc.contentType || '').toLowerCase();
      const isHtml =
        contentType === '' || contentType === 'text/html' || contentType === 'application/xhtml+xml';
      const bodyText = (doc.body?.textContent ?? doc.documentElement?.textContent ?? '').trim();
      let apiError: string | null = null;
      if (bodyText.startsWith('{')) {
        try {
          const parsed = JSON.parse(bodyText) as { error?: unknown };
          if (parsed && typeof parsed.error === 'string') apiError = parsed.error;
        } catch {
          apiError = null;
        }
      }

      if (apiError) {
        if (apiError === 'Invalid preview token') {
          if (authRetryCountRef.current < 1 && tabGatewayNameRef.current) {
            authRetryCountRef.current += 1;
            setFrameError(null);
            setLoadError(false);
            setFrameUrl(null);
            void issueToken(tabGatewayNameRef.current, { path: route });
            return;
          }
          setFrameError('invalid-token');
          return;
        }
        if (apiError === 'Forbidden' || apiError === 'Not authenticated') {
          setFrameError('forbidden');
          return;
        }
        if (apiError === 'Gateway not found or not active') {
          setFrameError('gateway-inactive');
          return;
        }
        setFrameError('proxy');
        return;
      }

      if (!isHtml) {
        setFrameError(null);
        setLoadError(false);
        nonHtmlRef.current = contentType || 'unknown';
        setNonHtmlContentType(contentType || 'unknown');
        if (inspectModeRef.current) {
          setInspectMode(false);
        }
        if (selectionRef.current.length > 0) {
          selectionRef.current = [];
          setSelection([]);
        }
        setPopupOpen(false);
        return;
      }
      nonHtmlRef.current = null;
      setNonHtmlContentType(null);
      setFrameError(null);
      setLoadError(false);
      authRetryCountRef.current = 0;
      if (!bridgeStillValid) armReadyTimeout();
    },
    [armReadyTimeout, clearReadyTimeout, issueToken],
  );

  const reloadWithRoute = useCallback(
    (rawPath: string, options: { resetAuthRetry?: boolean } = {}): void => {
      const path = normalizeAppRoutePath(rawPath);
      routeRef.current = path;
      setRouteInput(path);
      onUpdateTabRef.current({ path });
      if (options.resetAuthRetry) authRetryCountRef.current = 0;
      setNotice(null);
      setLoadError(false);
      setFrameError(null);
      nonHtmlRef.current = null;
      setNonHtmlContentType(null);
      const token = previewTokenRef.current;
      if (token && isPreviewTokenUsable(token)) {
        previewNonceRef.current = token.previewNonce;
        frameLoadedRef.current = false;
        setFrameUrl(previewUrlBuilderRef.current(token.basePath, path, token.token));
        setFrameKey((value) => value + 1);
        return;
      }
      if (tabGatewayNameRef.current) {
        void issueToken(tabGatewayNameRef.current, { path });
      }
    },
    [issueToken],
  );

  const navigateToRoute = useCallback(
    (raw: string): void => {
      reloadWithRoute(raw, { resetAuthRetry: true });
    },
    [reloadWithRoute],
  );

  const handleRefresh = useCallback((): void => {
    reloadWithRoute(routeInput, { resetAuthRetry: true });
  }, [reloadWithRoute, routeInput]);

  const handleReconnect = useCallback((): void => {
    reloadWithRoute(routeRef.current, { resetAuthRetry: true });
  }, [reloadWithRoute]);

  const handleRetry = useCallback((): void => {
    authRetryCountRef.current = 0;
    setLoadError(false);
    setTokenError(null);
    setFrameError(null);
    setNonHtmlContentType(null);
    nonHtmlRef.current = null;
    if (tab.gatewayName) {
      void issueToken(tab.gatewayName, { path: routeRef.current });
    }
  }, [issueToken, tab.gatewayName]);

  const openNewWindow = useCallback((): void => {
    const endpoint = previewToken?.endpoint ?? selectedGateway?.endpoint ?? null;
    if (!endpoint) return;
    const url = buildGatewayExternalUrl(endpoint, routeInput);
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [previewToken?.endpoint, routeInput, selectedGateway?.endpoint]);

  const manageGateways = useCallback((): void => {
    if (onManageGateways) {
      onManageGateways();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.assign(`/settings?controllerId=${encodeURIComponent(controllerId)}`);
    }
  }, [controllerId, onManageGateways]);

  const performGatewaySwitch = useCallback(
    (name: string): void => {
      clearPendingLocates();
      resetLocateFeedback();
      authRetryCountRef.current = 0;
      frameLoadedRef.current = false;
      nonHtmlRef.current = null;
      setNonHtmlContentType(null);
      setFrameError(null);
      setGatewayMenuOpen(false);
      setPreviewToken(null);
      previewTokenRef.current = null;
      setFrameUrl(null);
      selectionRef.current = [];
      annotationsRef.current = [];
      setSelection([]);
      setAnnotations([]);
      setSummary('');
      setPopupOpen(false);
      setNotice(null);
      setBridgeReady(false);
      setBridgeWarning(false);
      setLoadError(false);
      routeRef.current = '/';
      setRouteInput('/');
      onUpdateTabRef.current({ gatewayName: name, path: '/' });
      postToIframe('zag:clearSelection');
    },
    [clearPendingLocates, postToIframe, resetLocateFeedback],
  );

  const requestGatewaySwitch = useCallback(
    (name: string): void => {
      setGatewayMenuOpen(false);
      if (name === tab.gatewayName) return;
      if (annotationsRef.current.length > 0) {
        setPendingGateway(name);
        return;
      }
      performGatewaySwitch(name);
    },
    [performGatewaySwitch, tab.gatewayName],
  );

  const handleToggleInspect = useCallback(
    (checked: boolean): void => {
      if (checked && nonHtmlRef.current) return;
      setInspectMode(checked);
      if (!checked) {
        setNotice(null);
        return;
      }
      // 整页跳转/服务端重定向后脱离注入脚本：再次开启拾取时按当前实际路由无缝重连
      if (!bridgeReadyRef.current && frameLoadedRef.current) {
        reloadWithRoute(routeRef.current, { resetAuthRetry: true });
      }
    },
    [reloadWithRoute],
  );

  const handleOpenPopup = useCallback((): void => {
    if (selectionRef.current.length === 0) return;
    setPopupOpen(true);
  }, []);

  const finalizeAnnotation = useCallback(
    async (body: string, selected: ZagElementPickedPayload[]): Promise<void> => {
      const doc = iframeRef.current?.contentDocument ?? null;
      const comments: ReviewComment[] = [];
      for (const picked of selected) {
        let screenshot: AppElementScreenshot | null = null;
        let screenshotStatus: AppScreenshotStatus = 'disabled';
        if (attachScreenshot && !imageBlocked) {
          try {
            const result = await captureElementScreenshot(doc, picked.selector);
            screenshot = result.screenshot;
            screenshotStatus = result.status;
            if (result.status === 'tainted' || result.status === 'too-large') {
              logPreviewEvent(PREVIEW_EVENTS.appScreenshotDegraded, { reason: result.status });
            }
          } catch (error) {
            logger.warn({ err: error, reason: 'screenshot-capture-failed' }, 'Capture app element screenshot failed');
            screenshot = null;
            screenshotStatus = 'tainted';
            logPreviewEvent(PREVIEW_EVENTS.appScreenshotDegraded, { reason: 'tainted' });
          }
        }
        comments.push({
          id: nextAppCommentId(),
          anchor: {
            kind: 'app',
            selector: picked.selector,
            tagName: picked.tagName,
            id: picked.id,
            classes: picked.classes,
            textSnippet: picked.textSnippet,
            outerHtmlSnippet: picked.outerHtmlSnippet,
            computedStyles: picked.computedStyles,
            boundingRect: picked.boundingRect,
            routeUrl: picked.routeUrl || routeRef.current,
            screenshot,
            screenshotStatus,
          },
          body,
          createdAt: new Date().toISOString(),
        });
      }
      const nextAnnotations = [...annotationsRef.current, ...comments];
      annotationsRef.current = nextAnnotations;
      setAnnotations(nextAnnotations);
      selectionRef.current = [];
      setSelection([]);
      postToIframe('zag:clearSelection');
    },
    [attachScreenshot, imageBlocked, postToIframe],
  );

  const handleConfirmAnnotation = useCallback(
    (body: string): void => {
      const selected = selectionRef.current.slice();
      setPopupOpen(false);
      if (selected.length === 0) return;
      setScreenshotBusy(attachScreenshot && !imageBlocked);
      void finalizeAnnotation(body, selected).finally(() => setScreenshotBusy(false));
    },
    [attachScreenshot, finalizeAnnotation, imageBlocked],
  );

  const handleUpdateAnnotation = useCallback((id: string, body: string): void => {
    const next = annotationsRef.current.map((comment) =>
      comment.id === id ? { ...comment, body } : comment,
    );
    annotationsRef.current = next;
    setAnnotations(next);
  }, []);

  const handleRemoveAnnotation = useCallback((id: string): void => {
    const next = annotationsRef.current.filter((comment) => comment.id !== id);
    annotationsRef.current = next;
    setAnnotations(next);
  }, []);

  const handleRemoveScreenshot = useCallback((id: string): void => {
    const next = annotationsRef.current.map((comment) =>
      comment.id === id && comment.anchor.kind === 'app'
        ? {
            ...comment,
            anchor: { ...comment.anchor, screenshot: null, screenshotStatus: 'disabled' as const },
          }
        : comment,
    );
    annotationsRef.current = next;
    setAnnotations(next);
  }, []);

  const handleLocateAnnotation = useCallback(
    (id: string): void => {
      const comment = annotationsRef.current.find((item) => item.id === id);
      if (!comment || comment.anchor.kind !== 'app') return;
      locateSeqRef.current += 1;
      const requestId = `locate-${Date.now()}-${locateSeqRef.current}`;
      const timer = setTimeout(() => {
        pendingLocatesRef.current.delete(requestId);
        markFailed(id);
      }, LOCATE_TIMEOUT_MS);
      pendingLocatesRef.current.set(requestId, { commentId: id, timer });
      markLocated(id);
      postToIframe('zag:locate', { selector: comment.anchor.selector, requestId }, requestId);
    },
    [markFailed, markLocated, postToIframe],
  );

  const handleInsert = useCallback((): void => {
    if (annotationsRef.current.length === 0 || insertDisabled) return;
    const batch: AnnotationBatch = {
      target: {
        source: 'app',
        ...(tab.gatewayName ? { gatewayName: tab.gatewayName } : {}),
        routeUrl: routeRef.current,
      },
      comments: annotationsRef.current,
      ...(summary.trim() ? { summary: summary.trim() } : {}),
    };
    onInsert(batch);
    annotationsRef.current = [];
    setAnnotations([]);
    setSummary('');
    selectionRef.current = [];
    setSelection([]);
    resetLocateFeedback();
    postToIframe('zag:clearSelection');
  }, [insertDisabled, onInsert, postToIframe, resetLocateFeedback, summary, tab.gatewayName]);

  const handleGatewayCreated = useCallback(
    (gateway: GatewayData): void => {
      setGatewayDialogOpen(false);
      void onGatewaysChanged?.();
      requestGatewaySwitch(gateway.name);
    },
    [onGatewaysChanged, requestGatewaySwitch],
  );

  const degradedMessage = useMemo(() => {
    const statuses = annotations
      .map((comment) => (comment.anchor.kind === 'app' ? comment.anchor.screenshotStatus : undefined))
      .filter(Boolean);
    if (statuses.includes('tainted')) return '含跨域资源，已降级为纯文本上下文';
    if (statuses.includes('too-large')) return '元素截图超过 1MB 上限，已降级为纯文本上下文';
    return null;
  }, [annotations]);

  const renderAnnotationExtra = useCallback(
    (comment: ReviewComment) => {
      const anchor = comment.anchor;
      if (anchor.kind !== 'app') return null;
      const status: AppScreenshotStatus =
        anchor.screenshotStatus ?? (anchor.screenshot ? 'attached' : 'disabled');
      if (status === 'attached' && anchor.screenshot) {
        return (
          <div className="flex min-w-0 items-center gap-2" data-testid="app-annotation-screenshot">
            <img
              src={`data:${anchor.screenshot.mimeType};base64,${anchor.screenshot.data}`}
              alt={`${anchor.tagName} 元素截图`}
              className="h-12 w-20 shrink-0 rounded-sm border border-border object-contain"
            />
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">
              {(anchor.screenshot.byteLength / 1024).toFixed(1)} KB
            </span>
            <button
              type="button"
              className="shrink-0 rounded-sm border border-input px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => handleRemoveScreenshot(comment.id)}
              data-testid="app-annotation-remove-screenshot"
            >
              取消附图
            </button>
          </div>
        );
      }
      if (status === 'tainted' || status === 'too-large') {
        return (
          <div
            className="text-xs text-warning-text"
            data-testid="app-annotation-degraded"
            data-degraded-status={status}
          >
            {status === 'tainted'
              ? '含跨域资源，已降级为纯文本上下文'
              : '截图超过 1MB 上限，已降级为纯文本上下文'}
          </div>
        );
      }
      if (status === 'unsupported') {
        return (
          <div
            className="text-xs text-warning-text"
            data-testid="app-annotation-degraded"
            data-degraded-status="unsupported"
          >
            元素位置已变化，未生成截图
          </div>
        );
      }
      return null;
    },
    [handleRemoveScreenshot],
  );

  const popupAnchorLabel = useMemo(() => {
    if (selection.length === 0) return '未选择元素';
    if (selection.length === 1) {
      const only = selection[0];
      return annotationAnchorLabel({
        kind: 'app',
        selector: only.selector,
        tagName: only.tagName,
        id: only.id,
        classes: only.classes,
        textSnippet: only.textSnippet,
        outerHtmlSnippet: only.outerHtmlSnippet,
        computedStyles: only.computedStyles,
        boundingRect: only.boundingRect,
        routeUrl: only.routeUrl,
      });
    }
    return `已选 ${selection.length} 个元素`;
  }, [selection]);

  const viewportWidth = viewport === 'desktop' ? null : VIEWPORT_OPTIONS.find((item) => item.value === viewport)?.width ?? null;
  const errorCopy: { title: string; description: string } | null = frameError
    ? frameErrorCopy(frameError)
    : loadError || tokenError
      ? frameErrorCopy('proxy')
      : null;

  const renderGatewayDialog = gatewayDialogOpen ? (
    <GatewayDialog
      controllerId={controllerId}
      onClose={() => setGatewayDialogOpen(false)}
      onCreated={handleGatewayCreated}
      refetchControllerId={controllerId}
    />
  ) : null;

  if (gatewaysLoading && activeGateways.length === 0 && !tab.gatewayName) {
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-center p-4 text-sm text-muted-foreground"
        data-testid="app-preview-mappings-loading"
      >
        正在加载端口映射…
      </div>
    );
  }

  if (activeGateways.length === 0 && !tab.gatewayName) {
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
        data-testid="app-preview-empty"
      >
        <div className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <AppWindow className="size-5" strokeWidth={1.75} aria-hidden />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">暂无可预览的端口映射</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            请先启动开发服务，并在当前控制器创建端口映射后再开始应用预览。
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size="sm"
            data-testid="app-preview-empty-new"
            disabled={Boolean(gatewayCreationDisabledReason)}
            aria-disabled={Boolean(gatewayCreationDisabledReason) || undefined}
            title={gatewayCreationDisabledReason ?? '新建端口映射'}
            onClick={() => {
              if (gatewayCreationDisabledReason) return;
              setGatewayDialogOpen(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            新建端口映射
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="app-preview-empty-manage"
            onClick={manageGateways}
          >
            <Settings className="size-3.5" aria-hidden />
            前往网关设置
          </Button>
        </div>
        {gatewayCreationDisabledReason && (
          <p className="text-xs text-muted-foreground" data-testid="app-preview-empty-new-reason">
            {gatewayCreationDisabledReason}
          </p>
        )}
        {renderGatewayDialog}
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-testid="app-preview"
    >
      <div
        className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-border bg-card/60 px-2 py-1.5"
        data-testid="app-preview-toolbar"
      >
        <DropdownMenu open={gatewayMenuOpen} onOpenChange={setGatewayMenuOpen}>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="app-gateway-trigger"
                className="h-7 min-w-[7rem] max-w-52 shrink gap-1 px-2 text-xs"
                title={selectedGateway ? gatewaySummaryLabel(selectedGateway) : tab.gatewayName ?? '选择端口映射'}
              />
            }
          >
            <AppWindow className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              {selectedGateway
                ? gatewayPortLabel(selectedGateway)
                : tab.gatewayName ?? '选择端口映射'}
            </span>
            <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuPopup data-testid="app-gateway-menu" className="w-64">
            {activeGateways.map((gateway) => {
              const active = gateway.name === tab.gatewayName;
              return (
                <DropdownMenuItem
                  key={gateway.id}
                  data-testid={`app-gateway-option-${gateway.name}`}
                  onClick={() => requestGatewaySwitch(gateway.name)}
                  className={active ? 'bg-secondary font-medium text-secondary-foreground' : undefined}
                >
                  <span className="min-w-0 flex-1 truncate">{gateway.name}</span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                    :{gateway.port}
                  </span>
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="app-gateway-new"
              disabled={Boolean(gatewayCreationDisabledReason)}
              title={gatewayCreationDisabledReason ?? undefined}
              onClick={() => {
                if (gatewayCreationDisabledReason) return;
                setGatewayMenuOpen(false);
                setGatewayDialogOpen(true);
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              <span className="min-w-0 flex-1 truncate">新建端口映射</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="app-gateway-manage"
              onClick={() => {
                setGatewayMenuOpen(false);
                manageGateways();
              }}
            >
              <Settings className="size-3.5" aria-hidden />
              <span className="min-w-0 flex-1 truncate">管理端口映射</span>
            </DropdownMenuItem>
          </DropdownMenuPopup>
        </DropdownMenu>

        <form
          className="flex min-w-[10rem] flex-1 basis-40 items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            navigateToRoute(routeInput);
          }}
        >
          <Input
            data-testid="app-route-input"
            aria-label="路由地址"
            value={routeInput}
            onChange={(event) => setRouteInput(event.target.value)}
            placeholder="/"
            className="h-7 min-w-0 flex-1 rounded-md px-2 font-mono text-xs"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            data-testid="app-route-go"
            className="h-7 shrink-0 px-2 text-xs"
          >
            前往
          </Button>
        </form>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="刷新预览"
          title="刷新"
          data-testid="app-refresh"
          onClick={handleRefresh}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="size-3.5" aria-hidden />
        </Button>

        <div
          role="radiogroup"
          aria-label="视口切换"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-muted p-0.5"
          data-testid="app-viewport-switcher"
        >
          {VIEWPORT_OPTIONS.map((option) => {
            const active = viewport === option.value;
            const Icon = option.value === 'desktop' ? Monitor : option.value === 'tablet' ? Tablet : Smartphone;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={option.label}
                title={option.width ? `${option.label} ${option.width}px` : option.label}
                data-testid={`app-viewport-${option.value}`}
                onClick={() => setViewport(option.value)}
                className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 ${
                  active ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{option.label}</span>
              </button>
            );
          })}
        </div>

        <label
          className={`flex shrink-0 items-center gap-1.5 text-xs ${nonHtmlContentType ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          <Switch
            aria-label="拾取元素"
            data-testid="app-inspect-switch"
            checked={inspectMode}
            disabled={Boolean(nonHtmlContentType)}
            title={nonHtmlContentType ? '当前地址返回的不是网页，无法拾取元素' : undefined}
            onCheckedChange={(checked) => handleToggleInspect(checked === true)}
          />
          <span>拾取元素</span>
        </label>

        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="app-open-new-window"
          onClick={openNewWindow}
          disabled={!previewToken?.endpoint && !selectedGateway?.endpoint}
          title="在新窗口打开纯净应用页面"
          className="h-7 shrink-0 gap-1 px-2 text-xs"
        >
          <ExternalLink className="size-3.5" aria-hidden />
          <span>新窗口打开</span>
        </Button>
      </div>

      {(degradedMessage || notice || nonHtmlContentType || ((inspectMode && !bridgeReady) || bridgeWarning)) && (
        <div className="shrink-0 space-y-1 border-b border-border bg-card/40 px-2 py-1.5" data-testid="app-preview-banners">
          {nonHtmlContentType && (
            <div
              role="status"
              className="rounded-md border border-warning/25 bg-warning/10 px-2 py-1 text-xs text-warning-text"
              data-testid="app-preview-non-html"
              data-content-type={nonHtmlContentType}
            >
              当前地址返回的不是网页，无法拾取元素（{nonHtmlContentType}）
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="rounded-md border border-warning/25 bg-warning/10 px-2 py-1 text-xs text-warning-text"
              data-testid="app-preview-notice"
            >
              {notice}
            </div>
          )}
          {degradedMessage && (
            <div
              role="status"
              className="rounded-md border border-warning/25 bg-warning/10 px-2 py-1 text-xs text-warning-text"
              data-testid="app-preview-degraded-notice"
            >
              {degradedMessage}
            </div>
          )}
          {!nonHtmlContentType && ((inspectMode && !bridgeReady) || bridgeWarning) && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 rounded-md border border-warning/25 bg-warning/10 px-2 py-1 text-xs text-warning-text"
              data-testid="app-preview-bridge-warning"
            >
              <span className="min-w-0 flex-1">
                当前页面暂不支持元素拾取，可能为非 HTML 页面或页面跳转后尚未重新连接
              </span>
              <button
                type="button"
                className="shrink-0 rounded-sm border border-input px-1.5 py-0.5 text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={handleReconnect}
                data-testid="app-preview-reconnect"
              >
                重新连接预览
              </button>
              <button
                type="button"
                className="shrink-0 rounded-sm border border-input px-1.5 py-0.5 text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={openNewWindow}
                data-testid="app-preview-warning-new-window"
              >
                新窗口打开
              </button>
            </div>
          )}
        </div>
      )}

      <div
        className="min-h-0 min-w-0 flex-1 overflow-auto bg-muted/30 p-2"
        data-testid="app-preview-stage"
      >
        {controllerOnline === false ? (
          <div
            className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card p-6 text-center"
            data-testid="app-preview-offline"
            role="alert"
          >
            <p className="text-sm font-medium text-foreground">控制器已离线</p>
            <p className="max-w-sm text-xs text-muted-foreground">
              控制器当前不在线，恢复在线后即可继续预览运行中的应用。
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" size="sm" data-testid="app-preview-retry" onClick={handleRetry}>
                重试加载
              </Button>
              {activeGateways.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="app-preview-offline-switch-gateway"
                  onClick={() => setGatewayMenuOpen(true)}
                >
                  切换网关
                </Button>
              )}
            </div>
          </div>
        ) : errorCopy ? (
          <div
            className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card p-6 text-center"
            data-testid="app-preview-error"
            data-error-kind={frameError ?? (loadError ? 'proxy' : 'token')}
            role="alert"
          >
            <p className="text-sm font-medium text-foreground">{errorCopy.title}</p>
            <p className="max-w-sm text-xs text-muted-foreground">{errorCopy.description}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" size="sm" data-testid="app-preview-retry" onClick={handleRetry}>
                重试加载
              </Button>
              {activeGateways.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="app-preview-error-switch-gateway"
                  onClick={() => setGatewayMenuOpen(true)}
                >
                  切换网关
                </Button>
              )}
            </div>
          </div>
        ) : frameUrl ? (
          viewportWidth ? (
            <div
              className="mx-auto flex h-full min-h-[240px] flex-col"
              style={{ width: `${viewportWidth}px` }}
              data-testid="app-preview-viewport-frame"
              data-viewport={viewport}
            >
              <div
                className="mb-1.5 shrink-0 text-center text-xs text-muted-foreground tabular-nums"
                data-testid="app-preview-viewport-ruler"
              >
                {viewport === 'tablet' ? '平板 · 768px' : '手机 · 390px'}
              </div>
              <div
                className="min-h-[220px] flex-1 overflow-hidden rounded-lg border border-border bg-card shadow-sm"
                data-testid="app-preview-canvas"
                data-viewport={viewport}
              >
                <iframe
                  key={frameKey}
                  ref={iframeRef}
                  src={frameUrl}
                  title="应用预览"
                  data-testid="app-preview-iframe"
                  className="h-full w-full border-0 bg-background"
                  onLoad={(event) => handleIframeLoad(frameKey, event.currentTarget)}
                  onError={() => setLoadError(true)}
                />
              </div>
            </div>
          ) : (
            <div
              className="h-full min-h-[240px] min-w-0 overflow-hidden rounded-md border border-border bg-card"
              data-testid="app-preview-canvas"
              data-viewport="desktop"
            >
              <iframe
                key={frameKey}
                ref={iframeRef}
                src={frameUrl}
                title="应用预览"
                data-testid="app-preview-iframe"
                className="h-full w-full border-0 bg-background"
                onLoad={(event) => handleIframeLoad(frameKey, event.currentTarget)}
                onError={() => setLoadError(true)}
              />
            </div>
          )
        ) : tab.gatewayName ? (
          <div
            className="animate-pulse p-4 text-sm text-muted-foreground"
            data-testid="app-preview-loading"
          >
            {tokenLoading ? '正在加载应用预览…' : '正在准备应用预览…'}
          </div>
        ) : (
          <div
            className="flex h-full items-center justify-center text-sm text-muted-foreground"
            data-testid="app-preview-choose-gateway"
          >
            请选择端口映射
          </div>
        )}
      </div>

      {(inspectMode || selection.length > 0 || annotations.length > 0) && (
        <div
          className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-hidden border-t border-border bg-card/70 p-2"
          data-testid="app-preview-dock"
        >
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="app-add-annotation"
              disabled={selection.length === 0}
              aria-disabled={selection.length === 0 || undefined}
              onClick={handleOpenPopup}
            >
              添加修改说明（已选 <span className="tabular-nums">{selection.length}</span>）
            </Button>
            <label className="flex shrink-0 items-center gap-1.5 text-xs text-foreground">
              <Switch
                aria-label="附带元素截图"
                data-testid="app-screenshot-switch"
                checked={attachScreenshot && !imageBlocked}
                disabled={imageBlocked}
                onCheckedChange={(checked) => setAttachScreenshot(checked === true)}
              />
              <span>附带元素截图</span>
            </label>
            {imageBlocked && (
              <span className="text-xs text-muted-foreground" data-testid="app-screenshot-blocked-reason">
                当前 Agent 不支持图片输入，仅回传文本信息
              </span>
            )}
            {screenshotBusy && (
              <span className="text-xs text-muted-foreground" data-testid="app-screenshot-busy">
                正在采集元素截图…
              </span>
            )}
            <Button
              type="button"
              size="sm"
              data-testid="app-insert-annotation"
              className="ml-auto"
              disabled={annotations.length === 0 || insertDisabled}
              aria-disabled={annotations.length === 0 || insertDisabled || undefined}
              title={insertDisabled ? insertDisabledReason : annotations.length === 0 ? '请先添加至少一条元素批注' : '插入对话框'}
              onClick={handleInsert}
            >
              插入对话框（共 <span className="tabular-nums">{annotations.length}</span> 条）
            </Button>
          </div>
          {insertDisabled && insertDisabledReason && annotations.length > 0 && (
            <p className="shrink-0 text-xs text-muted-foreground" data-testid="app-preview-insert-disabled-reason">
              {insertDisabledReason}
            </p>
          )}
          <div className="min-h-0 overflow-y-auto">
            <AnnotationList
              comments={annotations}
              onRemove={handleRemoveAnnotation}
              onUpdate={handleUpdateAnnotation}
              onLocate={handleLocateAnnotation}
              locateFailedIds={locateFailedIds}
              renderItemExtra={renderAnnotationExtra}
            />
          </div>
          <textarea
            className="min-h-12 w-full shrink-0 resize-none rounded-md border border-input bg-background p-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="总体修改说明"
            placeholder="可选：填写总体修改说明"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            data-testid="app-summary-input"
          />
        </div>
      )}

      {popupOpen && (
        <AnnotationPopup
          anchorLabel={popupAnchorLabel}
          onConfirm={handleConfirmAnnotation}
          onCancel={() => setPopupOpen(false)}
        />
      )}

      <ConfirmDialog
        open={pendingGateway !== null}
        onOpenChange={(open) => {
          if (!open) setPendingGateway(null);
        }}
        title="切换网关"
        description={`切换网关将清空当前未插入的 ${annotations.length} 条元素批注，确认切换？`}
        confirmLabel="确认切换"
        onConfirm={() => {
          const target = pendingGateway;
          setPendingGateway(null);
          if (target) performGatewaySwitch(target);
        }}
      />

      {renderGatewayDialog}
    </div>
  );
}
