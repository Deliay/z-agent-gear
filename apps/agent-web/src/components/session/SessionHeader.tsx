import { useState, type ReactNode } from 'react';
import { STATUS_LABELS, getStatusDotColor } from './status-colors';
import { useIsMobile } from '../../hooks/useIsMobile';
import MobileBackButton from '../MobileBackButton';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuPopup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu';
import {
  AppWindow, GitBranch, GitFork, Info, Loader2, Download, Archive, ArchiveRestore,
  MessageSquare, Columns2, Rows2, Activity, MoreHorizontalIcon, Play, Trash2, X,
  ChevronDown, LogOut, Wrench, SquareTerminal, ArrowLeftRight, Code2, MonitorPlay,
  FileCheck2, Focus, Server,
} from 'lucide-react';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Popover, PopoverTrigger, PopoverContent } from '../ui/popover';
import { AgentCapabilityPanel } from './AgentCapabilityPanel';
import SessionAuthPopover, { SessionAuthStatusBadge } from './SessionAuthPopover';
import SessionHeaderMenu from './SessionHeaderMenu';
import SessionEnvInfoContent from './SessionEnvInfoContent';
import SessionEnvInfoDialog from './SessionEnvInfoDialog';
import { AGENT_FEATURE_ORDER } from '../../constants/agentFeatures';
import type { AgentCapabilitiesController } from '../../hooks/useAgentCapabilities';
import type { SessionData, AuthMethodInfoData, SessionReadOnlyReason, HarnessProtocolModeValue } from '../../graphql/types';
import { harnessLabel } from '../../lib/harness-labels';
import { cn } from '../../lib/utils';
import type { SplitMode } from '../../lib/split-prefs';
import type { PresetId } from '../../lib/workbench-layout';
import { resolveLayoutMetrics, type LayoutTier, type WideMetaMode, type WideStatusMode } from '../../lib/container-layout';
import {
  canInlineAttentionMessage,
  resolveSessionHeaderActions,
  type HeaderActionId,
} from '../../lib/session-header-actions';

