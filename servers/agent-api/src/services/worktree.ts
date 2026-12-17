import path from 'path';
import { GraphQLError } from 'graphql';
import { Session } from '../models/session.js';
import { Controller } from '../models/controller.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from './working-directory-compat.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { sessionService } from './session.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from './workspace-context.js';
import { resolveEffectiveWorktreeDir, worktreeScopePrefix, normalizeForCompare } from './workflow/worktree-utils.js';

export interface WorkingDirectoryWorktree {
  path: string;
  branch: string | null;
  sessions: any[];
  sessionCount: number;
}

export interface WorktreeDeleteFailure {
  sessionId: string;
  error: string;
}

export interface DeleteWorktreeResult {
  success: boolean;
  closedSessionIds: string[];
  failures: WorktreeDeleteFailure[];
  error: string | null;
}

class WorktreeService {
  /**
   * List git worktrees for a workspace, merging controller-reported worktrees
   * with sessions that have worktreePath set.
   */
  async list(controllerId: string, workingDirectoryId: string, userId: string): Promise<WorkingDirectoryWorktree[]> {
    // 请求上下文内工作目录跟随控制器可见性（团队工作区成员可查看他人创建目录下的 worktree）；
    // 无上下文（引擎/内部/测试）沿用一期 userId 归属口径。
    const context = getWorkspaceContext();
    const controller = context
      ? await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean()
      : await Controller.findById(controllerId).lean();
    const query = context
      ? { _id: workingDirectoryId, controllerId }
      : { _id: workingDirectoryId, userId, controllerId };
    const workspace = controller
      ? (((await WorkingDirectory.findOne(query).lean()) ??
          (await legacyFindOneWorkingDirectory(query as Record<string, unknown>))) as Record<string, unknown> | null)
      : null;
    if (!workspace) {
      throw new Error('Working directory not found');
    }

    const redis = getRedisClient();
    const workspaceRoot = path.normalize(String(workspace.path));

    // Check if controller is online before querying git worktrees
    const isOnline = controller?.status === 'online';

    // Query git worktrees from controller via Redis (only if online)
    const gitWorktrees: { path: string; branch: string }[] = [];
    if (isOnline) {
      const requestId = `wtl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await publish('session:command', {
        type: 'git:worktree:list',
        requestId,
        controllerId,
        cwd: workspace.path,
      });

      for (let i = 0; i < 30; i++) {
        const result = await redis.get(`git:worktree:list:${requestId}`);
        if (result) {
          const parsed = JSON.parse(result);
          if (parsed.success && Array.isArray(parsed.worktrees)) {
            for (const wt of parsed.worktrees) {
              // git worktree list 首条是主工作区（仓库根）——它不是可管理 worktree，
              // 必须过滤，否则侧边栏可对它发起删除，fs 兜底会 rm 掉整个仓库（含 .git）
              if (path.normalize(wt.path) === workspaceRoot) continue;
              gitWorktrees.push({ path: wt.path, branch: wt.branch || '' });
            }
          }
          await redis.del(`git:worktree:list:${requestId}`);
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    }

    // Find non-ended sessions with worktreePath in this workspace's controller
    const sessions = await Session.find({
      controllerId,
      userId,
      worktreePath: { $ne: null },
      status: { $ne: 'ended' },
    }).lean();

    // Merge: group by worktreePath
    const worktreeMap = new Map<string, WorkingDirectoryWorktree>();

    for (const wt of gitWorktrees) {
      worktreeMap.set(wt.path, {
        path: wt.path,
        branch: wt.branch || null,
        sessions: [],
        sessionCount: 0,
      });
    }

    // Only group sessions whose worktree belongs to this workspace: either a
    // controller-reported git worktree of this repo, or a path under the
    // workspace's worktreeDir scope (<worktreeDir>/<workspace.name>/).
    const effectiveDir = resolveEffectiveWorktreeDir(controller as { worktreeDir?: string | null } | null);
    // 旧控制器未上报 homeDir 且生效目录含 `~`：无法可靠展开，list/delete 入口退化为「不做工作区 scope 归组」，
    // 仅按控制器上报的 git worktree（worktreeMap）归组，避免整页抛错（会话创建路径仍会明确报错）。
    const scopePrefix =
      (effectiveDir.startsWith('~/') || effectiveDir === '~') && !(controller as any)?.homeDir
        ? null
        : normalizeForCompare(
            worktreeScopePrefix(effectiveDir, String(workspace.name), (controller as any)?.homeDir),
            (controller as any)?.platform,
          );
    const isWorkspaceWorktreePath = (wtPath: string) =>
      worktreeMap.has(wtPath) || (!!scopePrefix && normalizeForCompare(wtPath, (controller as any)?.platform).startsWith(scopePrefix));

    for (const session of sessions) {
      const wtPath = (session as any).worktreePath as string | undefined;
      if (!wtPath || !isWorkspaceWorktreePath(wtPath)) continue;
      const mappedSession = sessionService.mapSession(session as unknown as Record<string, unknown>);
      const existing = worktreeMap.get(wtPath);
      if (existing) {
        existing.sessionCount++;
        existing.sessions.push(mappedSession);
      } else {
        worktreeMap.set(wtPath, {
          path: wtPath,
          branch: (session as any).worktreeBranch || null,
          sessions: [mappedSession],
          sessionCount: 1,
        });
      }
    }

    return Array.from(worktreeMap.values());
  }

  /**
   * Delete a worktree: terminate all sessions at that path, then
   * git:worktree:remove --force, then fs:remove-dir fallback.
   */
  async deleteWorktree(
    controllerId: string,
    workingDirectoryId: string,
    worktreePath: string,
    userId: string,
  ): Promise<DeleteWorktreeResult> {
    assertWorkspaceWritable(getWorkspaceContext());
    const context = getWorkspaceContext();
    const controller = context
      ? await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean()
      : await Controller.findById(controllerId).lean();
    const query = context
      ? { _id: workingDirectoryId, controllerId }
      : { _id: workingDirectoryId, userId, controllerId };
    const workspace = controller
      ? (((await WorkingDirectory.findOne(query).lean()) ??
          (await legacyFindOneWorkingDirectory(query as Record<string, unknown>))) as Record<string, unknown> | null)
      : null;
    if (!workspace) {
      throw new Error('Working directory not found');
    }

    // 根工作区（仓库本体）永远不可删除——即使上层 list 过滤失守，
    // 也不得对根路径发出任何 git/fs 删除命令（否则 .git 丢失）
    if (path.normalize(worktreePath) === path.normalize(String(workspace.path))) {
      throw new GraphQLError('cannot delete the workspace root (main working tree)', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }

    // Path must be a worktree known to this workspace (git worktrees reported
    // by the controller or session-grouped paths under its worktreeDir scope)
    // before we allow any git/fs removal against it.
    const knownWorktrees = await this.list(controllerId, workingDirectoryId, userId);
    if (!knownWorktrees.some((wt) => wt.path === worktreePath)) {
      throw new GraphQLError('worktree path is not managed by this working directory', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }

    const closedSessionIds: string[] = [];
    const failures: WorktreeDeleteFailure[] = [];

    // 1. Find and terminate all sessions at this worktreePath
    const sessions = await Session.find({
      controllerId,
      userId,
      worktreePath,
    }).lean();

    for (const session of sessions) {
      const sessionId = (session._id as any).toString();
      try {
        if (await sessionService.delete(sessionId, userId)) closedSessionIds.push(sessionId);
      } catch (err) {
        failures.push({ sessionId, error: (err as Error).message });
      }
    }

    const redis = getRedisClient();

    // 2. git:worktree:remove --force
    let removed = false;
    let removeError: string | null = null;
    const rmReqId = `wtr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await publish('session:command', {
      type: 'git:worktree:remove',
      requestId: rmReqId,
      controllerId,
      repoPath: workspace.path,
      worktreePath,
      force: true,
    });

    for (let i = 0; i < 30; i++) {
      const result = await redis.get(`git:worktree:remove:${rmReqId}`);
      if (result) {
        const parsed = JSON.parse(result);
        await redis.del(`git:worktree:remove:${rmReqId}`);
        removed = parsed.success === true;
        if (!parsed.success) removeError = parsed.error || 'git worktree remove failed';
        break;
      }
      await new Promise(r => setTimeout(r, 1000));
    }

    // 3. fs:remove-dir fallback if git:worktree:remove didn't succeed
    if (!removed) {
      const fsReqId = `fsr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await publish('session:command', {
        type: 'fs:remove-dir',
        requestId: fsReqId,
        controllerId,
        path: worktreePath,
      });

      let fsRemoved = false;
      for (let i = 0; i < 30; i++) {
        const result = await redis.get(`fs:remove-dir:${fsReqId}`);
        if (result) {
          const parsed = JSON.parse(result);
          await redis.del(`fs:remove-dir:${fsReqId}`);
          fsRemoved = parsed.success === true;
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
      if (fsRemoved) {
        // Directory is gone despite the git error — clear it.
        removeError = null;
      } else {
        removeError = removeError || 'Failed to remove worktree directory';
      }
    }

    return {
      success: failures.length === 0 && removeError === null,
      closedSessionIds,
      failures,
      error: removeError,
    };
  }
}

export const worktreeService = new WorktreeService();
