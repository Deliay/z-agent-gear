import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApolloClient, useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  FileMinus,
  FilePenLine,
  FilePlus,
  GitBranch,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { SegmentedControl } from '../../ui/segmented-control';
import { Textarea } from '../../ui/textarea';
import UnifiedDiffView from '../UnifiedDiffView';
import { SESSION_CHECKPOINTS, SESSION_GIT_STATUS, SESSION_GIT_DIFF, SESSION_PULL_REQUEST } from '../../../graphql/queries';
import {
  COMMIT_SESSION_CHANGES,
  GENERATE_SESSION_COMMIT_MESSAGE,
  PUSH_SESSION_BRANCH,
  STAGE_SESSION_GIT_FILES,
} from '../../../graphql/mutations';
import type {
  CommitSessionChangesMutation,
  CommitSessionChangesMutationVariables,
  GenerateSessionCommitMessageMutation,
  GenerateSessionCommitMessageMutationVariables,
  GitDiffScope,
  GitFileChangeType,
  PushSessionBranchMutation,
  PushSessionBranchMutationVariables,
  SessionCheckpointsQuery,
  SessionGitDiffQuery,
  SessionGitStatusQuery,
  SessionPullRequestQuery,
  StageSessionGitFilesMutation,
  StageSessionGitFilesMutationVariables,
} from '../../../graphql/generated/operations';
import { gitErrorMessage, gitGraphQLErrorMessage } from '../../../lib/git-error-messages';
import CreatePrDialog from './CreatePrDialog';

export type GitStatusData = SessionGitStatusQuery['sessionGitStatus'];
export type GitFileEntryData = GitStatusData['staged'][number];
export type SessionPullRequestData = NonNullable<SessionPullRequestQuery['sessionPullRequest']>;
type DiffScope = GitDiffScope;

export interface GitChangesPanelProps {
  sessionId: string;
  /** 父级（SessionView）统一持有的 Git 状态（角标与面板同源） */
  status: GitStatusData | null;
  statusLoading?: boolean;
  statusError?: string | null;
  /** 会话不可写：保留查看能力，禁用暂存/提交/推送/PR/AI 生成 */
  readOnly?: boolean;
  /** 刷新状态（父级查询 refetch） */
  onRefreshStatus?: () => void | Promise<unknown>;
}

interface GitSelection {
  path: string;
  /** WORKING_TREE 分侧查看：true=已暂存 / false=未暂存 / null=未跟踪合并视图 */
  staged: boolean | null;
}

type BusyAction = 'stage' | 'commit' | 'push' | 'generate';

const CHANGE_META: Record<GitFileChangeType, { label: string; className: string }> = {
  modified: { label: '修改', className: 'text-warning-text' },
  added: { label: '新增', className: 'text-info-text' },
  deleted: { label: '删除', className: 'text-destructive-text' },
  renamed: { label: '重命名', className: 'text-info-text' },
  untracked: { label: '未跟踪', className: 'text-muted-foreground' },
};

function entryIcon(changeType: GitFileChangeType) {
  if (changeType === 'added' || changeType === 'untracked') return FilePlus;
  if (changeType === 'deleted') return FileMinus;
  return FilePenLine;
}

function displayPath(entry: GitFileEntryData): string {
  return entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path;
}

interface FileGroup {
  key: 'staged' | 'unstaged' | 'untracked' | 'changes';
  title: string;
  entries: GitFileEntryData[];
  stageable: boolean;
  staged: boolean | null;
}

/**
 * 会话内 Git 变更总览与一键交付闭环面板（#722）。
 *
 * 三维度查看（未提交 / 对比基准分支 / 单轮变更）+ 分组文件树 + UnifiedDiffView +
 * 交付栏（提交说明 / AI 生成 / 提交 / 推送 / 创建或查看 PR）。
 */
