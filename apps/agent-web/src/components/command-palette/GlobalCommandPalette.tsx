import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApolloClient } from '@apollo/client/react';
import {
  BookOpen,
  Bot,
  Command,
  FolderOpen,
  MessageSquare,
  Search,
  Server,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { QUICK_JUMP_SEARCH } from '../../graphql/home';
import type {
  HomeOverviewControllerData,
  QuickJumpItemData,
  QuickJumpKind,
  QuickJumpSearchQuery,
  QuickJumpSearchQueryVariables,
} from '../../graphql/types';
import { useHomeOverview } from '../../stores/homeOverview';
import {
  buildWorkspaceGroups,
  readAuthUserId,
  useWorkspaceStore,
} from '../../stores/workspace';
import type { WorkspaceData } from '../../graphql/types';
import { useSessionCommandState, executeSessionCommand } from '../../stores/sessionCommands';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useOptionalTheme } from '../../contexts/ThemeContext';
import {
  COMMAND_ACTIONS,
  isSameOriginRoute,
  matchCommandActions,
  optionDomId,
  quickJumpKindLabel,
  resolveQuickJumpItem,
  shouldAcceptWorkspaceResult,
  shouldIgnoreComposition,
  type CommandAction,
} from '../../lib/command-palette';
import {
  readRecentVisits,
  recordRecentVisit,
  type RecentVisit,
} from '../../lib/quick-jump-recents';
import { QuickJumpActionPanel } from './QuickJumpActionPanel';
import { QuickJumpResultList, HighlightedText } from './QuickJumpResultList';
import NewSessionDialog from '../session/NewSessionDialog';
import InstantiateWorkflowDialog from '../workflow/InstantiateWorkflowDialog';
import { useCreateSession } from '../../hooks/useCreateSession';
import { Button } from '../ui/button';

const SEARCH_DEBOUNCE_MS = 80;
const QUICK_JUMP_LIMIT = 20;

type OverlayView = 'search' | 'workspace' | 'controllers';

type Entry =
  | { key: string; type: 'action'; action: CommandAction }
  | { key: string; type: 'recent' | 'result'; item: QuickJumpItemData; visit?: RecentVisit }
  | { key: string; type: 'workspace'; workspace: WorkspaceData; tenantName: string }
  | { key: string; type: 'controller'; controller: HomeOverviewControllerData };

function kindIcon(kind: QuickJumpKind) {
  switch (kind) {
    case 'SESSION':
      return <MessageSquare className="size-3.5" aria-hidden="true" />;
    case 'BOT':
      return <Bot className="size-3.5" aria-hidden="true" />;
    case 'CONTROLLER':
      return <Server className="size-3.5" aria-hidden="true" />;
    case 'WORKING_DIRECTORY':
      return <FolderOpen className="size-3.5" aria-hidden="true" />;
    case 'WORKFLOW_INSTANCE':
      return <Workflow className="size-3.5" aria-hidden="true" />;
    case 'WORKGROUP':
      return <Users className="size-3.5" aria-hidden="true" />;
    case 'KNOWLEDGE_BASE_DOCUMENT':
      return <BookOpen className="size-3.5" aria-hidden="true" />;
  }
}

function QuickCreateSessionDialog({
  controllers,
  onClose,
}: {
  controllers: ComponentProps<typeof NewSessionDialog>['controllers'];
  onClose: () => void;
}) {
  const submitCreateSession = useCreateSession();
  return (
    <NewSessionDialog
      controllers={controllers}
      onClose={onClose}
      onCreate={async (...args) => {
        const sessionId = await submitCreateSession(...args);
        if (sessionId) onClose();
      }}
    />
  );
}

