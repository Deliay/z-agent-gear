import mongoose from 'mongoose';
import { isAbsolute } from 'path';
import { Session } from '../models/session.js';
import { SessionCheckpoint } from '../models/session-checkpoint.js';
import { sessionService } from './session.js';
import { commitSettingsService, type ResolvedWorktreeCommitter } from './commit-settings-service.js';
import { githubService, parseGitHubPullRequestUrl, type SessionPullRequestFact } from './github.js';
import { resolveWorkingDirectoryDefaultBranch } from './working-directory-default-branch.js';
import { modelSummaryClient, ModelSummaryError } from './model-summary-client.js';
import { config } from '../config/index.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { actorFilter } from './workspace-context.js';
import { isBotSessionOwnedBy } from './bot/session-ownership.js';
import { isGitWriteTargetShared } from './git-root.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'git-changes' });

const RPC_POLL_INTERVAL_MS = 1_000;
const RPC_POLL_ATTEMPTS = 30;
const AI_TIMEOUT_MS = 30_000;
const AI_INPUT_PATCH_BUDGET = 32 * 1024;
const MESSAGE_MAX_LENGTH = 5_000;
const TITLE_MAX_LENGTH = 256;
const BODY_MAX_LENGTH = 65_536;

export type GitErrorCode =
  | 'GIT_NOT_A_REPO'
  | 'PATH_OUT_OF_BOUNDS'
  | 'CHECKPOINT_NOT_FOUND'
  | 'BASE_REF_NOT_FOUND'
  | 'DIFF_UNAVAILABLE'
  | 'NOTHING_TO_COMMIT'
  | 'NOTHING_TO_PUSH'
  | 'PUSH_REJECTED_NON_FAST_FORWARD'
  | 'PUSH_DEFAULT_BRANCH_BLOCKED'
  | 'PR_HEAD_EQUALS_BASE'
  | 'PR_DETACHED_HEAD'
  | 'PR_HEAD_NOT_PUSHED'
  | 'GITHUB_NOT_BOUND'
  | 'GH_UNAVAILABLE'
  | 'WORKSPACE_SHARED'
  | 'MODEL_UNAVAILABLE'
  | 'INSUFFICIENT_BALANCE'
  | 'CONTROLLER_UNAVAILABLE'
  | 'VALIDATION_ERROR'
  | 'UNKNOWN';

export type GitDiffScope = 'WORKING_TREE' | 'VS_BASE' | 'CHECKPOINT_RANGE';
export type GitFileChangeType = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';

export interface GitFileEntryView {
  path: string;
  oldPath?: string | null;
  changeType: GitFileChangeType;
  binary: boolean;
  additions?: number | null;
  deletions?: number | null;
}

export interface SessionGitStatusView {
  isGitRepo: boolean;
  currentBranch: string | null;
  baseBranch: string | null;
  ahead: number;
  behind: number;
  /** 是否已配置 upstream（PR 前置边界判定用；不对外暴露） */
  hasUpstream?: boolean;
  /** 远端是否存在当前分支（PR_HEAD_NOT_PUSHED 精确判定；不对外暴露） */
  hasRemoteBranch?: boolean | null;
  /** origin 远端 URL（PR 仓库解析用；不对外暴露） */
  originUrl?: string | null;
  staged: GitFileEntryView[];
  unstaged: GitFileEntryView[];
  untracked: GitFileEntryView[];
  totalCount: number;
}

export interface SessionGitDiffView {
  scope: GitDiffScope;
  baseBranch: string | null;
  fromRef: string | null;
  toRef: string | null;
  filePath: string | null;
  patch: string | null;
  truncated: boolean;
  sizeBytes: number;
  files: GitFileEntryView[];
  generatedAt: string;
}

export interface StagePayloadView {
  success: boolean;
  status: SessionGitStatusView | null;
  code: GitErrorCode | null;
  error: string | null;
}

export interface CommitPayloadView {
  success: boolean;
  commitSha: string | null;
  status: SessionGitStatusView | null;
  code: GitErrorCode | null;
  error: string | null;
}

export interface PushPayloadView {
  success: boolean;
  branch: string | null;
  remote: string | null;
  ahead: number | null;
  behind: number | null;
  code: GitErrorCode | null;
  error: string | null;
}

export interface PullRequestView extends SessionPullRequestFact {
  source: 'github_app' | 'gh_cli';
}

export interface CreatePrPayloadView {
  success: boolean;
  created: boolean;
  pullRequest: PullRequestView | null;
  code: GitErrorCode | null;
  error: string | null;
}

export interface GeneratedCommitMessageView {
  message: string;
  model: string | null;
  truncatedInput: boolean;
}

export class GitChangesError extends Error {
  constructor(
    message: string,
    public readonly code: GitErrorCode | 'NOT_FOUND',
  ) {
    super(message);
    this.name = 'GitChangesError';
  }
}