export default function GitChangesPanel({
  sessionId,
  status: statusProp,
  statusLoading = false,
  statusError = null,
  readOnly = false,
  onRefreshStatus,
}: GitChangesPanelProps) {
  const client = useApolloClient();
  const [statusOverride, setStatusOverride] = useState<GitStatusData | null>(null);
  // 写 Mutation 返回最新状态时先本地原子刷新；父级查询刷新到达后让位（statusProp 引用变化）
  useEffect(() => {
    setStatusOverride(null);
  }, [statusProp]);
  const status = statusOverride ?? statusProp;
  const [scope, setScope] = useState<DiffScope>('WORKING_TREE');
  const [selection, setSelection] = useState<GitSelection | null>(null);
  const [checkpointId, setCheckpointId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [onlyStaged, setOnlyStaged] = useState(false);
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [prDialogOpen, setPrDialogOpen] = useState(false);
  const [createdPr, setCreatedPr] = useState<SessionPullRequestData | null>(null);

  const { data: checkpointsData } = useQuery<SessionCheckpointsQuery>(SESSION_CHECKPOINTS, {
    variables: { sessionId },
    skip: scope !== 'CHECKPOINT_RANGE',
    fetchPolicy: 'cache-and-network',
  });
  const checkpoints = useMemo(() => checkpointsData?.sessionCheckpoints ?? [], [checkpointsData]);

  const { data: prData } = useQuery<SessionPullRequestQuery>(SESSION_PULL_REQUEST, {
    variables: { sessionId },
    fetchPolicy: 'cache-and-network',
  });
  const pullRequest = createdPr ?? prData?.sessionPullRequest ?? null;

  // 「单轮变更」：快照 N（执行前）→ 快照 N+1（下一轮执行前）；末轮终点 = 当前工作区
  const selectedCheckpointIndex = checkpointId ? checkpoints.findIndex((item) => item.id === checkpointId) : -1;
  const fromCheckpointId = selectedCheckpointIndex >= 0 ? checkpoints[selectedCheckpointIndex].id : null;
  const toCheckpointId = selectedCheckpointIndex >= 0 ? checkpoints[selectedCheckpointIndex + 1]?.id ?? null : null;

  const diffEnabled =
    scope === 'WORKING_TREE'
      ? selection !== null
      : scope === 'VS_BASE'
        ? true
        : selectedCheckpointIndex >= 0;

  const diffVariables = useMemo(
    () => ({
      sessionId,
      scope,
      filePath: selection?.path ?? null,
      staged: scope === 'WORKING_TREE' ? selection?.staged ?? null : null,
      baseBranch: scope === 'VS_BASE' ? status?.baseBranch ?? null : null,
      fromCheckpointId: scope === 'CHECKPOINT_RANGE' ? fromCheckpointId : null,
      toCheckpointId: scope === 'CHECKPOINT_RANGE' ? toCheckpointId : null,
    }),
    [sessionId, scope, selection, status?.baseBranch, fromCheckpointId, toCheckpointId],
  );

  const {
    data: diffData,
    loading: diffLoading,
    error: diffError,
    refetch: refetchDiff,
  } = useQuery<SessionGitDiffQuery>(SESSION_GIT_DIFF, {
    variables: diffVariables,
    skip: !diffEnabled,
    fetchPolicy: 'network-only',
    notifyOnNetworkStatusChange: false,
  });

  const [stageFiles] = useMutation<StageSessionGitFilesMutation, StageSessionGitFilesMutationVariables>(
    STAGE_SESSION_GIT_FILES,
  );
  const [commitChanges] = useMutation<CommitSessionChangesMutation, CommitSessionChangesMutationVariables>(
    COMMIT_SESSION_CHANGES,
  );
  const [pushBranch] = useMutation<PushSessionBranchMutation, PushSessionBranchMutationVariables>(PUSH_SESSION_BRANCH);
  const [generateMessage] = useMutation<
    GenerateSessionCommitMessageMutation,
    GenerateSessionCommitMessageMutationVariables
  >(GENERATE_SESSION_COMMIT_MESSAGE);

  useEffect(() => {
    setSelection(null);
  }, [scope]);

  useEffect(() => {
    if (selection && status && scope === 'WORKING_TREE') {
      const all = [...(status.staged ?? []), ...(status.unstaged ?? []), ...(status.untracked ?? [])];
      if (!all.some((entry) => entry.path === selection.path)) setSelection(null);
    }
  }, [status, selection, scope]);

  const applyStatus = useCallback(
    (next: GitStatusData | null | undefined) => {
      if (!next) return;
      setStatusOverride(next);
      client.writeQuery<SessionGitStatusQuery>({
        query: SESSION_GIT_STATUS,
        variables: { sessionId },
        data: { sessionGitStatus: next },
      });
    },
    [client, sessionId],
  );

  const failWith = useCallback((code?: string | null, fallback?: string | null) => {
    const text = gitErrorMessage(code, fallback);
    setInlineError(text);
    toast.error(text);
  }, []);

  const failWithError = useCallback((error: unknown) => {
    const text = gitGraphQLErrorMessage(error);
    setInlineError(text);
    toast.error(text);
  }, []);

  const handleRefresh = useCallback(() => {
    setInlineError(null);
    void Promise.resolve(onRefreshStatus?.()).catch(() => {});
    if (diffEnabled) void refetchDiff();
  }, [onRefreshStatus, diffEnabled, refetchDiff]);

  const handleStage = useCallback(
    async (entry: GitFileEntryData, nextStaged: boolean) => {
      if (readOnly || busy) return;
      setBusy('stage');
      setInlineError(null);
      try {
        const result = await stageFiles({
          variables: { sessionId, paths: [entry.path], staged: nextStaged },
        });
        const payload = result.data?.stageSessionGitFiles;
        if (!payload?.success) {
          failWith(payload?.code, payload?.error);
          return;
        }
        applyStatus(payload.status);
        if (diffEnabled) void refetchDiff();
      } catch (error) {
        failWithError(error);
      } finally {
        setBusy(null);
      }
    },
    [readOnly, busy, stageFiles, sessionId, applyStatus, diffEnabled, refetchDiff, failWith, failWithError],
  );

  const handleGenerate = useCallback(async () => {
    if (readOnly || busy) return;
    setBusy('generate');
    setInlineError(null);
    try {
      const result = await generateMessage({ variables: { sessionId, scope } });
      const generated = result.data?.generateSessionCommitMessage;
      if (generated?.message) {
        setMessage(generated.message);
        toast.success('已生成提交说明，可修改后提交');
      } else {
        failWith('MODEL_UNAVAILABLE');
      }
    } catch (error) {
      // 失败保留用户既有输入，允许手写提交
      failWithError(error);
    } finally {
      setBusy(null);
    }
  }, [readOnly, busy, generateMessage, sessionId, scope, failWith, failWithError]);

  const handleCommit = useCallback(async () => {
    if (readOnly || busy) return;
    const trimmed = message.trim();
    if (!trimmed) {
      setInlineError('请输入提交说明');
      return;
    }
    setBusy('commit');
    setInlineError(null);
    try {
      const result = await commitChanges({
        variables: { sessionId, message: trimmed, stageAll: !onlyStaged },
      });
      const payload = result.data?.commitSessionChanges;
      if (!payload?.success) {
        failWith(payload?.code, payload?.error);
        return;
      }
      applyStatus(payload.status);
      setMessage('');
      toast.success(payload.commitSha ? `提交成功 ${payload.commitSha.slice(0, 7)}` : '提交成功');
      await Promise.all([Promise.resolve(onRefreshStatus?.()), diffEnabled ? refetchDiff() : undefined]);
    } catch (error) {
      failWithError(error);
    } finally {
      setBusy(null);
    }
  }, [
    readOnly,
    busy,
    message,
    commitChanges,
    sessionId,
    onlyStaged,
    applyStatus,
    onRefreshStatus,
    diffEnabled,
    refetchDiff,
    failWith,
    failWithError,
  ]);

  const handlePush = useCallback(async () => {
    if (readOnly || busy) return;
    setBusy('push');
    setInlineError(null);
    try {
      const result = await pushBranch({ variables: { sessionId } });
      const payload = result.data?.pushSessionBranch;
      if (!payload?.success) {
        failWith(payload?.code, payload?.error);
        return;
      }
      toast.success('推送成功');
      await Promise.all([Promise.resolve(onRefreshStatus?.()), diffEnabled ? refetchDiff() : undefined]);
    } catch (error) {
      failWithError(error);
    } finally {
      setBusy(null);
    }
  }, [readOnly, busy, pushBranch, sessionId, failWith, failWithError, onRefreshStatus, diffEnabled, refetchDiff]);

  const handlePrCreated = useCallback((pr: SessionPullRequestData) => {
    setCreatedPr(pr);
  }, []);

  const groups = useMemo<FileGroup[]>(() => {
    if (!status) return [];
    if (scope === 'WORKING_TREE') {
      return [
        { key: 'staged', title: '已暂存', entries: status.staged ?? [], stageable: true, staged: true },
        { key: 'unstaged', title: '未暂存', entries: status.unstaged ?? [], stageable: true, staged: false },
        { key: 'untracked', title: '未跟踪', entries: status.untracked ?? [], stageable: true, staged: null },
      ];
    }
    const files = diffData?.sessionGitDiff.files ?? [];
    const title =
      scope === 'VS_BASE'
        ? `相对 ${status.baseBranch ?? '基准分支'} 的变更`
        : selectedCheckpointIndex >= 0
          ? `第 ${checkpoints[selectedCheckpointIndex]?.turnSeq ?? '?'} 轮变更`
          : '单轮变更';
    return [{ key: 'changes', title, entries: files, stageable: false, staged: null }];
  }, [status, scope, diffData?.sessionGitDiff.files, selectedCheckpointIndex, checkpoints]);

  const totalVisible = groups.reduce((sum, group) => sum + (group.entries?.length ?? 0), 0);
  const selectedEntry = useMemo(() => {
    if (!selection) return null;
    for (const group of groups) {
      const found = group.entries.find((entry) => entry.path === selection.path);
      if (found) return found;
    }
    return null;
  }, [groups, selection]);

  const patchData = diffData?.sessionGitDiff;
  const patchMatchesSelection = Boolean(
    selection && patchData?.filePath && patchData.filePath === selection.path,
  );
  const diffBusy = diffEnabled && (diffLoading || (Boolean(selection) && !patchMatchesSelection));
  const diffErrorText = diffError ? gitGraphQLErrorMessage(diffError) : null;

  const currentBranch = status?.currentBranch ?? null;
  const baseBranch = status?.baseBranch ?? null;
  const ahead = status?.ahead ?? 0;
  const behind = status?.behind ?? 0;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background" data-testid="git-changes-panel">
      <div className="shrink-0 border-b border-border px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<DiffScope>
            size="sm"
            aria-label="变更查看维度"
            value={scope}
            onValueChange={(next) => {
              setScope(next);
              setInlineError(null);
            }}
            options={[
              { value: 'WORKING_TREE', label: '未提交变更' },
              { value: 'VS_BASE', label: '对比基准分支' },
              { value: 'CHECKPOINT_RANGE', label: '单轮变更' },
            ]}
          />
          <span
            className="inline-flex min-w-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
            data-testid="git-current-branch"
            title={currentBranch ?? '未知分支'}
          >
            <GitBranch className="size-3 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{currentBranch ?? '未知分支'}</span>
          </span>
          {baseBranch && (
            <span className="text-xs text-muted-foreground" data-testid="git-base-branch">
              基准 {baseBranch}
            </span>
          )}
          <span className="inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground" data-testid="git-ahead-behind">
            {ahead > 0 && (
              <span className="inline-flex items-center gap-0.5 text-success-text">
                <ArrowUp className="size-3" aria-hidden /> {ahead}
              </span>
            )}
            {behind > 0 && (
              <span className="inline-flex items-center gap-0.5 text-warning-text">
                <ArrowDown className="size-3" aria-hidden /> {behind}
              </span>
            )}
            {ahead === 0 && behind === 0 && <span>已同步</span>}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新 Git 变更"
            title="刷新"
            data-testid="git-refresh"
            onClick={handleRefresh}
            disabled={statusLoading}
            className="ml-auto text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className={`size-3.5 ${statusLoading ? 'animate-spin' : ''}`} aria-hidden />
          </Button>
        </div>
        {scope === 'CHECKPOINT_RANGE' && (
          <div className="mt-2 flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-xs text-muted-foreground">轮次快照</span>
            <select
              data-testid="git-checkpoint-select"
              aria-label="选择轮次快照"
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-card px-2 text-xs text-foreground"
              value={checkpointId ?? ''}
              onChange={(event) => setCheckpointId(event.target.value || null)}
            >
              <option value="">请选择轮次</option>
              {checkpoints.map((checkpoint, index) => (
                <option key={checkpoint.id} value={checkpoint.id}>
                  第 {checkpoint.turnSeq} 轮{index === checkpoints.length - 1 ? '（至当前工作区）' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {readOnly && (
        <div
          className="shrink-0 border-b border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
          data-testid="git-readonly-notice"
        >
          会话不可写：暂存、提交、推送与创建 PR 已禁用，仅可查看变更。
        </div>
      )}

      {inlineError && (
        <div
          className="flex shrink-0 items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text"
          role="alert"
          data-testid="git-inline-error"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 break-words">{inlineError}</span>
          <button type="button" className="shrink-0 underline-offset-2 hover:underline" onClick={() => setInlineError(null)}>
            关闭
          </button>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
        <div className="min-h-0 overflow-auto border-b border-border md:border-b-0 md:border-r" data-testid="git-file-list">
          {statusLoading && !status ? (
            <div className="p-3 text-sm text-muted-foreground" data-testid="git-status-loading">
              正在读取 Git 状态…
            </div>
          ) : statusError ? (
            <div className="space-y-2 p-3 text-sm" data-testid="git-status-error">
              <div className="text-destructive-text">{statusError}</div>
              <Button variant="outline" size="sm" onClick={handleRefresh}>
                重试
              </Button>
            </div>
          ) : !status?.isGitRepo ? (
            <div className="p-3 text-sm text-muted-foreground" data-testid="git-not-a-repo">
              当前会话不在 Git 仓库中，无法查看变更。
            </div>
          ) : scope === 'CHECKPOINT_RANGE' && selectedCheckpointIndex < 0 ? (
            <div className="p-3 text-sm text-muted-foreground" data-testid="git-checkpoint-empty">
              请选择轮次快照查看该轮变更。
            </div>
          ) : scope !== 'WORKING_TREE' && diffLoading && !diffData ? (
            <div className="p-3 text-sm text-muted-foreground" data-testid="git-list-loading">
              正在读取变更…
            </div>
          ) : scope !== 'WORKING_TREE' && diffErrorText ? (
            <div className="space-y-2 p-3 text-sm" data-testid="git-list-error">
              <div className="text-destructive-text">{diffErrorText}</div>
              <Button variant="outline" size="sm" onClick={() => void refetchDiff()}>
                重试
              </Button>
            </div>
          ) : totalVisible === 0 ? (
            <div className="p-3 text-sm text-muted-foreground" data-testid="git-empty">
              {scope === 'WORKING_TREE' ? '暂无未提交变更。' : '暂无变更。'}
            </div>
          ) : (
            <div className="py-1">
              {groups.map((group) => (
                <div key={group.key} data-testid={`git-group-${group.key}`}>
                  <div className="flex items-center justify-between px-3 py-1 text-xs font-medium text-muted-foreground">
                    <span>{group.title}</span>
                    <span className="tabular-nums">{group.entries.length}</span>
                  </div>
                  <ul>
                    {group.entries.map((entry) => {
                      const Icon = entryIcon(entry.changeType);
                      const active = selection?.path === entry.path;
                      return (
                        <li key={`${group.key}-${entry.path}`} className="min-w-0">
                          <div
                            className={`flex min-w-0 items-center gap-1.5 px-2 py-1 ${active ? 'bg-muted/70' : 'hover:bg-muted/40'}`}
                          >
                            {group.stageable && (
                              <Checkbox
                                checked={group.key === 'staged'}
                                disabled={readOnly || Boolean(busy)}
                                aria-label={`${group.key === 'staged' ? '取消暂存' : '暂存'} ${entry.path}`}
                                data-testid={`git-stage-${group.key}-${entry.path}`}
                                onCheckedChange={() => void handleStage(entry, group.key !== 'staged')}
                              />
                            )}
                            <button
                              type="button"
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                              onClick={() => setSelection({ path: entry.path, staged: group.staged })}
                              data-testid={`git-file-${group.key}-${entry.path}`}
                            >
                              <Icon className={`size-3.5 shrink-0 ${CHANGE_META[entry.changeType].className}`} aria-hidden />
                              <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={displayPath(entry)}>
                                {displayPath(entry)}
                              </span>
                              <span className={`shrink-0 text-xs ${CHANGE_META[entry.changeType].className}`}>
                                {CHANGE_META[entry.changeType].label}
                              </span>
                              {(entry.additions != null || entry.deletions != null) && (
                                <span className="shrink-0 font-mono text-xs tabular-nums">
                                  {entry.additions != null && <span className="text-success-text">+{entry.additions}</span>}
                                  {entry.deletions != null && <span className="text-destructive-text"> −{entry.deletions}</span>}
                                </span>
                              )}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex min-h-0 min-w-0 flex-col" data-testid="git-diff-area">
          {!status?.isGitRepo ? (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
              当前会话不在 Git 仓库中。
            </div>
          ) : !selection ? (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground" data-testid="git-diff-placeholder">
              选择左侧文件查看差异。
            </div>
          ) : diffBusy ? (
            <div className="flex flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground" data-testid="git-diff-loading" aria-busy="true">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              正在加载差异…
            </div>
          ) : diffErrorText ? (
            <div className="space-y-2 p-4 text-sm" data-testid="git-diff-error">
              <div className="text-destructive-text">{diffErrorText}</div>
              <Button variant="outline" size="sm" onClick={() => void refetchDiff()}>
                重试
              </Button>
            </div>
          ) : (
            <div className="min-h-0 flex-1" data-testid="git-diff-content">
              <UnifiedDiffView
                patch={patchData?.patch ?? null}
                filePath={selection.path}
                truncated={patchData?.truncated ?? false}
                sizeBytes={patchData?.sizeBytes ?? 0}
                binary={selectedEntry?.binary ?? false}
                additions={selectedEntry?.additions ?? null}
                deletions={selectedEntry?.deletions ?? null}
              />
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 space-y-2 border-t border-border bg-card/40 p-3" data-testid="git-delivery-bar">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-xs font-medium text-foreground">提交说明</span>
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-primary transition-colors hover:bg-primary/15 disabled:pointer-events-none disabled:opacity-50"
            onClick={() => void handleGenerate()}
            disabled={readOnly || Boolean(busy) || !status?.isGitRepo}
            data-testid="git-generate-message"
          >
            {busy === 'generate' ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Sparkles className="size-3" aria-hidden />}
            AI 生成
          </button>
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {onlyStaged ? '仅提交已暂存内容' : '默认全部变更一并提交'}
          </span>
        </div>
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="填写提交说明，或点击「AI 生成」"
          rows={2}
          maxLength={5000}
          disabled={!status?.isGitRepo}
          data-testid="git-commit-message"
          className="min-h-16 resize-y font-mono text-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Checkbox
              checked={onlyStaged}
              disabled={readOnly || !status?.isGitRepo}
              onCheckedChange={(checked) => setOnlyStaged(checked === true)}
              data-testid="git-only-staged"
            />
            仅提交已暂存内容
          </label>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => void handleCommit()}
              disabled={readOnly || Boolean(busy) || !status?.isGitRepo || !message.trim()}
              data-testid="git-commit"
            >
              {busy === 'commit' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              提交
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handlePush()}
              disabled={readOnly || Boolean(busy) || !status?.isGitRepo}
              data-testid="git-push"
            >
              {busy === 'push' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Upload className="size-3.5" aria-hidden />}
              推送
            </Button>
            {pullRequest ? (
              <a
                href={pullRequest.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                data-testid="git-view-pr"
              >
                <GitPullRequest className="size-3.5" aria-hidden />
                查看 PR #{pullRequest.number}
              </a>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPrDialogOpen(true)}
                disabled={readOnly || Boolean(busy) || !status?.isGitRepo}
                data-testid="git-create-pr"
              >
                <GitPullRequest className="size-3.5" aria-hidden />
                创建 PR
              </Button>
            )}
          </div>
        </div>
      </div>

      <CreatePrDialog
        open={prDialogOpen}
        onOpenChange={setPrDialogOpen}
        sessionId={sessionId}
        currentBranch={currentBranch}
        defaultBaseBranch={baseBranch}
        onCreated={handlePrCreated}
      />
    </div>
  );
}
