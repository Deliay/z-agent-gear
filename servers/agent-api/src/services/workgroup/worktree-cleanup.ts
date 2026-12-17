import mongoose from 'mongoose';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from '../working-directory-compat.js';
import { Session } from '../../models/session.js';
import { Workgroup } from '../../models/workgroup.js';
import {
  WorkgroupMember,
  ORCHESTRATOR_SLUG,
  type WorkgroupMemberKind,
  type WorkgroupMemberState,
  type WorkgroupWorktreeCleanupState,
} from '../../models/workgroup-member.js';
import {
  deriveGroupWorktreeMode,
  deriveMemberWorktreeScope,
} from './worktree-mode.js';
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
import { workgroupMemberStateMutex } from './member-state-lock.js';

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
/** PENDING 租约：进程中断（如重启）遗留超过该时长允许 CAS 重新抢占（D10） */
export const CLEANUP_PENDING_LEASE_MS = 2 * 60 * 1000;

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
  /** 引用该目录的活跃会话数（成员行恒 0 或 1） */
  activeSessionCount: number;
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupError: string | null;
  cleanupAttemptedAt: string | null;
  removedAt: string | null;
  /** 派生：是否允许再次发起销毁（单行/批量/弹窗计数唯一口径） */
  cleanupRetryable: boolean;
}

/** 组级共享副本读模型（仅 GROUP_SHARED 的组有值） */
export interface WorkgroupSharedWorktreeView {
  worktreePath: string | null;
  worktreeBranch: string | null;
  activeSessionCount: number;
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupError: string | null;
  cleanupAttemptedAt: string | null;
  removedAt: string | null;
  /** 派生：与成员级逐字同口径 */
  cleanupRetryable: boolean;
}

