import { AlertTriangle } from "lucide-react";
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { NetworkStatus } from '@apollo/client';
import { useQuery, useMutation, useApolloClient } from '@apollo/client/react';
import { toast } from 'sonner';
import {
  GET_SESSION,
  GET_SESSIONS,
  GET_ARCHIVED_SESSIONS,
  GET_CONTROLLERS,
  GET_SESSION_MESSAGES,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
  SESSION_GIT_STATUS,
  GET_GATEWAYS,
  GET_MODELS,
} from '../../graphql/queries';
import {
  CLOSE_SESSION,
  DELETE_SESSION,
  DELETE_HISTORY_SESSION,
  SEND_SESSION_MESSAGE,
  CANCEL_GENERATION,
  RESUME_SESSION,
  SET_SESSION_MODE,
  SET_SESSION_MODEL,
  SET_SESSION_CONFIG_OPTION,
  ARCHIVE_SESSION,
  AUTHENTICATE_ACP_SESSION,
  LOGOUT_ACP_SESSION,
  FORK_SESSION,
  HANDOFF_SESSION,
  UPDATE_SESSION_TITLE,
  ENQUEUE_SESSION_PROMPT,
  UPDATE_QUEUED_PROMPT,
  REMOVE_QUEUED_PROMPT,
  STEER_SESSION,
  DISPATCH_QUEUED_PROMPT,
  REVERT_SESSION_TO_CHECKPOINT,
  UNDO_CHECKPOINT_REVERT,
  CREATE_SESSION_PTY_TOKEN,
  BEGIN_SESSION_TERMINAL_TAKEOVER,
  END_SESSION_TERMINAL_TAKEOVER,
} from '../../graphql/mutations';
import { HOME_OVERVIEW } from '../../graphql/home';
import type {
  GetSessionQuery,
  GetSessionMessagesQuery,
  GetControllersQuery,
  GetSessionsQuery,
  ResumeSessionMutation,
  SetSessionConfigOptionMutation,
  DeleteHistorySessionMutation,
  AgentModeData,
  AgentModelInfoData,
  ModelAccessMode,
  SessionConfigOptionData,
  SessionReadOnlyReason,
  SessionPlanData,
  GetSessionInteractionsQuery,
  GetSessionSubagentsQuery,
  SessionInteractionEventPayload,
  SubagentNodeData,
  AuthMethodInfoData,
  AuthenticateAcpSessionMutation,
  LogoutAcpSessionMutation,
  ForkSessionMutation,
  HandoffSessionMutation,
  HandoffSessionInputData,
  UpdateSessionTitleMutation,
  QueuedPromptData,
  EnqueueSessionPromptMutation,
  UpdateQueuedPromptMutation,
  SteerSessionMutation,
  DispatchQueuedPromptMutation,
  RevertSessionToCheckpointMutation,
  UndoCheckpointRevertMutation,
  SessionPtyTokenData,
  BeginSessionTerminalTakeoverMutation,
  EndSessionTerminalTakeoverMutation,
  HarnessProtocolModeValue,
  GatewayData,
  GetGatewaysQuery,
  GetModelsQuery,
} from '../../graphql/types';
import { getApiBase } from '../../lib/api-base';
import { logger } from '../../lib/logger';
import { getRevertErrorMessage, getRevertPayloadErrorMessage } from '../../lib/revert-errors';
import { handoffErrorMessage } from '../../lib/handoff-error-messages';
import { gitGraphQLErrorMessage } from '../../lib/git-error-messages';
import { isGitWriteDisabled } from '../../lib/git-write-policy';
import SessionHeader from './SessionHeader';
import MessageList from './MessageList';
import SubagentDrilldownPanel from './SubagentDrilldownPanel';
import InputBox from './InputBox';
import { TerminalTakeoverView } from './TerminalTakeoverView';
import { InteractiveTerminalPanel } from './InteractiveTerminalPanel';
import { Button } from '../ui/button';
import { QuickPromptBar } from './QuickPromptBar';
import RevertConfirmDialog from './RevertConfirmDialog';
import ResumeConfirmDialog from './ResumeConfirmDialog';
import HandoffSessionDialog from './HandoffSessionDialog';
import { PendingElicitationBanner } from './PendingElicitationBanner';
import HarnessLoginNudge from './HarnessLoginNudge';
import QueuedPromptBar from './QueuedPromptBar';
import QueuedPromptEditDialog from './QueuedPromptEditDialog';
import { useCommandState } from '../../hooks/useCommandState';
import { useAgentCapabilities } from '../../hooks/useAgentCapabilities';
import { threadToMarkdown, downloadThreadMarkdown } from '../../lib/export-thread';
import { collectFullHistory } from '../../lib/session-messages';
import { PreviewPane } from './preview/PreviewPane';
import Workbench from './workbench/Workbench';
import { destroyPreviewStore, getPreviewStore } from '../../stores/preview';
import { getPromptComposer, destroyPromptComposer, type ComposerPart } from '../../stores/prompt-composer';
import { useSessionQueue, destroySessionQueue } from '../../stores/session-queue';
import { getSplitMode, setSplitMode, type SplitMode } from '../../lib/split-prefs';
import { registerSessionCommands, clearSessionCommands } from '../../stores/sessionCommands';
import type { PresetId } from '../../lib/workbench-layout';
import { useLiveFileTracking } from '../../hooks/useLiveFileTracking';
import { annotationsToPartText } from '../../lib/preview/annotations-to-part';
import { checkPartSizes, mergeText, nextPartId, type PromptPart } from '../../lib/preview/prompt-parts';
import { useHomeOverview } from '../../stores/homeOverview';
import { useWorkspaceAccess } from '../../stores/workspace';
import { PTY_ERROR_MESSAGES, ptyTokenErrorMessage, takeoverBeginErrorMessage, takeoverEndErrorMessage } from '../../lib/pty-errors';
import type { AnnotationBatch } from '../../lib/preview/types';
import type { PromptPartInput } from '../../graphql/generated/schema';
import type { CheckpointRevertMode, CreateSessionPtyTokenMutation, SessionGitStatusQuery } from '../../graphql/generated/operations';
import { GET_SESSION_REVIEWS, type SessionReviewData } from '../../graphql/preview';
import { nextReviewStatus } from './preview/review-status';
import { subscribeUserEvent } from '../../lib/user-event-bus';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useContainerLayout } from '../../hooks/useContainerLayout';
import { ReviewNudgeBar } from './preview/ReviewNudgeBar';
import { MobileReviewView } from './preview/MobileReviewView';
import ReviewRecordsDialog from './ReviewRecordsDialog';
import { useUrlSearch } from '../../hooks/useUrlSearch';
import { useSessionTerminals, type SessionTerminalOutputPayload } from '../../hooks/useSessionTerminals';
import { TerminalStreamContext } from './terminal-stream-context';
import BotSessionControls from '../bot/BotSessionControls';
import { GET_BOT } from '../../graphql/bot';
import type { BotData, GetBotQuery } from '../../graphql/types';

function readPreviewUserId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('auth_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id ? parsed.id : null;
  } catch {
    return null;
  }
}

interface AcpMessage {
  id: string;
  sessionId: string;
  direction: string;
  type: string;
  content: string | Record<string, unknown>;
  metadata: string | null;
  subagentId?: string | null;
  subagentPath?: string[];
  checkpointId?: string | null;
  reverted?: boolean;
  createdAt: string;
}

const RESUME_TIMEOUT_MS = 30000;

/** SSE `checkpoint:changed` 信封（四形态） */
interface CheckpointChangedPayload {
  event: 'created' | 'reverted' | 'undone' | 'rebuild-failed';
  checkpoint?: {
    id: string;
    turnMessageId?: string | null;
    turnSeq?: number;
  };
  preRevertCheckpointId?: string | null;
  revertedMessageIds?: string[];
  error?: string;
}

/** 分叉失败的用户可读文案；Agent/服务端原始错误码不直接透出 */
const FORK_ERROR_MESSAGES: Record<string, string> = {
  FORK_UNSUPPORTED: '当前 Agent 不支持会话分叉',
  FORK_SOURCE_UNAVAILABLE: '分叉源会话不可用，请重试',
  'Session not found': '分叉源会话不存在或无权访问',
  'session is ended': '会话已结束，无法分叉',
};

function getForkErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return FORK_ERROR_MESSAGES[message] ?? '分叉会话失败，请重试';
}

/**
 * 断连恢复后自动发送的工作流继续提示词（对齐 orchestrator FALLBACK_PROMPT 语义）：
 * 显式要求 AI 调用工作流 MCP 工具恢复/推进节点，而不是只输出文本。
 */
const WORKFLOW_CONTINUE_PROMPT =
  '你身处一个自动化工作流系统，当前会话绑定到一个工作流节点。系统检测到会话此前断连，现已恢复。' +
  '你必须使用提供的工作流 MCP 工具对当前节点执行操作：先用 getNodeInfo 确认当前节点状态；' +
  '若节点为 FAILED 或 RETRY_FAILED，先调用 resumeFailedNode 将节点恢复为运行状态；然后继续你之前的工作，' +
  '完成时调用 completeCurrentNode（产物通过黑板工具写入），需要上游返工时调用 rejectCurrentNode 并给出明确原因，' +
  '确实无法继续时调用 failCurrentNode 说明原因。不要只输出文本而不调用工具。';

const errorMessages: Record<string, string> = {
  CONTROLLER_OFFLINE: '控制器已离线，请检查控制器连接。',
  ACP_SERVER_UNAVAILABLE: '控制器上的 ACP 服务不可用。',
  ACP_SESSION_EXPIRED: '远端 Session 已过期，请新建会话。',
  WORKSPACE_PATH_INVALID: '控制器上的运行目录路径已不存在。',
  RESUME_TIMEOUT: '恢复会话超时，请重试或新建会话。',
};

function getErrorMessage(error?: string): string {
  return error ? (errorMessages[error] || `恢复会话失败：${error}`) : '恢复会话失败，请重试。';
}

/** 队列操作错误文案（契约 §3.4 错误码逐字映射；未知/遮蔽错误统一中文兜底） */
const QUEUE_ERROR_MESSAGES: Record<string, string> = {
  'empty prompt': '请输入消息内容后重试。',
  'prompt parts too large': '消息内容过大，请精简文本或移除图片。',
  'use steerSession for steering': '纠偏请使用「立即纠偏」。',
  'provide either content or queuedPromptId': '请提供纠偏内容或选择队列中的消息。',
  'queue is full': '待发队列已满（最多 20 条），请先删除部分消息或等待发送。',
  'queued prompt not found or already dispatched': '该消息已被发送或删除，队列已刷新。',
  'Session not found': '会话不存在或无权访问。',
  'session is ended': '会话已只读，无法操作待发队列。',
  // 回滚在途（G7）：发送/入队/纠偏均可能被拒；必须提示并保留草稿，不得静默吞消息
  'revert in progress': '当前会话正在回滚，请稍候再试。',
};

function queueErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  // 白名单外（含被解析器遮蔽的 `internal error`）统一中文兜底，避免向用户透出英文内部文案
  return QUEUE_ERROR_MESSAGES[message] ?? '操作失败，请重试';
}

/** controller-api `session:status.providerAccessMode` 小写值 → GraphQL `ModelAccessMode` 枚举 */
function normalizeModelAccessMode(value: unknown): ModelAccessMode | null {
  if (value === 'protocol') return 'PROTOCOL';
  if (value === 'file-sync') return 'FILE_SYNC';
  if (value === 'fallback') return 'FALLBACK';
  return null;
}

/** 只读提示文案：各场景统一「会话记录仅供只读回看」语义（服务端 readOnlyReason 为唯一判定来源） */
const READ_ONLY_NOTICES: Record<SessionReadOnlyReason, string> = {
  WORKSPACE_MISSING: '工作目录已不存在，会话记录仅供只读回看。',
  CONTROLLER_MISSING: '控制器已不存在，会话记录仅供只读回看。',
  CLOUD_HOST_DESTROYED: '云容器已销毁，会话记录仅供只读回看。',
  WORKGROUP_MEMBER_DESTROYED: '角色已销毁，会话记录仅供只读回看。',
  WORKGROUP_MEMBER_FAILED: '会话已中断，可点击「继续」恢复。',
  WORKGROUP_ARCHIVED: '工作组已归档，会话记录仅供只读回看。',
};

type CliTokenAttempt =
  | { token: SessionPtyTokenData; retryable: false }
  | { token: null; retryable: boolean };

interface SessionViewProps {
  sessionId: string;
  /** 会话删除/归档后的返回列表回调（路由页用于跳转回 /sessions） */
  onDeleted?: () => void;
  /** 分叉成功后跳转新会话（缺省整页跳转 /sessions/<id>） */
  onForked?: (sessionId: string) => void;
  /** 交接成功后跳转新会话（缺省整页跳转 /sessions/<id>） */
  onHandedOff?: (sessionId: string) => void;
  /** 点击「接力自 …」徽章打开源会话（缺省整页跳转 /sessions/<id>） */
  onOpenSession?: (sessionId: string) => void;
  /**
   * 只读态同步信号（#765，工作组页面传入）：
   * 由成员状态 / 会话状态 / 工作组状态组合的稳定字符串。变化时以 network-only
   * 重拉 `GET_SESSION` 刷新服务端 `readOnlyReason`，**不重建 EventSource**、不重挂载。
   */
  readOnlySyncToken?: string;
  /** Bot 对话传入的 Bot 数据（/sessions/:id 无 props 时按 session.botId 自动查询） */
  bot?: BotData | null;
  /** 发送前钩子：返回实际发送目标会话 id；返回 null 表示前置检查失败（保留输入并中止） */
  onBeforeSend?: (sessionId: string) => Promise<string | null>;
  /** Bot 对话「新建会话」 */
  onNewSession?: () => void;
  newSessionStarting?: boolean;
  /** 发送失败文案映射（Bot 域错误码） */
  mapSendError?: (error: unknown) => string;
  /** 发送前准备/唤醒进度（BotChatPage 注入；托管/项目 Bot 发送前 openBotSession 等待期间展示） */
  sessionPreparing?: boolean;
  sessionPreparingLabel?: string | null;
  /** 移动端返回目标（Bot 对话传 /bots） */
  mobileBackTo?: string;
}