interface Session {
  id: string;
  userId: string;
  controllerId: string | null;
  controllerName: string | null;
  /** 会话标题（契约 Session.title；缺失时回退控制器名/「会话」） */
  title?: string | null;
  acpServerType: string | null;
  /** 运行时类型（托管会话隐藏控制器专属入口） */
  runtimeKind?: 'ACP_CONTROLLER' | 'HOSTED_TOOL_LOOP' | null;
  botId?: string | null;
  status: string;
  externalSessionId: string | null;
  cwd: string | null;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  /** 归档状态（true=已归档，展示「已归档」徽标并把入口切换为「取消归档」） */
  archived?: boolean;
  /** Agent 声明的认证方式（非空才展示「登出」入口，D9） */
  authMethods?: AuthMethodInfoData[] | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

interface SessionHeaderProps {
  session: Session | null;
  status: string;
  onClose: () => void;
  onDelete: () => void;
  onContinue?: () => void;
  resuming?: boolean;
  closing?: boolean;
  deleting?: boolean;
  controllerOnline?: boolean;
  /** 会话能力门控（缺省 = 未知能力，全部放行） */
  capabilities?: AgentCapabilitiesController;
  /** 能力面板数据源（完整 Session，含快照与 features） */
  capabilitySession?: SessionData | null;
  /** 统一只读（readOnlyReason 非空）：隐藏「继续」/恢复入口（WORKGROUP_MEMBER_FAILED 例外放行） */
  readOnly?: boolean;
  /** 只读原因（服务端权威判定）：WORKGROUP_MEMBER_FAILED 时仍允许「继续」 */
  readOnlyReason?: SessionReadOnlyReason | null;
  /** 导出对话为 Markdown */
  onExport?: () => void;
  /** 归档/取消归档；不传则不渲染入口（工作流节点会话由上层不传） */
  onArchiveToggle?: () => void;
  /** 归档/取消归档进行中（按钮禁用） */
  archiving?: boolean;
  /** ACP 登出（二次确认后由上层执行 mutation 与 toast）；不传则不渲染入口 */
  onLogout?: () => void | Promise<void>;
  /** 登出进行中（按钮禁用） */
  loggingOut?: boolean;
  /** 当前是否未登录（「未登录」/「已认证」持久状态展示；仅 authMethods 非空时渲染） */
  authRequired?: boolean;
  /** 认证方式（上层会话级 state；优先于 session.authMethods，保证 SSE 增量即时生效） */
  authMethods?: AuthMethodInfoData[] | null;
  /** 进行中的认证方式 id（浮层内按钮禁用） */
  authSubmittingMethodId?: string | null;
  /** 上次认证失败原因（浮层内原样展示可重试） */
  authError?: string | null;
  /** 发起认证（浮层内 SessionAuthCard 回调） */
  onAuthenticate?: (methodId: string, input?: Record<string, unknown>) => void;
  /** 分屏布局模式（chat/horizontal/vertical；偏好按会话记忆） */
  splitMode?: SplitMode;
  onSplitModeChange?: (mode: SplitMode) => void;
  /** 当前布局预设（编码/前端调试/Review/专注对话） */
  presetId?: PresetId | null;
  /** 应用布局预设（保留既有标签，不丢标签） */
  onApplyPreset?: (presetId: PresetId) => void;
  /** 实况跟随开关（仅非 chat 渲染） */
  live?: boolean;
  onLiveChange?: (live: boolean) => void;
  /** 宽度门控：不足 1024px 隐藏「左右分栏」入口 */
  wideEnoughForHorizontal?: boolean;
  /** 容器档位：由 SessionView 容器测量传入；未传时按视口宽度回退 */
  layout?: LayoutTier;
  /** wide 紧边界密度兜底（省略默认 false；仅真实容器实测 density=dense 时由上层传入） */
  denseWide?: boolean;
  /** wide 档次要元信息内联级别（省略默认 full；空间不足时由上层按容器实测传入将低优先级元信息收纳进更多菜单） */
  wideMeta?: WideMetaMode;
  /** wide 档次要状态徽标（已归档/终端接管中）展示方式（省略默认 inline；紧/中宽档收起进更多菜单） */
  wideStatus?: WideStatusMode;
  /** 会话所属控制器是否支持交互式 PTY 终端（false 置灰） */
  ptyAvailable?: boolean;
  /** 打开交互式终端（缺省不渲染入口） */
  onOpenTerminal?: () => void;
  /** 终端令牌申请中 */
  terminalOpening?: boolean;
  /** 所属工作目录名称（契约未下发时以路径末段兜底） */
  workingDirectoryName?: string | null;
  /** 顶栏就地改名（返回 Agent 归一化后的标题；不传则不渲染编辑入口） */
  onRenameTitle?: (title: string) => Promise<{ title: string; syncedToAgent: boolean } | null>;
  /** 分叉会话（能力门控由本组件按 session.fork 判定；不传则不渲染入口） */
  onFork?: () => void | Promise<void>;
  /** 分叉进行中（按钮禁用） */
  forking?: boolean;
  /** 分叉来源会话 id（分叉会话才有；用于展示「分叉自 …」） */
  forkedFromSessionId?: string | null;
  /** 分叉来源会话标题（源会话不可读时为 null，降级为「分叉自 会话」） */
  forkedFromTitle?: string | null;
  /** 交接到其他 Agent（能力不设门控；不传则不渲染入口） */
  onHandoff?: () => void;
  /** 交接配置弹窗提交中（入口禁用防重） */
  handoffing?: boolean;
  /** 接力来源会话 id（跨 Harness 接力会话才有；用于展示「接力自 …」） */
  handedOffFromSessionId?: string | null;
  /** 接力来源会话标题（源会话不可读时为 null，降级为「接力自 会话」） */
  handedOffFromTitle?: string | null;
  /** 点击「接力自 …」徽章回跳源会话 */
  onOpenHandedOffFrom?: (sessionId: string) => void;
  /** 会话 Git 状态摘要（非 Git 会话入口隐藏；totalCount 为角标口径） */
  gitChanges?: { isGitRepo: boolean; totalCount: number } | null;
  /** 打开/激活「Git 变更」预览页签 */
  onOpenGitChanges?: () => void;
  /**
   * 会话评审记录入口（#757）：`hasAny=false` 不渲染；`pending` 为待审查数徽标。
   * 待审清零后入口仍在（历史评审始终可达）。
   */
  reviewRecords?: { pending: number; hasAny: boolean } | null;
  /** 打开「评审记录」弹层 */
  onOpenReviewRecords?: () => void;
  /** 当前控制器活跃端口网关数量（应用预览按钮角标；0 不展示角标） */
  activeGatewayCount?: number;
  /** 打开/激活分屏「应用预览」页签 */
  onOpenAppPreview?: () => void;
  /** Bot 对话顶栏扩展槽（BotSessionControls） */
  botHeader?: ReactNode;
  /** 服务端托管会话：隐藏控制器专属入口（终端/Git/分叉/交接/继续/控制器环境） */
  hosted?: boolean;
  /** 托管会话保留的模型信息展示（当前/默认模型名） */
  modelLabel?: string | null;
  /** 移动端返回按钮目标（默认 /sessions；Bot 对话传 /bots） */
  mobileBackTo?: string;
  /** 会话运行形态（缺省 ACP；PTY_CLI 隐藏终端/接管入口） */
  protocolMode?: HarnessProtocolModeValue;
  /** 轨道 A：当前是否处于终端接管中 */
  terminalTakeoverActive?: boolean;
  /** 轨道 A：服务端派生的是否可发起接管 */
  tuiAttachAvailable?: boolean;
  /** 轨道 A：接管入口不可用原因（只读/能力/配置/状态） */
  takeoverUnavailableReason?: string | null;
  /** 轨道 A：发起终端接管 */
  onBeginTakeover?: () => void;
  /** 轨道 A：接管发起中 */
  takeoverBusy?: boolean;
  /** 轨道 B：终端 CLI 是否需要关注 */
  cliAttentionActive?: boolean;
  /** 轨道 B：需要关注摘要 */
  cliAttentionMessage?: string | null;
  /** 轨道 B：终端 CLI 会话保留轮次快照入口（仅空态说明，不提供快照/回滚） */
  checkpointUnsupported?: boolean;
}

const TITLE_MAX_LENGTH = 200;
const PRESETS: Array<{ id: PresetId; label: string; icon: typeof Code2 }> = [
  { id: 'coding', label: '编码', icon: Code2 },
  { id: 'frontend', label: '前端调试', icon: MonitorPlay },
  { id: 'review', label: 'Review', icon: FileCheck2 },
  { id: 'focus', label: '专注对话', icon: Focus },
];

export default function SessionHeader({
  session, status, onClose, onDelete, onContinue, resuming, closing, deleting,
  controllerOnline, capabilities, capabilitySession, readOnly, readOnlyReason, onExport,
  onArchiveToggle, archiving, onLogout, loggingOut, authRequired, authMethods,
  authSubmittingMethodId, authError, onAuthenticate, splitMode, onSplitModeChange, presetId,
  onApplyPreset, live, onLiveChange, wideEnoughForHorizontal, layout, denseWide = false, wideMeta = 'full', wideStatus = 'inline',
  onRenameTitle, onFork, forking, forkedFromSessionId, forkedFromTitle, onHandoff, handoffing,
  handedOffFromSessionId, handedOffFromTitle, onOpenHandedOffFrom, gitChanges, onOpenGitChanges,
  reviewRecords, onOpenReviewRecords, activeGatewayCount = 0, onOpenAppPreview, ptyAvailable,
  onOpenTerminal, terminalOpening, botHeader, hosted, modelLabel, mobileBackTo = '/sessions',
  protocolMode = 'ACP', terminalTakeoverActive = false, tuiAttachAvailable = false,
  takeoverUnavailableReason, onBeginTakeover, takeoverBusy = false, cliAttentionActive = false,
  cliAttentionMessage, checkpointUnsupported = false,
}: SessionHeaderProps) {
  const isMobile = useIsMobile();
  const isHosted = hosted || session?.runtimeKind === 'HOSTED_TOOL_LOOP';
  const [capabilityOpen, setCapabilityOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [checkpointEmptyOpen, setCheckpointEmptyOpen] = useState(false);
  const [savingTitle, setSavingTitle] = useState(false);
  const [overflowMenuOpen, setOverflowMenuOpen] = useState(false);
  const [envInfoOpen, setEnvInfoOpen] = useState(false);

  const fallbackWidth = typeof window === 'undefined' ? 1024 : window.innerWidth;
  const fallbackMetrics = resolveLayoutMetrics(fallbackWidth);
  const effectiveLayout: LayoutTier = layout ?? fallbackMetrics.tier;
  const isDenseWide = effectiveLayout === 'wide' && Boolean(denseWide);
  const canHorizontal = effectiveLayout === 'wide' && wideEnoughForHorizontal !== false;
  const showWideAttention = effectiveLayout !== 'wide' || wideMeta !== 'minimal';
  const showWideSources = effectiveLayout !== 'wide' || wideMeta === 'full';
  const wideStatusInline = effectiveLayout !== 'wide' || wideStatus === 'inline';

  const titleText = session?.title || session?.controllerName || '会话';
  // 分叉入口严格按能力快照门控：有快照且 session.fork 明确 unsupported 时隐藏（缺快照放行）
  const showFork = !isHosted && Boolean(onFork) && !(capabilities?.isBlocked('session.fork') ?? false);
  // 交接入口独立于 fork 能力位：目标可用性由弹窗按 acpCapabilities 实时过滤。
  const showHandoff = !isHosted && Boolean(onHandoff);
  // 「登出」入口与认证状态徽标仅对声明过认证方式的 Agent 工具展示
  const effectiveAuthMethods = authMethods ?? session?.authMethods ?? [];
  const hasAuthMethods = effectiveAuthMethods.length > 0;
  const showLogout = Boolean(onLogout) && hasAuthMethods;

  const continueBlocked = (capabilities?.isBlocked('session.resume') ?? false)
    && (capabilities?.isBlocked('session.load') ?? false);
  const continueDisabled = resuming || !controllerOnline || continueBlocked;

  // 移动端不展示多窗格拆分/预设编排入口
  const showSplitOptions = Boolean(onSplitModeChange && splitMode) && !isMobile;
  const isPtyCli = protocolMode === 'PTY_CLI';
  const showTerminal = !isHosted && !isPtyCli && !terminalTakeoverActive && (Boolean(onOpenTerminal) || ptyAvailable !== undefined);
  const showTakeover = !isHosted && !isPtyCli && !terminalTakeoverActive && Boolean(onBeginTakeover);
  const takeoverDisabledReason = readOnly
    ? '会话无写权限'
    : takeoverUnavailableReason
      ? takeoverUnavailableReason
      : tuiAttachAvailable
        ? null
        : '当前会话暂不可终端接管';
  const takeoverDisabled = Boolean(takeoverDisabledReason) || takeoverBusy;
  const terminalDisabledReason = readOnly
    ? '会话无写权限'
    : ptyAvailable === false
      ? '当前控制器不支持交互式终端'
      : null;
  const terminalDisabled = Boolean(terminalDisabledReason) || Boolean(terminalOpening);
  const showClose = status !== 'ended' && status !== 'creating' && status !== 'disconnected' && !resuming;
  const allowContinueWhileReadOnly = readOnlyReason === 'WORKGROUP_MEMBER_FAILED';
  const isPositiveStatus = status === 'running' || status === 'idling';
  const continueAvailable =
    status === 'ended' ||
    status === 'disconnected' ||
    (allowContinueWhileReadOnly && !isPositiveStatus);
  const showContinue =
    !isHosted && (continueAvailable || Boolean(resuming)) && (!readOnly || allowContinueWhileReadOnly);
  const statusLabel = cliAttentionActive ? '需要关注' : (STATUS_LABELS[status] ?? status);
  const branchLabel = session?.worktreeBranch ?? null;
  const capabilityCount = capabilities?.hasSnapshot
    ? AGENT_FEATURE_ORDER.filter((featureId) => capabilities.status(featureId) !== 'unsupported').length
    : 0;
  const showGitChanges = !isHosted && Boolean(onOpenGitChanges) && Boolean(gitChanges?.isGitRepo);
  const showReviewRecords = Boolean(onOpenReviewRecords) && Boolean(reviewRecords?.hasAny);
  const reviewPendingCount = reviewRecords?.pending ?? 0;
  const gitChangeCount = gitChanges?.totalCount ?? 0;
  const showAppPreview = Boolean(onOpenAppPreview);
  const appPreviewDisabledReason = !session?.controllerId
    ? '当前会话无可用控制器'
    : controllerOnline === false
      ? '控制器离线'
      : null;
  const appPreviewDisabled = Boolean(appPreviewDisabledReason);
  const appPreviewBadgeCount = activeGatewayCount > 0 ? activeGatewayCount : 0;
  const showModelBadge = isHosted && Boolean(modelLabel);
  const hasEnvInfo = !isHosted && Boolean(
    session?.controllerName ||
    session?.acpServerType ||
    session?.cwd ||
    session?.worktreePath ||
    session?.worktreeBranch ||
    session?.createdAt,
  );
  const attentionMessage = cliAttentionActive && Boolean(cliAttentionMessage);
  const attentionCanInline = canInlineAttentionMessage(cliAttentionMessage);
  const hasBranch = Boolean(branchLabel) && !isMobile && !isHosted;

  const actions = resolveSessionHeaderActions({
    layout: effectiveLayout,
    isMobile,
    hasEnvInfo,
    showAuthMethods: hasAuthMethods,
    authRequired: Boolean(authRequired),
    showModelBadge,
    cliAttentionMessage: attentionMessage,
    cliAttentionMessageCanInline: attentionCanInline,
    showArchived: Boolean(session?.archived),
    showForkedFrom: Boolean(forkedFromSessionId),
    showHandedOffFrom: Boolean(handedOffFromSessionId),
    showContinue,
    showTakeover,
    showTerminal,
    showAppPreview,
    checkpointUnsupported,
    showGitChanges,
    showReviewRecords,
    showFork,
    showHandoff,
    showExport: Boolean(onExport),
    showArchive: Boolean(onArchiveToggle),
    showLogout,
    showClose,
    showDelete: true,
    showSplitOptions,
    showLiveToggle: splitMode !== 'chat' && Boolean(onLiveChange),
  });
  const headerActions = actions.header;
  const wideAttentionInline = effectiveLayout === 'wide'
    && showWideAttention
    && headerActions.attentionMessage
    && attentionCanInline;
  const attentionInline = effectiveLayout === 'wide'
    ? wideAttentionInline
    : headerActions.attentionMessage && attentionCanInline;
  const wideMenuAttention = effectiveLayout === 'wide'
    && headerActions.attentionMessage
    && Boolean(cliAttentionMessage)
    && !wideAttentionInline;
  const wideMenuArchived = effectiveLayout === 'wide'
    && Boolean(headerActions.archivedBadge && session?.archived)
    && !wideStatusInline;
  const wideMenuTakeoverActive = effectiveLayout === 'wide'
    && terminalTakeoverActive
    && !wideStatusInline;
  const wideMenuForkedFrom = effectiveLayout === 'wide' && !showWideSources
    && headerActions.forkedFrom && Boolean(forkedFromSessionId);
  const wideMenuHandedOffFrom = effectiveLayout === 'wide' && !showWideSources
    && headerActions.handedOffFrom && Boolean(handedOffFromSessionId);
  const wideMenuHasMeta = wideMenuAttention || wideMenuArchived || wideMenuTakeoverActive
    || wideMenuForkedFrom || wideMenuHandedOffFrom;

  const startTitleEdit = () => {
    if (!onRenameTitle) return;
    setTitleDraft(titleText);
    setTitleError(null);
    setEditingTitle(true);
  };

  const cancelTitleEdit = () => {
    setEditingTitle(false);
    setTitleError(null);
  };

  const submitTitleEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!onRenameTitle) return;
    const next = titleDraft.trim();
    if (!next) {
      setTitleError('标题不能为空');
      return;
    }
    if (next.length > TITLE_MAX_LENGTH) {
      setTitleError(`标题不能超过 ${TITLE_MAX_LENGTH} 个字符`);
      return;
    }
    setSavingTitle(true);
    setTitleError(null);
    try {
      const result = await onRenameTitle(next);
      if (!result) {
        setTitleError('改名失败，请重试');
        return;
      }
      setEditingTitle(false);
    } catch (error) {
      setTitleError((error as Error).message || '改名失败，请重试');
    } finally {
      setSavingTitle(false);
    }
  };