/** 组共享副本销毁结果（单行语义） */
export interface WorkgroupSharedWorktreeDestroyResult {
  success: boolean;
  skipped: boolean;
  /** 仅表示路径越界（WORKTREE_PATH_INVALID） */
  rejected: boolean;
  error: string | null;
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
  /** 组共享副本处理结果；null = 本次未涉及共享行 */
  shared: WorkgroupSharedWorktreeDestroyResult | null;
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
  return { destroyed: 0, failed: 0, skipped: 0, rejected: 0, results: [], shared: null };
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
  const controllerWorkspaceId = (group.workingDirectoryId ?? group.controllerWorkspaceId) as mongoose.Types.ObjectId;
  const controller = (await Controller.findOne({
    _id: controllerId,
    ...actorFilter(userId),
  }).lean()) as LeanRecord | null;
  const wdQuery = { _id: controllerWorkspaceId, controllerId };
  const workspace = (((await WorkingDirectory.findOne(wdQuery).lean()) ??
    (await legacyFindOneWorkingDirectory(wdQuery as Record<string, unknown>))) as LeanRecord | null);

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

function groupCleanupState(group: LeanRecord): WorkgroupWorktreeCleanupState {
  const state = group.worktreeCleanupState;
  return state === 'PENDING' || state === 'FAILED' || state === 'REMOVED' ? state : 'NONE';
}

/** PENDING 且租约未过期 → 视为在飞（幂等跳过）；超过 2 分钟允许 CAS 重新抢占 */
function isPendingLeaseActive(attemptedAt: unknown): boolean {
  if (!(attemptedAt instanceof Date)) return false;
  const age = Date.now() - attemptedAt.getTime();
  return age >= 0 && age < CLEANUP_PENDING_LEASE_MS;
}

/**
 * 可销毁口径（唯一裁决点，D15）：
 * `state != REMOVED && !(state == PENDING && 清理租约未过期)`。
 * 边界：恰好 2 分钟按「租约已过期」处理 → 可重试。前端不做时间比较、不复制租约常量。
 */
export function cleanupRetryable(
  state: WorkgroupWorktreeCleanupState,
  attemptedAt: unknown,
  now: number = Date.now(),
): boolean {
  if (state === 'REMOVED') return false;
  if (state === 'PENDING') {
    if (!(attemptedAt instanceof Date)) return true;
    const age = now - attemptedAt.getTime();
    if (age >= 0 && age < CLEANUP_PENDING_LEASE_MS) return false;
  }
  return true;
}

/**
 * 超租约 PENDING 的重新认领条件（与 `cleanupRetryable` 单一口径对齐）：
 * - `attemptedAt` 早于 cutoff（正常过期）；
 * - `attemptedAt` 为 null / 缺失（中断遗留，无法判定在飞 → 允许重试）；
 * - `attemptedAt` 在未来（时钟回拨，按中断遗留处理）。
 * Mongoose `$lt` 不匹配 null/缺失，因此必须显式 `$or`，否则派生字段显示「可重试」但认领恒失败。
 */
function pendingReclaimConditions(cutoff: Date): Array<Record<string, unknown>> {
  return [
    { worktreeCleanupAttemptedAt: { $lt: cutoff } },
    { worktreeCleanupAttemptedAt: null },
    { worktreeCleanupAttemptedAt: { $exists: false } },
    { worktreeCleanupAttemptedAt: { $gt: new Date() } },
  ];
}

function normalizePath(context: CleanupContext, worktreePath: unknown): string | null {
  if (typeof worktreePath !== 'string' || worktreePath === '') return null;
  const platform = (context.controller?.platform as string | null | undefined) ?? null;
  const homeDir = (context.controller?.homeDir as string | null | undefined) ?? null;
  return normalizeForCompare(expandTildeWith(worktreePath, homeDir), platform);
}

function isLiveSessionStatus(status: unknown): boolean {
  return status !== 'ended' && status !== 'removed';
}

/**
 * 统计工作组内引用指定目录的活跃会话数（归一化路径比较；限定工作组内，避免全表扫描）。
 * 作用域 = `workgroupInstanceId` 或成员 `sessionId` 集合（归档后的防御性口径）。
 */
async function countReferencingSessions(
  context: CleanupContext,
  targetPath: string | null,
  members: LeanRecord[],
): Promise<number> {
  if (!targetPath) return 0;
  const memberSessionIds = members
    .map((member) => member.sessionId)
    .filter((value): value is mongoose.Types.ObjectId => Boolean(value));
  const scope: LeanRecord[] = [{ workgroupInstanceId: context.group._id }];
  if (memberSessionIds.length > 0) scope.push({ _id: { $in: memberSessionIds } });
  const sessions = (await Session.find({ $or: scope })
    .select('worktreePath status')
    .lean()) as LeanRecord[];
  let count = 0;
  for (const session of sessions) {
    if (!isLiveSessionStatus(session.status)) continue;
    if (normalizePath(context, session.worktreePath) === targetPath) count += 1;
  }
  return count;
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
    // 行集合收敛为 MEMBER_ISOLATED（含已销毁成员）；GROUP_SHARED 与组级副本不混入
    const scope = deriveMemberWorktreeScope(
      member as {
        worktreeScope?: unknown;
        worktreeBranch?: string | null;
        worktreePath?: string | null;
      },
    );
    if (scope !== 'MEMBER_ISOLATED') continue;
    const worktreePath = member.worktreePath ? String(member.worktreePath) : null;
    if (!worktreePath) continue;
    const cleanupState = memberCleanupState(member);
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
      activeSessionCount: session && isLiveSessionStatus(session.status) ? 1 : 0,
      cleanupState,
      cleanupError: member.worktreeCleanupError ? String(member.worktreeCleanupError) : null,
      cleanupAttemptedAt: iso(member.worktreeCleanupAttemptedAt),
      removedAt: iso(member.worktreeRemovedAt),
      cleanupRetryable: cleanupRetryable(cleanupState, member.worktreeCleanupAttemptedAt),
    });
  }
  return views;
}

interface CommandResult {
  success: boolean;
  error?: string;
}