interface SessionDoc {
  _id: mongoose.Types.ObjectId;
  controllerId: mongoose.Types.ObjectId | string;
  workspaceId?: mongoose.Types.ObjectId | string | null;
  workingDirectoryId?: mongoose.Types.ObjectId | string | null;
  controllerWorkspaceId?: mongoose.Types.ObjectId | string | null;
  tenantId?: mongoose.Types.ObjectId | string | null;
  cwd?: string;
  worktreePath?: string;
  status?: string | null;
  currentModelId?: string | null;
  availableModels?: Array<{ id?: string }>;
}

interface ControllerStatusResult {
  isClean?: boolean;
  isGitRepo?: boolean;
  currentBranch?: string | null;
  baseBranch?: string | null;
  ahead?: number;
  behind?: number;
  gitTopLevel?: string | null;
  originUrl?: string | null;
  hasUpstream?: boolean;
  hasRemoteBranch?: boolean | null;
  staged?: GitFileEntryView[];
  unstaged?: GitFileEntryView[];
  untracked?: GitFileEntryView[];
  error?: string;
}

interface ControllerDiffResult {
  files?: GitFileEntryView[];
  filePath?: string;
  patch?: string;
  truncated?: boolean;
  sizeBytes?: number;
  code?: string;
  error?: string;
}

const ERROR_MESSAGES: Record<GitErrorCode, string> = {
  GIT_NOT_A_REPO: '当前会话不在 Git 仓库中',
  PATH_OUT_OF_BOUNDS: '文件路径不在当前会话运行目录内',
  CHECKPOINT_NOT_FOUND: '所选轮次快照不可用',
  BASE_REF_NOT_FOUND: '基准分支不存在，无法对比',
  DIFF_UNAVAILABLE: '差异获取失败，请稍后重试',
  NOTHING_TO_COMMIT: '没有可提交的变更',
  NOTHING_TO_PUSH: '没有可推送的新提交',
  PUSH_REJECTED_NON_FAST_FORWARD: '远端有新提交，请先拉取整合后重试',
  PUSH_DEFAULT_BRANCH_BLOCKED: '默认分支禁止强推',
  PR_HEAD_EQUALS_BASE: '当前分支与目标分支相同，无法创建 PR',
  PR_DETACHED_HEAD: '当前处于分离头状态，请先切换到分支',
  PR_HEAD_NOT_PUSHED: '当前分支尚未推送到远端，请先推送后再创建 PR',
  GITHUB_NOT_BOUND: '未绑定 GitHub，无法创建 PR',
  GH_UNAVAILABLE: '当前环境不支持创建/查看 PR',
  WORKSPACE_SHARED: '当前工作目录正被其他活跃会话共享，无法执行写操作',
  MODEL_UNAVAILABLE: 'AI 生成失败，请手写提交说明',
  INSUFFICIENT_BALANCE: '模型余额不足，无法生成提交说明',
  CONTROLLER_UNAVAILABLE: '执行环境离线或超时，请稍后重试',
  VALIDATION_ERROR: '参数校验失败',
  UNKNOWN: '操作失败，请稍后重试',
};

function errorMessage(code: GitErrorCode | undefined, fallback?: string): string {
  if (code && code in ERROR_MESSAGES) return ERROR_MESSAGES[code];
  return fallback || ERROR_MESSAGES.UNKNOWN;
}

const KNOWN_CODES = new Set(Object.keys(ERROR_MESSAGES));

function normalizeCode(code: unknown): GitErrorCode {
  return typeof code === 'string' && KNOWN_CODES.has(code) ? (code as GitErrorCode) : 'UNKNOWN';
}

function emptyStatus(): SessionGitStatusView {
  return {
    isGitRepo: false,
    currentBranch: null,
    baseBranch: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    totalCount: 0,
  };
}

/**
 * 会话内 Git 变更总览与一键交付闭环编排（agent-api 唯一入口）。
 *
 * 守卫矩阵（D5）：归属 → 只读六场景（写接口，含 AI 生成）→ 非 Git → 共享仓库 → 路径边界 →
 * 参数校验 → 默认分支防强推。读接口（status/diff/PR 查看）保留只读会话可查。
 */
export class GitChangesService {
  async status(sessionId: string, userId: string): Promise<SessionGitStatusView> {
    const session = await this.requireSession(sessionId, userId);
    const result = await this.requestStatus(session, userId);
    if (!result) return emptyStatus();
    return this.mapStatus(result);
  }

