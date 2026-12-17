import { CloudHostGithubBinding } from '../models/cloud-host-github-binding.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { githubService } from './github.js';
import { workingDirectoryService } from './working-directory.js';
import { normalizeWorkspacePrefix, resolveClonePath } from './workspace-path.js';
import { getWorkspaceContext } from './workspace-context.js';
import { legacyFindOneWorkingDirectory, mirrorLegacyWorkingDirectoryToCanonical } from './working-directory-compat.js';
import mongoose from 'mongoose';

/** 候选默认分支（按优先级取第一个本地存在的）。 */
export const DEFAULT_BRANCH_CANDIDATES = ['main', 'master', 'release'] as const;

export interface ResolveWorkingDirectoryDefaultBranchInput {
  userId: string;
  controllerId: string;
  workingDirectoryId: string;
  repoFullName?: string | null;
}
/** @deprecated 兼容别名类型 */
export type ResolveWorkspaceDefaultBranchInput = ResolveWorkingDirectoryDefaultBranchInput;

function normalizeRepoFullName(value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : null;
}

/**
 * 反查 GitHub 项目绑定：仅当 clone 路径与工作区路径严格相等时采用其仓库。
 * 一机多项目：必须遍历该主机的全部绑定逐条匹配（不能取首条）。
 * 任何异常（路径非法等）按「未命中」处理。
 */
export async function findBoundRepoFullName(
  controllerId: string,
  workspacePath: string,
): Promise<string | null> {
  try {
    const bindings = await CloudHostGithubBinding.find({ controllerId }).lean();
    for (const binding of bindings) {
      const clonePath = resolveClonePath(
        normalizeWorkspacePrefix(String(binding.targetPath)),
        String(binding.repoFullName),
      );
      if (clonePath === workspacePath) return String(binding.repoFullName);
    }
    return null;
  } catch {
    return null;
  }
}

async function backfill(workingDirectoryId: string, branch: string): Promise<void> {
  try {
    const updated = await WorkingDirectory.findByIdAndUpdate(workingDirectoryId, {
      defaultBranch: branch,
    });
    if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(workingDirectoryId)) {
      const legacy = await mongoose.connection
        .collection('controllerworkspaces')
        .findOne({ _id: new mongoose.Types.ObjectId(workingDirectoryId) });
      if (legacy) {
        await mongoose.connection
          .collection('controllerworkspaces')
          .updateOne(
            { _id: new mongoose.Types.ObjectId(workingDirectoryId) },
            { $set: { defaultBranch: branch } },
          );
        if (!updated) {
          await mirrorLegacyWorkingDirectoryToCanonical({
            ...(legacy as Record<string, unknown>),
            defaultBranch: branch,
          });
        }
      }
    }
  } catch {
    // 回填失败不影响本次解析结果（下次解析会重新探测）
  }
}

/**
 * 解析工作区默认分支（PRD 3.2 功能点 2）：
 * 已存即返 → GitHub API（显式 repoFullName 或 binding 反查）→ [main, master, release] 探测 → null。
 * 探测/GitHub 两步异常一律吞掉按未命中继续；工作区读取失败才抛出。
 */
export async function resolveWorkingDirectoryDefaultBranch(
  input: ResolveWorkingDirectoryDefaultBranchInput,
): Promise<string | null> {
  const query = getWorkspaceContext()
    ? { _id: input.workingDirectoryId, controllerId: input.controllerId }
    : { _id: input.workingDirectoryId, userId: input.userId, controllerId: input.controllerId };
  const workspace = (((await WorkingDirectory.findOne(query).lean()) ??
    (await legacyFindOneWorkingDirectory(query as Record<string, unknown>)))) as Record<string, unknown> | null;
  if (!workspace) {
    throw new Error('Working directory not found');
  }
  if (workspace.defaultBranch) return String(workspace.defaultBranch);

  const repoFullName =
    normalizeRepoFullName(input.repoFullName) ??
    (await findBoundRepoFullName(input.controllerId, String(workspace.path)));

  if (repoFullName) {
    try {
      const fromGitHub = await githubService.getRepoDefaultBranch(input.userId, repoFullName);
      if (fromGitHub) {
        await backfill(input.workingDirectoryId, fromGitHub);
        return fromGitHub;
      }
    } catch {
      // 未命中，继续候选探测
    }
  }

  try {
    const detected = await workingDirectoryService.detectGitRepo(
      input.controllerId,
      input.workingDirectoryId,
      input.userId,
    );
    const branches = Array.isArray(detected?.branches)
      ? (detected.branches as string[]).map((branch) => String(branch))
      : [];
    const branch = DEFAULT_BRANCH_CANDIDATES.find((candidate) => branches.includes(candidate));
    if (branch) {
      await backfill(input.workingDirectoryId, branch);
      return branch;
    }
  } catch {
    // 控制器离线/超时等按未命中处理
  }

  return null;
}

/** @deprecated 兼容别名：请使用 resolveWorkingDirectoryDefaultBranch */
export const resolveWorkspaceDefaultBranch = resolveWorkingDirectoryDefaultBranch;
