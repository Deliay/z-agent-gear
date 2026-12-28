import { useState, useEffect, useRef } from 'react';
import { useMutation } from '@apollo/client/react';
import { useNavigate } from 'react-router-dom';
import { Bell, Check, TriangleAlert } from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { ScrollArea } from './ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { HOME_OVERVIEW } from '../graphql/home';
import { MARK_ALL_TODO_READ } from '../graphql/mutations';
import { PermissionDialog } from './PermissionDialog';
import { ElicitationDialog } from './ElicitationDialog';
import { useHomeOverview } from '../stores/homeOverview';
import { useElicitationDialogState } from '../stores/elicitationDialog';
import { openHarnessLoginDialog } from '../stores/harnessLoginDialog';
import type { TodoItemData } from '../graphql/types';

function isActionablePermission(todo: TodoItemData): boolean {
  return todo.type === 'permission_request' && !!todo.data;
}

function isActionableElicitation(todo: TodoItemData): boolean {
  return todo.type === 'elicitation_request' && !!todo.elicitationData && !todo.resolution;
}

function isActionableHarnessLogin(todo: TodoItemData): boolean {
  return todo.type === 'harness_login_request' && !!todo.harnessLoginData && !todo.resolution;
}

// 可交互弹窗的待办类型（已 resolved 的问询不再自动弹出）
function isActionable(todo: TodoItemData): boolean {
  return isActionablePermission(todo) || isActionableElicitation(todo) || isActionableHarnessLogin(todo);
}

export interface TodoListPanelProps {
  /** Popover 对齐方式（在左侧 ActivityRail 中使用 'start'） */
  align?: 'start' | 'center' | 'end';
  /** 触发按钮自定义样式类 */
  triggerClassName?: string;
}

