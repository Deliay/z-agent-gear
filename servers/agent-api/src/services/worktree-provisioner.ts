import path from 'path';
import { publish } from '../middleware/publish.js';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger } from '../observability/logger.js';
import type { ResolvedWorktreeCommitter } from './commit-settings-service.js';
import {
  expandTildeWith,
  generateWorktreeSuffix,
  resolveEffectiveWorktreeDir,
  sanitizeWorkspaceName,
} from './workflow/worktree-utils.js';

/**
 * 不依附会话的 Worktree 供给能力（Issue #760 / 提案 §5.2；计划 D5/D6）。
 *
 * 从 `sessionService.create` 的内联链路抽取：生成命名 → 发布 `git:worktree:add`
 * → 轮询回执 → 失败归一；会话创建（`enableWorktree`）与组级共享副本共同调用，
 * 保证路径/分支命名口径一致且不新增控制器协议。
 */

const logger = rootLogger.child({ component: 'workgroup-worktree-provision' });

/** 单条命令轮询参数（500ms × 60 ≈ 30s，与既有会话创建 30s 总预算对齐，避免大仓库回归超时） */
export const PROVISION_POLL_INTERVAL_MS = 500;
export const PROVISION_POLL_ATTEMPTS = 60;

export interface ProvisionWorktreeInput {
  controllerId: string;
  controller: { worktreeDir?: string | null; homeDir?: string | null } | null;
  workspace: { name: string; path: string };
  /** 分支/目录后缀（如 `<组标识>/group-shared`、`<组标识>/<memberSlug>`） */
  branchSuffix: string;
  /** 提交人：显式入参优先，否则由调用方实时解析；缺省不写入命令（沿用容器级 bot） */
  worktreeCommitter?: ResolvedWorktreeCommitter | null;
}

export interface ProvisionedWorktree {
  worktreePath: string;
  worktreeBranch: string;
}

function newRequestId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function waitProvisionResult(requestId: string): Promise<{
  success: boolean;
  worktreePath?: string;
  branch?: string;
  error?: string;
} | null> {
  const redis = getRedisClient();
  for (let i = 0; i < PROVISION_POLL_ATTEMPTS; i++) {
    const raw = await redis.get(`git:worktree:add:${requestId}`);
    if (raw) {
      await redis.del(`git:worktree:add:${requestId}`);
      try {
        return JSON.parse(raw) as {
          success: boolean;
          worktreePath?: string;
          branch?: string;
          error?: string;
        };
      } catch {
        throw new Error('WORKTREE_ADD_FAILED: invalid command result');
      }
    }
    await new Promise((resolve) => setTimeout(resolve, PROVISION_POLL_INTERVAL_MS));
  }
  return null;
}

/**
 * 供给一份 Worktree 并返回**绝对路径**。
 *
 * - 路径/分支命名与会话创建同源：`<worktreeDir>/<workspaceName>/<suffix>-<unique>`；
 * - 控制器回执 `worktreePath` 为 `~` 形态时按上报 `homeDir` 展开；未上报且仍含 `~` → 明确报错；
 * - 命令失败 / 超时统一归一为 `WORKTREE_ADD_FAILED: ...`。
 */
export async function provisionWorktree(
  input: ProvisionWorktreeInput,
): Promise<ProvisionedWorktree> {
  const worktreeDir = resolveEffectiveWorktreeDir(input.controller);
  const safeName = sanitizeWorkspaceName(input.workspace.name);
  const uniqueSuffix = generateWorktreeSuffix();
  const branch = `${safeName}/${input.branchSuffix}-${uniqueSuffix}`;
  const worktreePath = path.join(worktreeDir, safeName, `${input.branchSuffix}-${uniqueSuffix}`);

  logger.info(
    {
      event: 'shared worktree provision started',
      controllerId: input.controllerId,
      worktreePath,
      worktreeBranch: branch,
    },
    'shared worktree provision started',
  );

  const requestId = newRequestId('wt');
  await publish('session:command', {
    type: 'git:worktree:add',
    requestId,
    controllerId: input.controllerId,
    repoPath: input.workspace.path,
    worktreePath,
    branch,
    ...(input.worktreeCommitter ? { committer: input.worktreeCommitter } : {}),
  });

  const result = await waitProvisionResult(requestId);
  if (!result) {
    throw new Error('WORKTREE_ADD_FAILED: 等待 git worktree add 超时');
  }
  if (!result.success) {
    throw new Error(`WORKTREE_ADD_FAILED: ${result.error ?? 'git worktree add failed'}`);
  }

  const reportedPath = result.worktreePath || worktreePath;
  const absolutePath = expandTildeWith(reportedPath, input.controller?.homeDir ?? null);
  if (absolutePath.startsWith('~/')) {
    throw new Error(
      'Worktree 目录包含 `~` 但控制器未上报 homeDir，无法生成绝对路径。请升级控制器，或在设置页将「Git Worktree 工作目录」配置为绝对路径。',
    );
  }

  logger.info(
    {
      event: 'shared worktree provision succeeded',
      controllerId: input.controllerId,
      worktreePath: absolutePath,
      worktreeBranch: result.branch || branch,
    },
    'shared worktree provision succeeded',
  );

  return { worktreePath: absolutePath, worktreeBranch: result.branch || branch };
}

export interface RollbackWorktreeInput {
  controllerId: string;
  repoPath?: string | null;
  worktreePath: string;
}

async function waitRemoveResult(
  requestId: string,
  keyPrefix: string,
): Promise<{ success: boolean; error?: string } | null> {
  const redis = getRedisClient();
  for (let i = 0; i < PROVISION_POLL_ATTEMPTS; i++) {
    const raw = await redis.get(`${keyPrefix}:${requestId}`);
    if (raw) {
      await redis.del(`${keyPrefix}:${requestId}`);
      try {
        return JSON.parse(raw) as { success: boolean; error?: string };
      } catch {
        return { success: false, error: 'invalid command result' };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, PROVISION_POLL_INTERVAL_MS));
  }
  return null;
}

/**
 * best-effort 回滚已建副本：`git:worktree:remove{force:true}` → 失败回退 `fs:remove-dir`；
 * 回滚失败仅告警（调用方通常已决定不留 DB 行）。
 */
export async function rollbackProvisionedWorktree(input: RollbackWorktreeInput): Promise<void> {
  try {
    const removeRequestId = newRequestId('wgwt_rollback');
    await publish('session:command', {
      type: 'git:worktree:remove',
      requestId: removeRequestId,
      controllerId: input.controllerId,
      ...(input.repoPath ? { repoPath: input.repoPath } : {}),
      worktreePath: input.worktreePath,
      force: true,
    });
    const gitResult = await waitRemoveResult(removeRequestId, 'git:worktree:remove');
    if (gitResult?.success) return;

    const fsRequestId = newRequestId('wgwt_rollback_fs');
    await publish('session:command', {
      type: 'fs:remove-dir',
      requestId: fsRequestId,
      controllerId: input.controllerId,
      path: input.worktreePath,
    });
    const fsResult = await waitRemoveResult(fsRequestId, 'fs:remove-dir');
    if (!fsResult?.success) {
      logger.warn(
        {
          event: 'shared worktree cleanup rollback',
          controllerId: input.controllerId,
          worktreePath: input.worktreePath,
        },
        'shared worktree cleanup rollback failed',
      );
    }
  } catch (err) {
    logger.warn(
      {
        event: 'shared worktree cleanup rollback',
        controllerId: input.controllerId,
        worktreePath: input.worktreePath,
        err,
      },
      'shared worktree cleanup rollback failed',
    );
  }
}