/** 组级共享副本读模型：仅 GROUP_SHARED 返回行；不可见/不存在/无记录返回 null */
export async function getSharedWorktree(
  userId: string,
  workgroupId: string,
): Promise<WorkgroupSharedWorktreeView | null> {
  let context: CleanupContext;
  try {
    context = await loadContext(userId, workgroupId);
  } catch (err) {
    if (err instanceof WorkgroupError && err.code === 'NOT_FOUND') return null;
    throw err;
  }
  if (deriveGroupWorktreeMode(context.group as never) !== 'GROUP_SHARED') return null;
  const worktreePath = context.group.worktreePath ? String(context.group.worktreePath) : null;
  const cleanupState = groupCleanupState(context.group);
  // 无组级副本且未进入清理流程 → 无记录
  if (!worktreePath && cleanupState === 'NONE') return null;

  const members = (await WorkgroupMember.find({ workgroupId: context.workgroupId })
    .select('sessionId worktreePath worktreeBranch')
    .lean()) as LeanRecord[];
  const activeSessionCount = await countReferencingSessions(
    context,
    normalizePath(context, worktreePath),
    members,
  );
  return {
    worktreePath,
    worktreeBranch: context.group.worktreeBranch ? String(context.group.worktreeBranch) : null,
    activeSessionCount,
    cleanupState,
    cleanupError: context.group.worktreeCleanupError
      ? String(context.group.worktreeCleanupError)
      : null,
    cleanupAttemptedAt: iso(context.group.worktreeCleanupAttemptedAt),
    removedAt: iso(context.group.worktreeRemovedAt),
    cleanupRetryable: cleanupRetryable(cleanupState, context.group.worktreeCleanupAttemptedAt),
  };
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
  if (currentState === 'REMOVED') {
    return { id, memberSlug, success: false, skipped: true, rejected: false, error: null };
  }
  if (currentState === 'PENDING' && isPendingLeaseActive(member.worktreeCleanupAttemptedAt)) {
    // 租约内视为在飞；超 2 分钟视为进程中断遗留，允许 CAS 重新抢占（D10）
    return { id, memberSlug, success: false, skipped: true, rejected: false, error: null };
  }
  if (currentState !== 'NONE' && currentState !== 'FAILED' && currentState !== 'PENDING') {
    return { id, memberSlug, success: false, skipped: true, rejected: false, error: null };
  }
  // 编排者保护（D14）：ACTIVE 组不得销毁 @orchestrator 独立副本；归档/删除后放行
  if (context.group.status === 'ACTIVE' && memberSlug === ORCHESTRATOR_SLUG) {
    throw new WorkgroupError(
      'INVALID_STATE',
      '工作组仍在协作中，不能销毁编排者的 Worktree；请先归档或删除工作组',
    );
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
  if (currentState === 'PENDING' && !isPendingLeaseActive(member.worktreeCleanupAttemptedAt)) {
    logger.warn(
      {
        event: 'workgroup-worktree-cleanup-lease-expired',
        ...logContext,
        attemptedAt: iso(member.worktreeCleanupAttemptedAt),
        leaseMs: CLEANUP_PENDING_LEASE_MS,
      },
      'worktree cleanup pending lease expired, reclaim allowed',
    );
  }
  const casFilter: Record<string, unknown> = {
    _id: member._id,
    kind: { $ne: 'HUMAN' },
  };
  if (currentState === 'NONE') {
    casFilter.$or = [
      { worktreeCleanupState: 'NONE' },
      { worktreeCleanupState: { $exists: false } },
    ];
  } else if (currentState === 'PENDING') {
    casFilter.worktreeCleanupState = 'PENDING';
    casFilter.$or = pendingReclaimConditions(
      new Date(Date.now() - CLEANUP_PENDING_LEASE_MS),
    );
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

  // 终态先行（评审 §5.3 / D14）：认领成功后**先**在成员互斥内收敛 DESTROYED，
  // 再关会话/删目录。失败不回滚终态：目录移除失败时成员仍为「已销毁」+ 清理 FAILED 可重试，
  // 不再被 member-status-sync 置为可「继续」的 FAILED。
  await workgroupMemberStateMutex.runExclusive(id, async () => {
    const destroyed = await WorkgroupMember.updateOne(
      { _id: member._id, state: { $in: ['CREATING', 'ACTIVE', 'FAILED'] } },
      { $set: { state: 'DESTROYED', destroyedAt: new Date() } },
    );
    if (destroyed.modifiedCount > 0) {
      logger.info(
        { ...logContext, event: 'workgroup-worktree-member-destroyed' },
        'workgroup member converged to DESTROYED before worktree removal',
      );
    }
  });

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

/** 防御性关闭仍引用组共享目录的会话（归档流程已关闭；失败仅告警，不阻断目录移除） */
async function closeReferencingSessions(
  context: CleanupContext,
  targetPath: string | null,
  members: LeanRecord[],
): Promise<void> {
  if (!targetPath) return;
  const memberSessionIds = members
    .map((member) => member.sessionId)
    .filter((value): value is mongoose.Types.ObjectId => Boolean(value));
  const scope: LeanRecord[] = [{ workgroupInstanceId: context.group._id }];
  if (memberSessionIds.length > 0) scope.push({ _id: { $in: memberSessionIds } });
  const sessions = (await Session.find({ $or: scope })
    .select('worktreePath status')
    .lean()) as LeanRecord[];
  for (const session of sessions) {
    if (!isLiveSessionStatus(session.status)) continue;
    if (normalizePath(context, session.worktreePath) !== targetPath) continue;
    try {
      await sessionService.close(String(session._id), context.userId, {
        suppressFallback: true,
        reason: 'workgroup_shared_worktree_destroy',
      });
    } catch (err) {
      logger.warn(
        {
          component: 'workgroup-worktree-cleanup',
          sessionId: String(session._id),
          err,
        },
        'close session referencing shared worktree failed',
      );
    }
  }
}

async function markGroupCleanupState(
  groupId: unknown,
  state: WorkgroupWorktreeCleanupState,
  extra: LeanRecord = {},
): Promise<void> {
  await Workgroup.updateOne(
    { _id: groupId, worktreeCleanupState: 'PENDING' },
    { $set: { worktreeCleanupState: state, ...extra } },
  );
}

/**
 * 组共享副本单行销毁（契约 destroyWorkgroupSharedWorktree）。
 *
 * 守卫顺序（评审注意项 2 / API-WGWTM19）：无组级副本（非 GROUP_SHARED 或路径为空）
 * → `skipped`；再看 `ACTIVE` → `INVALID_STATE`，避免对 ACTIVE 的 NONE/PER_MEMBER 组误抛。
 */
export async function destroySharedWorktree(
  userId: string,
  workgroupId: string,
): Promise<WorkgroupSharedWorktreeDestroyResult> {
  assertCleanupWritable();
  const context = await loadContext(userId, workgroupId);
  const groupWorktreePath = context.group.worktreePath
    ? String(context.group.worktreePath)
    : null;

  // 1) 无组级副本：NONE / PER_MEMBER，或 GROUP_SHARED 尚未登记路径
  if (
    deriveGroupWorktreeMode(context.group as never) !== 'GROUP_SHARED' ||
    !groupWorktreePath
  ) {
    return { success: false, skipped: true, rejected: false, error: null };
  }

  // 2) ACTIVE 组禁止单行销毁共享副本
  if (context.group.status === 'ACTIVE') {
    throw new WorkgroupError(
      'INVALID_STATE',
      '工作组仍在协作中，组共享 Worktree 只能在归档或删除时清理',
    );
  }

  const currentState = groupCleanupState(context.group);
  if (currentState === 'REMOVED') {
    return { success: false, skipped: true, rejected: false, error: null };
  }
  if (currentState === 'PENDING' && isPendingLeaseActive(context.group.worktreeCleanupAttemptedAt)) {
    return { success: false, skipped: true, rejected: false, error: null };
  }

  const logContext = {
    workgroupId: context.workgroupId,
    worktreePath: groupWorktreePath,
    worktreeScope: 'GROUP_SHARED',
  };

  // 3) 路径越界是防护拒绝：状态不变、rejected=true（不抛异常）
  if (!isWorktreePathInScope(context, groupWorktreePath)) {
    logger.warn(
      { ...logContext, code: 'WORKTREE_PATH_INVALID' },
      'shared worktree destroy rejected: path is not managed by this workspace',
    );
    return {
      success: false,
      skipped: false,
      rejected: true,
      error: WORKTREE_PATH_INVALID_MESSAGE,
    };
  }

  // 4) CAS：NONE/FAILED/超租约 PENDING → PENDING
  const casFilter: Record<string, unknown> = { _id: context.group._id };
  if (currentState === 'NONE') {
    casFilter.$or = [
      { worktreeCleanupState: 'NONE' },
      { worktreeCleanupState: { $exists: false } },
    ];
  } else if (currentState === 'PENDING') {
    casFilter.worktreeCleanupState = 'PENDING';
    casFilter.$or = pendingReclaimConditions(
      new Date(Date.now() - CLEANUP_PENDING_LEASE_MS),
    );
  } else {
    casFilter.worktreeCleanupState = currentState;
  }
  const claimed = await Workgroup.findOneAndUpdate(
    casFilter as never,
    { $set: { worktreeCleanupState: 'PENDING', worktreeCleanupAttemptedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    return { success: false, skipped: true, rejected: false, error: null };
  }

  logger.info(logContext, 'shared worktree destroy started');

  if (!context.controller || context.controller.status !== 'online') {
    const error = 'controller offline';
    await markGroupCleanupState(context.group._id, 'FAILED', { worktreeCleanupError: error });
    logger.warn({ ...logContext, err: new Error(error) }, 'shared worktree destroy failed');
    return { success: false, skipped: false, rejected: false, error };
  }

  const members = (await WorkgroupMember.find({ workgroupId: context.workgroupId })
    .select('sessionId worktreePath worktreeBranch')
    .lean()) as LeanRecord[];
  await closeReferencingSessions(context, normalizePath(context, groupWorktreePath), members);

  try {
    const result = await removeWorktreeDirectory(context, groupWorktreePath);
    if (result.success) {
      await markGroupCleanupState(context.group._id, 'REMOVED', {
        worktreeCleanupError: null,
        worktreeRemovedAt: new Date(),
      });
      logger.info(logContext, 'shared worktree destroy succeeded');
      return { success: true, skipped: false, rejected: false, error: null };
    }
    const error = truncateError(result.error ?? 'worktree remove failed');
    await markGroupCleanupState(context.group._id, 'FAILED', { worktreeCleanupError: error });
    logger.warn({ ...logContext, err: new Error(error) }, 'shared worktree destroy failed');
    return { success: false, skipped: false, rejected: false, error };
  } catch (err) {
    const error = truncateError(err instanceof Error ? err.message : String(err));
    await markGroupCleanupState(context.group._id, 'FAILED', { worktreeCleanupError: error });
    logger.warn({ ...logContext, err }, 'shared worktree destroy failed');
    return { success: false, skipped: false, rejected: false, error };
  }
}

function summarize(results: WorkgroupWorktreeItemResult[]): WorkgroupWorktreeDestroyResult {
  return {
    destroyed: results.filter((item) => item.success).length,
    failed: results.filter((item) => !item.success && !item.skipped && !item.rejected).length,
    skipped: results.filter((item) => item.skipped).length,
    rejected: results.filter((item) => item.rejected).length,
    results,
    shared: null,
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
  // 清理归属：只有 MEMBER_ISOLATED 可成员级清理；GROUP_SHARED 成员路径仅展示快照
  if (deriveMemberWorktreeScope(member as never) !== 'MEMBER_ISOLATED') {
    throw new WorkgroupError(
      'INVALID_PARAMS',
      '该成员不持有独立 Worktree（组共享副本请在归档后清理）',
    );
  }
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

/** 批量强制销毁：组共享优先（仅非 ACTIVE 组参与）+ 成员独立行；逐项独立、并发 ≤2 */
export async function destroyGroupWorktrees(
  userId: string,
  workgroupId: string,
  opts?: { concurrency?: number },
): Promise<WorkgroupWorktreeDestroyResult> {
  assertCleanupWritable();
  const context = await loadContext(userId, workgroupId);

  // 组共享行优先（D9）：ACTIVE 组不参与，计入 skipped；NONE/PER_MEMBER 无副本 → shared=null
  let shared: WorkgroupSharedWorktreeDestroyResult | null = null;
  const groupMode = deriveGroupWorktreeMode(context.group as never);
  if (groupMode === 'GROUP_SHARED' && context.group.worktreePath) {
    if (context.group.status === 'ACTIVE') {
      shared = { success: false, skipped: true, rejected: false, error: null };
    } else {
      try {
        shared = await destroySharedWorktree(userId, workgroupId);
      } catch (err) {
        shared = {
          success: false,
          skipped: false,
          rejected: false,
          error: truncateError(err instanceof Error ? err.message : String(err)),
        };
      }
    }
  }

  const members = (await WorkgroupMember.find({
    workgroupId: context.workgroupId,
    kind: { $ne: 'HUMAN' },
  })
    .sort({ createdAt: 1 })
    .lean()) as LeanRecord[];
  await backfillWorktreeRegistration(members);
  const candidates = members.filter(
    (member) =>
      deriveMemberWorktreeScope(member as never) === 'MEMBER_ISOLATED' &&
      Boolean(member.worktreePath),
  );

  let result: WorkgroupWorktreeDestroyResult;
  if (candidates.length === 0) {
    result = emptyResult();
  } else {
    const results = await runWithConcurrency(
      candidates,
      opts?.concurrency ?? DEFAULT_BATCH_CONCURRENCY,
      async (member) => {
        // 编排者保护（D14）：仅在 candidates（MEMBER_ISOLATED 且有路径）之后计 skipped，
        // NONE/GROUP_SHARED 组不产生幻影 skipped；不捕获异常误计 failed。
        if (context.group.status === 'ACTIVE' && String(member.slug) === ORCHESTRATOR_SLUG) {
          return {
            id: String(member._id),
            memberSlug: String(member.slug),
            success: false,
            skipped: true,
            rejected: false,
            error: null,
          } satisfies WorkgroupWorktreeItemResult;
        }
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
    result = summarize(results);
  }

  // 统计包含共享项；results 仍只承载成员行
  result.shared = shared;
  if (shared) {
    if (shared.success) result.destroyed += 1;
    else if (shared.skipped) result.skipped += 1;
    else if (shared.rejected) result.rejected += 1;
    else result.failed += 1;
  }
  return result;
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