  const closeMenuAnd = (callback?: () => void) => {
    setOverflowMenuOpen(false);
    callback?.();
  };

  const renderOverflowEntry = (id: HeaderActionId) => {
    switch (id) {
      case 'continue':
        return (
          <DropdownMenuItem
            data-testid="overflow-continue"
            onClick={() => onContinue?.()}
            disabled={continueDisabled}
            title={continueBlocked ? '当前 Agent 不支持会话恢复' : (!controllerOnline ? '控制器离线' : undefined)}
            className="font-medium text-primary data-highlighted:bg-primary/10 data-highlighted:text-primary"
          >
            {resuming ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            {resuming ? '继续中...' : '继续'}
          </DropdownMenuItem>
        );
      case 'env-info':
        return (
          <DropdownMenuItem
            data-testid="overflow-env-info"
            onClick={() => closeMenuAnd(() => setEnvInfoOpen(true))}
          >
            <Server className="size-4" />
            环境信息
          </DropdownMenuItem>
        );
      case 'forked-from':
        return (
          <DropdownMenuItem
            data-testid="overflow-forked-from"
            disabled
            title={forkedFromTitle ?? undefined}
            className="cursor-default"
          >
            <GitFork className="size-4" />
            <span className="min-w-0 truncate">分叉自 {forkedFromTitle || '会话'}</span>
          </DropdownMenuItem>
        );
      case 'handed-off-from':
        return (
          <DropdownMenuItem
            data-testid="overflow-handed-off-from"
            title={handedOffFromTitle ?? undefined}
            onClick={() => handedOffFromSessionId && onOpenHandedOffFrom?.(handedOffFromSessionId)}
          >
            <ArrowLeftRight className="size-4" />
            <span className="min-w-0 truncate">接力自 {handedOffFromTitle || '会话'}</span>
          </DropdownMenuItem>
        );
      case 'auth-status':
        return (
          <DropdownMenuItem data-testid="overflow-auth-status" disabled className="cursor-default">
            <SessionAuthStatusBadge testId="overflow-auth-status-badge" />
          </DropdownMenuItem>
        );
      case 'archived':
        return (
          <DropdownMenuItem data-testid="overflow-archived" disabled className="cursor-default">
            <Archive className="size-4" />
            已归档
          </DropdownMenuItem>
        );
      case 'takeover-active':
        return (
          <DropdownMenuItem data-testid="overflow-takeover-active" disabled className="cursor-default">
            <SquareTerminal className="size-4" />
            终端接管中
          </DropdownMenuItem>
        );
      case 'cli-attention':
        return (
          <DropdownMenuItem
            data-testid="overflow-cli-attention"
            disabled
            title={cliAttentionMessage ?? undefined}
            className="cursor-default items-start whitespace-normal"
          >
            <Info className="size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">{cliAttentionMessage}</span>
          </DropdownMenuItem>
        );
      case 'model-badge':
        return (
          <DropdownMenuItem
            data-testid="overflow-model-badge"
            disabled
            title={modelLabel ? `当前模型：${modelLabel}` : undefined}
            className="cursor-default"
          >
            <span className="min-w-0 truncate">当前模型：{modelLabel}</span>
          </DropdownMenuItem>
        );
      case 'takeover':
        return (
          <DropdownMenuItem
            data-testid="overflow-terminal-takeover"
            onClick={() => {
              if (takeoverDisabled) return;
              onBeginTakeover?.();
            }}
            disabled={takeoverDisabled}
            title={takeoverDisabledReason ?? '在终端接管（TUI）'}
          >
            {takeoverBusy ? <Loader2 className="size-4 animate-spin" /> : <SquareTerminal className="size-4" />}
            {takeoverBusy ? '接管中...' : '在终端接管（TUI）'}
          </DropdownMenuItem>
        );
      case 'terminal':
        return (
          <DropdownMenuItem
            data-testid="overflow-terminal"
            onClick={() => {
              if (terminalDisabled) return;
              onOpenTerminal?.();
            }}
            disabled={terminalDisabled}
            title={terminalDisabledReason ?? '终端'}
          >
            {terminalOpening ? <Loader2 className="size-4 animate-spin" /> : <SquareTerminal className="size-4" />}
            {terminalOpening ? '打开终端中...' : '终端'}
          </DropdownMenuItem>
        );
      case 'capabilities':
        return (
          <DropdownMenuItem data-testid="overflow-capabilities" onClick={() => setCapabilityOpen(true)}>
            <Info className="size-4" />
            能力清单
          </DropdownMenuItem>
        );
      case 'app-preview':
        return (
          <DropdownMenuItem
            data-testid="overflow-app-preview"
            disabled={appPreviewDisabled}
            title={appPreviewDisabledReason ?? '应用预览'}
            onClick={() => { if (!appPreviewDisabled) onOpenAppPreview?.(); }}
          >
            <AppWindow className="size-4" />
            应用预览
            {appPreviewBadgeCount > 0 && (
              <span
                className="ml-auto inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-medium tabular-nums text-primary-foreground"
                data-testid="overflow-app-preview-badge"
              >
                {appPreviewBadgeCount}
              </span>
            )}
          </DropdownMenuItem>
        );
      case 'checkpoints':
        return (
          <DropdownMenuItem
            data-testid="overflow-checkpoints"
            onClick={() => setCheckpointEmptyOpen(true)}
          >
            <Activity className="size-4" />
            轮次快照（不支持）
          </DropdownMenuItem>
        );
      case 'git-changes':
        return (
          <DropdownMenuItem data-testid="overflow-git-changes" onClick={onOpenGitChanges}>
            <GitBranch className="size-4" />
            Git 变更
            {gitChangeCount > 0 && (
              <span className="ml-auto rounded-full bg-primary/12 px-1.5 text-xs tabular-nums text-primary">
                {gitChangeCount}
              </span>
            )}
          </DropdownMenuItem>
        );
      case 'review-records':
        return (
          <DropdownMenuItem data-testid="overflow-review-records" onClick={onOpenReviewRecords}>
            <MessageSquare className="size-4" />
            评审记录
            {reviewPendingCount > 0 && (
              <span className="ml-auto rounded-full bg-primary/12 px-1.5 text-xs tabular-nums text-primary">
                {reviewPendingCount}
              </span>
            )}
          </DropdownMenuItem>
        );
      case 'fork':
        return (
          <DropdownMenuItem
            data-testid="overflow-fork"
            onClick={() => void onFork?.()}
            disabled={forking}
          >
            {forking ? <Loader2 className="size-4 animate-spin" /> : <GitFork className="size-4" />}
            {forking ? '分叉中...' : '分叉会话'}
          </DropdownMenuItem>
        );
      case 'handoff':
        return (
          <DropdownMenuItem
            data-testid="overflow-handoff"
            onClick={onHandoff}
            disabled={handoffing}
          >
            {handoffing ? <Loader2 className="size-4 animate-spin" /> : <ArrowLeftRight className="size-4" />}
            {handoffing ? '交接中...' : '交接到其他 Agent'}
          </DropdownMenuItem>
        );
      case 'export':
        return (
          <DropdownMenuItem data-testid="overflow-export" onClick={onExport}>
            <Download className="size-4" />
            导出对话
          </DropdownMenuItem>
        );
      case 'archive':
        return (
          <DropdownMenuItem
            data-testid="overflow-archive"
            onClick={onArchiveToggle}
            disabled={archiving}
          >
            {archiving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : session?.archived ? (
              <ArchiveRestore className="size-4" />
            ) : (
              <Archive className="size-4" />
            )}
            {archiving ? '归档中...' : session?.archived ? '取消归档' : '归档'}
          </DropdownMenuItem>
        );
      case 'split-chat':
        return (
          <DropdownMenuItem
            data-testid="overflow-split-mode-chat"
            onClick={() => onSplitModeChange?.('chat')}
            className={cn(splitMode === 'chat' && 'bg-secondary font-medium text-secondary-foreground')}
          >
            <MessageSquare className="size-4" />
            仅会话
          </DropdownMenuItem>
        );
      case 'split-vertical':
        return (
          <DropdownMenuItem
            data-testid="overflow-split-mode-vertical"
            onClick={() => onSplitModeChange?.('vertical')}
            className={cn(splitMode === 'vertical' && 'bg-secondary font-medium text-secondary-foreground')}
          >
            <Rows2 className="size-4" />
            上下分栏
          </DropdownMenuItem>
        );
      case 'live-toggle':
        return (
          <DropdownMenuItem
            data-testid="overflow-live-toggle"
            onClick={() => onLiveChange?.(!live)}
            className={cn(live && 'bg-secondary font-medium text-secondary-foreground')}
          >
            <Activity className="size-4" />
            实况跟随
          </DropdownMenuItem>
        );
      case 'logout':
        return (
          <DropdownMenuItem
            data-testid="overflow-logout"
            onClick={() => setLogoutConfirmOpen(true)}
            disabled={loggingOut}
          >
            {loggingOut ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}
            {loggingOut ? '登出中...' : '登出'}
          </DropdownMenuItem>
        );
      case 'close':
        return (
          <DropdownMenuItem
            data-testid="overflow-close"
            onClick={onClose}
            disabled={closing}
            className="text-destructive-text"
          >
            {closing ? <Loader2 className="size-4 animate-spin" /> : <X className="size-4" />}
            {closing ? '关闭中...' : '关闭'}
          </DropdownMenuItem>
        );
      case 'delete':
        return (
          <DropdownMenuItem
            data-testid="overflow-delete"
            onClick={onDelete}
            disabled={deleting}
            className="text-destructive-text"
          >
            {deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            {deleting ? '删除中...' : '删除'}
          </DropdownMenuItem>
        );
      default:
        return null;
    }
  };

  const sessionForEnv = session ? {
    controllerName: session.controllerName,
    acpServerType: session.acpServerType,
    cwd: session.cwd,
    worktreePath: session.worktreePath,
    worktreeBranch: session.worktreeBranch,
    createdAt: session.createdAt,
  } : null;

  const denseButtonClass = isDenseWide ? 'size-7 px-0' : 'h-7 gap-0.5 px-0.5 text-xs';

  return (
    <div className="flex h-[52px] min-w-0 shrink-0 items-center justify-between gap-0.5 border-b border-border bg-card/70 px-2 backdrop-blur-xs md:h-12" data-testid="session-header" data-layout={effectiveLayout} data-dense={isDenseWide ? 'true' : 'false'} data-wide-meta={wideMeta}>
      <div className="flex min-w-0 flex-1 items-center gap-px" data-testid="session-header-main">
        {isMobile && <MobileBackButton to={mobileBackTo} />}
        {botHeader && (
          <div data-testid="session-bot-header" className="flex min-w-0 shrink items-center">
            {botHeader}
          </div>
        )}
        {editingTitle ? (
          <form onSubmit={submitTitleEdit} className="flex min-w-0 flex-1 items-center gap-1.5">
            <input
              autoFocus
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelTitleEdit();
                }
              }}
              aria-label="会话标题"
              data-testid="session-title-input"
              maxLength={TITLE_MAX_LENGTH}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <Button type="submit" size="sm" disabled={savingTitle} className="h-7 shrink-0 px-2 text-xs">
              {savingTitle ? '保存中…' : '保存'}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={cancelTitleEdit} className="h-7 shrink-0 px-2 text-xs">
              取消
            </Button>
            {titleError && (
              <span role="alert" data-testid="session-title-error" className="shrink-0 text-xs text-destructive-text">
                {titleError}
              </span>
            )}
          </form>
        ) : (
          <h1 className="min-w-16 flex-auto truncate text-base font-semibold" data-testid="session-title">
            {onRenameTitle ? (
              <button
                type="button"
                onClick={startTitleEdit}
                title="点击修改会话标题"
                className="max-w-full truncate text-left hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {titleText}
              </button>
            ) : (
              titleText
            )}
          </h1>
        )}
        {headerActions.modelBadge && modelLabel && (
          <span
            data-testid="session-model-badge"
            title={`当前模型：${modelLabel}`}
            className="inline-flex min-w-0 max-w-44 shrink items-center truncate rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
          >
            <span className="min-w-0 truncate">{modelLabel}</span>
          </span>
        )}
        <span
          data-testid="session-status-badge"
          role="status"
          title={statusLabel}
          aria-label={statusLabel}
          data-attention={cliAttentionActive || undefined}
          className={cn(
            'inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border px-0.5 text-xs font-medium',
            cliAttentionActive
              ? 'border-warning/40 bg-warning/15 text-warning-text'
              : isPositiveStatus
                ? 'border-success/25 bg-success/10 text-success-text'
                : status === 'error' || status === 'ended'
                  ? 'border-border bg-muted text-muted-foreground'
                  : 'border-warning/25 bg-warning/10 text-warning-text',
          )}
        >
          <span
            data-testid="session-status-dot"
            aria-hidden="true"
            className={`size-1.5 rounded-full ${cliAttentionActive ? 'bg-warning' : getStatusDotColor(status)}`}
          />
          <span>{statusLabel}</span>
        </span>
        {attentionInline && cliAttentionMessage && (
          <span
            data-testid="session-cli-attention-message"
            title={cliAttentionMessage}
            className="min-w-0 max-w-36 shrink-0 truncate overflow-hidden text-xs text-warning-text"
          >
            {cliAttentionMessage}
          </span>
        )}
        {terminalTakeoverActive && wideStatusInline && (
          effectiveLayout === 'wide' ? (
            <span
              data-testid="session-takeover-active-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text"
            >
              <SquareTerminal className="size-3" aria-hidden="true" />
              终端接管中
            </span>
          ) : (
            <span
              data-testid="session-takeover-active-badge"
              role="status"
              aria-label="终端接管中"
              title="终端接管中"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-warning/40 bg-warning/15 text-warning-text"
            >
              <SquareTerminal className="size-3.5" aria-hidden="true" />
            </span>
          )
        )}
        {headerActions.archivedBadge && session?.archived && wideStatusInline && (
          <span data-testid="session-archived-badge" className="h-6 shrink-0 whitespace-nowrap rounded-full bg-muted px-2 text-xs font-medium leading-6 text-muted-foreground">
            已归档
          </span>
        )}
        {showWideSources && ((headerActions.forkedFrom && forkedFromSessionId) || (headerActions.handedOffFrom && handedOffFromSessionId)) ? (
          <div className="flex min-w-0 shrink-0 items-center gap-1" data-testid="session-source-group">
            {headerActions.forkedFrom && forkedFromSessionId && (
              <span
                data-testid="session-forked-from"
                title={forkedFromTitle ?? undefined}
                className="flex min-w-0 max-w-32 shrink items-center gap-1 truncate rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
              >
                <GitFork className="size-3 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">分叉自 {forkedFromTitle || '会话'}</span>
              </span>
            )}
            {headerActions.handedOffFrom && handedOffFromSessionId && (
              <button
                type="button"
                data-testid="session-handed-off-from"
                title={handedOffFromTitle ?? undefined}
                onClick={() => onOpenHandedOffFrom?.(handedOffFromSessionId)}
                className="flex min-w-0 max-w-32 shrink items-center gap-1 truncate rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ArrowLeftRight className="size-3 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">接力自 {handedOffFromTitle || '会话'}</span>
              </button>
            )}
          </div>
        ) : null}
        {hasAuthMethods && authRequired && (
          <SessionAuthPopover
            authRequired
            authMethods={effectiveAuthMethods}
            submittingMethodId={authSubmittingMethodId}
            error={authError}
            onSubmit={onAuthenticate ?? (() => undefined)}
          />
        )}
        {headerActions.authStatusBadge && hasAuthMethods && !authRequired && (
          <SessionAuthStatusBadge />
        )}
        {effectiveLayout === 'wide' && hasBranch && !isDenseWide && (
          <span
            data-testid="session-branch"
            className="flex h-6 min-w-7 max-w-36 shrink items-center gap-1 truncate rounded-md border border-border/60 bg-muted/50 px-1 font-mono text-xs text-muted-foreground"
            title={branchLabel ?? undefined}
          >
            <GitBranch className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{branchLabel}</span>
          </span>
        )}
        {headerActions.envCapsule && hasEnvInfo && !isMobile && (
          <Popover
            className={cn(
              'max-w-56 shrink-0',
              effectiveLayout === 'wide' && wideMeta !== 'full' ? 'w-24' : 'min-w-24',
            )}
          >
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="session-env-capsule"
                aria-label="环境信息"
                aria-haspopup="dialog"
                title="环境信息：控制器 / Harness / 运行目录 / Worktree / 分支 / 创建时间"
                className={cn(
                  'flex h-6 min-w-0 max-w-full items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  effectiveLayout === 'wide' && wideMeta !== 'full' && 'w-24',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    controllerOnline === false ? 'bg-muted-foreground' : 'bg-success',
                  )}
                />
                {session?.controllerName && (effectiveLayout !== 'wide' || wideMeta === 'full') && (
                  <span data-testid="session-env-controller" className="min-w-0 max-w-36 truncate">
                    {session.controllerName}
                  </span>
                )}
                {session?.controllerName && (effectiveLayout !== 'wide' || wideMeta === 'full') && session?.acpServerType && (
                  <span aria-hidden="true" className="shrink-0 opacity-60">·</span>
                )}
                {session?.acpServerType && (
                  <span className="min-w-0 truncate font-mono">
                    {harnessLabel(session.acpServerType)}
                  </span>
                )}
                <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" data-testid="session-env-popover" className="w-80 space-y-2.5 p-3 text-xs">
              <div className="font-medium text-popover-foreground">环境信息</div>
              <SessionEnvInfoContent session={sessionForEnv} />
            </PopoverContent>
          </Popover>
        )}
        {headerActions.envCompactTrigger && hasEnvInfo && !isMobile && (
          <Popover className="flex shrink-0">
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="session-env-compact-trigger"
                aria-label="环境信息"
                aria-haspopup="dialog"
                title="环境信息：控制器 / Harness / 运行目录 / Worktree / 分支 / 创建时间"
                className={cn(
                  'inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isMobile && 'hidden',
                )}
              >
                <Server className="size-3.5" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" data-testid="session-env-popover" className="w-80 space-y-2.5 p-3 text-xs">
              <div className="font-medium text-popover-foreground">环境信息</div>
              <SessionEnvInfoContent session={sessionForEnv} />
            </PopoverContent>
          </Popover>
        )}
      </div>