  async diff(
    sessionId: string,
    userId: string,
    input: {
      scope: GitDiffScope;
      filePath?: string | null;
      staged?: boolean | null;
      baseBranch?: string | null;
      fromCheckpointId?: string | null;
      toCheckpointId?: string | null;
    },
  ): Promise<SessionGitDiffView> {
    const session = await this.requireSession(sessionId, userId);
    const path = this.sessionPath(session);
    if (!path) throw new GitChangesError(ERROR_MESSAGES.GIT_NOT_A_REPO, 'GIT_NOT_A_REPO');

    if (input.filePath && !this.isSafeRelativePath(input.filePath)) {
      throw new GitChangesError(ERROR_MESSAGES.PATH_OUT_OF_BOUNDS, 'PATH_OUT_OF_BOUNDS');
    }
    if (input.baseBranch && !this.isSafeRefName(input.baseBranch)) {
      throw new GitChangesError('invalid baseBranch', 'VALIDATION_ERROR');
    }

    let baseBranch = input.baseBranch ?? null;
    if (input.scope === 'VS_BASE' && !baseBranch) {
      baseBranch = await this.resolveBaseBranch(session, userId);
    }

    let fromRef: string | null = null;
    let toRef: string | null = null;
    if (input.scope === 'CHECKPOINT_RANGE') {
      if (!input.fromCheckpointId) {
        throw new GitChangesError('fromCheckpointId is required', 'VALIDATION_ERROR');
      }
      fromRef = await this.resolveCheckpointSha(sessionId, input.fromCheckpointId);
      if (input.toCheckpointId) {
        toRef = await this.resolveCheckpointSha(sessionId, input.toCheckpointId);
      }
    }

    const requestId = this.requestId('gitdiff');
    const result = await this.rpc<ControllerDiffResult>(
      {
        type: 'git:diff',
        requestId,
        controllerId: String(session.controllerId),
        path,
        scope: input.scope,
        ...(input.filePath ? { filePath: input.filePath } : {}),
        ...(input.staged !== undefined && input.staged !== null ? { staged: input.staged } : {}),
        ...(baseBranch ? { baseBranch } : {}),
        ...(fromRef ? { fromRef } : {}),
        ...(toRef ? { toRef } : {}),
      },
      `git:diff:${requestId}`,
    );

    if (!result) {
      throw new GitChangesError(ERROR_MESSAGES.DIFF_UNAVAILABLE, 'DIFF_UNAVAILABLE');
    }
    if (result.code) {
      const code = normalizeCode(result.code);
      throw new GitChangesError(errorMessage(code, result.error), code);
    }

    return {
      scope: input.scope,
      baseBranch,
      fromRef,
      toRef,
      filePath: input.filePath ?? result.filePath ?? null,
      patch: result.patch ?? null,
      truncated: result.truncated === true,
      sizeBytes: Number(result.sizeBytes ?? 0),
      files: (result.files ?? []).map((file) => this.mapFileEntry(file)),
      generatedAt: new Date().toISOString(),
    };
  }

  async stage(
    sessionId: string,
    userId: string,
    paths: string[],
    staged: boolean,
  ): Promise<StagePayloadView> {
    await this.assertWritable(sessionId, userId);
    if (await this.isWriteTargetShared(sessionId, userId)) {
      return {
        success: false,
        status: null,
        code: 'WORKSPACE_SHARED',
        error: ERROR_MESSAGES.WORKSPACE_SHARED,
      };
    }
    if (paths.length === 0) {
      return {
        success: false,
        status: null,
        code: 'VALIDATION_ERROR',
        error: 'paths must not be empty',
      };
    }
    for (const path of paths) {
      if (!this.isSafeRelativePath(path)) {
        return {
          success: false,
          status: null,
          code: 'PATH_OUT_OF_BOUNDS',
          error: ERROR_MESSAGES.PATH_OUT_OF_BOUNDS,
        };
      }
    }

    const session = await this.requireSession(sessionId, userId);
    const requestId = this.requestId('gitstage');
    const result = await this.rpc<{ success?: boolean; code?: string; error?: string }>(
      {
        type: 'git:stage',
        requestId,
        controllerId: String(session.controllerId),
        path: this.sessionPath(session),
        paths,
        staged,
      },
      `git:stage:${requestId}`,
    );

    if (!result) {
      return {
        success: false,
        status: null,
        code: 'CONTROLLER_UNAVAILABLE',
        error: ERROR_MESSAGES.CONTROLLER_UNAVAILABLE,
      };
    }
    if (result.success === false || result.code) {
      const code = normalizeCode(result.code);
      return { success: false, status: null, code, error: errorMessage(code, result.error) };
    }

    const status = await this.status(sessionId, userId);
    return { success: true, status, code: null, error: null };
  }

