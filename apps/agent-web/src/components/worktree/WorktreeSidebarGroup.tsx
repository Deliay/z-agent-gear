import { useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import type { WorkingDirectoryWorktreeData, ControllerData, SessionData } from '@/graphql/types'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuPopup,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu'
import DeleteWorktreeConfirmDialog from './DeleteWorktreeConfirmDialog'
import NewSessionDialog from '@/components/session/NewSessionDialog'
import InstantiateWorkflowDialog from '@/components/workflow/InstantiateWorkflowDialog'
import { getStatusDotColor } from '@/components/session/status-colors'
import { CLI_ATTENTION_VISUAL } from '@/lib/status-matrix'
import {
  ChevronDown,
  ChevronRight,
  GitFork,
  GitPullRequest,
  Plus,
  Trash2,
} from 'lucide-react'

function githubTrackerPath(controllerId: string, workingDirectoryId: string): string {
  const params = new URLSearchParams({ controllerId, workingDirectoryId })
  return `/github?${params.toString()}`
}

/** 每个启用工作目录/项目行的 Issues & PRs 入口（携带 controllerId/workingDirectoryId） */
function GitHubEntryButton({
  controllerId,
  workingDirectoryId,
  testId,
}: {
  controllerId: string
  workingDirectoryId: string
  testId: string
}) {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      aria-label="Issues & PRs"
      title="Issues & PRs"
      data-testid={testId}
      onClick={(event) => {
        event.stopPropagation()
        navigate(githubTrackerPath(controllerId, workingDirectoryId))
      }}
      className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
    >
      <GitPullRequest className="size-3.5" aria-hidden />
    </button>
  )
}

interface WorktreeSidebarGroupProps {
  workingDirectoryId: string
  controllerId: string
  workingDirectoryName: string
  controllers: ControllerData[]
  /** 由 homeOverview.workingDirectories.worktrees 下传的 Worktree 列表（纯展示，不再独立查询） */
  worktrees: WorkingDirectoryWorktreeData[]
  /** worktree 会话平铺展示的回退数据（无 worktree 时使用） */
  fallbackSessions: SessionData[]
  onCreate: (
    controllerId: string,
    acpServerType: string,
    workingDirectoryId: string,
    enableWorktree?: boolean,
    worktreeBranchSuffix?: string,
    mcpServerIds?: string[],
    existingWorktreePath?: string,
    modeId?: string,
    modelId?: string,
    /** 第 10 参：自定义 MCP（工作区）；缺省=按控制器默认，[] = 显式不注入 */
    customMcpServerIds?: string[],
    /** 第 11 参：系统提示词（trim 后为空视为未填） */
    systemPrompt?: string,
  ) => void
}