export function TodoListPanel({ align = 'end', triggerClassName }: TodoListPanelProps = {}) {
  const [selectedTodoId, setSelectedTodoId] = useState<string | null>(null);
  const [immediateTodoId, setImmediateTodoId] = useState<string | null>(null);
  const processedImmediateRef = useRef<Set<string>>(new Set());
  // 问询弹窗打开权与会话内 Banner 共享（同一时刻只有 owner 一方持有）
  const {
    todoId: elicitationTodoId,
    owner: elicitationOwner,
    snapshot: elicitationSnapshot,
    open: openElicitation,
    close: closeElicitation,
    sync: syncElicitationSnapshot,
  } = useElicitationDialogState();

  // 待办随首页聚合查询统一下发（轮询周期与首页一致：15s）
  const { data, refetch: refetchOverview } = useHomeOverview();
  const navigate = useNavigate();
  const [markAllTodoRead] = useMutation(MARK_ALL_TODO_READ, {
    refetchQueries: [{ query: HOME_OVERVIEW }],
  });

  const todos: TodoItemData[] = data?.todos ?? [];
  const unreadCount = data?.unreadTodoCount ?? 0;

  // 只存 id：轮询拿到新数据（如问询被标记 expired）时弹窗内容随之收敛
  const selectedTodo = selectedTodoId
    ? todos.find((todo) => todo.id === selectedTodoId) ?? null
    : null;
  const immediateTodo = immediateTodoId
    ? todos.find((todo) => todo.id === immediateTodoId) ?? null
    : null;
  // 问询弹窗数据按 id 从全量 todos 派生（不过滤 resolution）：轮询后自动收敛为终态；
  // todo 被 TTL 删除/limit 挤出时退回打开时快照并标记 stale，不静默卸载表单。
  // 注意：live 计算与 owner 无关——banner 持有 stale 弹窗时同样不得阻塞后续 immediate。
  const liveElicitationTodo = elicitationTodoId
    ? todos.find((todo) => todo.id === elicitationTodoId) ?? null
    : null;
  const elicitationTodo = elicitationOwner === 'todo'
    ? liveElicitationTodo ?? elicitationSnapshot
    : null;
  const elicitationStale = Boolean(elicitationTodo) && !liveElicitationTodo;
  // 只有「列表中仍存在」的问询才阻塞自动弹窗；stale（TTL/limit 移除）必须放行
  const elicitationBlocking = Boolean(liveElicitationTodo);

  // 终态同步：todo 收敛后（如 accepted/expired）刷新快照，随后被 TTL 移除仍保留终态
  useEffect(() => {
    if (liveElicitationTodo) syncElicitationSnapshot(liveElicitationTodo);
  }, [liveElicitationTodo, syncElicitationSnapshot]);

  // 面板卸载时清理自己持有的状态。StrictMode 的 mount→cleanup→mount 是 dev-only 模拟卸载：
  // cleanup 里用微任务标记区分「同 tick 重新挂载」与「真实卸载」，无条件注册 cleanup。
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueMicrotask(() => {
        if (!mountedRef.current) closeElicitation('todo');
      });
    };
  }, [closeElicitation]);

  // 检测立即优先级的待办，自动弹出全局弹窗（三种弹窗互斥）
  useEffect(() => {
    if (selectedTodoId || immediateTodoId || elicitationBlocking) return;
    const immediate = todos.find(
      (todo) => todo.priority === 'immediate' && !todo.isRead && isActionable(todo) && !processedImmediateRef.current.has(todo.id)
    );
    if (!immediate) return;
    processedImmediateRef.current.add(immediate.id);
    if (isActionableElicitation(immediate)) {
      openElicitation(immediate, 'todo');
    } else if (isActionableHarnessLogin(immediate)) {
      // 登录引导弹窗独立层级：不占用 elicitation owner，且可由 SSE 即时打开
      if (immediate.harnessLoginData) openHarnessLoginDialog(immediate.harnessLoginData);
    } else {
      setImmediateTodoId(immediate.id);
    }
  }, [todos, selectedTodoId, immediateTodoId, elicitationBlocking, openElicitation]);

  const handleMarkAllRead = async () => {
    // mutation 已带 refetchQueries: HOME_OVERVIEW，避免二次全量刷新
    await markAllTodoRead();
  };

  const handleTodoClick = (todo: TodoItemData) => {
    if (todo.type === 'cli_attention_request') {
      const sessionId = todo.cliAttentionData?.sessionId;
      if (sessionId) navigate(`/sessions/${sessionId}`);
      return;
    }
    if (todo.isRead || !isActionable(todo)) return;
    if (isActionableHarnessLogin(todo)) {
      if (todo.harnessLoginData) openHarnessLoginDialog(todo.harnessLoginData);
      return;
    }
    if (isActionableElicitation(todo)) {
      // 问询走共享弹窗状态：与 Banner 互斥，避免同一 requestId 双弹窗
      setSelectedTodoId(null);
      setImmediateTodoId(null);
      openElicitation(todo, 'todo');
      return;
    }
    closeElicitation('todo');
    setSelectedTodoId(todo.id);
  };

  const handleDialogOpenChange = (open: boolean) => {
    if (!open) {
      setSelectedTodoId(null);
      setImmediateTodoId(null);
    }
  };

  // 两种弹窗互斥：同一时刻只展示一个
  const activeTodo = selectedTodo ?? immediateTodo;

  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={triggerClassName ?? 'relative'}
            aria-label="待办事项"
          >
            <Bell className="size-[18px]" strokeWidth={1.75} />
            {unreadCount > 0 && (
              <Badge
                data-testid="todo-unread-badge"
                className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full border-0 bg-warning px-1 text-xs font-semibold tabular-nums text-warning-foreground"
              >
                {unreadCount > 99 ? '99+' : unreadCount}
              </Badge>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80" align={align}>
          <div className="flex justify-between items-center mb-2">
            <h4 className="font-medium">待办事项</h4>
            <Button variant="ghost" size="sm" onClick={handleMarkAllRead}>
              <Check className="h-4 w-4 mr-1" />
              全部已读
            </Button>
          </div>
          <ScrollArea className="h-[300px]">
            {todos.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                暂无待办事项
              </p>
            ) : (
              <div className="space-y-2">
                {todos.map((todo) => (
                  <div
                    key={todo.id}
                    className={`p-3 rounded-lg border cursor-pointer hover:bg-accent ${
                      !todo.isRead ? 'bg-accent/50' : ''
                    } ${todo.priority === 'immediate' ? 'border-l-4 border-l-warning border-warning/40 bg-warning/8' : ''}`}
                    onClick={() => handleTodoClick(todo)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{todo.title}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {todo.type === 'permission_request' && (
                          <Badge variant="outline" className="text-xs">权限</Badge>
                        )}
                        {todo.type === 'elicitation_request' && (
                          <Badge variant="outline" className="text-xs">信息请求</Badge>
                        )}
                        {todo.type === 'harness_login_request' && (
                          <Badge variant="outline" className="text-xs">登录</Badge>
                        )}
                        {todo.type === 'workflow_intervention' && (
                          <Badge className="border border-warning/30 bg-warning/15 text-xs text-warning-text">人工介入</Badge>
                        )}
                        {todo.type === 'cli_attention_request' && (
                          <Badge className="border border-warning/30 bg-warning/15 text-xs text-warning-text">
                            <TriangleAlert className="size-3" aria-hidden="true" />
                            需要关注
                          </Badge>
                        )}
                        {!todo.isRead && (
                          <div className="h-2 w-2 rounded-full bg-info" />
                        )}
                      </div>
                    </div>
                    {(todo.cliAttentionData?.message || todo.description) && (
                      <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
                        {todo.cliAttentionData?.message || todo.description}
                      </p>
                    )}
                    <p className="text-xs tabular-nums text-muted-foreground mt-1">
                      {new Date(todo.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>
        </PopoverContent>
      </Popover>

      {elicitationTodo && (
        <ElicitationDialog
          open
          stale={elicitationStale}
          onOpenChange={(open) => {
            if (!open) closeElicitation('todo');
          }}
          todo={elicitationTodo}
          onResponded={() => {
            closeElicitation('todo');
            refetchOverview();
          }}
        />
      )}

      {activeTodo && activeTodo.type !== 'elicitation_request' && (
        <PermissionDialog
          open={!!activeTodo}
          onOpenChange={handleDialogOpenChange}
          todo={activeTodo}
        />
      )}
    </>
  );
}