function PaletteOverlay({
  onClose,
  onRequestDialog,
  onEntityNavigate,
  focusActionsNonce,
}: {
  onClose: () => void;
  onRequestDialog: (kind: 'session' | 'workflow', controllerId?: string) => void;
  onEntityNavigate: () => void;
  focusActionsNonce: number;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const client = useApolloClient();
  const { data } = useHomeOverview();
  const workspaceStore = useWorkspaceStore();
  const themeContext = useOptionalTheme();
  const sessionCommands = useSessionCommandState();
  const userId = readAuthUserId() ?? '';
  const currentWorkspaceId = workspaceStore.current?.id ?? '';
  const onlineControllers = useMemo(
    () => (data?.controllers ?? []).filter((controller) => controller.status === 'online'),
    [data?.controllers],
  );
  const workspaceGroups = useMemo(
    () => buildWorkspaceGroups(workspaceStore.myWorkspaces, workspaceStore.myTenants),
    [workspaceStore.myWorkspaces, workspaceStore.myTenants],
  );

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [results, setResults] = useState<QuickJumpItemData[]>([]);
  const [recent, setRecent] = useState<RecentVisit[]>(() =>
    userId && currentWorkspaceId ? readRecentVisits(userId, currentWorkspaceId) : [],
  );
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [partial, setPartial] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [view, setView] = useState<OverlayView>('search');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const previousWorkspaceRef = useRef<string | null>(null);
  const skipNextSearchRef = useRef(false);
  const activeSearchRef = useRef<{ seq: number; query: string; workspaceId: string }>({
    seq: 0,
    query: '',
    workspaceId: currentWorkspaceId,
  });
  const [focusActionsOnce, setFocusActionsOnce] = useState(false);

  // 打开即聚焦输入框；卸载时递增序号丢弃在途搜索响应
  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      requestSeqRef.current += 1;
    };
  }, []);

  // Esc 在焦点因外部点击/程序失焦离开面板时仍可关闭/返回
  useEffect(() => {
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreComposition(event) || event.keyCode === 229) return;
      if (event.key !== 'Escape') return;
      const dialog = dialogRef.current;
      if (dialog && event.target instanceof Node && dialog.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (view === 'search') onClose();
      else {
        setView('search');
        setActiveIndex(0);
      }
    };
    window.addEventListener('keydown', handleWindowKeyDown, true);
    return () => window.removeEventListener('keydown', handleWindowKeyDown, true);
  }, [onClose, view]);

  // 工作区隔离：切换工作区清空 query/results/在途结果并重读新工作区最近访问
  useEffect(() => {
    if (previousWorkspaceRef.current === currentWorkspaceId) return;
    const first = previousWorkspaceRef.current === null;
    previousWorkspaceRef.current = currentWorkspaceId;
    const seq = ++requestSeqRef.current;
    activeSearchRef.current = { seq, query: '', workspaceId: currentWorkspaceId };
    if (!first) {
      skipNextSearchRef.current = true;
      setQuery('');
      setDebouncedQuery('');
      setResults((prev) => (prev.length === 0 ? prev : []));
      setSearching(false);
      setSearchError(null);
      setTruncated(false);
      setPartial(false);
      setView('search');
      setActiveIndex(0);
    }
    setRecent(userId && currentWorkspaceId ? readRecentVisits(userId, currentWorkspaceId) : []);
  }, [currentWorkspaceId, userId]);

  // 查询防抖（≤80ms）；空查询不调用后端
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // 非空查询调用 quickJumpSearch（network/no-cache + requestSeq + 当前 query/workspace 双重校验丢弃陈旧响应）
  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false;
      const seq = ++requestSeqRef.current;
      activeSearchRef.current = { seq, query: '', workspaceId: currentWorkspaceId };
      setResults((prev) => (prev.length === 0 ? prev : []));
      setSearching(false);
      setSearchError(null);
      setTruncated(false);
      setPartial(false);
      return;
    }
    const seq = ++requestSeqRef.current;
    activeSearchRef.current = { seq, query: trimmed, workspaceId: currentWorkspaceId };
    if (!trimmed) {
      setResults((prev) => (prev.length === 0 ? prev : []));
      setSearching(false);
      setSearchError(null);
      setTruncated(false);
      setPartial(false);
      return;
    }
    setSearching(true);
    setSearchError(null);
    const requestedWorkspace = currentWorkspaceId || null;
    const currentRequestMatches = () =>
      requestSeqRef.current === seq &&
      activeSearchRef.current.seq === seq &&
      activeSearchRef.current.query === trimmed &&
      activeSearchRef.current.workspaceId === currentWorkspaceId;
    void client
      .query<QuickJumpSearchQuery, QuickJumpSearchQueryVariables>({
        query: QUICK_JUMP_SEARCH,
        variables: { query: trimmed, limit: QUICK_JUMP_LIMIT },
        fetchPolicy: 'no-cache',
      })
      .then((response) => {
        if (!currentRequestMatches()) return;
        const payload = response.data?.quickJumpSearch;
        if (!payload) {
          setResults((prev) => (prev.length === 0 ? prev : []));
          setTruncated(false);
          setPartial(false);
          return;
        }
        const accepted: QuickJumpItemData[] = [];
        for (const raw of payload.items ?? []) {
          if (!shouldAcceptWorkspaceResult(raw.workspaceId, requestedWorkspace)) continue;
          const resolved = resolveQuickJumpItem(raw);
          if (resolved) accepted.push(resolved);
        }
        setResults(accepted);
        setTruncated(Boolean(payload.truncated));
        setPartial(Boolean(payload.partial));
        setActiveIndex(0);
      })
      .catch(() => {
        if (!currentRequestMatches()) return;
        setResults((prev) => (prev.length === 0 ? prev : []));
        setTruncated(false);
        setPartial(false);
        setSearchError('搜索失败，请检查网络后重试');
      })
      .finally(() => {
        if (currentRequestMatches()) setSearching(false);
      });
  }, [debouncedQuery, retryNonce, client, currentWorkspaceId]);

  const trimmedQuery = query.trim();
  const actionMatches = useMemo(
    () => matchCommandActions(trimmedQuery),
    [trimmedQuery],
  );

  const actionDisabledReason = useCallback(
    (action: CommandAction): string | null => {
      if (action.id === 'instantiate-workflow' && onlineControllers.length === 0) {
        return '暂无在线可用控制器，请先启动控制器';
      }
      if (action.id === 'open-terminal' || action.id === 'open-app-preview') {
        const onSession = /^\/sessions\/[^/]+/.test(location.pathname);
        if (!onSession) return '请先进入会话页';
        const entry = action.id === 'open-terminal' ? sessionCommands.openTerminal : sessionCommands.openAppPreview;
        if (!entry) return '当前会话不可用';
        return entry.disabledReason ?? null;
      }
      return null;
    },
    [location.pathname, onlineControllers.length, sessionCommands.openAppPreview, sessionCommands.openTerminal],
  );

  const entries = useMemo<Entry[]>(() => {
    if (view === 'workspace') {
      const list: Entry[] = [];
      for (const group of workspaceGroups) {
        for (const workspace of group.workspaces) {
          list.push({
            key: `workspace-${workspace.id}`,
            type: 'workspace',
            workspace,
            tenantName: group.tenant.name,
          });
        }
      }
      return list;
    }
    if (view === 'controllers') {
      return onlineControllers.map((controller) => ({
        key: `controller-${controller.id}`,
        type: 'controller',
        controller,
      }));
    }
    const actionsToShow = trimmedQuery ? actionMatches : COMMAND_ACTIONS;
    const actionEntries: Entry[] = actionsToShow.map((action) => ({
      key: `action-${action.id}`,
      type: 'action',
      action,
    }));
    if (!trimmedQuery) {
      const recentEntries: Entry[] = recent.map((visit) => {
        const item: QuickJumpItemData = {
          id: visit.id,
          kind: visit.kind,
          title: visit.title,
          subtitle: visit.subtitle ?? null,
          route: visit.route,
          workspaceId: currentWorkspaceId || null,
          updatedAt: visit.visitedAt,
        };
        return {
          key: `${visit.kind}:${visit.id}`,
          type: 'recent',
          item,
          visit,
        };
      });
      return [...recentEntries, ...actionEntries];
    }
    const resultEntries: Entry[] = results.map((item) => ({
      key: `${item.kind}:${item.id}`,
      type: 'result',
      item,
    }));
    // 搜索态实体结果优先，默认 Enter 直达首个实体而不是本地动作
    return [...resultEntries, ...actionEntries];
  }, [
    actionMatches,
    currentWorkspaceId,
    onlineControllers,
    recent,
    results,
    trimmedQuery,
    view,
    workspaceGroups,
  ]);

  useEffect(() => {
    setActiveIndex((prev) => (entries.length === 0 ? 0 : Math.min(prev, entries.length - 1)));
  }, [entries.length]);

  const selectedEntry = entries[Math.min(activeIndex, Math.max(0, entries.length - 1))] ?? null;
  const selectedKey = selectedEntry?.key ?? null;
  const activeDescendant = selectedEntry ? optionDomId(selectedEntry.key) : undefined;

  useEffect(() => {
    if (!selectedKey || typeof document === 'undefined') return;
    const id = activeDescendant;
    if (!id) return;
    const element = document.getElementById(id);
    element?.scrollIntoView?.({ block: 'nearest' });
  }, [activeDescendant, selectedKey]);

  // 旧快捷新建事件：定位快捷动作区并聚焦首个动作（面板已打开也重新定位）
  useEffect(() => {
    if (!focusActionsNonce) return;
    const seq = ++requestSeqRef.current;
    activeSearchRef.current = { seq, query: '', workspaceId: currentWorkspaceId };
    setQuery('');
    setDebouncedQuery('');
    setResults((prev) => (prev.length === 0 ? prev : []));
    setSearching(false);
    setSearchError(null);
    setTruncated(false);
    setPartial(false);
    setView('search');
    setFocusActionsOnce(true);
  }, [currentWorkspaceId, focusActionsNonce]);

  useEffect(() => {
    if (!focusActionsOnce || trimmedQuery.length > 0 || view !== 'search') return;
    const firstActionIndex = entries.findIndex((entry) => entry.type === 'action');
    setActiveIndex(firstActionIndex >= 0 ? firstActionIndex : 0);
    setFocusActionsOnce(false);
    inputRef.current?.focus();
  }, [entries, focusActionsOnce, trimmedQuery, view]);

  const selectRecentOrResult = useCallback(
    (item: QuickJumpItemData) => {
      const resolved = resolveQuickJumpItem(item);
      if (!resolved || !isSameOriginRoute(resolved.route)) return;
      if (userId && currentWorkspaceId) {
        recordRecentVisit(userId, currentWorkspaceId, {
          kind: resolved.kind,
          id: resolved.id,
          title: resolved.title,
          subtitle: resolved.subtitle ?? null,
          route: resolved.route,
        });
      }
      onEntityNavigate();
      navigate(resolved.route);
      onClose();
    },
    [currentWorkspaceId, navigate, onClose, onEntityNavigate, userId],
  );

  const executeAction = useCallback(
    (action: CommandAction) => {
      if (actionDisabledReason(action)) return;
      switch (action.id) {
        case 'new-session':
          onRequestDialog('session');
          return;
        case 'instantiate-workflow': {
          if (onlineControllers.length === 1) {
            onRequestDialog('workflow', onlineControllers[0].id);
            return;
          }
          setView('controllers');
          setActiveIndex(0);
          inputRef.current?.focus();
          return;
        }
        case 'open-terminal':
          if (executeSessionCommand('open-terminal')) onClose();
          return;
        case 'open-app-preview':
          if (executeSessionCommand('open-app-preview')) onClose();
          return;
        case 'switch-workspace':
          setView('workspace');
          setActiveIndex(0);
          inputRef.current?.focus();
          return;
        case 'toggle-theme': {
          const next =
            themeContext.theme === 'light'
              ? 'dark'
              : themeContext.theme === 'dark'
                ? 'light'
                : themeContext.resolvedTheme === 'dark'
                  ? 'light'
                  : 'dark';
          themeContext.setTheme(next);
          onClose();
          return;
        }
      }
    },
    [actionDisabledReason, onlineControllers, onClose, onRequestDialog, themeContext],
  );

  const commitWorkspaceSwitch = useCallback(
    (workspaceId: string) => {
      if (workspaceId === currentWorkspaceId) {
        onClose();
        return;
      }
      if (!workspaceStore.select(workspaceId)) return;
      // 复用 WorkspaceSwitcher 切换链路：切换后清空 Apollo 缓存并等待活跃查询重置后关闭，避免跨工作区残留
      const resetStore = (client as { resetStore?: () => Promise<unknown> }).resetStore;
      if (typeof resetStore === 'function') {
        void Promise.resolve(resetStore()).catch(() => undefined).finally(onClose);
        return;
      }
      onClose();
    },
    [client, currentWorkspaceId, onClose, workspaceStore],
  );

  const executeEntry = useCallback(
    (entry: Entry | null) => {
      if (!entry) return;
      if (entry.type === 'action') {
        executeAction(entry.action);
        return;
      }
      if (entry.type === 'recent' || entry.type === 'result') {
        selectRecentOrResult(entry.item);
        return;
      }
      if (entry.type === 'workspace') {
        commitWorkspaceSwitch(entry.workspace.id);
        return;
      }
      if (entry.type === 'controller') {
        onRequestDialog('workflow', entry.controller.id);
      }
    },
    [commitWorkspaceSwitch, executeAction, onRequestDialog, selectRecentOrResult],
  );

  const handleQueryChange = (value: string) => {
    const next = value.slice(0, 100);
    const seq = ++requestSeqRef.current;
    activeSearchRef.current = { seq, query: '', workspaceId: currentWorkspaceId };
    setQuery(next);
    setResults([]);
    setSearchError(null);
    setSearching(next.trim().length > 0);
    setTruncated(false);
    setPartial(false);
    setView('search');
    setActiveIndex(0);
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const native = event.nativeEvent;
    if (shouldIgnoreComposition(native) || native.isComposing || native.keyCode === 229) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (view === 'search') onClose();
      else {
        setView('search');
        setActiveIndex(0);
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (entries.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => {
        const current = Math.min(prev, entries.length - 1);
        return event.key === 'ArrowDown'
          ? (current + 1) % entries.length
          : (current - 1 + entries.length) % entries.length;
      });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (entries.length === 0) {
        if (trimmedQuery) toast.info('未找到匹配项');
        return;
      }
      executeEntry(entries[Math.min(activeIndex, entries.length - 1)]);
      return;
    }
    if (event.key === 'Tab') {
      // 焦点陷阱：只在面板内可聚焦元素间移动
      const container = dialogRef.current;
      if (!container) return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(
          'input, button:not([disabled]):not([aria-disabled="true"]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || active === inputRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }
  };

  const showSearchEmpty =
    view === 'search' &&
    trimmedQuery.length > 0 &&
    !searching &&
    !searchError &&
    actionMatches.length === 0 &&
    results.length === 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-overlay/50 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="app-overlay-frame pointer-events-none z-50 items-start justify-center">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="全局快速跳转"
        data-testid="command-palette"
        onKeyDown={handleInputKeyDown}
        className="pointer-events-auto mt-[calc(var(--app-viewport-height)*0.08)] flex max-h-[calc(var(--app-viewport-height)*0.8)] w-full min-w-0 max-w-xl flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
      >
        <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label="全局快速跳转搜索"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-autocomplete="list"
            aria-activedescendant={activeDescendant}
            data-testid="command-palette-input"
            value={query}
            maxLength={100}
            placeholder={view === 'workspace' ? '选择工作区…' : view === 'controllers' ? '选择目标控制器…' : '搜索会话、Bot、控制器、目录、工作流、工作组、知识库文档或动作…'}
            onChange={(event) => {
              if (view !== 'search') setView('search');
              handleQueryChange(event.target.value);
            }}
            className="min-h-11 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button
              type="button"
              aria-label="清空搜索"
              data-testid="command-palette-clear"
              onClick={() => {
                const seq = ++requestSeqRef.current;
                activeSearchRef.current = { seq, query: '', workspaceId: currentWorkspaceId };
                setQuery('');
                setDebouncedQuery('');
                setResults((prev) => (prev.length === 0 ? prev : []));
                setSearching(false);
                setSearchError(null);
                setTruncated(false);
                setPartial(false);
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
              className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
          <kbd className="hidden shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground sm:block">
            ⌘K
          </kbd>
        </div>

        <div
          id="command-palette-listbox"
          role="listbox"
          aria-label="快速跳转结果"
          data-testid="command-palette-results"
          className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2"
        >
          {view === 'workspace' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1 text-xs font-medium text-muted-foreground">
                <span>切换工作区</span>
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center rounded-md px-2.5 text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setView('search');
                    setActiveIndex(0);
                    inputRef.current?.focus();
                  }}
                >
                  返回
                </button>
              </div>
              {workspaceGroups.length === 0 ? (
                <p className="px-2 py-4 text-sm text-muted-foreground">暂无可切换工作区</p>
              ) : (
                workspaceGroups.map((group) => (
                  <div key={group.tenant.id} className="min-w-0">
                    <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
                      {group.tenant.name} · {group.role === 'admin' ? '管理员' : '开发者'}
                    </p>
                    <ul className="space-y-0.5" role="group" aria-label={group.tenant.name}>
                      {group.workspaces.map((workspace) => {
                        const key = `workspace-${workspace.id}`;
                        const entryIndex = entries.findIndex((entry) => entry.key === key);
                        const selected = entryIndex === activeIndex;
                        return (
                          <li key={workspace.id} role="option" aria-selected={selected} id={optionDomId(key)}>
                            <button
                              type="button"
                              data-testid={`command-workspace-${workspace.id}`}
                              onMouseEnter={() => entryIndex >= 0 && setActiveIndex(entryIndex)}
                              onFocus={() => entryIndex >= 0 && setActiveIndex(entryIndex)}
                              onClick={() => commitWorkspaceSwitch(workspace.id)}
                              className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                selected ? 'bg-accent text-foreground' : 'text-foreground hover:bg-accent/60'
                              }`}
                            >
                              <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                                {workspace.type === 'global' ? '全局' : '普通'}
                              </span>
                              {workspace.id === currentWorkspaceId && (
                                <span className="shrink-0 text-xs text-primary">当前</span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))
              )}
            </div>
          ) : view === 'controllers' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1 text-xs font-medium text-muted-foreground">
                <span>选择实例化目标控制器（仅在线可用）</span>
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center rounded-md px-2.5 text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setView('search');
                    setActiveIndex(0);
                    inputRef.current?.focus();
                  }}
                >
                  返回
                </button>
              </div>
              <ul className="space-y-0.5" role="group" aria-label="在线控制器">
                {onlineControllers.map((controller) => {
                  const key = `controller-${controller.id}`;
                  const entryIndex = entries.findIndex((entry) => entry.key === key);
                  return (
                    <li key={controller.id} role="option" aria-selected={entryIndex === activeIndex} id={optionDomId(key)}>
                      <button
                        type="button"
                        data-testid={`command-controller-${controller.id}`}
                        onMouseEnter={() => entryIndex >= 0 && setActiveIndex(entryIndex)}
                        onFocus={() => entryIndex >= 0 && setActiveIndex(entryIndex)}
                        onClick={() => onRequestDialog('workflow', controller.id)}
                        className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          entryIndex === activeIndex ? 'bg-accent text-foreground' : 'hover:bg-accent/60'
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {controller.name || controller.hostname}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">在线</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="space-y-2">
              {!trimmedQuery && recent.length > 0 && (
                <div className="min-w-0">
                  <p className="px-2 py-1 text-xs font-medium text-muted-foreground">最近访问</p>
                  <QuickJumpResultList
                    items={recent.map((visit) => ({
                      id: visit.id,
                      kind: visit.kind,
                      title: visit.title,
                      subtitle: visit.subtitle ?? null,
                      route: visit.route,
                      workspaceId: currentWorkspaceId || null,
                      updatedAt: visit.visitedAt,
                    }))}
                    query=""
                    selectedKey={selectedKey}
                    onSelect={selectRecentOrResult}
                    onHover={(key) => {
                      const index = entries.findIndex((entry) => entry.key === key);
                      if (index >= 0) setActiveIndex(index);
                    }}
                    renderIcon={(item) => kindIcon(item.kind)}
                    kindLabel={quickJumpKindLabel}
                  />
                </div>
              )}

              {trimmedQuery && (searching || searchError || results.length > 0) && (
                <div className="min-w-0">
                  <p className="px-2 py-1 text-xs font-medium text-muted-foreground">搜索结果</p>
                  {searching && results.length === 0 ? (
                    <p className="px-2 py-4 text-sm text-muted-foreground" data-testid="command-palette-searching">
                      正在搜索…
                    </p>
                  ) : searchError ? (
                    <div
                      role="alert"
                      data-testid="command-palette-error"
                      className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
                    >
                      <span className="min-w-0 flex-1 break-words">{searchError}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        data-testid="command-palette-retry"
                        onClick={() => {
                          setSearchError(null);
                          setRetryNonce((value) => value + 1);
                        }}
                      >
                        重试
                      </Button>
                    </div>
                  ) : results.length > 0 ? (
                    <QuickJumpResultList
                      items={results}
                      query={trimmedQuery}
                      selectedKey={selectedKey}
                      onSelect={selectRecentOrResult}
                      onHover={(key) => {
                        const index = entries.findIndex((entry) => entry.key === key);
                        if (index >= 0) setActiveIndex(index);
                      }}
                      renderIcon={(item) => kindIcon(item.kind)}
                      kindLabel={quickJumpKindLabel}
                    />
                  ) : null}
                </div>
              )}

              {(trimmedQuery ? actionMatches : COMMAND_ACTIONS).length > 0 && (
                <div className="min-w-0">
                  <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    {!trimmedQuery ? '快捷动作' : '匹配的动作'}
                  </p>
                  <QuickJumpActionPanel
                    actions={trimmedQuery ? actionMatches : COMMAND_ACTIONS}
                    selectedId={selectedKey && selectedKey.startsWith('action-') ? selectedKey : null}
                    onSelect={executeAction}
                    onHover={(key) => {
                      const index = entries.findIndex((entry) => entry.key === key);
                      if (index >= 0) setActiveIndex(index);
                    }}
                    disabledReasonOf={actionDisabledReason}
                  />
                </div>
              )}
            </div>
          )}

          {showSearchEmpty && (
            <div className="px-2 py-6 text-center text-sm text-muted-foreground" data-testid="command-palette-empty">
              <p>未找到匹配项</p>
              <p className="mt-1 text-xs">可尝试其他关键词，或使用上方快捷动作。</p>
            </div>
          )}
        </div>

        {(partial || truncated || searching) && view === 'search' && (
          <div className="min-w-0 space-y-1 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {partial && (
              <p data-testid="command-palette-partial">部分来源暂不可用，结果可能不完整。</p>
            )}
            {truncated && (
              <p data-testid="command-palette-truncated">结果较多，继续输入以缩小范围。</p>
            )}
            {searching && <p>正在搜索…</p>}
          </div>
        )}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {trimmedQuery ? (
            <span className="min-w-0 truncate">
              搜索：<HighlightedText text={trimmedQuery} query={trimmedQuery} />
            </span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Command className="size-3" aria-hidden="true" />
              全局快速跳转
            </span>
          )}
          <span className="shrink-0">↑↓ 选择 · ↵ 打开 · Esc 关闭</span>
        </div>
      </div>
      </div>
    </div>
  );
}

/**
 * 唯一全局命令面板（提案 §5.2 / 实现方案 F16）：替代旧 QuickCreatePanel。
 * - 仅桌面绑定快捷键（<768px 不绑定）；捕获阶段拦截 Monaco/xterm/输入框；
 * - 保留 `agent-web:open-quick-create` 自定义事件兼容；
 * - 关闭/取消后恢复原焦点；快捷动作复用既有对话框/会话命令注册表/工作区 store/主题。
 */
export default function GlobalCommandPalette() {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [activeDialog, setActiveDialog] = useState<'session' | null>(null);
  const [workflowControllerId, setWorkflowControllerId] = useState<string | null>(null);
  const [controllersSnapshot, setControllersSnapshot] = useState<ComponentProps<typeof NewSessionDialog>['controllers']>([]);
  const [focusActionsNonce, setFocusActionsNonce] = useState(0);
  const openRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const skipRestoreRef = useRef(false);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const openPalette = useCallback((focusActions = false) => {
    if (isMobile) return;
    if (openRef.current) {
      if (focusActions) setFocusActionsNonce((value) => value + 1);
      return;
    }
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    returnFocusRef.current = active instanceof HTMLElement ? active : null;
    skipRestoreRef.current = false;
    setFocusActionsNonce(focusActions ? (value) => value + 1 : 0);
    setOpen(true);
  }, [isMobile]);

  const closePalette = useCallback(() => {
    setFocusActionsNonce(0);
    setOpen(false);
  }, []);

  const requestDialog = useCallback((kind: 'session' | 'workflow', controllerId?: string) => {
    skipRestoreRef.current = true;
    setFocusActionsNonce(0);
    setOpen(false);
    if (kind === 'session') setActiveDialog('session');
    if (kind === 'workflow' && controllerId) setWorkflowControllerId(controllerId);
  }, []);

  useEffect(() => {
    if (isMobile) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreComposition(event) || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      if (openRef.current) {
        event.preventDefault();
        event.stopPropagation();
        closePalette();
        return;
      }
      // 更高优先级模态（登录引导/确认框/其他 Dialog）打开时不抢占
      if (typeof document !== 'undefined') {
        const blocking = document.querySelector('[data-command-palette-blocked], [aria-modal="true"]');
        if (blocking) return;
      }
      event.preventDefault();
      event.stopPropagation();
      openPalette();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    const handleOpenEvent = () => {
      if (openRef.current) {
        openPalette(true);
        return;
      }
      if (typeof document !== 'undefined') {
        const blocking = document.querySelector('[data-command-palette-blocked], [aria-modal="true"]');
        if (blocking) return;
      }
      openPalette(true);
    };
    window.addEventListener('agent-web:open-quick-create', handleOpenEvent);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('agent-web:open-quick-create', handleOpenEvent);
    };
  }, [closePalette, isMobile, openPalette]);

  // 关闭后恢复原焦点（若仍存在）；打开弹窗动作由弹窗承接焦点
  useEffect(() => {
    if (open) return;
    if (skipRestoreRef.current) {
      skipRestoreRef.current = false;
      return;
    }
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target && typeof document !== 'undefined' && document.contains(target) && typeof target.focus === 'function') {
      target.focus();
    }
  }, [open]);

  const captureControllers = useCallback((controllers: ComponentProps<typeof NewSessionDialog>['controllers']) => {
    setControllersSnapshot(controllers);
  }, []);

  return (
    <>
      {open && (
        <PaletteOverlay
          onClose={closePalette}
          onRequestDialog={(kind, controllerId) => {
            if (kind === 'workflow') requestDialog(kind, controllerId);
            else requestDialog(kind);
          }}
          focusActionsNonce={focusActionsNonce}
          onEntityNavigate={() => {
            skipRestoreRef.current = true;
            returnFocusRef.current = null;
          }}
        />
      )}
      {!open && activeDialog === 'session' && (
        <QuickCreateSessionProxy onControllers={captureControllers} controllers={controllersSnapshot} onClose={() => setActiveDialog(null)} />
      )}
      {!open && workflowControllerId && (
        <InstantiateWorkflowDialog
          open
          onOpenChange={(next) => {
            if (!next) setWorkflowControllerId(null);
          }}
          controllerId={workflowControllerId}
        />
      )}
    </>
  );
}

/** 仅在选择新建会话后挂载，避免命令面板常驻引入提交链路副作用。 */
function QuickCreateSessionProxy({
  controllers,
  onControllers,
  onClose,
}: {
  controllers: ComponentProps<typeof NewSessionDialog>['controllers'];
  onControllers: (controllers: ComponentProps<typeof NewSessionDialog>['controllers']) => void;
  onClose: () => void;
}) {
  const { data } = useHomeOverview();
  const resolved = controllers.length > 0 ? controllers : data?.controllers ?? [];
  useEffect(() => {
    onControllers(resolved);
  }, [onControllers, resolved]);
  return <QuickCreateSessionDialog controllers={resolved} onClose={onClose} />;
}