export default function SessionView({ sessionId: id, onDeleted, onForked, onHandedOff, onOpenSession, readOnlySyncToken, bot: botProp = null, onBeforeSend, onNewSession, newSessionStarting = false, mapSendError, sessionPreparing = false, sessionPreparingLabel = null, mobileBackTo }: SessionViewProps) {
  const { readOnly: workspaceReadOnly } = useWorkspaceAccess();
  const [messages, setMessages] = useState<AcpMessage[]>([]);
  // 计划集合（Session.plans 直读 + SSE plan:changed/plan:removed 增量；不依赖历史消息）
  const [plans, setPlans] = useState<SessionPlanData[]>([]);
  // 待发队列（Session.queuedPrompts 直读 + SSE queue:changed 全量覆盖）
  const {
    prompts: queuedPrompts,
    setPrompts: setQueuedPrompts,
    error: queueError,
    setError: setQueueError,
    clearError: clearQueueError,
    getSnapshot: getQueueSnapshot,
  } = useSessionQueue(id);
  const [editingQueuePrompt, setEditingQueuePrompt] = useState<QueuedPromptData | null>(null);
  const [queueBusy, setQueueBusy] = useState(false);
  // 恢复后队列非空：高亮「继续发送 / 清空队列」（PRD 功能点 5）
  const [queueResumeHint, setQueueResumeHint] = useState(false);
  // 队列初始化守卫：GET_SESSION 仅在网络快照就绪时写入一次；此后只允许 SSE / refreshQueueSnapshot 写 store
  const queueInitializedRef = useRef<string | null>(null);
  const queueEventReceivedRef = useRef(false);
  const [forking, setForking] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffing, setHandoffing] = useState(false);
  const [status, setStatus] = useState<string>('connecting');
  const [sending, setSending] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [resumeConfirmOpen, setResumeConfirmOpen] = useState(false);
  // 回滚确认弹窗目标（带快照的用户消息）
  const [revertTarget, setRevertTarget] = useState<{ checkpointId: string } | null>(null);
  const [revertSubmitting, setRevertSubmitting] = useState(false);
  // `checkpoint:changed(created)` 先于消息到达时的幂等补丁（messageId → checkpointId）
  const checkpointPatchRef = useRef<Map<string, string>>(new Map());
  // 重建失败双通道（Mutation success=false 与 SSE rebuild-failed）同因去重
  const lastRevertErrorRef = useRef<{ message: string; at: number } | null>(null);
  // 断连「继续」确认后：会话 ready（SSE idling）时自动发送工作流继续提示词
  const autoPromptAfterResumeRef = useRef(false);
  // 「继续」受理成功后本地放行 WORKGROUP_MEMBER_FAILED 只读（PRD 功能点 3）：
  // 服务端 readOnlyReason 由成员状态异步收敛，若只等缓存/轮询回填，恢复后输入框与入口会长期停留在只读态。
  // 其余只读原因（工作目录/控制器/云容器/成员销毁/工作组归档）始终以服务端为准，不受此覆盖影响。
  const [resumeClearedReadOnly, setResumeClearedReadOnly] = useState(false);
  const resumeClearedReadOnlyRef = useRef(false);
  const updateResumeClearedReadOnly = useCallback((value: boolean) => {
    resumeClearedReadOnlyRef.current = value;
    setResumeClearedReadOnly(value);
  }, []);
  // 已发起恢复但尚未确认活跃（用于 SSE 状态推进时兜底收敛，仅在本次恢复链路内生效）
  const resumeRequestedRef = useRef(false);
  // 最近一次 SSE 状态（用于识别「活跃 → 终态」的回落，避免初始快照误撤销放行）
  const lastSseStatusRef = useRef<string | null>(null);
  const authInitializedRef = useRef(false);
  const [closing, setClosing] = useState(false);
  // ACP 认证引导（#628，D7）：会话维度状态，初态取 GraphQL Session.authRequired/authMethods，SSE 增量更新
  const [authRequired, setAuthRequired] = useState(false);
  const [authMethods, setAuthMethods] = useState<AuthMethodInfoData[]>([]);
  const [authSubmittingMethodId, setAuthSubmittingMethodId] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [modes, setModes] = useState<AgentModeData[]>([]);
  const [sseLoading, setSseLoading] = useState(false);
  const [sseError, setSseError] = useState(false);
  const [protocolMismatch, setProtocolMismatch] = useState<{ expectedVersion: number; agentVersion: number } | null>(null);
  const [initialConfigError, setInitialConfigError] = useState<{ modeId?: string; modelId?: string; error: string; at?: string } | null>(null);
  const lastInitialConfigToastRef = useRef<string | null>(null);
  // 模型接入方式（PRD 功能点 5）：初态取 GraphQL，SSE `providerAccessMode` 增量刷新
  const [modelAccessMode, setModelAccessMode] = useState<ModelAccessMode | null>(null);
  const [currentModeId, setCurrentModeId] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const initializedRef = useRef(false);
  const lastMessageIsSettingUpdateRef = useRef(false);

  const [availableModels, setAvailableModels] = useState<AgentModelInfoData[]>([]);
  const [currentModelId, setCurrentModelId] = useState<string | null>(null);
  const [configOptions, setConfigOptions] = useState<SessionConfigOptionData[]>([]);
  // 配置项设置失败提示（SSE session_error：configId + 文案）；快照回读后清除并修正展示
  const [configOptionError, setConfigOptionError] = useState<{ configId: string; error: string } | null>(null);
  const { commands: availableCommands, updateCommands } = useCommandState();
  const client = useApolloClient();
  // 只读终端流：GraphQL 快照基线 + SSE 增量（上下文透传给消息时间线/工具卡片）
  const terminalStream = useSessionTerminals(id);
  const {
    applyTerminalUpdate: applySessionTerminalUpdate,
    applyTerminalOutput: applySessionTerminalOutput,
    refreshTerminals: refreshSessionTerminals,
  } = terminalStream;

  // 会话交互卡片（elicitation / permission）：SSE refetch 即时 + 刷新后回看
  const { data: interactionsData, refetch: refetchInteractions } = useQuery<GetSessionInteractionsQuery>(
    GET_SESSION_INTERACTIONS,
    { variables: { sessionId: id }, fetchPolicy: 'cache-and-network' },
  );
  const interactions = interactionsData?.sessionInteractions ?? [];

  // 原生 Subagent 子会话树（PRD 功能点 1~4）：初态 GraphQL 兜底 + SSE subagents/subagent 增量
  const [liveSubagents, setLiveSubagents] = useState<SubagentNodeData[] | null>(null);
  const [subagentMessageMap, setSubagentMessageMap] = useState<Record<string, AcpMessage[]>>({});
  const [subagentDrawerOpen, setSubagentDrawerOpen] = useState(false);
  const [activeSubagentId, setActiveSubagentId] = useState<string | null>(null);
  const { data: subagentsData } = useQuery<GetSessionSubagentsQuery>(GET_SESSION_SUBAGENTS, {
    variables: { sessionId: id },
    fetchPolicy: 'cache-and-network',
  });
  // SSE 快照/增量优先；尚未收到 SSE 时以 GraphQL 兜底（刷新/重连完整还原）
  const subagents = useMemo(
    () => liveSubagents ?? subagentsData?.sessionSubagents ?? [],
    [liveSubagents, subagentsData],
  );
  useEffect(() => {
    setLiveSubagents(null);
    setSubagentMessageMap({});
    setSubagentDrawerOpen(false);
    setActiveSubagentId(null);
  }, [id]);
  const openSubagent = useCallback((subagentId: string) => {
    setActiveSubagentId(subagentId);
    setSubagentDrawerOpen(true);
  }, []);
  const openSubagentTree = useCallback(() => {
    setActiveSubagentId((prev) => prev ?? subagents[0]?.subagentId ?? null);
    setSubagentDrawerOpen(true);
  }, [subagents]);

  // 通知跳转定位（裁决 8）：读取 #interaction-<id>，数据到达后滚动到对应卡片
  const handledHashRef = useRef<string | null>(null);
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash.startsWith('#interaction-')) return;
    const interactionId = decodeURIComponent(hash.slice('#interaction-'.length));
    if (!interactionId || handledHashRef.current === interactionId) return;
    const escaped = interactionId.replace(/"/g, '\\"');
    const element = document.querySelector(`[data-interaction-id="${escaped}"]`);
    if (element) {
      handledHashRef.current = interactionId;
      element.scrollIntoView?.({ block: 'center' });
    }
  }, [interactions]);

  // ---- 分屏 / 预览区（#461，Phase 6） ----
  // Review 深链：响应式消费（A1 返工）——同会话 SPA 导航（不重挂载）也能打开新 Review 标签
  const urlSearch = useUrlSearch();
  const reviewDeepLink = new URLSearchParams(urlSearch).get('review');
  const previewUserId = readPreviewUserId() ?? undefined;
  const [layoutSnapshot, setLayoutSnapshot] = useState(() => getPreviewStore(id, previewUserId).getSnapshot());
  const previewStore = getPreviewStore(id, previewUserId);
  useEffect(() => {
    const store = getPreviewStore(id, previewUserId);
    setLayoutSnapshot(store.getSnapshot());
    return store.subscribe(() => setLayoutSnapshot(store.getSnapshot()));
  }, [id, previewUserId]);
  const splitMode: SplitMode =
    layoutSnapshot.presetId === 'focus' || layoutSnapshot.panes.length === 0
      ? 'chat'
      : layoutSnapshot.rootDirection === 'vertical'
        ? 'vertical'
        : 'horizontal';
  // 实况跟随默认开启：挂载时偏好已为分屏时默认开；之后每次点击分栏入口（含互切/重选）都默认开启，
  // 切回 chat 关闭。
  const [live, setLive] = useState(() => getSplitMode(id) !== 'chat');
  // 交互式终端：每个 Tab 独立的令牌（一连接一令牌一 ptyId，令牌不落 tab 状态）
  const [openingTerminal, setOpeningTerminal] = useState(false);
  const [terminalTabCount, setTerminalTabCount] = useState(0);
  const terminalTokensRef = useRef<Record<string, SessionPtyTokenData>>({});
  // 轨道 A：终端接管上下文（仅由 begin 返回的一次性令牌驱动）
  const [takeoverToken, setTakeoverToken] = useState<SessionPtyTokenData | null>(null);
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  const [takeoverEnding, setTakeoverEnding] = useState(false);
  const [takeoverEndError, setTakeoverEndError] = useState<string | null>(null);
  // 轨道 B：PTY_CLI 会话级持久终端令牌与快捷输入连接句柄
  const [cliToken, setCliToken] = useState<SessionPtyTokenData | null>(null);
  const [cliTokenError, setCliTokenError] = useState<string | null>(null);
  const [cliRetryTick, setCliRetryTick] = useState(0);
  const cliPermanentErrorRef = useRef(false);
  const cliInFlightRef = useRef<Promise<CliTokenAttempt> | null>(null);
  const cliGenerationRef = useRef(0);
  const activeSessionIdRef = useRef(id);
  const [cliTerminalHandle, setCliTerminalHandle] = useState<{ sendInput: (text: string) => void; connected: boolean } | null>(null);

  /** 清理 PTY_CLI 令牌与附着状态（切换会话或恢复会话时调用；代次递增使在途响应失效） */
  const resetCliTerminalState = useCallback(() => {
    cliGenerationRef.current += 1;
    cliInFlightRef.current = null;
    cliPermanentErrorRef.current = false;
    setCliToken(null);
    setCliTokenError(null);
    setCliTerminalHandle(null);
  }, []);

  // 批注回传 → 提示词片段区（来源徽标 origin）；应用预览来源的状态化回传见下方 capabilities 之后的 handleAnnotation

  // A2：Review 标签状态色 + 当前会话触达数据源
  // （session_review_* SSE 即时 + sessionReviews 15s 轮询兜底；Apollo v4 无 onCompleted，改由 data + useEffect 同步）
  // 单条评审面板（ReviewPanel）为权威源，经 onReviewStatusChange 回写本表（§5.6）。
  type ReviewStatusRow = {
    id: string;
    sessionId?: string;
    files?: string[];
    summary?: string | null;
    status: SessionReviewData['status'];
  };
  const [reviewRows, setReviewRows] = useState<ReviewStatusRow[]>([]);

  // 会话切换（含重挂载）重置状态表：避免跨会话键累积与同名 reviewId 串色
  useEffect(() => {
    setReviewRows([]);
  }, [id]);

  const { data: reviewsData, refetch: refetchReviewStatuses } = useQuery<{ sessionReviews: ReviewStatusRow[] }>(
    GET_SESSION_REVIEWS,
    {
      variables: { sessionId: id },
      pollInterval: 15000,
      fetchPolicy: 'cache-and-network',
      // 轮询不中断已渲染内容（不卸载表单/标签）
      notifyOnNetworkStatusChange: false,
    },
  );
  // 列表兜底合并：窗口内以列表为准、窗口外保留已知状态；终态不被迟到 PENDING 回退（§5.6）
  useEffect(() => {
    const rows = reviewsData?.sessionReviews;
    if (!rows) return;
    setReviewRows((prev) => {
      const merged = new Map(prev.map((row) => [row.id, row]));
      let changed = false;
      for (const row of rows) {
        const current = merged.get(row.id);
        // 列表行缺失的附加字段回落到已知值：避免把 SSE 已补全的 sessionId/files/summary 丢掉，
        // 也避免「字段缺失 vs 已知值」永远判为变化导致逐帧 setState
        const next: ReviewStatusRow = {
          ...current,
          ...row,
          sessionId: row.sessionId ?? current?.sessionId,
          files: row.files ?? current?.files,
          summary: row.summary ?? current?.summary,
          status: nextReviewStatus(current?.status, row.status),
        };
        if (
          !current ||
          current.status !== next.status ||
          current.sessionId !== next.sessionId ||
          current.files !== next.files ||
          current.summary !== next.summary
        ) {
          merged.set(row.id, next);
          changed = true;
        }
      }
      // 引用相等时返回原 state，避免轮询/测试 mock 每次返回新对象触发无限重渲染
      return changed ? [...merged.values()] : prev;
    });
  }, [reviewsData]);
  // 标签状态色单一投影（reviewId → status）
  const reviewStatuses = useMemo(() => {
    const map: Record<string, SessionReviewData['status']> = {};
    for (const row of reviewRows) map[row.id] = row.status;
    return map;
  }, [reviewRows]);
  // SSE 处理需要同步判定「已知终态」（异步 setState 内不可读），故镜像一份最新投影
  const reviewStatusesRef = useRef(reviewStatuses);
  useEffect(() => {
    reviewStatusesRef.current = reviewStatuses;
  }, [reviewStatuses]);

  // 会话「评审记录」入口（#757 D13）：复用同一轻量投影，不新增第二事实源。
  // 仅统计本会话（SSE 可能带来他会话事件；无 sessionId 的旧载荷按当前会话兼容）。
  const reviewRecords = useMemo(() => {
    const sessionRows = reviewRows.filter((row) => !row.sessionId || row.sessionId === id);
    return {
      pending: sessionRows.filter((row) => row.status === 'PENDING').length,
      hasAny: sessionRows.length > 0,
    };
  }, [reviewRows, id]);
  const [reviewRecordsOpen, setReviewRecordsOpen] = useState(false);

  const isMobile = useIsMobile();
  // 会话根容器实际可用宽度 → 离散档位 / 左右分屏门控 / 宽档紧边界密度（Issue #945）
  const [rootContainerEl, setRootContainerEl] = useState<HTMLDivElement | null>(null);
  const containerLayout = useContainerLayout<HTMLDivElement>(rootContainerEl);
  const allowHorizontal = containerLayout.allowHorizontal;
  // 移动端单屏评审接管（?review= 深链 / 引导条「查看评审」）；null = 正常会话视图
  const [mobileReviewId, setMobileReviewId] = useState<string | null>(null);
  // 引导条单条 dismiss（仅隐藏当前条；重入会话仍可从兜底查询恢复）
  const [dismissedReviewId, setDismissedReviewId] = useState<string | null>(null);

  useEffect(() => {
    setDismissedReviewId(null);
    setMobileReviewId(null);
  }, [id]);

  // 当前会话待评审引导条候选：取最新一条未 dismiss 且当前未打开的 PENDING（兜底查询重入恢复）
  // 计算移动到「预览 store 订阅」之后（需排除已打开的 reviewId）。

  // ReviewPanel 单条状态回写：面板为单条权威源（§5.6），稳定回调避免面板每次渲染触发 effect。
  // 窗口内行仅更新状态（保留 files/summary 供引导条使用）；窗口外评审插入一行以纠正标签状态。
  const handleReviewStatusChange = useCallback(
    (reviewId: string, status: SessionReviewData['status']) => {
      setReviewRows((prev) => {
        const existing = prev.find((row) => row.id === reviewId);
        if (!existing) return [...prev, { id: reviewId, sessionId: id, status }];
        const next = nextReviewStatus(existing.status, status);
        if (next === existing.status) return prev;
        return prev.map((row) => (row.id === reviewId ? { ...row, status: next } : row));
      });
    },
    [id],
  );

  // 会话 Git 状态（入口角标 + Git 变更面板同源）：30s 低频轮询 + 窗口聚焦/操作后刷新。
  // loading 判断统一用 `loading && !data`，避免轮询卸载面板与输入。
  const {
    data: gitStatusData,
    loading: gitStatusLoading,
    error: gitStatusQueryError,
    refetch: refetchGitStatus,
  } = useQuery<SessionGitStatusQuery>(SESSION_GIT_STATUS, {
    variables: { sessionId: id },
    pollInterval: 30000,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  });
  const gitStatus = gitStatusData?.sessionGitStatus ?? null;
  const gitStatusError = gitStatusQueryError ? gitGraphQLErrorMessage(gitStatusQueryError) : null;

  // 窗口聚焦刷新（30s 轮询之外的即时收敛；不在隐藏态请求）
  useEffect(() => {
    const onFocus = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (refetchGitStatus) void refetchGitStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refetchGitStatus]);

  // 深链 / SSE 触达的临时分屏标记（不写偏好）：关闭最后一个 Review / Git 变更标签后回退 chat
  const [tempSplit, setTempSplit] = useState(false);

  // 用户级 SSE 收口后只订阅事件总线（MainLayout 唯一连接）：
  // - session-review：合并状态色（终态不被迟到 PENDING 回退）；当前会话新 PENDING → 桌面自动开标签，移动端仅引导条
  // - session-interaction：命中当前会话则刷新交互卡片
  useEffect(() => {
    const unsubscribeReview = subscribeUserEvent('session-review', (payload) => {
      if (!payload?.reviewId || !payload.status) return;
      const { reviewId, sessionId, status, files, summary } = payload;
      // 用户级总线广播所有会话：非本会话事件忽略，避免跨会话状态串色与无界累积
      if (sessionId && sessionId !== id) return;
      // 同步判定生效状态：已知终态不被迟到的 PENDING 回退（§5.6 权威优先级 单条 > 列表 > SSE）
      const effectiveStatus = nextReviewStatus(reviewStatusesRef.current[reviewId], status);
      setReviewRows((prev) => {
        const existing = prev.find((row) => row.id === reviewId);
        const row: ReviewStatusRow = {
          id: reviewId,
          sessionId: sessionId ?? existing?.sessionId,
          files: files ?? existing?.files,
          summary: summary ?? existing?.summary,
          status: effectiveStatus,
        };
        return [row, ...prev.filter((item) => item.id !== reviewId)];
      });
      if (effectiveStatus === 'PENDING' && (!sessionId || sessionId === id)) {
        // 新 PENDING：取消该条的「稍后处理」，使引导条重新可见
        setDismissedReviewId((prev) => (prev === reviewId ? null : prev));
        if (!isMobile) {
          const store = getPreviewStore(id, previewUserId);
          const alreadyOpen = store
            .getSnapshot()
            .tabs.some((tab) => tab.kind === 'review' && tab.reviewId === reviewId);
          store.openReview(reviewId);
          // chat 态按宽度临时分屏（不改写用户布局偏好）
          if (!alreadyOpen && previewStore.getSnapshot().presetId === 'focus') {
            previewStore.setFocusMode(false);
            setTempSplit(true);
          }
        }
      }
      // 列表兜底同步（漏事件/跨端状态漂移）
      void refetchReviewStatuses?.();
    });
    const unsubscribeInteraction = subscribeUserEvent('session-interaction', (event) => {
      if ((event as SessionInteractionEventPayload)?.sessionId === id) void refetchInteractions();
    });
    return () => {
      unsubscribeReview();
      unsubscribeInteraction();
    };
  }, [id, isMobile, allowHorizontal, refetchReviewStatuses, refetchInteractions]);

  // 深链临时分屏标记（不写偏好）：关闭最后一个 Review / Git 变更 / 应用预览标签后回退 chat
  const [hasPreviewTab, setHasPreviewTab] = useState(false);
  useEffect(() => {
    const store = getPreviewStore(id, previewUserId);
    const hasTransientTab = (): boolean =>
      store.getSnapshot().tabs.some((tab) => tab.kind === 'review' || tab.kind === 'git' || tab.kind === 'app');
    setHasPreviewTab(hasTransientTab());
    return store.subscribe(() => {
      setHasPreviewTab(hasTransientTab());
    });
  }, [id]);

  const pendingForSession = useMemo(
    () => reviewRows.filter((row) => row.status === 'PENDING' && (!row.sessionId || row.sessionId === id)),
    [reviewRows, id],
  );
  // 已「稍后处理」或已进入移动单屏的评审不再展示引导条（桌面打开标签由 handleViewNudge/深链隐藏）
  const nudgeReview =
    pendingForSession.find((row) => row.id !== dismissedReviewId && row.id !== mobileReviewId) ?? null;

  // 终端 Tab 计数：驱动新建入口上限置灰（单会话 2 个）与临时分屏回落；同时回收已关闭 Tab 的令牌
  useEffect(() => {
    const store = getPreviewStore(id, previewUserId);
    const read = (): void => {
      const terminalTabs = store.getSnapshot().tabs.filter((tab) => tab.kind === 'terminal');
      setTerminalTabCount(terminalTabs.length);
      const livePtyIds = new Set(terminalTabs.map((tab) => tab.ptyId));
      for (const ptyId of Object.keys(terminalTokensRef.current)) {
        if (!livePtyIds.has(ptyId)) delete terminalTokensRef.current[ptyId];
      }
    };
    read();
    return store.subscribe(read);
  }, [id]);

  useEffect(() => {
    if (tempSplit && !hasPreviewTab && terminalTabCount === 0) {
      setTempSplit(false);
      previewStore.setFocusMode(true);
      setLive(false);
    }
  }, [tempSplit, hasPreviewTab, terminalTabCount]);

  // Review 深链（裁决 13 / D14）：
  // - 桌面：chat 时按宽度临时分屏（不写偏好），消费后清参防重复打开；
  // - 移动端：直接全屏 MobileReviewView 接管，不落入 3:7 分屏。
  useEffect(() => {
    const reviewId = reviewDeepLink;
    if (!reviewId) return;

    const clearParam = (): void => {
      const url = new URL(window.location.href);
      if (url.searchParams.get('review') === reviewId) {
        url.searchParams.delete('review');
        window.history.replaceState(window.history.state, '', url.toString());
      }
    };

    if (isMobile) {
      setMobileReviewId(reviewId);
      setDismissedReviewId(reviewId);
      clearParam();
      return;
    }

    const store = getPreviewStore(id, previewUserId);
    if (store.getSnapshot().tabs.some((tab) => tab.kind === 'review' && tab.reviewId === reviewId)) {
      // 已打开（重复深链）：仅清参
      setDismissedReviewId(reviewId);
      clearParam();
      return;
    }
    store.openReview(reviewId);
    setDismissedReviewId(reviewId);
    if (previewStore.getSnapshot().presetId === 'focus') {
      previewStore.setFocusMode(false);
      setTempSplit(true);
    }
    clearParam();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, reviewDeepLink, isMobile]);

  // 引导条「查看评审」：桌面打开/激活标签（chat 态临时分屏），移动端进入单屏评审
  const handleViewNudge = useCallback(() => {
    if (!nudgeReview) return;
    // 用户打开评审即隐藏该条引导（「稍后处理」仍为单条隐藏语义）
    setDismissedReviewId(nudgeReview.id);
    if (isMobile) {
      setMobileReviewId(nudgeReview.id);
      return;
    }
    getPreviewStore(id, previewUserId).openReview(nudgeReview.id);
    if (previewStore.getSnapshot().presetId === 'focus') {
      previewStore.setFocusMode(false);
      setTempSplit(true);
    }
  }, [id, isMobile, nudgeReview, previewStore]);

  const revealPreviewTemporarily = useCallback(() => {
    previewStore.setFocusMode(false);
    setTempSplit(true);
  }, [previewStore]);

  const handleSplitModeChange = useCallback((mode: SplitMode) => {
    setTempSplit(false);
    previewStore.setFocusMode(mode === 'chat');
    if (mode !== 'chat') previewStore.setRootDirection(mode);
    setSplitMode(id, mode);
    // 点击分栏入口即默认开启实况跟随（含互切/重选当前模式，覆盖 Review 深链临时分屏与手动关闭后再选）；
    // 切回 chat 关闭
    setLive(mode !== 'chat');
    previewStore.setLive(mode !== 'chat');
  }, [id, previewStore]);

  // 「Git 变更」入口：幂等打开/激活单例页签；chat 时按宽度临时分屏（不写偏好）
  const handleOpenGitChanges = useCallback(() => {
    getPreviewStore(id, previewUserId).openGit();
    if (previewStore.getSnapshot().presetId === 'focus') revealPreviewTemporarily();
  }, [id, previewStore, revealPreviewTemporarily]);

  // 「评审记录」弹层内点击记录：复用深链分屏逻辑（桌面临时分屏 / 移动单屏接管），关闭后回原布局
  const handleOpenReviewFromRecords = useCallback(
    (reviewId: string) => {
      if (isMobile) {
        setMobileReviewId(reviewId);
        setDismissedReviewId(reviewId);
        return;
      }
      const store = getPreviewStore(id, previewUserId);
      // 幂等打开/激活；即使标签已存在，chat 态也按宽度临时分屏，保证「打开记录即看到评审区域」
      store.openReview(reviewId);
      setDismissedReviewId(reviewId);
      if (store.getSnapshot().presetId === 'focus') revealPreviewTemporarily();
    },
    [id, isMobile, revealPreviewTemporarily],
  );

  const handleBackToSessionFromReview = useCallback(() => {
    handleSplitModeChange('chat');
  }, [handleSplitModeChange]);

  // 偏好 horizontal 但宽度不足：渲染 vertical 且不改写偏好（拉宽后自动恢复）
  const effectiveSplitMode: SplitMode =
    splitMode === 'horizontal' && !allowHorizontal ? 'vertical' : splitMode;

  // 实况跟随（复用 mergeToolCallMessages 合并口径）
  useLiveFileTracking({ sessionId: id, messages, live: live && splitMode !== 'chat', store: previewStore });

  // 卸载清理（裁决 1）：预览 / 片段 store 按会话销毁
  useEffect(() => {
    return () => {
      destroyPreviewStore(id, previewUserId);
      destroyPromptComposer(id);
      destroySessionQueue(id);
    };
  }, [id, previewUserId]);

  const isWorking = status === 'running';

  const {
    data: sessionData,
    loading: sessionLoading,
    error: sessionError,
    refetch: refetchSession,
    networkStatus,
  } = useQuery<GetSessionQuery>(GET_SESSION, {
    variables: { id },
    // 只读原因由服务端实时判定（含工作组成员销毁/归档）：工作组页面在成员状态变化时重挂载，
    // 必须 network 校验，避免 Apollo 缓存旧 readOnlyReason=null 掩盖只读态。
    fetchPolicy: 'cache-and-network',
  });

  // SSE 回调内需重拉会话但不想触发 EventSource 重连：经 ref 取最新 refetch。
  // （cache-and-network 查询的 refetch 恒为 network-only，保证拿到最新 readOnlyReason。）
  const refetchSessionRef = useRef<() => Promise<unknown>>(() => Promise.resolve());
  useEffect(() => {
    refetchSessionRef.current = () => refetchSession();
  }, [refetchSession]);

  // 只读态同步（#765）：key 收敛为 sessionId 后，运行态变化不再重挂载，
  // 需以非 key 的 token 变化显式重拉服务端 readOnlyReason（不重建 SSE）。
  const lastReadOnlySyncTokenRef = useRef<string | undefined>(undefined);
  // SSE 终态/恢复边沿去重键：同一 token（独立会话为 'standalone'）+ 边沿只重拉一次
  const lastReadOnlyEdgeRef = useRef<string | null>(null);
  // SSE 回调闭包不随 token 重建（避免 EventSource 重连）：以 ref 读取最新 token
  const readOnlySyncTokenRef = useRef<string | undefined>(readOnlySyncToken);
  useEffect(() => {
    readOnlySyncTokenRef.current = readOnlySyncToken;
  }, [readOnlySyncToken]);

  // 切换会话时重置只读态同步基线（必须在 token effect 之前执行）
  useEffect(() => {
    lastReadOnlySyncTokenRef.current = undefined;
    lastReadOnlyEdgeRef.current = null;
  }, [id]);

  useEffect(() => {
    if (readOnlySyncToken === undefined) return;
    const previous = lastReadOnlySyncTokenRef.current;
    lastReadOnlySyncTokenRef.current = readOnlySyncToken;
    // 首次挂载交给 GET_SESSION 的 cache-and-network 首拉，不重复请求
    if (previous === undefined || previous === readOnlySyncToken) return;
    void refetchSessionRef.current().catch(() => undefined);
  }, [readOnlySyncToken]);

  // 同会话不重挂载的路由切换（/sessions/:id → 另一个 id）重置本地恢复放行标记
  useEffect(() => {
    resumeRequestedRef.current = false;
    lastSseStatusRef.current = null;
    updateResumeClearedReadOnly(false);
    setQueueResumeHint(false);
    setEditingQueuePrompt(null);
    queueInitializedRef.current = null;
    queueEventReceivedRef.current = false;
    setRevertTarget(null);
    checkpointPatchRef.current.clear();
    lastRevertErrorRef.current = null;
    setHandoffOpen(false);
    setTakeoverToken(null);
    setTakeoverBusy(false);
    setTakeoverEnding(false);
    setTakeoverEndError(null);
    activeSessionIdRef.current = id;
    resetCliTerminalState();
  }, [id, updateResumeClearedReadOnly, resetCliTerminalState]);

  const { data: controllersData } = useQuery<GetControllersQuery>(GET_CONTROLLERS, {
    // 断连场景：controller 重连后「继续」按钮依赖 controllerOnline 解锁，轮询保持新鲜
    pollInterval: 10000,
  });

  // ---- 原生 TUI 双轨：运行形态派生（缺省 ACP，旧会话零回归） ----
  const protocolMode: HarnessProtocolModeValue = sessionData?.session?.protocolMode ?? 'ACP';
  const isPtyCli = protocolMode === 'PTY_CLI';
  const sessionTerminalTakeoverActive = sessionData?.session?.terminalTakeoverActive === true;
  const takeoverActive = sessionTerminalTakeoverActive || takeoverToken !== null;


  const { data: homeOverviewData, loading: homeOverviewLoading, refetch: refetchHomeOverview } = useHomeOverview();
  // Bot 会话在通用会话页同样展示 Bot 顶栏与记忆入口（/bots/:id/chat 已注入 props 时跳过查询）
  const sessionBotId = sessionData?.session?.botId ?? null;
  const { data: botData } = useQuery<GetBotQuery>(GET_BOT, {
    variables: { id: sessionBotId ?? '' },
    skip: !sessionBotId || Boolean(botProp),
    fetchPolicy: 'cache-and-network',
  });
  const resolvedBot = botProp ?? botData?.bot ?? null;
  const isHostedSession = sessionData?.session?.runtimeKind === 'HOSTED_TOOL_LOOP';
  const sessionModelName =
    sessionData?.session?.currentModel?.name ??
    sessionData?.session?.currentModelId ??
    null;
  const { data: hostedModelsData } = useQuery<GetModelsQuery>(GET_MODELS, {
    skip: !isHostedSession || Boolean(sessionModelName) || !resolvedBot?.defaultModelId,
    fetchPolicy: 'cache-and-network',
  });
  const botDefaultModel = hostedModelsData?.models?.find(
    (model) => model.id === resolvedBot?.defaultModelId,
  ) ?? null;

  // 会话能力门控：只对「有快照 + 明确 unsupported」的入口生效（旧会话/partial 放行）
  const capabilities = useAgentCapabilities(sessionData?.session ?? null);
  const imageBlocked = capabilities.isBlocked('prompt.image');

  // 批注回传 → 提示词片段区（来源徽标 origin）：应用预览按裁决 C2/C10 追加结构化文本 + 可选局部截图
  const handleAnnotation = useCallback((batch: AnnotationBatch) => {
    if (batch.comments.length === 0 && !batch.summary) return;
    const composer = getPromptComposer(id);
    composer.appendPart({
      id: `ann-${Date.now()}`,
      type: 'text',
      text: annotationsToPartText(batch),
      origin: batch,
    });
    let sizeDegraded = false;
    if (batch.target.source === 'app' && !imageBlocked) {
      for (const comment of batch.comments) {
        if (comment.anchor.kind !== 'app') continue;
        const screenshot = comment.anchor.screenshot;
        if (!screenshot || !screenshot.data) continue;
        const imagePart: ComposerPart = {
          id: nextPartId('img'),
          type: 'image',
          data: screenshot.data,
          mimeType: screenshot.mimeType,
          name: `元素截图-${comment.anchor.tagName || 'element'}`,
          origin: batch,
        };
        const nextParts = [...composer.getSnapshot().parts, imagePart];
        if (!checkPartSizes(nextParts as PromptPart[]).ok) {
          sizeDegraded = true;
          continue;
        }
        composer.appendPart(imagePart);
      }
    }
    if (sizeDegraded) {
      toast.warning('部分元素截图超过附件总体积上限，已仅插入文本上下文');
    }
    toast.success(batch.target.source === 'app' ? '已插入到输入框' : '批注已回传到输入区');
  }, [id, imageBlocked]);

  // 分叉来源标题（仅分叉会话）；源会话不可读时降级为「分叉自 会话」徽标
  const forkedFromSessionId = sessionData?.session?.forkedFromSessionId ?? null;
  const { data: forkedFromData } = useQuery<GetSessionQuery>(GET_SESSION, {
    variables: { id: forkedFromSessionId },
    skip: !forkedFromSessionId,
    fetchPolicy: 'cache-first',
  });
  const forkedFromTitle = forkedFromSessionId
    ? (forkedFromData?.session?.title ?? null)
    : null;

  // 接力来源标题（仅跨 Harness 接力会话）；源会话不可读时降级为「接力自 会话」徽标
  const handedOffFromSessionId = sessionData?.session?.handedOffFromSessionId ?? null;
  const { data: handedOffFromData } = useQuery<GetSessionQuery>(GET_SESSION, {
    variables: { id: handedOffFromSessionId },
    skip: !handedOffFromSessionId,
    fetchPolicy: 'cache-first',
  });
  const handedOffFromTitle = handedOffFromSessionId
    ? (handedOffFromData?.session?.title ?? null)
    : null;

  /** SSE 状态事件里的 availableModels 是 controller 原文（无来源字段）；合并时保留 GraphQL 推断结果 */
  const mergeModelSources = useCallback(
    (incoming: AgentModelInfoData[]): void => {
      setAvailableModels((prev) => {
        const byId = new Map(prev.map((model) => [model.id, model]));
        return incoming.map((model) => {
          const known = byId.get(model.id);
          if (!known) return model;
          return {
            ...model,
            source: model.source ?? known.source,
            sourceProvider: model.sourceProvider ?? known.sourceProvider,
            group: model.group ?? known.group,
            basis: model.basis ?? known.basis,
          };
        });
      });
    },
    [],
  );

  const [closeSession] = useMutation(CLOSE_SESSION);
  const [deleteSession] = useMutation(DELETE_SESSION);
  const [deleteHistorySession] = useMutation<DeleteHistorySessionMutation>(DELETE_HISTORY_SESSION);
  const [sendMessage] = useMutation(SEND_SESSION_MESSAGE);
  const [cancelGeneration] = useMutation(CANCEL_GENERATION);
  const [resumeSession] = useMutation<ResumeSessionMutation>(RESUME_SESSION);
  const [setSessionMode] = useMutation(SET_SESSION_MODE);
  const [setSessionModel] = useMutation(SET_SESSION_MODEL);
  const [setSessionConfigOption] = useMutation<SetSessionConfigOptionMutation>(SET_SESSION_CONFIG_OPTION);
  const [archiveSession] = useMutation(ARCHIVE_SESSION);
  const [authenticateAcpSession] = useMutation<AuthenticateAcpSessionMutation>(AUTHENTICATE_ACP_SESSION);
  const [logoutAcpSession] = useMutation<LogoutAcpSessionMutation>(LOGOUT_ACP_SESSION);
  const [forkSessionMutation] = useMutation<ForkSessionMutation>(FORK_SESSION);
  const [handoffSessionMutation] = useMutation<HandoffSessionMutation>(HANDOFF_SESSION);
  const [updateSessionTitleMutation] = useMutation<UpdateSessionTitleMutation>(UPDATE_SESSION_TITLE);
  const [enqueueSessionPrompt] = useMutation<EnqueueSessionPromptMutation>(ENQUEUE_SESSION_PROMPT);
  const [updateQueuedPrompt] = useMutation<UpdateQueuedPromptMutation>(UPDATE_QUEUED_PROMPT);
  const [removeQueuedPrompt] = useMutation(REMOVE_QUEUED_PROMPT);
  const [steerSessionMutation] = useMutation<SteerSessionMutation>(STEER_SESSION);
  const [createSessionPtyToken] = useMutation<CreateSessionPtyTokenMutation>(CREATE_SESSION_PTY_TOKEN);
  const [beginTakeoverMutation] = useMutation<BeginSessionTerminalTakeoverMutation>(BEGIN_SESSION_TERMINAL_TAKEOVER);
  const [endTakeoverMutation] = useMutation<EndSessionTerminalTakeoverMutation>(END_SESSION_TERMINAL_TAKEOVER);
  const [dispatchQueuedPrompt] = useMutation<DispatchQueuedPromptMutation>(DISPATCH_QUEUED_PROMPT);
  const [revertSessionToCheckpointMutation] = useMutation<RevertSessionToCheckpointMutation>(REVERT_SESSION_TO_CHECKPOINT);
  const [undoCheckpointRevert] = useMutation<UndoCheckpointRevertMutation>(UNDO_CHECKPOINT_REVERT);

  // 轨道 B：申请 PTY_CLI 一次性令牌（同刻并发去重；区分启动中可重试与永久错误；代次守卫防跨会话串写）
  const acquireCliPtyToken = useCallback(async (): Promise<CliTokenAttempt> => {
    if (cliInFlightRef.current) return cliInFlightRef.current;
    const requestSessionId = id;
    const requestGeneration = cliGenerationRef.current;
    const isStale = (): boolean =>
      requestGeneration !== cliGenerationRef.current || activeSessionIdRef.current !== requestSessionId;
    const request = (async (): Promise<CliTokenAttempt> => {
      try {
        const { data } = await createSessionPtyToken({ variables: { sessionId: requestSessionId } });
        if (isStale()) return { token: null, retryable: false };
        const payload = data?.createSessionPtyToken;
        if (!payload) return { token: null, retryable: true };
        setCliToken(payload);
        setCliTokenError(null);
        cliPermanentErrorRef.current = false;
        return { token: payload, retryable: false };
      } catch (error) {
        if (isStale()) return { token: null, retryable: false };
        const message = error instanceof Error ? error.message : '';
        if (message.includes('cli session is not running')) {
          // 启动中：仅此场景允许退避重试，不向用户抛错锁死
          setCliTokenError(null);
          cliPermanentErrorRef.current = false;
          return { token: null, retryable: true };
        }
        const friendly = ptyTokenErrorMessage(error);
        setCliTokenError(friendly);
        cliPermanentErrorRef.current = true;
        return { token: null, retryable: false };
      }
    })();
    cliInFlightRef.current = request;
    try {
      return await request;
    } finally {
      if (cliInFlightRef.current === request) cliInFlightRef.current = null;
    }
  }, [createSessionPtyToken, id]);

  /** 供 InteractiveTerminalPanel 令牌补签/重开复用（返回 null 时不自动循环） */
  const requestCliPtyToken = useCallback(async (): Promise<SessionPtyTokenData | null> => {
    const result = await acquireCliPtyToken();
    return result.token;
  }, [acquireCliPtyToken]);

  useEffect(() => {
    if (!isPtyCli || cliToken || cliPermanentErrorRef.current) return;
    if (status === 'connecting' || status === 'creating' || status === 'ended' || status === 'error' || status === 'disconnected') return;
    let cancelled = false;
    let timer: number | undefined;
    const attempt = async (): Promise<void> => {
      if (cancelled) return;
      const result = await acquireCliPtyToken();
      if (!result.token && result.retryable && !cancelled) {
        timer = window.setTimeout(() => { void attempt(); }, 1000);
      }
    };
    void attempt();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [isPtyCli, cliToken, status, acquireCliPtyToken, id, cliRetryTick]);

  // 申请一次性终端令牌（每个终端 Tab 一次；重开/令牌失效自动补签复用同一入口）
  const requestPtyToken = useCallback(async (): Promise<SessionPtyTokenData | null> => {
    try {
      const { data } = await createSessionPtyToken({ variables: { sessionId: id } });
      const payload = data?.createSessionPtyToken;
      if (!payload) return null;
      terminalTokensRef.current[payload.ptyId] = payload;
      return payload;
    } catch (error) {
      logger.error({ err: error }, 'Failed to create session pty token');
      toast.error(ptyTokenErrorMessage(error));
      return null;
    }
  }, [createSessionPtyToken, id]);

  const handleNewTerminal = useCallback(async (targetPaneId?: string) => {
    if (takeoverActive) return;
    if (openingTerminal) return;
    if (terminalTabCount >= 2) {
      toast.error(PTY_ERROR_MESSAGES.PTY_LIMIT_SESSION);
      return;
    }
    setOpeningTerminal(true);
    try {
      const payload = await requestPtyToken();
      if (!payload) return;
      getPreviewStore(id, previewUserId).openTerminal(payload.ptyId, undefined, targetPaneId);
      // chat 态打开终端按宽度临时分屏（不写偏好），与 Review 深链同口径
      if (previewStore.getSnapshot().presetId === 'focus') revealPreviewTemporarily();
    } finally {
      setOpeningTerminal(false);
    }
  }, [id, openingTerminal, previewStore, previewUserId, requestPtyToken, revealPreviewTemporarily, takeoverActive, terminalTabCount]);

  /**
   * 会话头部「终端」入口：已有终端 Tab 时仅激活复用（不新建、不重复申请令牌）；
   * 仅当尚无终端时创建第一个。多终端新建由 Tab 栏「+」入口承担（上限 2）。
   */
  const handleOpenTerminal = useCallback(async () => {
    if (takeoverActive) return;
    const store = getPreviewStore(id, previewUserId);
    const terminalTabs = store.getSnapshot().tabs.filter((tab) => tab.kind === 'terminal');
    if (terminalTabs.length > 0) {
      const active = terminalTabs.find((tab) => tab.id === store.getSnapshot().activeTabId) ?? terminalTabs[terminalTabs.length - 1];
      store.setActive(active.id);
      if (previewStore.getSnapshot().presetId === 'focus') revealPreviewTemporarily();
      return;
    }
    await handleNewTerminal();
  }, [handleNewTerminal, id, previewStore, previewUserId, revealPreviewTemporarily, takeoverActive]);

  const getTerminalAccess = useCallback(
    (ptyId: string) => {
      const access = terminalTokensRef.current[ptyId];
      if (!access) return undefined;
      return {
        token: access.token,
        endpoint: access.endpoint,
        cwd: access.cwd,
        onRequestToken: requestPtyToken,
      };
    },
    [requestPtyToken],
  );

  const handleSendMessage = useCallback(async (parts: PromptPart[]): Promise<boolean> => {
    if (!id || parts.length === 0) return false;
    try {
      lastMessageIsSettingUpdateRef.current = false;
      setSending(true);
      // Bot 会话发送前就绪检查（唤醒云电脑/重建已结束会话）；失败保留输入并中止
      const targetSessionId = onBeforeSend ? await onBeforeSend(id) : id;
      if (!targetSessionId) {
        setSending(false);
        return false;
      }
      // 裁决 6：content=合并文本（非空文本 \n\n 连接，兼容旧渲染与标题提取），parts 透传契约参数
      const content = mergeText(parts);
      await sendMessage({
        variables: {
          sessionId: targetSessionId,
          content,
          type: 'text',
          parts: parts.map(({ id: _partId, origin: _origin, ...part }) => part),
        },
      });
      return true;
    } catch (err) {
      logger.error({ err }, 'Failed to send message');
      setSending(false);
      // 回滚在途（G7）等发送失败必须提示并保留输入；返回 false 让 InputBox 恢复本次文本与片段
      toast.error(mapSendError ? mapSendError(err) : queueErrorMessage(err));
      return false;
    }
  }, [id, sendMessage, onBeforeSend, mapSendError]);

  /** 队列操作公共 parts 投影：去掉前端本地 id/origin，仅保留契约字段 */
  const toPromptPartInputs = useCallback((parts: PromptPart[]): PromptPartInput[] => (
    parts.map(({ id: _partId, origin: _origin, ...part }) => part as PromptPartInput)
  ), []);

  /** 队列快照刷新（QUEUED_PROMPT_NOT_FOUND / 断线重连时以服务端为准） */
  const refreshQueueSnapshot = useCallback(async (options?: { onlyIfUnchanged?: boolean }) => {
    if (!id) return;
    // 重连对齐：请求前记录本地快照引用；若期间 SSE 已推送新快照则丢弃本次网络结果，避免旧快照覆盖新事件
    const before = options?.onlyIfUnchanged ? getQueueSnapshot().prompts : null;
    try {
      const { data } = await client.query<GetSessionQuery>({
        query: GET_SESSION,
        variables: { id },
        // no-cache：刷新结果只经本方法 / SSE 写 store，避免写入 GET_SESSION 缓存后
        // 触发 sessionQueuedPrompts effect 用旧网络快照反向覆盖更新的 SSE 快照
        fetchPolicy: 'no-cache',
      });
      if (options?.onlyIfUnchanged && getQueueSnapshot().prompts !== before) return;
      if (data?.session) setQueuedPrompts(data.session.queuedPrompts ?? []);
    } catch (err) {
      logger.error({ err }, 'Failed to refresh session queue');
    }
  }, [client, id, setQueuedPrompts, getQueueSnapshot]);

  const handleQueueOperationError = useCallback((err: unknown, action: string) => {
    logger.error({ err }, `Failed to ${action}`);
    toast.error(queueErrorMessage(err));
    const message = err instanceof Error ? err.message : '';
    // 目标已被他端发送/删除：刷新快照，避免本地停留过期项
    if (message === 'queued prompt not found or already dispatched') {
      void refreshQueueSnapshot();
    }
  }, [refreshQueueSnapshot]);

  /** 运行中加入待发队列（返回 false = 失败，InputBox 保留输入） */
  const handleEnqueue = useCallback(async (parts: PromptPart[]): Promise<boolean> => {
    if (!id || parts.length === 0) return false;
    lastMessageIsSettingUpdateRef.current = false;
    try {
      await enqueueSessionPrompt({
        variables: {
          sessionId: id,
          content: mergeText(parts),
          parts: toPromptPartInputs(parts),
        },
      });
      // 新入队不具备恢复语义；清除上一次队列错误提示
      setQueueResumeHint(false);
      clearQueueError();
      return true;
    } catch (err) {
      handleQueueOperationError(err, 'enqueue prompt');
      return false;
    }
  }, [id, enqueueSessionPrompt, toPromptPartInputs, handleQueueOperationError, clearQueueError]);

  /** 运行中立即纠偏（新建 STEER 项） */
  const handleSteer = useCallback(async (parts: PromptPart[]): Promise<boolean> => {
    if (!id || parts.length === 0) return false;
    try {
      await steerSessionMutation({
        variables: {
          sessionId: id,
          content: mergeText(parts),
          parts: toPromptPartInputs(parts),
        },
      });
      setQueueResumeHint(false);
      clearQueueError();
      return true;
    } catch (err) {
      handleQueueOperationError(err, 'steer session');
      return false;
    }
  }, [id, steerSessionMutation, toPromptPartInputs, handleQueueOperationError, clearQueueError]);

  /** 队列项一键转为立即纠偏（提升为 STEER，不改内容） */
  const handleSteerQueuedPrompt = useCallback(async (prompt: QueuedPromptData) => {
    if (!id) return;
    setQueueBusy(true);
    try {
      await steerSessionMutation({ variables: { sessionId: id, queuedPromptId: prompt.id } });
      clearQueueError();
    } catch (err) {
      handleQueueOperationError(err, 'steer queued prompt');
    } finally {
      setQueueBusy(false);
    }
  }, [id, steerSessionMutation, handleQueueOperationError, clearQueueError]);

  const handleRemoveQueuedPrompt = useCallback(async (prompt: QueuedPromptData) => {
    if (!id) return;
    setQueueBusy(true);
    try {
      await removeQueuedPrompt({ variables: { sessionId: id, queuedPromptId: prompt.id } });
      clearQueueError();
    } catch (err) {
      handleQueueOperationError(err, 'remove queued prompt');
    } finally {
      setQueueBusy(false);
    }
  }, [id, removeQueuedPrompt, handleQueueOperationError, clearQueueError]);

  /** 编辑保存：parts 缺省=保留附件仅重建文本；显式 [] = 移除全部附件走纯文本 */
  const handleSaveQueuedPrompt = useCallback(async (content: string, parts: PromptPartInput[] | undefined): Promise<boolean> => {
    const target = editingQueuePrompt;
    if (!id || !target) return false;
    setQueueBusy(true);
    try {
      await updateQueuedPrompt({
        variables: {
          sessionId: id,
          queuedPromptId: target.id,
          content,
          ...(parts !== undefined ? { parts } : {}),
        },
      });
      return true;
    } catch (err) {
      handleQueueOperationError(err, 'update queued prompt');
      // 目标已被他端发送/删除：刷新快照后关闭编辑弹窗，避免停留在 stale target 反复失败
      if (err instanceof Error && err.message === 'queued prompt not found or already dispatched') {
        setEditingQueuePrompt(null);
      }
      return false;
    } finally {
      setQueueBusy(false);
    }
  }, [id, editingQueuePrompt, updateQueuedPrompt, handleQueueOperationError]);

  /** 恢复后「继续发送」/ 队首继续：STEER 优先 + FIFO 立即派发一条；null 幂等吸收连点 */
  const handleContinueQueue = useCallback(async () => {
    if (!id) return;
    setQueueBusy(true);
    try {
      const { data } = await dispatchQueuedPrompt({ variables: { sessionId: id } });
      // null = 无可派发（非 idling / 门控中 / 队列空）：幂等吸收，保留恢复提示待条件就绪
      if (data?.dispatchQueuedPrompt) {
        setQueueResumeHint(false);
        clearQueueError();
      }
    } catch (err) {
      handleQueueOperationError(err, 'dispatch queued prompt');
    } finally {
      setQueueBusy(false);
    }
  }, [id, dispatchQueuedPrompt, handleQueueOperationError, clearQueueError]);

  /** 清空队列：逐条软取消（PENDING → CANCELLED） */
  const handleClearQueue = useCallback(async () => {
    if (!id || queuedPrompts.length === 0) return;
    setQueueBusy(true);
    setQueueResumeHint(false);
    clearQueueError();
    try {
      for (const prompt of queuedPrompts) {
        if (prompt.status !== 'PENDING') continue;
        await removeQueuedPrompt({ variables: { sessionId: id, queuedPromptId: prompt.id } });
      }
    } catch (err) {
      handleQueueOperationError(err, 'clear session queue');
      void refreshQueueSnapshot();
    } finally {
      setQueueBusy(false);
    }
  }, [id, queuedPrompts, removeQueuedPrompt, handleQueueOperationError, refreshQueueSnapshot, clearQueueError]);

  // ---- 轮次级快照回滚（#721） ----
  const handleRevertTurn = useCallback((message: AcpMessage) => {
    if (!message.checkpointId) return;
    setRevertTarget({ checkpointId: message.checkpointId });
  }, []);

  /** 重建失败提示去重：同一失败可能同时经 Mutation payload 与 SSE 到达 */
  const notifyRevertFailure = useCallback((error?: string | null) => {
    const message = getRevertPayloadErrorMessage(error);
    const now = Date.now();
    if (lastRevertErrorRef.current?.message === message && now - lastRevertErrorRef.current.at < 3000) {
      return;
    }
    lastRevertErrorRef.current = { message, at: now };
    toast.error(message);
  }, []);

  const handleUndoRevert = useCallback(async (preRevertCheckpointId: string) => {    if (!id) return;
    try {
      const { data } = await undoCheckpointRevert({
        variables: { sessionId: id, preRevertCheckpointId },
      });
      if (data?.undoCheckpointRevert) {
        toast.success('已撤销回滚');
      } else {
        toast.error('撤销回滚失败，请稍后重试');
      }
    } catch (err) {
      logger.error({ err }, 'Failed to undo checkpoint revert');
      toast.error(getRevertErrorMessage(err));
    }
  }, [id, undoCheckpointRevert]);

  const handleConfirmRevert = useCallback(async (mode: CheckpointRevertMode) => {
    if (!id || !revertTarget) return;
    setRevertSubmitting(true);
    try {
      const { data } = await revertSessionToCheckpointMutation({
        variables: { sessionId: id, checkpointId: revertTarget.checkpointId, mode },
      });
      const payload = data?.revertSessionToCheckpoint;
      if (!payload) return;
      if (!payload.success) {
        // ACP 重建失败：后端已自动回退磁盘并复位 reverted 标记，不关闭弹窗以便用户重试
        notifyRevertFailure(payload.error);
        return;
      }
      setRevertTarget(null);
      if (mode === 'CODE_ONLY') {
        const preRevertCheckpointId = payload.preRevertCheckpointId;
        toast.success('已回滚到该轮次代码', {
          action: preRevertCheckpointId
            ? { label: '撤销回滚', onClick: () => { void handleUndoRevert(preRevertCheckpointId); } }
            : undefined,
        });
        return;
      }
      toast.success('已回滚代码与对话');
      if (payload.restoredPromptText) {
        getPromptComposer(id).setText(payload.restoredPromptText);
      } else {
        toast.warning('未找到该轮原消息，可手动输入后重新发送');
      }
    } catch (err) {
      logger.error({ err }, 'Failed to revert session checkpoint');
      toast.error(getRevertErrorMessage(err));
    } finally {
      setRevertSubmitting(false);
    }
  }, [id, revertTarget, revertSessionToCheckpointMutation, handleUndoRevert, notifyRevertFailure]);

  /** SSE `checkpoint:changed`：created 幂等补丁消息 checkpointId；reverted 局部 patch 折叠标记 */
  const applyCheckpointChanged = useCallback((payload: CheckpointChangedPayload | undefined) => {
    if (!payload) return;
    if (payload.event === 'created') {
      const checkpoint = payload.checkpoint;
      const messageId = checkpoint?.turnMessageId;
      if (!checkpoint?.id || !messageId) return;
      checkpointPatchRef.current.set(messageId, checkpoint.id);
      setMessages((prev) => prev.map((message) => (
        message.id === messageId && message.checkpointId !== checkpoint.id
          ? { ...message, checkpointId: checkpoint.id }
          : message
      )));
      return;
    }
    if (payload.event === 'reverted') {
      const ids = new Set(payload.revertedMessageIds ?? []);
      if (ids.size === 0) return;
      setMessages((prev) => prev.map((message) => (
        ids.has(message.id) ? { ...message, reverted: true } : message
      )));
      return;
    }
    if (payload.event === 'undone') {
      // 撤销成功由后端追加 notice（session:message 到达）+ 快照 undoneAt 收敛；无需本地 patch
      return;
    }
    if (payload.event === 'rebuild-failed') {
      // 失败时后端已幂等复位 reverted；本地未做乐观标记，仅提示重试
      notifyRevertFailure(payload.error);
    }
  }, [notifyRevertFailure]);

  useEffect(() => {
    if (sessionData?.session && !initializedRef.current) {
      initializedRef.current = true;
      setStatus(sessionData.session.status);
      setPlans(sessionData.session.plans ?? []);
      if (sessionData.session.modes) setModes(sessionData.session.modes as AgentModeData[]);
      if (sessionData.session.currentModeId) setCurrentModeId(sessionData.session.currentModeId);
      if (sessionData.session.availableModels) setAvailableModels(sessionData.session.availableModels as AgentModelInfoData[]);
      if (sessionData.session.currentModelId) setCurrentModelId(sessionData.session.currentModelId);
      if (sessionData.session.configOptions) setConfigOptions(sessionData.session.configOptions as SessionConfigOptionData[]);
    }
    // 认证初态只在首次加载时同步：mutation/SSE 已收敛的终态不被后续缓存刷新拉起（D7 幂等）
    if (sessionData?.session && !authInitializedRef.current) {
      authInitializedRef.current = true;
      setAuthRequired(Boolean(sessionData.session.authRequired));
      setAuthMethods((sessionData.session.authMethods ?? []) as AuthMethodInfoData[]);
    }
  }, [sessionData, id]);

  // 队列 GraphQL 初始化（仅一次）：等待 cache-and-network 的网络快照就绪后再写入，
  // 避免首次缓存快照滞后；session 对象后续 spread（title/status/modelAccessMode/单条查询写实体）
  // 引起的新数组引用不得再覆盖 SSE 实时快照。此后唯一写入方为 SSE 与 refreshQueueSnapshot。
  const sessionQueuedPrompts = sessionData?.session?.queuedPrompts;
  useEffect(() => {
    if (!id || sessionQueuedPrompts === undefined) return;
    if (queueInitializedRef.current === id) return;
    // 已有 SSE 事件先到：以 SSE 为准，不再用 GraphQL 结果回填
    if (queueEventReceivedRef.current) {
      queueInitializedRef.current = id;
      return;
    }
    // 真实查询：仅网络结果就绪（networkStatus ready）时初始化；测试 mock 无该字段视为就绪
    if (networkStatus !== undefined && networkStatus !== NetworkStatus.ready) return;
    if (sessionData?.session?.id && sessionData.session.id !== id) return;
    queueInitializedRef.current = id;
    setQueuedPrompts(sessionQueuedPrompts ?? []);
  }, [id, sessionQueuedPrompts, networkStatus, sessionData?.session?.id, setQueuedPrompts]);

  // 队列清空后收起恢复提示
  useEffect(() => {
    if (queuedPrompts.length === 0) setQueueResumeHint(false);
  }, [queuedPrompts.length]);

  useEffect(() => {
    if (!id) return;

    const apiBase = getApiBase();
    const token = localStorage.getItem('auth_token') || '';
    setSseLoading(true);
    setSseError(false);
    /** 该连接实例是否已首次建立（浏览器自动重连会再次触发 onopen） */
    let opened = false;

    const eventSource = new EventSource(`${apiBase}/api/session/${id}/stream?token=${encodeURIComponent(token)}`);

    eventSource.onopen = () => {
      setSseError(false);
      // 断线重连：SSE 不重推终端历史与队列快照，必须以服务端快照重新对齐
      // （断线期间结束/取消的终端、自动消费/他端编辑的队列不能停留过期状态）
      if (opened) {
        void refreshSessionTerminals();
        void refreshQueueSnapshot({ onlyIfUnchanged: true });
      } else {
        opened = true;
      }
    };

    eventSource.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.type === 'history') {
        const history = Array.isArray(data.data) ? (data.data as AcpMessage[]) : [];
        setMessages(history.map((message) => {
          const patched = checkpointPatchRef.current.get(message.id);
          return patched && !message.checkpointId ? { ...message, checkpointId: patched } : message;
        }));
        setHasMore(history.length >= 25);
        setSseLoading(false);
      } else if (data.type === 'subagents') {
        // 初态全量树快照（恒发；空数组 = 无原生子会话 → 启发式降级）
        setLiveSubagents(Array.isArray(data.data) ? (data.data as SubagentNodeData[]) : []);
      } else if (data.type === 'subagent') {
        const node = data.data as SubagentNodeData;
        if (node?.subagentId) {
          setLiveSubagents((prev) => {
            const base = prev ?? [];
            const idx = base.findIndex((item) => item.subagentId === node.subagentId);
            if (idx >= 0) {
              const next = [...base];
              next[idx] = { ...next[idx], ...node };
              return next;
            }
            return [...base, node];
          });
        }
      } else if (data.type === 'message') {
        setSseLoading(false);
        const rawIncoming = data.data as AcpMessage;
        // created 事件先于消息到达：套用幂等补丁，确保入口无需刷新即出现
        const patch = checkpointPatchRef.current.get(rawIncoming.id);
        const incoming: AcpMessage = patch && !rawIncoming.checkpointId
          ? { ...rawIncoming, checkpointId: patch }
          : rawIncoming;
        if (incoming.subagentId) {
          // 子会话消息按 subagentId 归档，绝不混入主对话流（PRD 功能点 2）
          setSubagentMessageMap((prev) => {
            const list = prev[incoming.subagentId as string] ?? [];
            const idx = list.findIndex((m) => m.id === incoming.id);
            if (idx >= 0) {
              const next = [...list];
              next[idx] = incoming;
              return { ...prev, [incoming.subagentId as string]: next };
            }
            return { ...prev, [incoming.subagentId as string]: [...list, incoming] };
          });
        } else {
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === incoming.id);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = incoming;
              return next;
            }
            return [...prev, incoming];
          });
          if (incoming.direction === 'output') {
            setSending(false);
          }
          try {
            const content = JSON.parse(incoming.content as string);
            if (content.sessionUpdate === 'config_option_update' || content.sessionUpdate === 'current_mode_update') {
              lastMessageIsSettingUpdateRef.current = true;
              if (content.configOptions != null) {
                const configOptions = content.configOptions;
                setConfigOptions(configOptions);
                for (const opt of configOptions) {
                  const value = opt.value ?? opt.currentValue;
                  if (opt.id === 'mode' && value) {
                    setCurrentModeId(value);
                  } else if (opt.id === 'model' && value) {
                    setCurrentModelId(value);
                  }
                }
              }
            } else if (content.sessionUpdate === 'available_commands_update') {
              lastMessageIsSettingUpdateRef.current = true;
              const commands = content.availableCommands ?? [];
              updateCommands(commands.map((cmd: { name: string; description?: string }) => ({
                name: cmd.name,
                description: cmd.description,
              })));
            } else {
              lastMessageIsSettingUpdateRef.current = false;
            }
          } catch { /* ignore parse errors */ }
        }
      } else if (data.type === 'terminal:update') {
        // 只读终端状态全量快照：状态徽标/退出信息/可取消性/取消态实时归并
        const terminal = data.data?.terminal;
        if (terminal?.terminalId) {
          void applySessionTerminalUpdate(terminal);
        }
      } else if (data.type === 'terminal:output') {
        // 增量输出批次（base64 块 + seq）：按水位去重追加，缺口以快照重建
        const payload = data.data as SessionTerminalOutputPayload | undefined;
        if (payload?.terminalId) {
          void applySessionTerminalOutput(payload);
        }
      } else if (data.type === 'status') {
        const nextStatus: string = data.data.status;
        // 轨道 B：status=ended/error 时保留 cliToken 与终端面板，保留最后输出与退出提示供回看
        // 轨道 B：session:status 可选附带 cliAttention / protocolMode，写回 GET_SESSION 缓存驱动状态灯与摘要
        if (data.data.cliAttention !== undefined || typeof data.data.protocolMode === 'string') {
          client.cache.updateQuery<GetSessionQuery>(
            { query: GET_SESSION, variables: { id } },
            (previous) => {
              if (!previous?.session) return previous;
              const next = { ...previous.session };
              if (typeof data.data.protocolMode === 'string') next.protocolMode = data.data.protocolMode;
              if (data.data.cliAttention !== undefined) {
                const attention = data.data.cliAttention as { message?: string | null } | null;
                next.cliAttentionActive = Boolean(attention);
                next.cliAttentionMessage = attention?.message ?? null;
              }
              return { ...previous, session: next };
            },
          );
        }
        // 订阅建立晚于 session_info_update 时，服务端 status 快照携带最新 title，补一次缓存更新
        if (typeof data.data.title === 'string' && data.data.title) {
          client.cache.updateQuery<GetSessionQuery>(
            { query: GET_SESSION, variables: { id } },
            (previous) => (previous?.session ? { ...previous, session: { ...previous.session, title: data.data.title } } : previous),
          );
        }
        const previousStatus = lastSseStatusRef.current;
        lastSseStatusRef.current = nextStatus;
        if (
          isPtyCli &&
          (previousStatus === 'ended' || previousStatus === 'error' || previousStatus === 'disconnected') &&
          (nextStatus === 'connecting' || nextStatus === 'idling' || nextStatus === 'running')
        ) {
          // PTY_CLI 恢复：清理旧 token/ptyId 附着态，待进入可运行态后重新申请新 ptyId 令牌
          resetCliTerminalState();
        }
        setStatus(nextStatus);
        // 模型接入方式增量刷新（回退/恢复时同步更新）：写回 GET_SESSION 缓存，能力清单标识与提示共用同一来源
        const providerAccessMode = normalizeModelAccessMode(data.data.providerAccessMode);
        if (providerAccessMode) {
          setModelAccessMode(providerAccessMode);
          client.cache?.updateQuery?.<GetSessionQuery>(
            { query: GET_SESSION, variables: { id } },
            (previous) => (previous?.session
              ? { ...previous, session: { ...previous.session, modelAccessMode: providerAccessMode } }
              : previous),
          );
        }
        // 本次恢复链路的状态推进 = 会话已重新可用：立即放行只读并重拉服务端权威值，
        // 避免恢复成功后仍隐藏输入框、只读提示与「继续」入口不消失（PRD 功能点 3）。
        let resumeEdgeHandled = false;
        if (
          resumeRequestedRef.current &&
          (nextStatus === 'connecting' || nextStatus === 'idling' || nextStatus === 'running')
        ) {
          resumeRequestedRef.current = false;
          resumeEdgeHandled = true;
          updateResumeClearedReadOnly(true);
          void refetchSessionRef.current().catch(() => undefined);
        }
        // 放行后由活跃态回落终态（恢复后再次异常结束/断连）：撤销本地放行，重新以服务端
        // readOnlyReason 为准，让只读提示与「继续」入口可重试。
        const fellBackFromActive =
          previousStatus === 'connecting' || previousStatus === 'idling' || previousStatus === 'running';
        if (
          fellBackFromActive &&
          resumeClearedReadOnlyRef.current &&
          (nextStatus === 'ended' || nextStatus === 'error' || nextStatus === 'disconnected')
        ) {
          resumeRequestedRef.current = false;
          updateResumeClearedReadOnly(false);
        }
        // #765：SSE 终态进入 / 从终态恢复两条边沿兜底重拉服务端 readOnlyReason
        // （覆盖外部归档、成员销毁/失效与 Dashboard 恢复），不重建 EventSource。
        // 去重键 = readOnlySyncToken（独立会话 'standalone'）+ 边沿 + 状态。
        if (!resumeEdgeHandled) {
          const terminalStatuses = ['ended', 'error', 'disconnected'];
          const activeStatuses = ['connecting', 'running', 'idling'];
          const wasActive = previousStatus !== null && activeStatuses.includes(previousStatus);
          const wasTerminal = previousStatus !== null && terminalStatuses.includes(previousStatus);
          const enteredTerminal = terminalStatuses.includes(nextStatus) && (previousStatus === null || wasActive);
          const leftTerminal = activeStatuses.includes(nextStatus) && wasTerminal;
          if (enteredTerminal || leftTerminal) {
            const syncToken = readOnlySyncTokenRef.current;
            // 工作组页（有 token）按 token + 边沿去重，避免与 GraphQL 轮询的 token 变化重复；
            // 独立会话（无 token）不参与去重，每条边沿都按需重拉。
            const edgeKey =
              syncToken === undefined
                ? null
                : `${syncToken}:${enteredTerminal ? `terminal:${nextStatus}` : `resume:${nextStatus}`}`;
            if (edgeKey === null || lastReadOnlyEdgeRef.current !== edgeKey) {
              lastReadOnlyEdgeRef.current = edgeKey;
              void refetchSessionRef.current().catch(() => undefined);
            }
          }
        }
        if (data.data.status === 'ended' && data.data.error) {
          setResuming(false);
          toast.error(getErrorMessage(data.data.error));
        }
        if (data.data.status === 'idling') {
          setResuming(false);
          // 断连恢复 ready：自动发送工作流继续提示词，引导 AI 调 MCP 工具推进节点
          if (autoPromptAfterResumeRef.current) {
            autoPromptAfterResumeRef.current = false;
            handleSendMessage([{ id: 'workflow-continue', type: 'text', text: WORKFLOW_CONTINUE_PROMPT }]);
          }
        }
        if (data.data.modes) setModes(data.data.modes);
        if (data.data.currentModeId) setCurrentModeId(data.data.currentModeId);
        if (data.data.availableModels) mergeModelSources(data.data.availableModels);
        if (data.data.currentModelId) setCurrentModelId(data.data.currentModelId);
        if (data.data.configOptions != null) {
          setConfigOptions(data.data.configOptions);
          // 快照（含成功回执后的真实值）到达即清除失败提示
          setConfigOptionError(null);
        }
        if (data.data.initialConfigError) setInitialConfigError(data.data.initialConfigError);
      } else if (data.type === 'config:changed') {
        if (data.data.configOptions != null) {
          setConfigOptions(data.data.configOptions);
          // 成功快照到达：清除失败提示并把展示修正为真实值
          setConfigOptionError(null);
        }
      } else if (data.type === 'session_error') {
        // 配置项设置失败（acp:set-config-option:result 失败/超时）：提示并保留快照展示
        const configId = typeof data.data?.configId === 'string' ? data.data.configId : '';
        const message = typeof data.data?.error === 'string' && data.data.error
          ? data.data.error
          : '设置配置项失败，请稍后重试';
        if (configId) {
          setConfigOptionError({ configId, error: message });
          toast.error(`设置配置项失败：${message}`);
        }
      } else if (data.type === 'title:changed') {
        // 实时 session_info_update：更新 Apollo cache，顶栏与会话列表标题实时刷新
        const title = typeof data.data?.title === 'string' ? data.data.title : '';
        if (title) {
          client.cache.updateQuery<GetSessionQuery>(
            { query: GET_SESSION, variables: { id } },
            (previous) => (previous?.session ? { ...previous, session: { ...previous.session, title } } : previous),
          );
        }
      } else if (data.type === 'plan:changed') {
        // 计划新增/更新：SessionPlan 全量状态原位替换（不闪烁、实时与刷新一致）
        const plan = data.data?.plan as SessionPlanData | undefined;
        if (plan?.planId) {
          setPlans((prev) => {
            const index = prev.findIndex((item) => item.planId === plan.planId);
            if (index >= 0) {
              const next = [...prev];
              next[index] = plan;
              return next;
            }
            return [...prev, plan];
          });
        }
      } else if (data.type === 'plan:removed') {
        // 计划移除：幂等收敛（未知 planId 无副作用）
        const planId = typeof data.data?.planId === 'string' ? data.data.planId : '';
        if (planId) {
          setPlans((prev) => prev.filter((item) => item.planId !== planId));
        }
      } else if (data.type === 'queue:changed') {
        // 待发队列全量快照：整体覆盖本地状态（抗乱序/丢事件；摘要投影不含 base64 data）
        const prompts = Array.isArray(data.data?.queuedPrompts)
          ? (data.data.queuedPrompts as QueuedPromptData[])
          : [];
        queueEventReceivedRef.current = true;
        setQueuedPrompts(prompts);
        // 错误提示与条目绑定：该条已离队（派发/删除）时自动清除误留的提示。
        // 注意：不把 SSE 摘要投影写回 Apollo 缓存（缺 data/mimeType 等选择集字段会导致
        // GET_SESSION readQuery 失败并触发额外网络重拉，见 P1 返工）。
        const activeError = getQueueSnapshot().error;
        if (activeError?.kind === 'steer_timeout') {
          // 后端 steer_timeout 的 queuedPromptId 恒为 null（会话级中断超时）：
          // 有 id 按 id 命中，无 id 时以「仍存在 STEER 项」为存活判据，离队即清除。
          const stillPresent = activeError.queuedPromptId
            ? prompts.some((prompt) => prompt.id === activeError.queuedPromptId)
            : prompts.some((prompt) => prompt.mode === 'STEER');
          if (!stillPresent) clearQueueError();
        }
      } else if (data.type === 'queue:error') {
        // 队列/纠偏错误：独立于 session_error（configId 专用）链路，按 kind 弹 toast
        const kind = data.data?.kind === 'steer_timeout' ? 'steer_timeout' : 'dispatch_failed';
        const fallback = kind === 'steer_timeout'
          ? '未能安全中断当前生成，纠偏内容已保留在队首，将在本轮结束后优先发送。'
          : '队列消息自动发送失败，已取消该条。';
        const message = typeof data.data?.message === 'string' && data.data.message
          ? data.data.message
          : fallback;
        // 留存到队列容器：steer_timeout 在队列条常驻提示「将随本轮结束优先发送」。
        // dispatch_failed 不得覆盖仍在队列中的 steer_timeout 提示（两者语义不同）。
        const snapshot = getQueueSnapshot();
        const keepSteerTimeout = snapshot.error?.kind === 'steer_timeout'
          && (snapshot.error.queuedPromptId
            ? snapshot.prompts.some((prompt) => prompt.id === snapshot.error?.queuedPromptId)
            : snapshot.prompts.some((prompt) => prompt.mode === 'STEER'));
        if (!keepSteerTimeout || kind === 'steer_timeout') {
          setQueueError({
            queuedPromptId: typeof data.data?.queuedPromptId === 'string' ? data.data.queuedPromptId : null,
            kind,
            message,
          });
        }
        toast.error(message);
      } else if (data.type === 'checkpoint:changed') {
        // 轮次快照与回滚结果：created 幂等补丁入口、reverted 局部折叠、rebuild-failed 提示
        applyCheckpointChanged(data.data as CheckpointChangedPayload | undefined);
      } else if (data.type === 'mode:changed') {
        if (data.data.modeId) setCurrentModeId(data.data.modeId);
      } else if (data.type === 'model:changed') {
        if (data.data.modelId) setCurrentModelId(data.data.modelId);
      } else if (data.type === 'auth:required') {
        // Agent 声明未登录（initialize 后 / 登出成功后）：只更新徽标状态，不自动弹出提示框
        setAuthMethods((data.data.authMethods ?? []) as AuthMethodInfoData[]);
        setAuthRequired(true);
        setAuthError(null);
      } else if (data.type === 'auth:changed') {
        // 认证结果状态变更：成功翻「已认证」并收起浮层（幂等），失败保留浮层展示原因
        if (data.data.authRequired) {
          setAuthRequired(true);
          setAuthError(data.data.error ?? null);
        } else {
          setAuthRequired(false);
          setAuthError(null);
        }
      } else if (data.type === 'protocol-version-mismatch') {
        setProtocolMismatch({
          expectedVersion: data.data.expectedVersion,
          agentVersion: data.data.agentVersion,
        });
      }
    };

    eventSource.onerror = () => {
      logger.error('SSE connection error');
      setSseLoading(false);
      setSseError(true);
    };

    return () => {
      eventSource.close();
    };
  }, [id, updateCommands, handleSendMessage, mergeModelSources, client.cache, updateResumeClearedReadOnly, applySessionTerminalUpdate, applySessionTerminalOutput, refreshSessionTerminals, setQueuedPrompts, setQueueError, clearQueueError, getQueueSnapshot, refreshQueueSnapshot, applyCheckpointChanged, isPtyCli, resetCliTerminalState]);

  // 初始模式/模型应用失败（acp:initial-config:result 经 session:status 透传）：
  // 提示用户实际生效值，避免误以为所选模式/模型已生效。同一错误签名只提示一次。
  useEffect(() => {
    if (!initialConfigError) return;
    const signature = `${initialConfigError.modeId ?? ''}|${initialConfigError.modelId ?? ''}|${initialConfigError.error}|${initialConfigError.at ?? ''}`;
    if (lastInitialConfigToastRef.current === signature) return;
    lastInitialConfigToastRef.current = signature;
    const actualParts: string[] = [];
    if (initialConfigError.modeId) {
      const modeName = modes.find((mode) => mode.id === currentModeId)?.name ?? currentModeId;
      actualParts.push(`当前生效模式：${modeName ?? '默认'}`);
    }
    if (initialConfigError.modelId) {
      const modelName = availableModels.find((model) => model.id === currentModelId)?.name ?? currentModelId;
      actualParts.push(`当前生效模型：${modelName ?? '默认'}`);
    }
    toast.error(`模式/模型设置未生效：${initialConfigError.error}`, {
      description: actualParts.length ? actualParts.join('，') : undefined,
    });
  }, [initialConfigError, modes, currentModeId, availableModels, currentModelId]);

  // 模型接入方式：GraphQL 快照/refetch 的非空值同步到本地；不用 `?? null` 覆盖，
  // 避免旧会话快照/加载中把已由 SSE 增量收敛的值抹掉。
  useEffect(() => {
    const mode = sessionData?.session?.modelAccessMode;
    if (mode) setModelAccessMode(mode);
  }, [sessionData?.session?.modelAccessMode]);

  // 模型接入方式回退提示（PRD 3.4/3.5）：仅在接入方式「进入」FALLBACK 时提示一次。
  // 去重依赖状态转移语义：重复 SSE 同值不触发 re-render / effect 重跑；
  // 恢复为其它接入方式后再次回退属于新的回退事件，会重新提示。
  useEffect(() => {
    if (modelAccessMode !== 'FALLBACK') return;
    toast.warning('模型接入已回退到传统配置同步', {
      description: '标准协议注入未生效，会话仍可正常使用；可在能力清单查看接入方式。',
    });
  }, [modelAccessMode]);

  // Resume timeout protection
  useEffect(() => {
    if (!resuming) return;
    const timeout = setTimeout(() => {
      autoPromptAfterResumeRef.current = false;
      setResuming(false);
      setStatus('ended');
      toast.error(getErrorMessage('RESUME_TIMEOUT'));
    }, RESUME_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [resuming]);

  const handleCancelGeneration = async () => {
    if (!id) return;
    try {
      await cancelGeneration({ variables: { sessionId: id } });
    } catch (error) {
      logger.error({ err: error }, 'Failed to cancel generation');
    }
  };

  const handleCloseSession = async () => {
    if (!id) return;
    setClosing(true);
    try {
      await closeSession({ variables: { id } });
      setStatus('ended');
    } catch (error) {
      logger.error({ err: error }, 'Failed to close session');
    } finally {
      setClosing(false);
    }
  };

  const handleDeleteSession = async () => {
    if (!id) return;
    setDeleting(true);
    try {
      const isHistorySession = Boolean(sessionData?.session?.externalSessionId);
      if (isHistorySession) {
        const { data } = await deleteHistorySession({
          variables: { sessionId: id, syncAgent: true },
          refetchQueries: [{ query: GET_SESSIONS }],
        });
        if (data?.deleteHistorySession?.syncedToAgent === false && data.deleteHistorySession.error) {
          toast.warning(data.deleteHistorySession.error);
        }
      } else {
        await deleteSession({
          variables: { id },
          refetchQueries: [{ query: GET_SESSIONS }],
        });
      }
      onDeleted?.();
    } catch (error) {
      logger.error({ err: error }, 'Failed to delete session');
    } finally {
      setDeleting(false);
    }
  };

  const isWorkflowNodeSession = Boolean(sessionData?.session?.workflowInstanceId);
  const isWorkgroupSession = Boolean(sessionData?.session?.workgroupInstanceId);

  /**
   * 归档/取消归档：
   * - 归档成功 toast 并返回会话列表（复用 onDeleted 路由回调 = navigate('/sessions')，对齐工作流实例归档）；
   * - 取消归档就地生效（refetch GET_SESSION 刷新徽标与入口）。
   * 工作流节点会话不渲染入口（服务端同样拒绝 ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED）。
   */
  const handleArchiveToggle = async () => {
    const session = sessionData?.session;
    if (!session) return;
    const nextArchived = !session.archived;
    setArchiving(true);
    try {
      await archiveSession({
        variables: { id, archived: nextArchived },
        refetchQueries: [
          { query: GET_SESSION },
          { query: HOME_OVERVIEW },
          { query: GET_ARCHIVED_SESSIONS },
        ],
      });
      if (nextArchived) {
        toast.success('会话已归档');
        onDeleted?.();
      } else {
        toast.success('已取消归档');
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to archive session');
      toast.error(error instanceof Error ? error.message : '操作失败，请重试');
    } finally {
      setArchiving(false);
    }
  };

  /** 「继续」入口：断连会话先弹确认框，已结束会话直接 resume */
  const handleContinueClick = () => {
    if (status === 'disconnected') {
      setResumeConfirmOpen(true);
    } else {
      handleResumeSession();
    }
  };

  /** 确认让 AI 继续：工作流节点会话标记 ready 后自动发送继续提示词 */
  const handleConfirmResume = () => {
    setResumeConfirmOpen(false);
    autoPromptAfterResumeRef.current = isWorkflowNodeSession;
    handleResumeSession();
  };

  const handleResumeSession = async () => {
    if (!id) return;
    if (isPtyCli) {
      // 恢复会由后端重新 cli:start 并分配新 activePtyId：清空旧令牌附着态，idle/running 后重新申请
      resetCliTerminalState();
    }
    resumeRequestedRef.current = true;
    setResuming(true);
    setStatus('connecting');
    try {
      const { data } = await resumeSession({ variables: { id } });
      if (data?.resumeSession?.success === false) {
        resumeRequestedRef.current = false;
        setStatus('ended');
        setResuming(false);
        toast.error(getErrorMessage(data.resumeSession.error || undefined));
        return;
      }
      // 受理成功即放行只读（服务端成员态可能异步收敛），并 network-only 重拉会话：
      // 恢复后输入框立即可用、只读提示与「继续」入口随状态推进消失。
      resumeRequestedRef.current = false;
      updateResumeClearedReadOnly(true);
      // 恢复后若仍有未发队列内容，队列栏高亮「继续发送 / 清空队列」（PRD 功能点 5）
      if (queuedPrompts.length > 0) setQueueResumeHint(true);
      void refetchSessionRef.current().catch(() => undefined);
    } catch {
      resumeRequestedRef.current = false;
      setStatus('ended');
      setResuming(false);
      toast.error('网络错误，请检查连接。');
    }
  };

  const handleSetMode = async (modeId: string) => {
    if (!id) return;
    setCurrentModeId(modeId);
    await setSessionMode({ variables: { sessionId: id, modeId } });
  };

  const handleSetModel = async (modelId: string) => {
    if (!id) return;
    setCurrentModelId(modelId);
    await setSessionModel({ variables: { sessionId: id, modelId } });
  };

  const handleSetConfigOption = async (configId: string, value: string) => {
    if (!id) return;
    try {
      const { data } = await setSessionConfigOption({ variables: { sessionId: id, configId, value } });
      if (data?.setSessionConfigOption === false) {
        setConfigOptionError({ configId, error: '设置未生效' });
        toast.error('设置配置项失败，请稍后重试');
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to set config option');
      setConfigOptionError({ configId, error: (error as Error).message || '设置失败' });
      toast.error('设置配置项失败，请稍后重试');
    }
  };

  const handleLoadMore = async () => {
    if (!id || !hasMore || loadingMore || messages.length === 0) return;

    setLoadingMore(true);
    try {
      const firstMessageId = messages[0]?.id;
      if (!firstMessageId) {
        setLoadingMore(false);
        return;
      }

      const { data } = await client.query<GetSessionMessagesQuery>({
        query: GET_SESSION_MESSAGES,
        variables: {
          sessionId: id,
          before: firstMessageId,
          limit: 25,
        },
        fetchPolicy: 'network-only',
      });

      if (data?.sessionMessages) {
        const olderMessages = data.sessionMessages;
        if (olderMessages.length < 25) {
          setHasMore(false);
        }

        setMessages(prev => {
          const existingIds = new Set(prev.map(msg => msg.id));
          const newMessages = olderMessages.filter((msg: AcpMessage) => !existingIds.has(msg.id));
          return [...newMessages, ...prev];
        });
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to load more messages');
      toast.error('加载历史消息失败，请重试');
    } finally {
      setLoadingMore(false);
    }
  };

  const isHosted = sessionData?.session?.runtimeKind === 'HOSTED_TOOL_LOOP';
  const sessionController = controllersData?.controllers.find(
    (c) => c.id === sessionData?.session?.controllerId,
  );
  const controllerOnline = sessionController?.status === 'online';
  const sessionControllerId = sessionData?.session?.controllerId ?? '';
  const [refreshedGateways, setRefreshedGateways] = useState<{
    controllerId: string;
    gateways: GatewayData[];
    /** 刷新时 HOME_OVERVIEW 网关签名：后续聚合内容变化即失效本地快照，避免陈旧覆盖 */
    homeSignature: string;
  } | null>(null);
  const homeControllerGateways = (controllerId: string): GatewayData[] =>
    homeOverviewData?.controllers.find((controller) => controller.id === controllerId)?.gateways.gateways ?? [];
  const gatewaySignature = (list: GatewayData[]): string =>
    list
      .map((gateway) => `${gateway.id}:${gateway.name}:${gateway.port}:${gateway.status}`)
      .sort()
      .join('|');
  // HOME_OVERVIEW 网关列表有变化（其他端新建/删除/轮询刷新）时丢弃本地按需刷新快照
  useEffect(() => {
    if (!refreshedGateways || refreshedGateways.controllerId !== sessionControllerId) return;
    const homeGateways = homeControllerGateways(sessionControllerId);
    if (homeGateways.length === 0 && refreshedGateways.gateways.length === 0) return;
    if (!homeOverviewData) return;
    if (gatewaySignature(homeGateways) !== refreshedGateways.homeSignature) {
      setRefreshedGateways(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeOverviewData, refreshedGateways, sessionControllerId]);
  // 活跃端口网关：优先复用 HOME_OVERVIEW 同源聚合（零额外轮询），新建/切换后按需 GET_GATEWAYS 刷新
  const activeGateways: GatewayData[] = useMemo(() => {
    const homeGateways = homeControllerGateways(sessionControllerId);
    const refreshed =
      refreshedGateways?.controllerId === sessionControllerId ? refreshedGateways.gateways : undefined;
    const list = refreshed ?? homeGateways;
    return list.filter((gateway) => gateway.status === 'active');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeOverviewData, refreshedGateways, sessionControllerId]);
  const activeGatewayCount = activeGateways.length;
  const refreshGateways = useCallback(async () => {
    if (!sessionControllerId) return;
    const signatureBefore = gatewaySignature(homeControllerGateways(sessionControllerId));
    try {
      const result = await client.query<GetGatewaysQuery>({
        query: GET_GATEWAYS,
        variables: { controllerId: sessionControllerId },
        fetchPolicy: 'network-only',
      });
      const list = result.data?.gateways.gateways;
      if (Array.isArray(list)) {
        setRefreshedGateways({
          controllerId: sessionControllerId,
          gateways: list,
          homeSignature: signatureBefore,
        });
      }
    } catch (error) {
      logger.error({ err: error, controllerId: sessionControllerId }, 'Failed to refresh gateways');
    }
    if (refetchHomeOverview) {
      try {
        await refetchHomeOverview();
      } catch {
        /* 首页聚合刷新失败不阻断预览侧新网关数据 */
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, homeOverviewData, refetchHomeOverview, sessionControllerId]);
  // 「应用预览」入口：单例页签幂等打开/激活，chat 态按宽度临时分屏（不写偏好）
  const handleOpenAppPreview = useCallback(() => {
    const store = getPreviewStore(id, previewUserId);
    const existing = store.getSnapshot().tabs.find((tab) => tab.kind === 'app');
    if (existing) {
      const targetGateway = existing.controllerId === sessionControllerId
        ? undefined
        : activeGateways[0]?.name ?? null;
      if (existing.controllerId === sessionControllerId) {
        store.openAppPreview({ controllerId: sessionControllerId });
      } else {
        store.openAppPreview({
          controllerId: sessionControllerId,
          gatewayName: targetGateway,
          path: '/',
        });
      }
    } else {
      store.openAppPreview({
        controllerId: sessionControllerId,
        gatewayName: activeGateways[0]?.name ?? null,
        path: '/',
      });
    }
    if (previewStore.getSnapshot().presetId === 'focus') revealPreviewTemporarily();
  }, [id, sessionControllerId, activeGateways, previewStore, revealPreviewTemporarily]);
  const hostedModelLabel = isHosted
    ? (sessionModelName ?? botDefaultModel?.name ?? (resolvedBot ? '默认模型' : null))
    : null;
  const preparingText = sessionPreparing
    ? (sessionPreparingLabel ?? '正在准备 Bot 会话…')
    : null;
  const botHeader = resolvedBot ? (
    <BotSessionControls
      bot={resolvedBot}
      sessionId={id}
      readOnly={workspaceReadOnly}
      onNewSession={onNewSession}
      newSessionStarting={newSessionStarting}
      preparingLabel={preparingText}
    />
  ) : undefined;
  // 只读判定收敛为服务端 readOnlyReason（D5：规则集中后端，前端零规则重复）：
  // 控制器缺失 / 工作目录缺失 / 云容器终态三场景统一由字段 resolver 实时计算。
  const serverReadOnlyReason = sessionData?.session?.readOnlyReason ?? null;
  // 手动「继续」受理成功后，成员状态可能尚未回流：仅对 WORKGROUP_MEMBER_FAILED 本地放行，
  // 服务端一旦给出其他只读原因（归档/销毁等）仍立即生效。
  const readOnlyReason: SessionReadOnlyReason | null =
    resumeClearedReadOnly && serverReadOnlyReason === 'WORKGROUP_MEMBER_FAILED'
      ? null
      : serverReadOnlyReason;
  const readOnly = readOnlyReason != null;
  const sessionReadOnlyReason: string | null = readOnly
    ? '会话只读'
    : status === 'ended'
      ? '会话已结束'
      : workspaceReadOnly
        ? '当前工作区只读'
        : null;
  const previewWriteDisabled = sessionReadOnlyReason != null || takeoverActive;
  const previewWriteDisabledReason = sessionReadOnlyReason
    ? `${sessionReadOnlyReason}，无法插入对话框`
    : takeoverActive
      ? '终端接管中，返回 Chat 后可继续操作，无法插入对话框'
      : undefined;
  const previewNewGatewayDisabledReason = sessionReadOnlyReason
    ? `${sessionReadOnlyReason}，无法新建端口映射`
    : takeoverActive
      ? '终端接管中，返回 Chat 后可继续操作，无法新建端口映射'
      : undefined;
  // 交互式终端能力门控（服务端派生：Controller.ptyAvailable 且已配置 endpoint）
  const ptyAvailable = sessionData?.session?.ptyAvailable === true;

  const cliAttentionActive = sessionData?.session?.cliAttentionActive === true;
  const cliAttentionMessage = sessionData?.session?.cliAttentionMessage ?? null;
  const takeoverUnavailableReason: string | null = takeoverActive
    ? '会话正在终端接管中'
    : readOnly
      ? '会话无写权限'
      : workspaceReadOnly
        ? '当前工作区只读'
        : status !== 'idling'
          ? '仅空闲会话可终端接管'
          : !ptyAvailable
            ? '当前控制器不支持终端能力'
            : sessionController?.ptyFeatures?.tuiAttach === false
              ? '当前控制器不支持终端接管，请升级控制器'
              : sessionData?.session?.tuiAttachAvailable === false
                ? '当前会话暂不可终端接管'
                : null;

  const handleBeginTakeover = useCallback(async () => {
    if (takeoverBusy || takeoverActive || takeoverUnavailableReason) return;
    setTakeoverBusy(true);
    setTakeoverEndError(null);
    try {
      const { data } = await beginTakeoverMutation({ variables: { sessionId: id } });
      const payload = data?.beginSessionTerminalTakeover;
      if (!payload?.ptyToken) {
        toast.error('开启终端接管失败，请重试');
        return;
      }
      setTakeoverToken(payload.ptyToken);
      // 严格互斥：接管开始即关闭已有普通交互式终端（卸载面板 → pty:close 回收）
      const previewStore = getPreviewStore(id, previewUserId);
      for (const tab of previewStore.getSnapshot().tabs) {
        if (tab.kind === 'terminal') previewStore.closeTab(tab.id);
      }
      client.cache.updateQuery<GetSessionQuery>(
        { query: GET_SESSION, variables: { id } },
        (previous) => previous?.session
          ? {
              ...previous,
              session: {
                ...previous.session,
                terminalTakeoverActive: true,
                tuiAttachAvailable: false,
                status: payload.session?.status ?? previous.session.status,
              },
            }
          : previous,
      );
    } catch (error) {
      logger.error({ err: error }, 'Failed to begin terminal takeover');
      toast.error(takeoverBeginErrorMessage(error));
    } finally {
      setTakeoverBusy(false);
    }
  }, [takeoverBusy, takeoverActive, takeoverUnavailableReason, beginTakeoverMutation, id, previewUserId, client.cache]);

  const handleEndTakeover = useCallback(async () => {
    if (takeoverEnding) return;
    setTakeoverEnding(true);
    setTakeoverEndError(null);
    try {
      const { data } = await endTakeoverMutation({ variables: { sessionId: id } });
      const payload = data?.endSessionTerminalTakeover;
      if (!payload) {
        setTakeoverEndError('返回对话失败，请重试');
        return;
      }
      // 契约 §3.4：结束非接管会话时幂等成功返回 { success:false, resumed:false, error:null }
      const idempotentAlreadyEnded = payload.success === false && !payload.error;
      if (payload.success || idempotentAlreadyEnded) {
        setTakeoverToken(null);
        setTakeoverEndError(null);
        if (payload.session?.status) setStatus(payload.session.status);
        client.cache.updateQuery<GetSessionQuery>(
          { query: GET_SESSION, variables: { id } },
          (previous) => previous?.session
            ? {
                ...previous,
                session: {
                  ...previous.session,
                  terminalTakeoverActive: false,
                  tuiAttachAvailable: payload.session?.tuiAttachAvailable ?? previous.session.tuiAttachAvailable ?? false,
                  status: payload.session?.status ?? previous.session.status,
                },
              }
            : previous,
        );
        void refetchSessionRef.current().catch(() => undefined);
        if (payload.success) {
          toast.success(payload.resumed ? '已返回对话并恢复会话' : '已结束终端接管');
        } else {
          toast.info('终端接管已结束');
        }
      } else {
        setTakeoverEndError(takeoverEndErrorMessage(new Error(payload.error ?? '')));
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to end terminal takeover');
      setTakeoverEndError(takeoverEndErrorMessage(error));
    } finally {
      setTakeoverEnding(false);
    }
  }, [takeoverEnding, endTakeoverMutation, id, client.cache]);

  const handleTakeoverTerminalExit = useCallback((event: { reason: string | null }) => {
    // 接管取消/已结束由服务端收口；其余退出（用户退出/崩溃）自动触发结束并恢复
    if (event.reason === 'takeover_cancelled') {
      setTakeoverToken(null);
      void refetchSessionRef.current().catch(() => undefined);
      return;
    }
    void handleEndTakeover();
  }, [handleEndTakeover]);

  const handleTakeoverTerminalError = useCallback((code: string) => {
    if (code === 'TAKEOVER_NOT_ACTIVE') {
      setTakeoverToken(null);
      setTakeoverEndError(null);
      void refetchSessionRef.current().catch(() => undefined);
    }
  }, []);
  const handleApplyPreset = useCallback(
    (presetId: PresetId) => {
      previewStore.applyPreset(presetId);
      if (presetId === 'focus') {
        setLive(false);
        previewStore.setLive(false);
        setTempSplit(false);
        return;
      }
      previewStore.setFocusMode(false);
      setLive(true);
      previewStore.setLive(true);
      setTempSplit(false);
      const snapshot = previewStore.getSnapshot();
      const tabs = snapshot.tabs;
      // 预设后窗格布局固定：paneA 承接评审/应用预览，paneB 承接终端
      const paneAId = snapshot.panes[0]?.id;
      const paneBId = snapshot.panes[1]?.id ?? paneAId;
      if (presetId === 'coding') {
        if (!isHosted && gitStatus?.isGitRepo && !tabs.some((tab) => tab.kind === 'git')) {
          previewStore.openGit(paneAId);
        }
      } else if (presetId === 'review') {
        if (!tabs.some((tab) => tab.kind === 'review') && pendingForSession[0]) {
          previewStore.openReview(pendingForSession[0].id, paneAId);
        }
      } else if (presetId === 'frontend') {
        if (sessionControllerId && !tabs.some((tab) => tab.kind === 'app')) {
          previewStore.openAppPreview({
            controllerId: sessionControllerId,
            gatewayName: activeGateways[0]?.name ?? null,
            path: '/',
            paneId: paneAId,
          });
        }
        if (!isHosted && !isPtyCli && !takeoverActive && ptyAvailable && !tabs.some((tab) => tab.kind === 'terminal') && terminalTabCount < 2) {
          void handleNewTerminal(paneBId);
        }
      }
    },
    [
      activeGateways,
      gitStatus?.isGitRepo,
      handleNewTerminal,
      isHosted,
      isPtyCli,
      pendingForSession,
      previewStore,
      ptyAvailable,
      sessionControllerId,
      takeoverActive,
      terminalTabCount,
    ],
  );

  // 当前会话命令注册表（供全局命令面板打开终端/应用预览，不复制 PTY/网关逻辑）
  useEffect(() => {
    if (isHosted || !sessionData?.session) {
      clearSessionCommands(id);
      return;
    }
    const terminalDisabledReason = readOnly || workspaceReadOnly
      ? '会话只读'
      : isPtyCli
        ? '当前会话不支持终端'
        : takeoverActive
          ? '终端接管中'
          : ptyAvailable !== true
        ? '当前会话控制器不支持终端'
        : terminalTabCount >= 2
          ? '当前会话已达 2 个终端上限'
          : openingTerminal
            ? '终端正在开启'
            : null;
    // 与 SessionHeader 应用预览入口一致：仅控制器存在/在线门控，只读/ended 不阻断打开预览
    const appPreviewDisabledReason = !sessionControllerId
      ? '当前会话无可用控制器'
      : !controllerOnline
        ? '控制器离线'
        : null;
    registerSessionCommands(id, {
      openTerminal: {
        execute: () => {
          void handleOpenTerminal();
        },
        disabledReason: terminalDisabledReason,
      },
      openAppPreview: {
        execute: () => handleOpenAppPreview(),
        disabledReason: appPreviewDisabledReason,
      },
    });
    return () => clearSessionCommands(id);
  }, [
    controllerOnline,
    handleOpenAppPreview,
    handleOpenTerminal,
    id,
    isHosted,
    isPtyCli,
    openingTerminal,
    ptyAvailable,
    readOnly,
    sessionControllerId,
    takeoverActive,
    Boolean(sessionData?.session),
    terminalTabCount,
    workspaceReadOnly,
  ]);

  if (sessionLoading && !sessionData) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
      </div>
    );
  }

  // R2-21：目标会话不存在/无权限/查询失败时给出明确出口，避免落入「空会话+输入框」死页面。
  if (sessionError || !sessionData?.session) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3" role="alert" data-testid="session-load-error">
        <p className="text-sm text-destructive-text">会话不存在或无权访问</p>
        {sessionError?.message && (
          <p className="max-w-md text-xs text-muted-foreground">{sessionError.message}</p>
        )}
        <a href="/" className="rounded-md border border-input px-3 py-1.5 text-sm hover:bg-accent">
          返回首页
        </a>
      </div>
    );
  }

  const handleAuthenticate = async (methodId: string, input?: Record<string, unknown>) => {
      if (!id) return;
      setAuthSubmittingMethodId(methodId);
      setAuthError(null);
      try {
        const { data } = await authenticateAcpSession({
          variables: {
            sessionId: id,
            methodId,
            ...(input !== undefined ? { input } : {}),
          },
        });
        const payload = data?.authenticateAcpSession;
        if (payload?.success) {
          setAuthRequired(false);
          setAuthError(null);
          toast.success('已认证');
        } else {
          setAuthError(payload?.error || '认证失败，请重试');
        }
      } catch (error) {
        logger.error({ err: error }, 'Failed to authenticate ACP session');
        setAuthError((error as Error).message || '认证失败，请重试');
      } finally {
        setAuthSubmittingMethodId(null);
      }
  };

  const handleLogout = async () => {
    if (!id) return;
    setLoggingOut(true);
    try {
      await logoutAcpSession({ variables: { sessionId: id } });
      toast.success('已登出');
      // 登出 = 回到未认证状态：重新展示认证引导（authMethods 保留，可直接再认证）
      setAuthRequired(true);
      setAuthError(null);
    } catch (error) {
      logger.error({ err: error }, 'Failed to logout ACP session');
      toast.error((error as Error).message || '登出失败，请重试');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleExportThread = async () => {
    try {
      // R-1：导出前按 before 游标拉全历史，避免只导出 SSE 首帧已加载的窗口
      const { messages: fullMessages } = await collectFullHistory<AcpMessage>({
        loaded: messages,
        hasMore,
        fetchPage: async (before, limit) => {
          const { data } = await client.query<GetSessionMessagesQuery>({
            query: GET_SESSION_MESSAGES,
            variables: { sessionId: id, before, limit },
            fetchPolicy: 'network-only',
          });
          return (data?.sessionMessages ?? []) as AcpMessage[];
        },
      });

      if (fullMessages !== messages) {
        setMessages((prev) => (fullMessages.length > prev.length ? fullMessages : prev));
        setHasMore(false);
      }

      const markdown = threadToMarkdown(
        fullMessages.map((message) => ({
          direction: message.direction,
          content: message.content,
          createdAt: message.createdAt,
        })),
      );
      const date = new Date().toISOString().slice(0, 10);
      downloadThreadMarkdown(`session-${id}-${date}.md`, markdown);
      toast.success(`已导出对话（共 ${fullMessages.length} 条消息）`);
    } catch (error) {
      logger.error({ err: error }, 'Failed to export thread');
      toast.error('导出失败：无法加载完整历史，请重试');
    }
  };

  const handleForkSession = async () => {
    if (!id || forking) return;
    setForking(true);
    try {
      const { data } = await forkSessionMutation({
        variables: { input: { sessionId: id } },
        // 新分叉会话需即时出现在侧边栏（首页聚合为列表唯一数据源）
        refetchQueries: [{ query: HOME_OVERVIEW }],
      });
      const newSessionId = data?.forkSession?.session?.id;
      if (!newSessionId) return;
      toast.success('已创建分叉会话');
      if (onForked) {
        onForked(newSessionId);
      } else if (typeof window !== 'undefined') {
        window.location.assign(`/sessions/${newSessionId}`);
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to fork session');
      toast.error(getForkErrorMessage(error));
    } finally {
      setForking(false);
    }
  };

  const handleHandoffSession = async (input: HandoffSessionInputData) => {
    if (!id || handoffing) return;
    setHandoffing(true);
    try {
      const { data } = await handoffSessionMutation({
        variables: { input },
        // 新接力会话需即时出现在侧边栏（首页聚合为列表唯一数据源）
        refetchQueries: [{ query: HOME_OVERVIEW }, { query: GET_SESSIONS }],
      });
      const newSessionId = data?.handoffSession?.session?.id;
      if (!newSessionId) return;
      toast.success('已交接到其他 Agent');
      setHandoffOpen(false);
      if (onHandedOff) {
        onHandedOff(newSessionId);
      } else if (typeof window !== 'undefined') {
        window.location.assign(`/sessions/${newSessionId}`);
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to handoff session');
      toast.error(handoffErrorMessage(error));
      throw error;
    } finally {
      setHandoffing(false);
    }
  };

  const handleOpenHandedOffSource = (sourceSessionId: string) => {
    if (onOpenSession) {
      onOpenSession(sourceSessionId);
    } else if (typeof window !== 'undefined') {
      window.location.assign(`/sessions/${sourceSessionId}`);
    }
  };

  /**
   * 顶栏就地改名：平台即时生效，返回 Agent 归一化后的标题（可能被 trim/截断）。
   * 同步失败不阻断平台改名（后端仅告警），因此 syncedToAgent=false 不视为错误。
   */
  const handleRenameTitle = async (title: string): Promise<{ title: string; syncedToAgent: boolean } | null> => {
    if (!id) return null;
    const { data } = await updateSessionTitleMutation({
      variables: { input: { sessionId: id, title } },
      // 侧边栏会话列表唯一数据源为首页聚合（15s 轮询），改名后主动刷新保证即时一致
      refetchQueries: [{ query: HOME_OVERVIEW }, { query: GET_SESSIONS }],
    });
    const payload = data?.updateSessionTitle;
    if (!payload?.session) return null;
    client.cache.updateQuery<GetSessionQuery>(
      { query: GET_SESSION, variables: { id } },
      (previous) => (previous?.session
        ? { ...previous, session: { ...previous.session, title: payload.session.title } }
        : previous),
    );
    // 会话列表即时反映改名（顶栏由 GET_SESSION 收敛，列表由 GET_SESSIONS 收敛）
    client.cache.updateQuery<GetSessionsQuery>(
      { query: GET_SESSIONS },
      (previous) => (previous?.sessions
        ? {
            ...previous,
            sessions: previous.sessions.map((item) => (
              item.id === id ? { ...item, title: payload.session.title } : item
            )),
          }
        : previous),
    );
    return { title: payload.session.title ?? title, syncedToAgent: payload.syncedToAgent };
  };

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col"
      ref={setRootContainerEl}
      data-testid="session-split-root"
      data-split-mode={effectiveSplitMode}
    >
      {/* 标题栏（含协议提示/只读提示）独立占一行 */}
      {protocolMismatch && (
        <div className="flex items-center gap-2 border-b border-warning/10 bg-warning/10 px-4 py-2 text-sm text-warning-text">
          <AlertTriangle className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
          Agent 协议版本不兼容：期望 v{protocolMismatch.expectedVersion}，Agent 返回 v{protocolMismatch.agentVersion}。部分功能可能无法正常工作。
        </div>
      )}
      <SessionHeader
        session={sessionData?.session ? {
          id: sessionData.session.id,
          userId: sessionData.session.userId,
          controllerId: sessionData.session.controllerId,
          controllerName: sessionData.session.controllerName,
          title: sessionData.session.title,
          acpServerType: sessionData.session.acpServerType,
          runtimeKind: sessionData.session.runtimeKind,
          botId: sessionData.session.botId,
          status: sessionData.session.status,
          externalSessionId: sessionData.session.externalSessionId,
          cwd: sessionData.session.cwd,
          worktreePath: ('worktreePath' in sessionData.session ? (sessionData.session as { worktreePath?: string }).worktreePath : null) || null,
          worktreeBranch: ('worktreeBranch' in sessionData.session ? (sessionData.session as { worktreeBranch?: string }).worktreeBranch : null) || null,
          createdAt: sessionData.session.createdAt,
          updatedAt: sessionData.session.updatedAt,
          endedAt: sessionData.session.endedAt,
          archived: sessionData.session.archived,
          authMethods: (sessionData.session.authMethods ?? []) as AuthMethodInfoData[],
        } : null}
        status={status}
        onClose={handleCloseSession}
        onDelete={handleDeleteSession}
        onContinue={isHosted ? undefined : handleContinueClick}
        resuming={isHosted ? false : resuming}
        closing={closing}
        deleting={deleting}
        controllerOnline={isHosted ? true : controllerOnline}
        capabilities={capabilities}
        capabilitySession={sessionData?.session ?? null}
        readOnly={readOnly}
        readOnlyReason={readOnlyReason}
        onExport={handleExportThread}
        onLogout={handleLogout}
        loggingOut={loggingOut}
        authRequired={authRequired}
        authMethods={authMethods}
        authSubmittingMethodId={authSubmittingMethodId}
        authError={authError}
        onAuthenticate={handleAuthenticate}
        onArchiveToggle={isWorkflowNodeSession ? undefined : handleArchiveToggle}
        botHeader={botHeader}
        hosted={isHosted}
        modelLabel={hostedModelLabel}
        mobileBackTo={mobileBackTo}
        archiving={archiving}
        onRenameTitle={readOnly ? undefined : handleRenameTitle}
        onFork={isHosted || readOnly || isWorkflowNodeSession ? undefined : handleForkSession}
        forking={forking}
        forkedFromSessionId={forkedFromSessionId}
        forkedFromTitle={forkedFromTitle}
        onHandoff={isHosted || readOnly || isWorkflowNodeSession || isWorkgroupSession ? undefined : () => setHandoffOpen(true)}
        handoffing={handoffing}
        handedOffFromSessionId={handedOffFromSessionId}
        handedOffFromTitle={handedOffFromTitle}
        onOpenHandedOffFrom={handleOpenHandedOffSource}
        splitMode={splitMode}
        onSplitModeChange={handleSplitModeChange}
        presetId={layoutSnapshot.presetId}
        onApplyPreset={isHosted ? undefined : handleApplyPreset}
        live={live}
        onLiveChange={setLive}
        wideEnoughForHorizontal={allowHorizontal}
        layout={containerLayout.tier}
        denseWide={containerLayout.density === 'dense' && containerLayout.measured}
        wideMeta={containerLayout.measured ? containerLayout.wideMeta : undefined}
        wideStatus={containerLayout.measured ? containerLayout.wideStatus : undefined}
        gitChanges={isHosted ? null : gitStatus}
        onOpenGitChanges={isHosted ? undefined : handleOpenGitChanges}
        reviewRecords={reviewRecords}
        onOpenReviewRecords={() => setReviewRecordsOpen(true)}
        ptyAvailable={isHosted ? undefined : ptyAvailable}
        onOpenTerminal={isHosted ? undefined : handleOpenTerminal}
        terminalOpening={isHosted ? false : openingTerminal}
        activeGatewayCount={isHosted ? 0 : activeGatewayCount}
        onOpenAppPreview={isHosted ? undefined : handleOpenAppPreview}
        protocolMode={protocolMode}
        terminalTakeoverActive={takeoverActive}
        tuiAttachAvailable={sessionData?.session?.tuiAttachAvailable === true}
        takeoverUnavailableReason={isHosted || isPtyCli ? undefined : takeoverUnavailableReason}
        onBeginTakeover={isHosted || isPtyCli ? undefined : () => { void handleBeginTakeover(); }}
        takeoverBusy={takeoverBusy}
        cliAttentionActive={cliAttentionActive}
        cliAttentionMessage={cliAttentionMessage}
        checkpointUnsupported={isPtyCli}
      />
      <ReviewRecordsDialog
        open={reviewRecordsOpen}
        onOpenChange={setReviewRecordsOpen}
        sessionId={id}
        onOpenReview={handleOpenReviewFromRecords}
      />
      {!isHosted && handoffOpen && sessionData?.session && (
        <HandoffSessionDialog
          controllerId={sessionData.session.controllerId ?? ''}
          sourceSessionId={id}
          sourceAcpServerType={sessionData.session.acpServerType ?? ''}
          sourceModeId={sessionData.session.currentModeId}
          sourceModelId={sessionData.session.currentModelId}
          submitting={handoffing}
          onClose={() => {
            if (!handoffing) setHandoffOpen(false);
          }}
          onHandoff={handleHandoffSession}
        />
      )}
      <PendingElicitationBanner sessionId={id} />
      {!isHosted && (
        <HarnessLoginNudge
          controllerId={sessionData?.session?.controllerId}
          acpServerType={sessionData?.session?.acpServerType}
        />
      )}
      {readOnly && readOnlyReason && (
        <div
          className="border-b border-border bg-muted/50 px-4 py-2 text-sm text-muted-foreground"
          data-testid="session-readonly-notice"
          data-readonly-reason={readOnlyReason}
        >
          {readOnlyReason === 'CLOUD_HOST_DESTROYED' ? (
            <span data-testid="cloud-host-readonly-notice">{READ_ONLY_NOTICES[readOnlyReason]}</span>
          ) : (
            READ_ONLY_NOTICES[readOnlyReason]
          )}
        </div>
      )}
      {preparingText && (
        <div
          role="status"
          data-testid="bot-session-preparing"
          className="flex min-w-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning-text"
        >
          <span
            aria-hidden="true"
            className="size-4 shrink-0 rounded-full border-2 border-warning/40 border-t-warning motion-safe:animate-spin"
          />
          <span className="min-w-0 wrap-anywhere">{preparingText}</span>
        </div>
      )}
      {/* 当前会话评审引导条（桌面/移动共用；单条 dismiss 不丢入口） */}
      {nudgeReview && (
        <ReviewNudgeBar
          fileCount={nudgeReview.files?.length ?? 0}
          onView={handleViewNudge}
          onDismiss={() => setDismissedReviewId(nudgeReview.id)}
        />
      )}
      {/* 移动端评审全屏接管：不落入 3:7 分屏，返回会话恢复对话与输入 */}
      {isMobile && mobileReviewId ? (
        <div className="min-h-0 min-w-0 flex-1" data-testid="mobile-review-takeover">
          <MobileReviewView
            reviewId={mobileReviewId}
            sessionId={id}
            onBack={() => setMobileReviewId(null)}
          />
        </div>
      ) : (
      <div
        className={`grid min-h-0 min-w-0 flex-1 ${
          effectiveSplitMode === 'chat'
            ? 'grid-cols-1'
            : effectiveSplitMode === 'horizontal'
              ? 'grid-cols-[4fr_6fr]'
              : 'grid-cols-1 grid-rows-[3fr_7fr]'
        }`}
        style={
          effectiveSplitMode === 'horizontal'
            ? { gridTemplateColumns: `${layoutSnapshot.chatRatio}fr ${1 - layoutSnapshot.chatRatio}fr` }
            : effectiveSplitMode === 'vertical'
              ? { gridTemplateRows: `${layoutSnapshot.chatRatio}fr ${1 - layoutSnapshot.chatRatio}fr` }
              : undefined
        }
        data-testid="session-split-body"
      >
        <div className="flex min-h-0 min-w-0 flex-col">
          {takeoverActive ? (
            <>
              {takeoverToken ? (
                <TerminalTakeoverView
                  sessionId={id}
                  ptyToken={takeoverToken}
                  onEnd={handleEndTakeover}
                  ending={takeoverEnding}
                  endError={takeoverEndError}
                  onRetryEnd={() => { void handleEndTakeover(); }}
                  onTerminalExit={handleTakeoverTerminalExit}
                  onTerminalError={handleTakeoverTerminalError}
                  className="min-h-0 flex-1"
                />
              ) : (
                <div
                  role="status"
                  data-testid="takeover-active-fallback"
                  className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center"
                >
                  <p className="text-sm text-warning-text">正在终端接管中</p>
                  {takeoverEndError && (
                    <p role="alert" className="max-w-md text-xs text-destructive-text wrap-anywhere">
                      {takeoverEndError}
                    </p>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleEndTakeover()}
                    disabled={takeoverEnding}
                    data-testid="takeover-fallback-return"
                  >
                    {takeoverEnding ? '正在返回…' : '返回 Chat'}
                  </Button>
                </div>
              )}
              <InputBox
                sessionId={id}
                onSend={() => undefined}
                disabled={false}
                locked
                hideSend
                lockedReason="终端接管中，返回 Chat 后可继续对话"
                sending={false}
                isWorking={false}
                status={status}
              />
            </>
          ) : isPtyCli ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="pty-cli-view">
              <div className="min-h-0 min-w-0 flex-1">
                {cliToken ? (
                  <InteractiveTerminalPanel
                    sessionId={id}
                    ptyId={cliToken.ptyId}
                    token={cliToken.token}
                    endpoint={cliToken.endpoint}
                    cwd={cliToken.cwd}
                    launchMode="PTY_CLI"
                    attach={cliToken.attach}
                    onRequestToken={requestCliPtyToken}
                    tokenRequestError={cliTokenError}
                    onExit={() => { /* 输出与退出态保留在当前面板，会话状态由 SSE 收敛 */ }}
                    onConnectionReady={setCliTerminalHandle}
                  />
                ) : (
                  <div
                    className="flex h-full min-h-0 min-w-0 flex-col items-center justify-center gap-3 p-4 text-center"
                    data-testid="pty-cli-starting"
                    role="status"
                  >
                    {cliTokenError ? (
                      <>
                        <p role="alert" className="max-w-md text-sm text-destructive-text wrap-anywhere">
                          {cliTokenError}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setCliTokenError(null);
                            cliPermanentErrorRef.current = false;
                            setCliRetryTick((tick) => tick + 1);
                          }}
                          data-testid="pty-cli-retry"
                        >
                          重试连接
                        </Button>
                      </>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {status === 'ended' ? '终端会话已结束' : '终端会话启动中…'}
                      </p>
                    )}
                  </div>
                )}
              </div>
              {!readOnly && (
                <QuickPromptBar
                  sessionId={id}
                  connected={Boolean(cliTerminalHandle?.connected)}
                  disabledReason={
                    status === 'ended'
                      ? '终端会话已结束'
                      : sessionData?.session?.ptyAvailable === false
                        ? '当前控制器不支持终端能力'
                        : sessionController?.ptyFeatures?.ptyCliHook === false
                          ? '当前控制器不支持终端 CLI 托管，请升级控制器'
                          : !cliToken
                            ? '终端会话启动中，连接就绪后可发送'
                            : null
                  }
                  onSend={(payload) => {
                    if (!cliTerminalHandle?.connected) return false;
                    cliTerminalHandle.sendInput(payload);
                    return true;
                  }}
                />
              )}
            </div>
          ) : (
          <>
          <TerminalStreamContext.Provider
            value={{
              terminals: terminalStream.terminals,
              getBuffer: terminalStream.getBuffer,
              onCancel: readOnly ? undefined : terminalStream.cancelTerminal,
              canceling: terminalStream.canceling,
              cancelErrors: terminalStream.cancelErrors,
            }}
          >
            <MessageList
              messages={messages}
              plans={plans}
              interactions={interactions}
              onInteractionResponded={() => void refetchInteractions()}
              subagentNodes={subagents}
              currentSubagentId={null}
              onSubagentDrilldown={openSubagent}
              onOpenSubagentTree={openSubagentTree}
              onInteractionOpenSubagent={openSubagent}
              sseLoading={sseLoading}
              sseError={sseError}
              hasMore={hasMore}
              onLoadMore={handleLoadMore}
              loadingMore={loadingMore}
              onRevertTurn={readOnly || isHosted ? undefined : handleRevertTurn}
            />
          </TerminalStreamContext.Provider>
          <QueuedPromptBar
            prompts={queuedPrompts}
            error={queueError}
            resumeHint={queueResumeHint}
            busy={queueBusy}
            readOnly={readOnly}
            onEdit={setEditingQueuePrompt}
            onRemove={handleRemoveQueuedPrompt}
            onSteer={handleSteerQueuedPrompt}
            onContinue={handleContinueQueue}
            onClear={handleClearQueue}
            onDismissError={clearQueueError}
          />
          {!readOnly && (
            <InputBox
              sessionId={id}
              onSend={handleSendMessage}
              onEnqueue={handleEnqueue}
              onSteer={handleSteer}
              onStop={handleCancelGeneration}
              disabled={status !== 'idling' && status !== 'running'}
              sending={sending}
              isWorking={isWorking}
              modes={isHosted ? [] : modes}
              currentModeId={isHosted ? null : currentModeId}
              onSetMode={isHosted ? undefined : handleSetMode}
              status={status}
              availableModels={isHosted ? [] : availableModels}
              currentModelId={isHosted ? null : currentModelId}
              onSetModel={isHosted ? undefined : handleSetModel}
              availableCommands={isHosted ? [] : availableCommands}
              configOptions={isHosted ? [] : configOptions}
              onSetConfigOption={isHosted ? undefined : handleSetConfigOption}
              configOptionError={configOptionError}
              capabilities={capabilities}
            />
          )}
          </>
          )}
        </div>
        {/* 预览列常驻挂载（chat 态仅隐藏）：折叠分屏不得卸载终端/回收 PTY，展开即恢复 */}
        <div
          className={`flex h-full min-h-0 min-w-0 flex-col border-border ${
            effectiveSplitMode === 'chat'
              ? 'hidden'
              : effectiveSplitMode === 'horizontal'
                ? 'border-l'
                : 'border-t'
          }`}
          data-testid="session-preview-column"
          data-collapsed={effectiveSplitMode === 'chat'}
        >
          {isMobile ? (
            <PreviewPane
              sessionId={id}
              onAnnotation={handleAnnotation}
              reviewStatuses={reviewStatuses}
              onReviewStatusChange={handleReviewStatusChange}
              onBackToSession={handleBackToSessionFromReview}
              readOnly={isGitWriteDisabled(readOnly, status) || workspaceReadOnly}
              readOnlyReason={readOnlyReason}
              sessionStatus={status}
              sessionControllerId={sessionData?.session?.controllerId ?? null}
              sessionWorkingDirectoryId={sessionData?.session?.workingDirectoryId ?? null}
              gitStatus={isHosted ? null : gitStatus}
              gitStatusLoading={!isHosted && gitStatusLoading && !gitStatus}
              gitStatusError={isHosted ? null : gitStatusError}
              onRefreshGitStatus={isHosted ? undefined : () => {
                if (refetchGitStatus) void refetchGitStatus();
              }}
              terminalAccess={isHosted || isPtyCli || takeoverActive ? undefined : getTerminalAccess}
              onNewTerminal={isHosted || isPtyCli || takeoverActive ? undefined : handleNewTerminal}
              terminalLimitReached={terminalTabCount >= 2}
              onTerminalPtyIdChange={isHosted || isPtyCli || takeoverActive ? undefined : (tabId, nextPtyId) => getPreviewStore(id, previewUserId).updateTerminalPtyId(tabId, nextPtyId)}
              controllerId={sessionControllerId}
              controllerOnline={controllerOnline}
              activeGateways={isHosted ? [] : activeGateways}
              gatewaysLoading={!isHosted && homeOverviewLoading && !homeOverviewData && activeGateways.length === 0}
              onGatewaysChanged={refreshGateways}
              imageBlocked={imageBlocked}
              insertDisabled={previewWriteDisabled}
              insertDisabledReason={previewWriteDisabledReason}
              newGatewayDisabledReason={previewNewGatewayDisabledReason}
              hosted={isHosted}
              checkpointUnsupported={isPtyCli}
            />
          ) : (
            <Workbench
              sessionId={id}
              userId={previewUserId}
              onApplyPreset={isHosted ? undefined : handleApplyPreset}
              onAnnotation={handleAnnotation}
              reviewStatuses={reviewStatuses}
              onReviewStatusChange={handleReviewStatusChange}
              onBackToSession={handleBackToSessionFromReview}
              readOnly={isGitWriteDisabled(readOnly, status) || workspaceReadOnly}
              readOnlyReason={readOnlyReason}
              sessionStatus={status}
              sessionControllerId={sessionData?.session?.controllerId ?? null}
              sessionWorkingDirectoryId={sessionData?.session?.workingDirectoryId ?? null}
              gitStatus={isHosted ? null : gitStatus}
              gitStatusLoading={!isHosted && gitStatusLoading && !gitStatus}
              gitStatusError={isHosted ? null : gitStatusError}
              onRefreshGitStatus={isHosted ? undefined : () => {
                if (refetchGitStatus) void refetchGitStatus();
              }}
              terminalAccess={isHosted || isPtyCli || takeoverActive ? undefined : getTerminalAccess}
              onNewTerminal={isHosted || isPtyCli || takeoverActive ? undefined : handleNewTerminal}
              terminalLimitReached={terminalTabCount >= 2}
              onTerminalPtyIdChange={isHosted || isPtyCli || takeoverActive ? undefined : (tabId, nextPtyId) => getPreviewStore(id, previewUserId).updateTerminalPtyId(tabId, nextPtyId)}
              controllerId={sessionControllerId}
              controllerOnline={controllerOnline}
              activeGateways={isHosted ? [] : activeGateways}
              gatewaysLoading={!isHosted && homeOverviewLoading && !homeOverviewData && activeGateways.length === 0}
              onGatewaysChanged={refreshGateways}
              imageBlocked={imageBlocked}
              insertDisabled={previewWriteDisabled}
              insertDisabledReason={previewWriteDisabledReason}
              newGatewayDisabledReason={previewNewGatewayDisabledReason}
              hosted={isHosted}
              checkpointUnsupported={isPtyCli}
            />
          )}
        </div>
      </div>
      )}
      <SubagentDrilldownPanel
        sessionId={id}
        nodes={subagents}
        open={subagentDrawerOpen}
        onOpenChange={setSubagentDrawerOpen}
        activeSubagentId={activeSubagentId}
        onActiveChange={setActiveSubagentId}
        liveMessages={subagentMessageMap}
      />
      <ResumeConfirmDialog
        open={resumeConfirmOpen}
        onOpenChange={setResumeConfirmOpen}
        onConfirm={handleConfirmResume}
        isWorkflowNode={isWorkflowNodeSession}
      />
      <RevertConfirmDialog
        open={revertTarget !== null}
        onOpenChange={(open) => { if (!open) setRevertTarget(null); }}
        sessionId={id}
        checkpointId={revertTarget?.checkpointId ?? null}
        onConfirm={handleConfirmRevert}
        submitting={revertSubmitting}
      />
      <QueuedPromptEditDialog
        open={editingQueuePrompt !== null}
        sessionId={id}
        prompt={editingQueuePrompt}
        onOpenChange={(open) => { if (!open) setEditingQueuePrompt(null); }}
        onSave={handleSaveQueuedPrompt}
      />
    </div>
  );
}