      {headerActions.continueButton && showContinue && effectiveLayout === 'compact' && (
        <Button
          size="sm"
          onClick={onContinue}
          disabled={continueDisabled}
          title={continueBlocked ? '当前 Agent 不支持会话恢复' : (!controllerOnline ? '控制器离线' : undefined)}
          className="h-7 shrink-0 px-2.5 text-xs"
        >
          {resuming ? '继续中...' : '继续'}
        </Button>
      )}

      {headerActions.overflowTrigger && (
        <SessionHeaderMenu
          menu={actions.menu}
          open={overflowMenuOpen}
          onOpenChange={setOverflowMenuOpen}
          renderEntry={renderOverflowEntry}
        />
      )}

      {headerActions.toolbar && (
        <div
          className="flex shrink-0 items-center gap-0"
          data-testid="session-header-toolbar"
        >
          {showTakeover && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="在终端接管（TUI）"
              aria-describedby={takeoverDisabledReason ? 'session-takeover-reason' : undefined}
              aria-disabled={takeoverDisabled || undefined}
              title={takeoverDisabledReason ?? '在终端接管（TUI）'}
              onClick={() => {
                if (takeoverDisabled) return;
                onBeginTakeover?.();
              }}
              data-testid="session-terminal-takeover"
              className={cn(
                'text-muted-foreground hover:text-foreground',
                isDenseWide ? 'size-7 px-0' : 'h-7 gap-0.5 px-0.5 text-xs',
                takeoverDisabled && 'cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground',
              )}
            >
              {takeoverBusy ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <SquareTerminal className="size-3.5" aria-hidden="true" />
              )}
              {!isDenseWide && <span>终端接管</span>}
            </Button>
          )}
          {takeoverDisabledReason && showTakeover && (
            <span id="session-takeover-reason" className="sr-only">
              {takeoverDisabledReason}
            </span>
          )}
          {showTerminal && (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label="终端"
                aria-describedby={terminalDisabledReason ? 'session-terminal-reason' : undefined}
                aria-disabled={terminalDisabled || undefined}
                title={terminalDisabledReason ?? '终端'}
                onClick={() => {
                  if (terminalDisabled) return;
                  onOpenTerminal?.();
                }}
                data-testid="session-terminal"
                className={cn(
                  'size-6 text-muted-foreground hover:text-foreground',
                  terminalDisabled && 'cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground',
                )}
              >
                {terminalOpening ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <SquareTerminal className="size-3.5" />
                )}
              </Button>
              {terminalDisabledReason && (
                <span id="session-terminal-reason" className="sr-only">
                  {terminalDisabledReason}
                </span>
              )}
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-label="能力清单"
            title="能力清单"
            onClick={() => setCapabilityOpen(true)}
            className={cn('text-muted-foreground hover:text-foreground', denseButtonClass)}
          >
            <Wrench className="size-3.5" />
            {!isDenseWide && <span>能力</span>}
            {!isDenseWide && capabilityCount > 0 && (
              <span
                data-testid="session-capabilities-count"
                className="ml-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary/12 px-0.5 text-xs font-medium tabular-nums text-primary"
              >
                {capabilityCount}
              </span>
            )}
          </Button>
          {showAppPreview && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="应用预览"
              title={appPreviewDisabledReason ?? '应用预览'}
              disabled={appPreviewDisabled}
              onClick={() => { if (!appPreviewDisabled) onOpenAppPreview?.(); }}
              data-testid="session-app-preview"
              className={cn('text-muted-foreground hover:text-foreground', denseButtonClass)}
            >
              <AppWindow className="size-3.5" />
              {!isDenseWide && <span>应用预览</span>}
              {appPreviewBadgeCount > 0 && (
                <span
                  className="ml-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-medium tabular-nums text-primary-foreground"
                  data-testid="session-app-preview-badge"
                >
                  {appPreviewBadgeCount}
                </span>
              )}
            </Button>
          )}
          {checkpointUnsupported && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="轮次快照"
              title="终端 CLI 会话不支持自动轮次快照"
              data-testid="session-checkpoints"
              onClick={() => setCheckpointEmptyOpen(true)}
              className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Activity className="size-3.5" aria-hidden="true" />
              <span>轮次快照</span>
            </Button>
          )}
          {showGitChanges && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Git 变更"
              title="Git 变更"
              onClick={onOpenGitChanges}
              data-testid="session-git-changes"
              className={cn('text-muted-foreground hover:text-foreground', denseButtonClass)}
            >
              <GitBranch className="size-3.5" />
              {!isDenseWide && <span>Git 变更</span>}
              {gitChangeCount > 0 && (
                <span
                  className="ml-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-medium tabular-nums text-primary-foreground"
                  data-testid="session-git-changes-badge"
                >
                  {gitChangeCount}
                </span>
              )}
            </Button>
          )}
          {showReviewRecords && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={
                reviewPendingCount > 0 ? `评审记录，${reviewPendingCount} 条待审查` : '评审记录'
              }
              title="评审记录"
              onClick={onOpenReviewRecords}
              data-testid="session-review-records"
              className={cn('text-muted-foreground hover:text-foreground', denseButtonClass)}
            >
              <MessageSquare className="size-3.5" />
              {!isDenseWide && <span>评审记录</span>}
              {reviewPendingCount > 0 && (
                <span
                  className="ml-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-medium tabular-nums text-primary-foreground"
                  data-testid="session-review-records-badge"
                >
                  {reviewPendingCount}
                </span>
              )}
            </Button>
          )}
          {onSplitModeChange && splitMode && (
            <div className="flex items-center gap-0" data-testid="split-mode-buttons">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onSplitModeChange('chat')}
                aria-label="仅会话"
                aria-pressed={splitMode === 'chat'}
                title="仅会话"
                data-testid="split-mode-chat"
                className={cn(
                  'size-6',
                  splitMode === 'chat'
                    ? 'border border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <MessageSquare className="size-3.5" />
              </Button>
              {canHorizontal && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => onSplitModeChange('horizontal')}
                  aria-label="左右分栏"
                  aria-pressed={splitMode === 'horizontal'}
                  title="左右分栏"
                  data-testid="split-mode-horizontal"
                  className={cn(
                    'size-6',
                    splitMode === 'horizontal'
                      ? 'border border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Columns2 className="size-3.5" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onSplitModeChange('vertical')}
                aria-label="上下分栏"
                aria-pressed={splitMode === 'vertical'}
                title="上下分栏"
                data-testid="split-mode-vertical"
                className={cn(
                  'size-6',
                  splitMode === 'vertical'
                    ? 'border border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Rows2 className="size-3.5" />
              </Button>
              {splitMode !== 'chat' && onLiveChange && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => onLiveChange(!live)}
                  aria-label="实况跟随"
                  aria-pressed={Boolean(live)}
                  title="实况跟随"
                  data-testid="live-toggle"
                  className={cn(
                    'size-6',
                    live
                      ? 'border border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Activity className="size-3.5" />
                </Button>
              )}
            </div>
          )}
          {!isMobile && onApplyPreset && canHorizontal && (
            <div className="flex items-center gap-0" data-testid="session-presets" aria-label="布局预设">
              {PRESETS.map(({ id, label, icon: Icon }) => (
                <Button
                  key={id}
                  variant="ghost"
                  size="icon"
                  onClick={() => onApplyPreset(id)}
                  aria-label={`布局预设：${label}`}
                  aria-pressed={presetId === id}
                  title={label}
                  data-testid={`session-preset-${id}`}
                  className={cn(
                    'size-6',
                    presetId === id
                      ? 'border border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className="size-3.5" />
                </Button>
              ))}
            </div>
          )}
          {onExport && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="导出对话"
              title="导出对话"
              onClick={onExport}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <Download className="size-3.5" />
            </Button>
          )}
          {showFork && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="分叉会话"
              title="分叉会话"
              onClick={() => void onFork?.()}
              disabled={forking}
              data-testid="session-fork"
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              {forking ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <GitFork className="size-3.5" />
              )}
            </Button>
          )}
          {showHandoff && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="交接到其他 Agent"
              title="交接到其他 Agent"
              onClick={onHandoff}
              disabled={handoffing}
              data-testid="session-handoff"
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              {handoffing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <ArrowLeftRight className="size-3.5" />
              )}
            </Button>
          )}
          {onArchiveToggle && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={session?.archived ? '取消归档' : '归档'}
              title={session?.archived ? '取消归档' : '归档'}
              onClick={onArchiveToggle}
              disabled={archiving}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              {archiving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : session?.archived ? (
                <ArchiveRestore className="size-3.5" />
              ) : (
                <Archive className="size-3.5" />
              )}
            </Button>
          )}
          {showContinue && (
            <Button
              size="sm"
              onClick={onContinue}
              disabled={continueDisabled}
              title={continueBlocked ? '当前 Agent 不支持会话恢复' : (!controllerOnline ? '控制器离线' : undefined)}
              className="h-7 px-1 text-xs"
            >
              {resuming ? '继续中...' : '继续'}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="更多操作"
                  data-testid="session-header-desktop-more"
                  className="size-6 text-muted-foreground hover:text-foreground"
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuPopup data-testid="session-header-desktop-more-menu">
              {wideMenuHasMeta && (
                <>
                  {wideMenuAttention && renderOverflowEntry('cli-attention')}
                  {wideMenuArchived && renderOverflowEntry('archived')}
                  {wideMenuTakeoverActive && renderOverflowEntry('takeover-active')}
                  {wideMenuForkedFrom && renderOverflowEntry('forked-from')}
                  {wideMenuHandedOffFrom && renderOverflowEntry('handed-off-from')}
                  <DropdownMenuSeparator />
                </>
              )}
              {showLogout && (
                <>
                  <DropdownMenuItem
                    data-testid="session-header-logout"
                    onClick={() => setLogoutConfirmOpen(true)}
                    disabled={loggingOut}
                  >
                    {loggingOut ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}
                    {loggingOut ? '登出中...' : '登出'}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {showClose && (
                <DropdownMenuItem
                  data-testid="session-header-close"
                  onClick={onClose}
                  disabled={closing}
                  className="text-destructive-text"
                >
                  {closing ? <Loader2 className="size-4 animate-spin" /> : <X className="size-4" />}
                  {closing ? '关闭中...' : '关闭会话'}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                data-testid="session-header-delete"
                onClick={onDelete}
                disabled={deleting}
                className="text-destructive-text"
              >
                {deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                {deleting ? '删除中...' : '删除会话'}
              </DropdownMenuItem>
            </DropdownMenuPopup>
          </DropdownMenu>
        </div>
      )}

      {checkpointEmptyOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/50 p-4"
          role="presentation"
          onClick={() => setCheckpointEmptyOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="轮次快照"
            data-testid="checkpoints-empty-state"
            className="w-full max-w-sm min-w-0 rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">轮次快照</h3>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setCheckpointEmptyOpen(false)}
                data-testid="checkpoints-empty-close"
              >
                关闭
              </Button>
            </div>
            <p className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
              终端 CLI 会话不支持自动轮次快照，不提供自动快照与回滚。
            </p>
          </div>
        </div>
      )}
      <SessionEnvInfoDialog
        open={envInfoOpen}
        onOpenChange={setEnvInfoOpen}
        session={sessionForEnv}
      />
      <AgentCapabilityPanel
        open={capabilityOpen}
        onOpenChange={setCapabilityOpen}
        session={capabilitySession ?? null}
      />
      <ConfirmDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        title="登出当前认证？"
        description="登出后会话将回到未认证状态，需要重新完成认证才能继续使用。"
        confirmLabel="确认登出"
        loading={loggingOut}
        onConfirm={async () => {
          setLogoutConfirmOpen(false);
          await onLogout?.();
        }}
      />
    </div>
  );
}