export default function WorktreeSidebarGroup({
  workingDirectoryId,
  controllerId,
  workingDirectoryName,
  controllers,
  worktrees,
  fallbackSessions,
  onCreate,
}: WorktreeSidebarGroupProps) {
  const [expandedWorktrees, setExpandedWorktrees] = useState<Set<string>>(new Set())
  const [deleteTarget, setDeleteTarget] = useState<WorkingDirectoryWorktreeData | null>(null)
  const [showNewSession, setShowNewSession] = useState(false)
  const [showInstantiateWorkflow, setShowInstantiateWorkflow] = useState(false)
  const [newSessionWorktreePath, setNewSessionWorktreePath] = useState<string | undefined>()

  const toggleWorktree = (path: string) => {
    setExpandedWorktrees((prev) => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }

  const handleNewSessionInWorktree = (worktreePath: string) => {
    setNewSessionWorktreePath(worktreePath)
    setShowNewSession(true)
  }

  const getBranchDisplay = (wt: WorkingDirectoryWorktreeData) => {
    return wt.branch || wt.path.split('/').filter(Boolean).pop() || 'unknown'
  }

  // 场景 1：存在 worktree - 正常渲染 worktree 列表
  if (worktrees.length > 0) {
    return (
      <>
        {worktrees.map((wt) => {
          const isExpanded = expandedWorktrees.has(wt.path)

          return (
            <li key={wt.path}>
              <div className="flex items-center gap-2 rounded px-3 py-1.5 text-sm">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2"
                  onClick={() => toggleWorktree(wt.path)}
                >
                  <span className="text-xs text-muted-foreground">
                    {isExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  </span>
                  <GitFork className="size-3 shrink-0 text-info-text" />
                  <span className="truncate text-left text-sidebar-foreground">
                    {getBranchDisplay(wt)}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {wt.sessionCount}
                  </span>
                </button>

                <GitHubEntryButton
                  controllerId={controllerId}
                  workingDirectoryId={workingDirectoryId}
                  testId={`worktree-github-entry-${wt.path}`}
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                    aria-label="添加"
                  >
                    <Plus className="size-3.5" />
                  </DropdownMenuTrigger>
                  <DropdownMenuPopup>
                    <DropdownMenuItem onClick={() => handleNewSessionInWorktree(wt.path)}>
                      新建会话
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setShowInstantiateWorkflow(true)}>
                      实例化工作流
                    </DropdownMenuItem>
                  </DropdownMenuPopup>
                </DropdownMenu>

                <button
                  type="button"
                  className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-destructive-text"
                  aria-label="删除 Worktree"
                  onClick={() => setDeleteTarget(wt)}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>

              {isExpanded && wt.sessions.length > 0 && (
                <ul className="mt-0.5 ml-1 space-y-0.5 border-l border-sidebar-border pl-1">
                  {wt.sessions.map((session) => (
                    <li key={session.id}>
                      <NavLink
                        to={`/sessions/${session.id}`}
                        className={({ isActive }) =>
                          `flex items-center gap-2 rounded px-3 py-1.5 text-sm transition-colors ${
                            isActive
                              ? 'bg-sidebar-accent text-sidebar-foreground'
                              : 'text-sidebar-foreground hover:bg-sidebar-accent'
                          }`
                        }
                      >
                        <span className={`h-2 w-2 shrink-0 rounded-full ${session.cliAttentionActive ? 'bg-warning' : getStatusDotColor(session.status)}`} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate">
                            {session.title || 'New Session'}
                          </div>
                          {session.cliAttentionActive && session.cliAttentionMessage && (
                            <div className="truncate text-xs text-warning-text" title={session.cliAttentionMessage}>
                              {session.cliAttentionMessage}
                            </div>
                          )}
                        </div>
                        {session.cliAttentionActive && (
                          <span
                            data-testid="worktree-session-attention"
                            className={`shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ${CLI_ATTENTION_VISUAL.badge}`}
                          >
                            {CLI_ATTENTION_VISUAL.label}
                          </span>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}

        {deleteTarget && (
          <DeleteWorktreeConfirmDialog
            open={!!deleteTarget}
            onOpenChange={(open) => {
              if (!open) setDeleteTarget(null)
            }}
            controllerId={controllerId}
            workingDirectoryId={workingDirectoryId}
            worktreePath={deleteTarget.path}
            sessionCount={deleteTarget.sessionCount}
            workingDirectoryName={workingDirectoryName}
          />
        )}

        {showNewSession && (
          <NewSessionDialog
            controllers={controllers}
            onClose={() => {
              setShowNewSession(false)
              setNewSessionWorktreePath(undefined)
            }}
            onCreate={(controllerId, acpServerType, workingDirectoryId, enableWorktree, worktreeBranchSuffix, mcpServerIds, existingWorktreePath, modeId, modelId, customMcpServerIds, systemPrompt) => {
              onCreate(
                controllerId,
                acpServerType,
                workingDirectoryId,
                enableWorktree,
                worktreeBranchSuffix,
                mcpServerIds,
                existingWorktreePath ?? newSessionWorktreePath,
                modeId,
                modelId,
                customMcpServerIds,
                systemPrompt,
              )
              setShowNewSession(false)
              setNewSessionWorktreePath(undefined)
            }}
            existingWorktreePath={newSessionWorktreePath}
            existingControllerId={controllerId}
            existingWorkingDirectoryId={workingDirectoryId}
          />
        )}

        <InstantiateWorkflowDialog
          open={showInstantiateWorkflow}
          onOpenChange={setShowInstantiateWorkflow}
          workingDirectoryId={workingDirectoryId}
          controllerId={controllerId}
        />
      </>
    )
  }

  // 场景 2：无 worktree - 显示默认工作目录条目
  return (
    <>
      <li>
        <div className="flex items-center gap-2 rounded px-3 py-1.5 text-sm">
          <GitFork className="size-3 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">
            {workingDirectoryName}（默认）
          </span>
          <GitHubEntryButton
            controllerId={controllerId}
            workingDirectoryId={workingDirectoryId}
            testId="worktree-github-entry-default"
          />
        </div>
      </li>
      {fallbackSessions.map((session) => (
        <li key={session.id} className="ml-1 border-l border-sidebar-border pl-1">
          <NavLink
            to={`/sessions/${session.id}`}
            className={({ isActive }) =>
              `flex items-center gap-2 rounded px-3 py-1.5 text-sm transition-colors ${
                isActive
                  ? 'bg-sidebar-accent text-sidebar-foreground'
                  : 'text-sidebar-foreground hover:bg-sidebar-accent'
              }`
            }
          >
            <span className={`h-2 w-2 shrink-0 rounded-full ${session.cliAttentionActive ? 'bg-warning' : getStatusDotColor(session.status)}`} />
            <div className="min-w-0 flex-1">
              <div className="truncate">
                {session.title || 'New Session'}
              </div>
              {session.cliAttentionActive && session.cliAttentionMessage && (
                <div className="truncate text-xs text-warning-text" title={session.cliAttentionMessage}>
                  {session.cliAttentionMessage}
                </div>
              )}
            </div>
            {session.cliAttentionActive && (
              <span
                data-testid="worktree-session-attention"
                className={`shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ${CLI_ATTENTION_VISUAL.badge}`}
              >
                {CLI_ATTENTION_VISUAL.label}
              </span>
            )}
          </NavLink>
        </li>
      ))}
    </>
  )
}