import mongoose from 'mongoose';
import { Controller } from '../../models/controller.js';
import { ControllerWorkspace } from '../../models/controller-workspace.js';
import { Session } from '../../models/session.js';
import { Workgroup } from '../../models/workgroup.js';
import {
  WorkgroupMember,
  type WorkgroupMemberKind,
  type WorkgroupMemberState,
  type WorkgroupWorktreeCleanupState,
} from '../../models/workgroup-member.js';
import {
  assertWorkspaceWritable,
  actorFilter,
  getWorkspaceContext,
  WORKSPACE_READ_ONLY_MESSAGE,
} from '../workspace-context.js';
import { sessionService } from '../session.js';
import { publish } from '../../middleware/publish.js';
import { getRedisClient } from '../../middleware/redis.js';
import {
  expandTildeWith,
  normalizeForCompare,
  resolveEffectiveWorktreeDir,
  worktreeScopePrefix,
} from '../workflow/worktree-utils.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { WorkgroupError, WORKTREE_PATH_INVALID_MESSAGE } from './errors.js';

/**
 * 成员 Worktree 清理编排（Issue #648 / 后端方案 §2.3、§5.1.2）。
 *
 * - 状态机 CAS：NONE/FAILED → PENDING → REMOVED | FAILED（REMOVED 终态幂等跳过）；
 * - 先停后删：活跃成员会话先 `close(suppressFallback)`，再强制移除目录；
 * - 路径守卫：仅销毁登记路径且位于 `worktreeScopePrefix` 作用域内（前缀按 controller.platform 归一；
 *   越界拒绝且不改状态，批量计入 `rejected` 而非可重试的 `failed`）；
 * - 复用既有控制器命令：`git:worktree:remove {force:true}` → 失败回退 `fs:remove-dir`；
 * - 批量逐项独立、并发 ≤2，单项失败不影响其他项与归档结果；
 * - 写入口 `assertWorkspaceWritable`（全局工作区 developer 拒绝）；销毁开始/成功/失败与越界拒绝均结构化日志。
 */

const logger = rootLogger.child({ component: 'workgroup-worktree-cleanup' });

/** 单条控制器命令轮询参数（500ms × 20 ≈ 10s） */
export const COMMAND_POLL_INTERVAL_MS = 500;
export const COMMAND_POLL_ATTEMPTS = 20;
export const DEFAULT_BATCH_CONCURRENCY = 2;

export interface WorkgroupWorktreeView {
  id: string;
  memberSlug: string;
  subject: string;
  kind: WorkgroupMemberKind;
  memberState: WorkgroupMemberState;
  sessionId: string | null;
  sessionStatus: string | null;
  acpServerType: string;
  worktreeBranch: string | null;
  worktreePath: string | null;
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupError: string | null;
  cleanupAttemptedAt: string | null;
  removedAt: string | null;
}

export interface WorkgroupWorktreeItemResult {
  id: string;
  memberSlug: string;
  success: boolean;
  skipped: boolean;
  /** 越界拒绝（WORKTREE_PATH_INVALID）：状态不变、不可重试，不计入 failed */
  rejected: boolean;
  error: string | null;
}

export interface WorkgroupWorktreeDestroyResult {
  destroyed: number;
  failed: number;
  skipped: number;
  /** 越界拒绝数量（安全信号，需人工核对登记路径） */
  rejected: number;
  results: WorkgroupWorktreeItemResult[];
}

type LeanRecord = Record<string, unknown>;