  async commit(
    sessionId: string,
    userId: string,
    message: string,
    stageAll: boolean | null | undefined,
  ): Promise<CommitPayloadView> {
    await this.assertWritable(sessionId, userId);
    if (await this.isWriteTargetShared(sessionId, userId)) {
      return {
        success: false,
        commitSha: null,
        status: null,
        code: 'WORKSPACE_SHARED',
        error: ERROR_MESSAGES.WORKSPACE_SHARED,
      };
    }
    const trimmed = typeof message === 'string' ? message.trim() : '';
    if (!trimmed || trimmed.length > MESSAGE_MAX_LENGTH) {
      return {
        success: false,
        commitSha: null,
        status: null,
        code: 'VALIDATION_ERROR',
        error: `message must be 1-${MESSAGE_MAX_LENGTH} characters`,
      };
    }

    const session = await this.requireSession(sessionId, userId);
    const committer = await commitSettingsService.resolveWorktreeCommitter(userId).catch(() => null);
    const requestId = this.requestId('gitcommit');
    const result = await this.rpc<{
      success?: boolean;
      commitHash?: string;
      code?: string;
      error?: string;
    }>(
      {
        type: 'git:commit',
        requestId,
        controllerId: String(session.controllerId),
        path: this.sessionPath(session),
        message: trimmed,
        stageAll: stageAll ?? true,
        ...(committer ? { committer } : {}),
      },
      `git:commit:${requestId}`,
    );

    if (!result) {
      return {
        success: false,
        commitSha: null,
        status: null,
        code: 'CONTROLLER_UNAVAILABLE',
        error: ERROR_MESSAGES.CONTROLLER_UNAVAILABLE,
      };
    }
    if (result.success === false || result.code) {
      const code = normalizeCode(result.code);
      return {
        success: false,
        commitSha: null,
        status: null,
        code,
        error: errorMessage(code, result.error),
      };
    }

    const status = await this.status(sessionId, userId);
    logger.info({ sessionId, commitSha: result.commitHash }, 'commit created');
    return {
      success: true,
      commitSha: result.commitHash ?? null,
      status,
      code: null,
      error: null,
    };
  }

  async push(sessionId: string, userId: string): Promise<PushPayloadView> {
    await this.assertWritable(sessionId, userId);
    if (await this.isWriteTargetShared(sessionId, userId)) {
      return {
        success: false,
        branch: null,
        remote: null,
        ahead: null,
        behind: null,
        code: 'WORKSPACE_SHARED',
        error: ERROR_MESSAGES.WORKSPACE_SHARED,
      };
    }
    const session = await this.requireSession(sessionId, userId);
    const requestId = this.requestId('gitpush');
    const result = await this.rpc<{
      success?: boolean;
      branch?: string;
      remote?: string;
      ahead?: number;
      behind?: number;
      code?: string;
      error?: string;
    }>(
      {
        type: 'git:push',
        requestId,
        controllerId: String(session.controllerId),
        path: this.sessionPath(session),
        setUpstream: true,
      },
      `git:push:${requestId}`,
    );

    if (!result) {
      return {
        success: false,
        branch: null,
        remote: null,
        ahead: null,
        behind: null,
        code: 'CONTROLLER_UNAVAILABLE',
        error: ERROR_MESSAGES.CONTROLLER_UNAVAILABLE,
      };
    }
    if (result.success === false || result.code) {
      const code = normalizeCode(result.code);
      return {
        success: false,
        branch: result.branch ?? null,
        remote: result.remote ?? null,
        ahead: result.ahead ?? null,
        behind: result.behind ?? null,
        code,
        error: errorMessage(code, result.error),
      };
    }
    logger.info(
      { sessionId, branch: result.branch ?? null, ahead: result.ahead ?? null, behind: result.behind ?? null },
      'push completed',
    );
    return {
      success: true,
      branch: result.branch ?? null,
      remote: result.remote ?? null,
      ahead: result.ahead ?? null,
      behind: result.behind ?? null,
      code: null,
      error: null,
    };
  }