interface CleanupContext {
  userId: string;
  group: LeanRecord;
  workgroupId: string;
  groupAcpServerType: string;
  controller: LeanRecord | null;
  workspace: LeanRecord | null;
  scopePrefix: string | null;
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function emptyResult(): WorkgroupWorktreeDestroyResult {
  return { destroyed: 0, failed: 0, skipped: 0, rejected: 0, results: [] };
}

/** 写路径统一拦截（D4）：全局工作区 developer 的破坏性入口一律拒绝，零副作用 */
function assertCleanupWritable(): void {
  try {
    assertWorkspaceWritable(getWorkspaceContext());
  } catch {
    throw new WorkgroupError('FORBIDDEN', WORKSPACE_READ_ONLY_MESSAGE);
  }
}

/** 读取可见工作组与清理上下文（不可见/不存在/已删除 → NOT_FOUND） */
async function loadContext(userId: string, workgroupId: string): Promise<CleanupContext> {
  if (!mongoose.isValidObjectId(workgroupId)) {
    throw new WorkgroupError('NOT_FOUND', '工作组不存在');
  }
  const group = (await Workgroup.findOne({
    _id: workgroupId,
    ...actorFilter(userId),
    deletedAt: null,
  }).lean()) as LeanRecord | null;
  if (!group) {
    throw new WorkgroupError('NOT_FOUND', '工作组不存在或无权限');
  }

  const controllerId = group.controllerId as mongoose.Types.ObjectId;
  const controllerWorkspaceId = group.controllerWorkspaceId as mongoose.Types.ObjectId;
  const controller = (await Controller.findOne({
    _id: controllerId,
    ...actorFilter(userId),
  }).lean()) as LeanRecord | null;
  const workspace = (await ControllerWorkspace.findOne({
    _id: controllerWorkspaceId,
    controllerId,
  }).lean()) as LeanRecord | null;

  const platform = (controller?.platform as string | null | undefined) ?? null;
  const scopePrefix =
    controller && workspace && workspace.name
      ? normalizeForCompare(
          worktreeScopePrefix(
            resolveEffectiveWorktreeDir(controller as { worktreeDir?: string | null }),
            String(workspace.name),
            (controller.homeDir as string | null | undefined) ?? null,
          ),
          platform,
        )
      : null;

  const groupConfig = (group.agentConfig ?? {}) as { acpServerType?: string };
  return {
    userId,
    group,
    workgroupId: String(group._id),
    groupAcpServerType: String(groupConfig.acpServerType ?? ''),
    controller,
    workspace,
    scopePrefix,
  };
}

/** 路径守卫：登记路径必须落在控制器 worktree 目录作用域内（越界 → false） */
export function isWorktreePathInScope(context: CleanupContext, worktreePath: string): boolean {
  if (!worktreePath) return false;
  if (!context.scopePrefix) return false;
  const platform = (context.controller?.platform as string | null | undefined) ?? null;
  const homeDir = (context.controller?.homeDir as string | null | undefined) ?? null;
  // 兼容控制器返回 `~/.zag/...` 未展开形态（session.create 生成路径即 tilde 形态）
  const expanded = expandTildeWith(worktreePath, homeDir);
  const normalized = normalizeForCompare(expanded, platform);
  return normalized.startsWith(context.scopePrefix);
}

function memberCleanupState(member: LeanRecord): WorkgroupWorktreeCleanupState {
  const state = member.worktreeCleanupState;
  return state === 'PENDING' || state === 'FAILED' || state === 'REMOVED' ? state : 'NONE';
}

/**
 * 存量补登记（迁移为主、读取兜底）：成员 `worktreePath` 为空时按 `sessionId`
 * 从 Session 取 worktree 快照并回写成员行（幂等，失败仅告警）。
 */
async function backfillWorktreeRegistration(members: LeanRecord[]): Promise<void> {
  const missing = members.filter(
    (member) => !member.worktreePath && member.sessionId && member.kind !== 'HUMAN',
  );
  if (missing.length === 0) return;
  const sessions = (await Session.find({
    _id: { $in: missing.map((member) => member.sessionId) },
  })
    .select('worktreePath worktreeBranch')
    .lean()) as LeanRecord[];
  const byId = new Map(sessions.map((session) => [String(session._id), session]));
  await Promise.all(
    missing.map(async (member) => {
      const session = byId.get(String(member.sessionId));
      if (!session?.worktreePath) return;
      const worktreePath = String(session.worktreePath);
      const worktreeBranch = session.worktreeBranch ? String(session.worktreeBranch) : null;
      try {
        await WorkgroupMember.updateOne(
          { _id: member._id, worktreePath: null },
          { $set: { worktreePath, worktreeBranch } },
        );
        member.worktreePath = worktreePath;
        member.worktreeBranch = worktreeBranch;
      } catch (err) {
        logger.warn(
          { component: 'workgroup-worktree-cleanup', memberId: String(member._id), err },
          'backfill worktree registration failed',
        );
      }
    }),
  );
}

/** 工作组成员 Worktree 列表（含已销毁成员；不可见/不存在/已删除 → []） */
export async function listWorkgroupWorktrees(
  userId: string,
  workgroupId: string,
): Promise<WorkgroupWorktreeView[]> {
  let context: CleanupContext;
  try {
    context = await loadContext(userId, workgroupId);
  } catch (err) {
    if (err instanceof WorkgroupError && err.code === 'NOT_FOUND') return [];
    throw err;
  }

  const members = (await WorkgroupMember.find({
    workgroupId: context.workgroupId,
    kind: { $ne: 'HUMAN' },
  })
    .sort({ createdAt: 1 })
    .lean()) as LeanRecord[];
  await backfillWorktreeRegistration(members);

  const sessionIds = members
    .map((member) => member.sessionId)
    .filter((value): value is mongoose.Types.ObjectId => Boolean(value));
  const sessions =
    sessionIds.length > 0
      ? ((await Session.find({ _id: { $in: sessionIds } })
          .select('status')
          .lean()) as LeanRecord[])
      : [];
  const sessionById = new Map(sessions.map((session) => [String(session._id), session]));

  const views: WorkgroupWorktreeView[] = [];
  for (const member of members) {
    if (member.kind === 'HUMAN') continue;
    const worktreePath = member.worktreePath ? String(member.worktreePath) : null;
    const cleanupState = memberCleanupState(member);
    if (!worktreePath && cleanupState === 'NONE') continue;
    const session = member.sessionId ? sessionById.get(String(member.sessionId)) : undefined;
    const memberConfig = (member.agentConfig ?? {}) as { acpServerType?: string };
    views.push({
      id: String(member._id),
      memberSlug: String(member.slug),
      subject: String(member.subject),
      kind: member.kind as WorkgroupMemberKind,
      memberState: member.state as WorkgroupMemberState,
      sessionId: member.sessionId ? String(member.sessionId) : null,
      sessionStatus: session?.status ? String(session.status) : null,
      acpServerType: memberConfig.acpServerType ?? context.groupAcpServerType,
      worktreeBranch: member.worktreeBranch ? String(member.worktreeBranch) : null,
      worktreePath,
      cleanupState,
      cleanupError: member.worktreeCleanupError ? String(member.worktreeCleanupError) : null,
      cleanupAttemptedAt: iso(member.worktreeCleanupAttemptedAt),
      removedAt: iso(member.worktreeRemovedAt),
    });
  }
  return views;
}

interface CommandResult {
  success: boolean;
  error?: string;
}

async function waitCommandResult(
  requestId: string,
  keyPrefix: string,
): Promise<CommandResult | null> {
  const redis = getRedisClient();
  for (let i = 0; i < COMMAND_POLL_ATTEMPTS; i++) {
    const raw = await redis.get(`${keyPrefix}:${requestId}`);
    if (raw) {
      await redis.del(`${keyPrefix}:${requestId}`);
      try {
        return JSON.parse(raw) as CommandResult;
      } catch {
        return { success: false, error: 'invalid command result' };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, COMMAND_POLL_INTERVAL_MS));
  }
  return null;
}

function newRequestId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function truncateError(message: string): string {
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

/** 强制移除目录：git:worktree:remove{force:true} → fs:remove-dir 回退 */
async function removeWorktreeDirectory(
  context: CleanupContext,
  worktreePath: string,
): Promise<CommandResult> {
  const controllerId = String(context.group.controllerId);
  const repoPath = context.workspace?.path ? String(context.workspace.path) : undefined;

  const removeRequestId = newRequestId('wgwt_rm');
  await publish('session:command', {
    type: 'git:worktree:remove',
    requestId: removeRequestId,
    controllerId,
    ...(repoPath ? { repoPath } : {}),
    worktreePath,
    force: true,
  });
  const gitResult = await waitCommandResult(removeRequestId, 'git:worktree:remove');
  if (gitResult?.success) return { success: true };
  const gitError = gitResult?.error ?? (gitResult ? 'git worktree remove failed' : 'git worktree remove timeout');

  const fsRequestId = newRequestId('wgwt_fs');
  await publish('session:command', {
    type: 'fs:remove-dir',
    requestId: fsRequestId,
    controllerId,
    path: worktreePath,
  });
  const fsResult = await waitCommandResult(fsRequestId, 'fs:remove-dir');
  if (fsResult?.success) return { success: true };
  return {
    success: false,
    error: truncateError(fsResult?.error ?? `${gitError}; ${fsResult ? 'fs remove dir failed' : 'fs remove dir timeout'}`),
  };
}

async function markCleanupState(
  memberId: unknown,
  state: WorkgroupWorktreeCleanupState,
  extra: LeanRecord = {},
): Promise<void> {
  await WorkgroupMember.updateOne(
    { _id: memberId, worktreeCleanupState: 'PENDING' },
    { $set: { worktreeCleanupState: state, ...extra } },
  );
}

/** 单成员销毁（状态机 CAS + 先停后删 + 路径守卫） */
async function destroyOne(
  context: CleanupContext,
  member: LeanRecord,
): Promise<WorkgroupWorktreeItemResult> {
  const id = String(member._id);
  const memberSlug = String(member.slug);
  const worktreePath = member.worktreePath ? String(member.worktreePath) : null;
  if (!worktreePath) {
    return { id, memberSlug, success: false, skipped: true, rejected: false, error: null };
  }
  const currentState = memberCleanupState(member);
  if (currentState !== 'NONE' && currentState !== 'FAILED') {
    return { id, memberSlug, success: false, skipped: true, rejected: false, error: null };
  }
  const logContext = {
    memberId: id,
    workgroupId: context.workgroupId,
    worktreePath,
  };
  // 越界是防护拒绝不是清理失败：抛错且不修改 cleanupState（D-B4）
  if (!isWorktreePathInScope(context, worktreePath)) {
    // 安全信号（infra §5.1 / §5.2）：越界拒绝激增需 critical 告警
    logger.warn(
      { ...logContext, code: 'WORKTREE_PATH_INVALID' },
      'worktree destroy rejected: path is not managed by this workspace',
    );
    throw new WorkgroupError('WORKTREE_PATH_INVALID', WORKTREE_PATH_INVALID_MESSAGE);
  }

  // CAS：NONE/FAILED → PENDING（并发/多副本下的唯一防线）
  const casFilter: Record<string, unknown> = {
    _id: member._id,
    kind: { $ne: 'HUMAN' },
  };
  if (currentState === 'NONE') {
    casFilter.$or = [
      { worktreeCleanupState: 'NONE' },
      { worktreeCleanupState: { $exists: false } },
    ];
  } else {
    casFilter.worktreeCleanupState = currentState;
  }
  const claimed = await WorkgroupMember.findOneAndUpdate(
    casFilter as never,
    { $set: { worktreeCleanupState: 'PENDING', worktreeCleanupAttemptedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    return { id, memberSlug, success: false, skipped: true, rejected: false, error: null };
  }

  logger.info(logContext, 'worktree destroy started');

  // 控制器不在线：快速失败为「待清理」，避免归档被长时间阻塞
  if (!context.controller || context.controller.status !== 'online') {
    const error = 'controller offline';
    await markCleanupState(member._id, 'FAILED', { worktreeCleanupError: error });
    logger.warn({ ...logContext, err: new Error(error) }, 'worktree destroy failed');
    return { id, memberSlug, success: false, skipped: false, rejected: false, error };
  }

  // 先停后删：活跃会话先结束（记录保留只读回看），失败不阻断删除
  if (member.sessionId) {
    const session = (await Session.findById(member.sessionId).select('status').lean()) as
      | LeanRecord
      | null;
    const status = session?.status ? String(session.status) : null;
    if (status && status !== 'ended' && status !== 'removed') {
      try {
        await sessionService.close(String(member.sessionId), context.userId, {
          suppressFallback: true,
          reason: 'workgroup_worktree_destroy',
          // 先停后删：等待控制器停止回执后再移除目录，避免 acp:stop 与
          // git:worktree:remove 在 controller-api 侧并发处理导致顺序倒置。
          waitForStopAck: true,
        });
      } catch (err) {
        logger.warn(
          { component: 'workgroup-worktree-cleanup', sessionId: String(member.sessionId), err },
          'close member session before worktree destroy failed',
        );
      }
    }
  }

  try {
    const result = await removeWorktreeDirectory(context, worktreePath);
    if (result.success) {
      await markCleanupState(member._id, 'REMOVED', {
        worktreeCleanupError: null,
        worktreeRemovedAt: new Date(),
      });
      logger.info(logContext, 'worktree destroy succeeded');
      return { id, memberSlug, success: true, skipped: false, rejected: false, error: null };
    }
    const error = truncateError(result.error ?? 'worktree remove failed');
    await markCleanupState(member._id, 'FAILED', { worktreeCleanupError: error });
    logger.warn({ ...logContext, err: new Error(error) }, 'worktree destroy failed');
    return { id, memberSlug, success: false, skipped: false, rejected: false, error };
  } catch (err) {
    const error = truncateError(err instanceof Error ? err.message : String(err));
    await markCleanupState(member._id, 'FAILED', { worktreeCleanupError: error });
    logger.warn({ ...logContext, err }, 'worktree destroy failed');
    return { id, memberSlug, success: false, skipped: false, rejected: false, error };
  }
}

function summarize(results: WorkgroupWorktreeItemResult[]): WorkgroupWorktreeDestroyResult {
  return {
    destroyed: results.filter((item) => item.success).length,
    failed: results.filter((item) => !item.success && !item.skipped && !item.rejected).length,
    skipped: results.filter((item) => item.skipped).length,
    rejected: results.filter((item) => item.rejected).length,
    results,
  };
}

/** 单个成员 Worktree 强制销毁（与批量同形，results 恒 1 条） */
export async function destroyMemberWorktree(
  userId: string,
  workgroupId: string,
  memberId: string,
): Promise<WorkgroupWorktreeDestroyResult> {
  assertCleanupWritable();
  const context = await loadContext(userId, workgroupId);
  if (!mongoose.isValidObjectId(memberId)) {
    throw new WorkgroupError('NOT_FOUND', '成员不存在或无权限');
  }
  const member = (await WorkgroupMember.findOne({
    _id: memberId,
    workgroupId: context.workgroupId,
  }).lean()) as LeanRecord | null;
  if (!member) {
    throw new WorkgroupError('NOT_FOUND', '成员不存在或无权限');
  }
  if (member.kind === 'HUMAN') {
    throw new WorkgroupError('INVALID_PARAMS', '@人类 角色没有可销毁的 worktree');
  }
  await backfillWorktreeRegistration([member]);
  return summarize([await destroyOne(context, member)]);
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 批量强制销毁：候选 = 非 HUMAN 且登记了 worktreePath 的成员；逐项独立、并发 ≤2 */
export async function destroyGroupWorktrees(
  userId: string,
  workgroupId: string,
  opts?: { concurrency?: number },
): Promise<WorkgroupWorktreeDestroyResult> {
  assertCleanupWritable();
  const context = await loadContext(userId, workgroupId);
  const members = (await WorkgroupMember.find({
    workgroupId: context.workgroupId,
    kind: { $ne: 'HUMAN' },
  })
    .sort({ createdAt: 1 })
    .lean()) as LeanRecord[];
  await backfillWorktreeRegistration(members);
  const candidates = members.filter((member) => Boolean(member.worktreePath));
  if (candidates.length === 0) return emptyResult();

  const results = await runWithConcurrency(
    candidates,
    opts?.concurrency ?? DEFAULT_BATCH_CONCURRENCY,
    async (member) => {
      try {
        return await destroyOne(context, member);
      } catch (err) {
        // 越界是防护拒绝（状态不变、不可重试）：单独计入 rejected，不冒充可重试的 failed
        if (err instanceof WorkgroupError && err.code === 'WORKTREE_PATH_INVALID') {
          return {
            id: String(member._id),
            memberSlug: String(member.slug),
            success: false,
            skipped: false,
            rejected: true,
            error: err.message,
          } satisfies WorkgroupWorktreeItemResult;
        }
        return {
          id: String(member._id),
          memberSlug: String(member.slug),
          success: false,
          skipped: false,
          rejected: false,
          error: err instanceof Error ? err.message : String(err),
        } satisfies WorkgroupWorktreeItemResult;
      }
    },
  );
  return summarize(results);
}

/**
 * 归档/删除联动（best-effort）：清理失败仅记录、标记「待清理」，**不回滚归档**。
 * 整体异常（如工作组不可见）同样吞掉，返回零结果。
 */
export async function cleanupGroupWorktreesBestEffort(
  userId: string,
  workgroupId: string,
): Promise<WorkgroupWorktreeDestroyResult> {
  try {
    return await destroyGroupWorktrees(userId, workgroupId);
  } catch (err) {
    logger.warn(
      { component: 'workgroup-worktree-cleanup', workgroupId, err },
      'best-effort worktree cleanup failed',
    );
    return emptyResult();
  }
}