  async createPullRequest(
    sessionId: string,
    userId: string,
    input: { title: string; body?: string | null; baseBranch?: string | null; draft?: boolean | null },
  ): Promise<CreatePrPayloadView> {
    await this.assertWritable(sessionId, userId);
    if (await this.isWriteTargetShared(sessionId, userId)) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'WORKSPACE_SHARED',
        error: ERROR_MESSAGES.WORKSPACE_SHARED,
      };
    }
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > TITLE_MAX_LENGTH) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'VALIDATION_ERROR',
        error: `title must be 1-${TITLE_MAX_LENGTH} characters`,
      };
    }
    const body = input.body ?? '';
    if (typeof body !== 'string' || body.length > BODY_MAX_LENGTH) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'VALIDATION_ERROR',
        error: `body must be at most ${BODY_MAX_LENGTH} characters`,
      };
    }
    if (input.baseBranch && !this.isSafeRefName(input.baseBranch)) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'VALIDATION_ERROR',
        error: 'invalid baseBranch',
      };
    }

    const session = await this.requireSession(sessionId, userId);
    const status = await this.status(sessionId, userId);
    if (!status.isGitRepo) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'GIT_NOT_A_REPO',
        error: ERROR_MESSAGES.GIT_NOT_A_REPO,
      };
    }
    const headBranch = status.currentBranch;
    if (!headBranch) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'PR_DETACHED_HEAD',
        error: ERROR_MESSAGES.PR_DETACHED_HEAD,
      };
    }
    const baseBranch = input.baseBranch || status.baseBranch;
    if (baseBranch && headBranch === baseBranch) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'PR_HEAD_EQUALS_BASE',
        error: ERROR_MESSAGES.PR_HEAD_EQUALS_BASE,
      };
    }
    // D8：仅「无 upstream 且远端无该分支」才拦截；git push origin <branch>（不带 -u）后仍可建 PR。
    if (status.hasUpstream === false && status.hasRemoteBranch === false) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'PR_HEAD_NOT_PUSHED',
        error: ERROR_MESSAGES.PR_HEAD_NOT_PUSHED,
      };
    }

    const path = this.sessionPath(session);
    const repoFullName = await githubService
      .resolveRepoFullNameForSession(userId, String(session.controllerId), path, status.originUrl ?? null)
      .catch(() => null);

    if (repoFullName) {
      try {
        const existing = await githubService.findOpenPullRequest(userId, repoFullName, headBranch);
        if (existing) {
          logger.info(
            { sessionId, number: existing.number, source: 'github_app', created: false },
            'pull request reused',
          );
          return {
            success: true,
            created: false,
            pullRequest: { ...existing, source: 'github_app' },
            code: null,
            error: null,
          };
        }
        const created = await githubService.createPullRequest(userId, repoFullName, {
          title,
          body,
          base: baseBranch || 'main',
          head: headBranch,
          draft: input.draft === true,
        });
        logger.info(
          { sessionId, repoFullName, number: created.number, source: 'github_app' },
          'pull request created',
        );
        return {
          success: true,
          created: true,
          pullRequest: { ...created, source: 'github_app' },
          code: null,
          error: null,
        };
      } catch (err) {
        // D7：App 通道失败（422 head invalid / 网络 / 未授权）不误报「未绑定」，回退 gh 通道
        logger.warn({ err, sessionId, repoFullName }, 'github app pull request failed, fallback to gh');
      }
    }

    return this.createPullRequestViaGh(session, headBranch, baseBranch, {
      title,
      body,
      draft: input.draft === true,
    });
  }

  async getPullRequest(sessionId: string, userId: string): Promise<PullRequestView | null> {
    const session = await this.requireSession(sessionId, userId);
    const status = await this.status(sessionId, userId);
    if (!status.isGitRepo || !status.currentBranch) return null;

    const path = this.sessionPath(session);
    const repoFullName = await githubService
      .resolveRepoFullNameForSession(userId, String(session.controllerId), path, status.originUrl ?? null)
      .catch(() => null);
    if (repoFullName) {
      try {
        const fact =
          (await githubService.findOpenPullRequest(userId, repoFullName, status.currentBranch)) ??
          (await githubService.listRecentPullRequest(userId, repoFullName, status.currentBranch));
        return fact ? { ...fact, source: 'github_app' } : null;
      } catch (err) {
        logger.warn({ err, sessionId, repoFullName }, 'github app pull request query failed, fallback to gh');
      }
    }

    const requestId = this.requestId('gitpr');
    const result = await this.rpc<{
      success?: boolean;
      number?: number;
      url?: string;
      title?: string;
      state?: string;
      draft?: boolean;
      baseBranch?: string;
      headBranch?: string;
      code?: string;
    }>(
      {
        type: 'git:pr',
        requestId,
        controllerId: String(session.controllerId),
        path,
        action: 'view',
      },
      `git:pr:${requestId}`,
    );
    if (!result?.success || typeof result.number !== 'number' || !result.url) return null;
    return {
      number: result.number,
      url: result.url,
      title: result.title ?? '',
      state: this.normalizePrState(result.state),
      draft: result.draft === true,
      baseBranch: result.baseBranch ?? status.baseBranch ?? '',
      headBranch: result.headBranch ?? status.currentBranch,
      source: 'gh_cli',
    };
  }

  /**
   * 解析会话当前分支关联 PR 上下文（供 PR 反馈回传与 sessionPullRequestDetails 复用）：
   * 复用既有 getPullRequest 双通道解析；repoFullName 由 PR URL 优先，回退 origin/binding 归一。
   */
  async resolveSessionPullRequestContext(
    sessionId: string,
    userId: string,
  ): Promise<{ pullRequest: PullRequestView; repoFullName: string; number: number } | null> {
    const pullRequest = await this.getPullRequest(sessionId, userId);
    if (!pullRequest) return null;
    const parsed = parseGitHubPullRequestUrl(pullRequest.url);
    let repoFullName = parsed?.repoFullName ?? null;
    if (!repoFullName) {
      const session = await this.requireSession(sessionId, userId);
      const status = await this.status(sessionId, userId);
      const path = this.sessionPath(session);
      repoFullName = await githubService
        .resolveRepoFullNameForSession(userId, String(session.controllerId), path, status.originUrl ?? null)
        .catch(() => null);
    }
    if (!repoFullName) return null;
    return { pullRequest, repoFullName, number: pullRequest.number };
  }

  async generateCommitMessage(
    sessionId: string,
    userId: string,
    scope: GitDiffScope = 'WORKING_TREE',
  ): Promise<GeneratedCommitMessageView> {
    const startedAt = Date.now();
    await this.assertWritable(sessionId, userId);
    if (await this.isWriteTargetShared(sessionId, userId)) {
      throw new GitChangesError(ERROR_MESSAGES.WORKSPACE_SHARED, 'WORKSPACE_SHARED');
    }
    const session = await this.requireSession(sessionId, userId);

    const model =
      session.currentModelId ||
      session.availableModels?.map((entry) => entry.id).find((id): id is string => Boolean(id)) ||
      null;
    if (!model || !config.cloudHostModelBaseUrl || !session.tenantId) {
      throw new GitChangesError(ERROR_MESSAGES.MODEL_UNAVAILABLE, 'MODEL_UNAVAILABLE');
    }

    let diff: SessionGitDiffView | null = null;
    try {
      diff = await this.diff(sessionId, userId, { scope });
    } catch {
      diff = null;
    }

    const statLines = (diff?.files ?? []).map(
      (file) => `${file.changeType}\t${file.path}\t+${file.additions ?? 0}/-${file.deletions ?? 0}`,
    );
    let statText = statLines.join('\n');
    let truncatedInput = false;
    const budget = AI_INPUT_PATCH_BUDGET;
    let used = Buffer.byteLength(statText, 'utf8');
    if (used > budget) {
      statText = Buffer.from(statText, 'utf8').subarray(0, budget).toString('utf8');
      used = budget;
      truncatedInput = true;
    }

    // 按输入预算纳入单文件 patch（二进制跳过；超预算截断并标注 truncatedInput）
    // 文件数上限 + 连续空/截断即停：避免大量无 patch 文件导致 O(n) 次 RPC。
    let patchText = '';
    let attemptedFiles = 0;
    let emptyStreak = 0;
    const MAX_PATCH_FILES = 20;
    for (const file of diff?.files ?? []) {
      if (used >= budget || attemptedFiles >= MAX_PATCH_FILES || emptyStreak >= 5) {
        truncatedInput = true;
        break;
      }
      if (file.binary) continue;
      attemptedFiles += 1;
      let fileDiff: SessionGitDiffView | null = null;
      try {
        fileDiff = await this.diff(sessionId, userId, { scope, filePath: file.path });
      } catch {
        fileDiff = null;
      }
      const patch = fileDiff?.patch ?? '';
      if (!patch) {
        if (fileDiff?.truncated) truncatedInput = true;
        emptyStreak += 1;
        continue;
      }
      emptyStreak = 0;
      const remaining = budget - used;
      const bytes = Buffer.from(patch, 'utf8');
      if (bytes.length > remaining) {
        patchText += bytes.subarray(0, remaining).toString('utf8');
        used += remaining;
        truncatedInput = true;
        break;
      }
      patchText += patch;
      used += bytes.length;
      if (fileDiff?.truncated) truncatedInput = true;
    }

    const input = [statText, patchText ? `差异:\n${patchText}` : '']
      .filter(Boolean)
      .join('\n\n');

    const messages = [
      {
        role: 'system' as const,
        content:
          '你是 Git 提交说明生成助手。仅输出一行 Conventional Commits 提交说明（type(scope): subject），不要代码块，不要解释。',
      },
      {
        role: 'user' as const,
        content: `请根据以下变更生成提交说明：\n${input || '（无文件变更）'}`,
      },
    ];

    try {
      const completion = await modelSummaryClient.generateText({
        sessionId,
        tenantId: String(session.tenantId),
        candidates: [model],
        messages,
        timeoutMs: AI_TIMEOUT_MS,
        name: `commit-msg:${sessionId}`,
      });
      logger.info(
        {
          sessionId,
          model: completion.model || model,
          truncatedInput,
          durationMs: Date.now() - startedAt,
        },
        'commit message generated',
      );
      return {
        message: this.normalizeCommitMessage(completion.content),
        model: completion.model || model,
        truncatedInput,
      };
    } catch (err) {
      if (err instanceof ModelSummaryError && err.code === 'INSUFFICIENT_BALANCE') {
        throw new GitChangesError(ERROR_MESSAGES.INSUFFICIENT_BALANCE, 'INSUFFICIENT_BALANCE');
      }
      logger.warn({ err, sessionId }, 'generate commit message failed');
      throw new GitChangesError(ERROR_MESSAGES.MODEL_UNAVAILABLE, 'MODEL_UNAVAILABLE');
    }
  }
  // ---------------------------------------------------------------------------
  // 守卫与取数
  // ---------------------------------------------------------------------------

  private async requireSession(sessionId: string, userId: string): Promise<SessionDoc> {
    const session = (await Session.findOne({
      _id: sessionId,
      ...actorFilter(userId),
    }).lean()) as unknown as SessionDoc | null;
    if (
      !session ||
      !isBotSessionOwnedBy(session as unknown as Record<string, unknown>, userId)
    ) {
      throw new GitChangesError('Session not found', 'NOT_FOUND');
    }
    return session;
  }

  private async assertWritable(sessionId: string, userId: string): Promise<void> {
    const session = await this.requireSession(sessionId, userId);
    // 已结束会话不允许写（PRD 3.5/4.2）。`resolveReadOnlyReason` 不含 ended（避免阻断 resume 等合法流程），
    // Git 交付写路径在此单独拦截，与前端 effectiveWritable 双保险。
    if (session.status === 'ended') throw new Error('session is ended');
    await sessionService.assertSessionWritable(sessionId, userId);
  }

  private async isWriteTargetShared(sessionId: string, userId: string): Promise<boolean> {
    const session = await this.requireSession(sessionId, userId);
    return isGitWriteTargetShared(session);
  }

  private async requestStatus(
    session: SessionDoc,
    userId: string,
  ): Promise<ControllerStatusResult | null> {
    const path = this.sessionPath(session);
    if (!path) return null;
    const baseBranch = await this.resolveBaseBranch(session, userId);
    const requestId = this.requestId('gitstatus');
    return this.rpc<ControllerStatusResult>(
      {
        type: 'git:status',
        requestId,
        controllerId: String(session.controllerId),
        path,
        ...(baseBranch ? { baseBranch } : {}),
      },
      `git:status:${requestId}`,
    );
  }

  private async resolveBaseBranch(session: SessionDoc, userId: string): Promise<string | null> {
    const workingDirectoryId = session.workingDirectoryId ?? session.controllerWorkspaceId;
    if (!workingDirectoryId) return null;
    try {
      const resolved = await Promise.race([
        resolveWorkingDirectoryDefaultBranch({
          userId: userId || String((session as { userId?: unknown }).userId ?? ''),
          controllerId: String(session.controllerId),
          workingDirectoryId: String(workingDirectoryId),
        }),
        new Promise<null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 2_000);
          timer.unref?.();
        }),
      ]);
      return resolved ?? null;
    } catch {
      return null;
    }
  }

  private mapStatus(result: ControllerStatusResult): SessionGitStatusView {
    const staged = (result.staged ?? []).map((file) => this.mapFileEntry(file));
    const unstaged = (result.unstaged ?? []).map((file) => this.mapFileEntry(file));
    const untracked = (result.untracked ?? []).map((file) => this.mapFileEntry(file));
    const allPaths = new Set<string>();
    for (const entry of [...staged, ...unstaged, ...untracked]) allPaths.add(entry.path);
    return {
      isGitRepo: result.isGitRepo ?? Boolean(result.gitTopLevel),
      currentBranch: result.currentBranch ?? null,
      baseBranch: result.baseBranch ?? null,
      ahead: Number(result.ahead ?? 0),
      behind: Number(result.behind ?? 0),
      hasUpstream: result.hasUpstream,
      hasRemoteBranch: result.hasRemoteBranch,
      originUrl: result.originUrl ?? null,
      staged,
      unstaged,
      untracked,
      totalCount: allPaths.size,
    };
  }

  private mapFileEntry(file: GitFileEntryView): GitFileEntryView {
    return {
      path: file.path,
      oldPath: file.oldPath ?? null,
      changeType: file.changeType ?? 'modified',
      binary: file.binary === true,
      additions: file.additions ?? null,
      deletions: file.deletions ?? null,
    };
  }

  private async resolveCheckpointSha(sessionId: string, checkpointId: string): Promise<string> {
    let checkpoint = null;
    try {
      checkpoint = await SessionCheckpoint.findOne({ _id: checkpointId, sessionId }).lean();
    } catch {
      checkpoint = null;
    }
    if (!checkpoint || typeof checkpoint.commitSha !== 'string') {
      throw new GitChangesError(ERROR_MESSAGES.CHECKPOINT_NOT_FOUND, 'CHECKPOINT_NOT_FOUND');
    }
    return checkpoint.commitSha;
  }

  private async createPullRequestViaGh(
    session: SessionDoc,
    headBranch: string,
    baseBranch: string | null,
    input: { title: string; body: string; draft: boolean },
  ): Promise<CreatePrPayloadView> {
    // D8：创建前先查既有 open PR；命中即复用（幂等），view 失败/closed/merged 不阻断 create。
    const viewId = this.requestId('gitprview');
    const view = await this.rpc<{
      success?: boolean;
      number?: number;
      url?: string;
      title?: string;
      state?: string;
      draft?: boolean;
      baseBranch?: string;
      headBranch?: string;
      code?: string;
      error?: string;
    }>(
      {
        type: 'git:pr',
        requestId: viewId,
        controllerId: String(session.controllerId),
        path: this.sessionPath(session),
        action: 'view',
      },
      `git:pr:${viewId}`,
    );
    if (
      view?.success &&
      typeof view.number === 'number' &&
      view.url &&
      this.normalizePrState(view.state) === 'open'
    ) {
      logger.info(
        { sessionId: String(session._id), number: view.number, source: 'gh_cli', created: false },
        'pull request reused',
      );
      return {
        success: true,
        created: false,
        pullRequest: {
          number: view.number,
          url: view.url,
          title: view.title ?? input.title,
          state: 'open',
          draft: view.draft ?? input.draft,
          baseBranch: view.baseBranch ?? baseBranch ?? '',
          headBranch: view.headBranch ?? headBranch,
          source: 'gh_cli',
        },
        code: null,
        error: null,
      };
    }

    const requestId = this.requestId('gitpr');
    const result = await this.rpc<{
      success?: boolean;
      number?: number;
      url?: string;
      title?: string;
      state?: string;
      draft?: boolean;
      baseBranch?: string;
      headBranch?: string;
      existed?: boolean;
      code?: string;
      error?: string;
    }>(
      {
        type: 'git:pr',
        requestId,
        controllerId: String(session.controllerId),
        path: this.sessionPath(session),
        action: 'create',
        title: input.title,
        body: input.body,
        ...(baseBranch ? { baseBranch } : {}),
        draft: input.draft,
      },
      `git:pr:${requestId}`,
    );

    if (!result) {
      return {
        success: false,
        created: false,
        pullRequest: null,
        code: 'GH_UNAVAILABLE',
        error: ERROR_MESSAGES.GH_UNAVAILABLE,
      };
    }
    if (result.success === false || result.code || typeof result.number !== 'number' || !result.url) {
      const code = normalizeCode(result.code);
      return {
        success: false,
        created: false,
        pullRequest: null,
        code,
        error: errorMessage(code, result.error),
      };
    }
    logger.info(
      { sessionId: String(session._id), number: result.number, source: 'gh_cli', created: result.existed !== true },
      'pull request created',
    );
    return {
      success: true,
      created: result.existed !== true,
      pullRequest: {
        number: result.number,
        url: result.url,
        title: result.title ?? input.title,
        state: this.normalizePrState(result.state),
        draft: result.draft ?? input.draft,
        baseBranch: result.baseBranch ?? baseBranch ?? '',
        headBranch: result.headBranch ?? headBranch,
        source: 'gh_cli',
      },
      code: null,
      error: null,
    };
  }

  /** PR state 双通道统一小写（open | closed | merged；merged 优先）。 */
  private normalizePrState(state: string | null | undefined): string {
    const value = (state ?? '').trim().toLowerCase();
    if (value === 'merged' || value === 'closed') return value;
    if (!value) return 'open';
    return value;
  }

  private sessionPath(session: SessionDoc): string {
    return session.worktreePath || session.cwd || '';
  }

  private isSafeRelativePath(path: string): boolean {
    if (!path || path.includes('\0') || isAbsolute(path)) return false;
    const segments = path.split(/[\\/]/);
    return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
  }

  /** 引用名/分支名形态校验（拒绝 - 开头、空白、控制字符与 Git 禁用字符）。 */
  private isSafeRefName(value: string): boolean {
    if (!value || value.length > 255) return false;
    if (value.startsWith('-')) return false;
    if (/[\s\0\r\n~^:?*\[\\]/.test(value)) return false;
    if (value.includes('..') || value.endsWith('.') || value.endsWith('.lock')) return false;
    return true;
  }

  private normalizeCommitMessage(raw: string): string {
    let message = (raw ?? '').trim();
    const fence = message.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
    if (fence) message = fence[1].trim();
    message = message.replace(/^["'`]+|["'`]+$/g, '').trim();
    return message.slice(0, MESSAGE_MAX_LENGTH);
  }

  private requestId(prefix: string): string {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  private async rpc<T>(command: Record<string, unknown>, key: string): Promise<T | null> {
    await publish('session:command', command);
    return this.waitForResult<T>(key);
  }

  private async waitForResult<T>(key: string): Promise<T | null> {
    const redis = getRedisClient();
    for (let attempt = 0; attempt < RPC_POLL_ATTEMPTS; attempt += 1) {
      const raw = await redis.get(key);
      if (raw) {
        await redis.del(key).catch(() => {});
        try {
          return JSON.parse(raw) as T;
        } catch {
          return null;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, RPC_POLL_INTERVAL_MS));
    }
    return null;
  }
}

export const gitChangesService = new GitChangesService();

/** 单测用：暴露错误文案表。 */
export function gitErrorMessage(code: GitErrorCode): string {
  return ERROR_MESSAGES[code];
}

/** 兼容未使用告警（CommitSettings 类型参与公共签名）。 */
export type { ResolvedWorktreeCommitter };
