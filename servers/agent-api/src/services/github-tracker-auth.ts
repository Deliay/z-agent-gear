import crypto from 'node:crypto';
import { Session } from '../models/session.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { GitHubAccount } from '../models/github-account.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { actorFilter } from './workspace-context.js';
import { githubService } from './github.js';
import { findBoundRepoFullName } from './working-directory-default-branch.js';
import { workingDirectoryService } from './working-directory.js';
import { GitHubTrackerError } from './github-tracker-errors.js';
import { truncateUtf8HeadWithMarker } from './github-tracker-types.js';

const logger = rootLogger.child({ component: 'github-tracker-auth' });

export const GH_CONTEXT_STATUS_TIMEOUT_MS = 8_000;
export const GH_CONTEXT_STATUS_POLL_INTERVAL_MS = 200;
const ORIGIN_MEMO_TTL_MS = 5 * 60 * 1000;

export interface AppTrackerAuth {
  source: 'GITHUB_APP';
  repoFullName: string;
  accountId: string;
  installationId: number;
  managementUrl: string;
}

export interface GhTrackerAuth {
  source: 'GH_CLI';
  repoFullName: string;
  controllerId: string;
  path: string;
  contextKey: string;
  workingDirectoryId?: string;
}

export type TrackerAuth = AppTrackerAuth | GhTrackerAuth;

export interface TrackerAuthInput {
  userId: string;
  repoFullName: string;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
  sessionId?: string | null;
  /** 内部调用可传已知会话路径（避免重复查库；仍会做仓库一致性校验）。 */
  sessionPath?: string | null;
}

export interface WorkingDirectoryContext {
  controllerId: string;
  workingDirectoryId: string;
  path: string;
  online: boolean;
  unavailable: boolean;
  repoFullName: string | null;
}

interface OriginMemoEntry {
  repoFullName: string;
  expiresAt: number;
}

const originMemo = new Map<string, OriginMemoEntry>();

/** 测试用：清空工作目录 origin 解析短 memo（不缓存授权结论）。 */
export function resetWorkingDirectoryOriginMemo(): void {
  originMemo.clear();
}

function memoKey(userId: string, controllerId: string, workingDirectoryId: string): string {
  return `${userId}:${controllerId}:${workingDirectoryId}`;
}

function readMemo(userId: string, controllerId: string, workingDirectoryId: string): string | null {
  const key = memoKey(userId, controllerId, workingDirectoryId);
  const entry = originMemo.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    originMemo.delete(key);
    return null;
  }
  return entry.repoFullName;
}

function writeMemo(userId: string, controllerId: string, workingDirectoryId: string, repoFullName: string): void {
  originMemo.set(memoKey(userId, controllerId, workingDirectoryId), {
    repoFullName,
    expiresAt: Date.now() + ORIGIN_MEMO_TTL_MS,
  });
}

function normalizeRepo(repoFullName: string): string {
  return repoFullName.trim().toLowerCase();
}

async function fetchGitStatus(
  controllerId: string,
  path: string,
): Promise<{ ok: boolean; originUrl: string | null; error?: string }> {
  const requestId = `ghs_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  try {
    await publish('session:command', {
      type: 'git:status',
      requestId,
      controllerId,
      path,
    });
  } catch (err) {
    logger.warn({ err, controllerId }, 'github tracker git:status publish failed');
    return { ok: false, originUrl: null };
  }
  const redis = getRedisClient();
  const attempts = Math.max(1, Math.ceil(GH_CONTEXT_STATUS_TIMEOUT_MS / GH_CONTEXT_STATUS_POLL_INTERVAL_MS));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, GH_CONTEXT_STATUS_POLL_INTERVAL_MS));
    let raw: string | null = null;
    try {
      raw = await redis.get(`git:status:${requestId}`);
    } catch (err) {
      logger.warn({ err, controllerId }, 'github tracker git:status redis read failed');
      continue;
    }
    if (!raw) continue;
    await redis.del(`git:status:${requestId}`).catch(() => {});
    try {
      const parsed = JSON.parse(raw) as {
        success?: unknown;
        isGitRepo?: unknown;
        originUrl?: unknown;
        error?: unknown;
      };
      if (parsed.success === false) return { ok: false, originUrl: null };
      if (parsed.isGitRepo === false) return { ok: true, originUrl: null };
      return {
        ok: true,
        originUrl: typeof parsed.originUrl === 'string' && parsed.originUrl.trim()
          ? parsed.originUrl.trim()
          : null,
      };
    } catch {
      return { ok: false, originUrl: null };
    }
  }
  return { ok: false, originUrl: null };
}

async function controllerState(
  userId: string,
  controllerId: string,
): Promise<{ online: boolean } | null> {
  const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
  if (!controller) return null;
  let online = (controller as { status?: unknown }).status === 'online';
  if ((controller as { type?: unknown }).type === 'cloud') {
    const host = await CloudHost.findOne({
      controllerId,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean();
    online = online && Boolean(host) && (host as { status?: unknown }).status === 'RUNNING';
  }
  return { online };
}

/** 工作目录归属/可见性 + 控制器在线 + binding → origin 解析（不缓存授权结论，仅极短 memo origin）。 */
export async function resolveWorkingDirectoryContext(
  userId: string,
  controllerId: string,
  workingDirectoryId: string,
): Promise<WorkingDirectoryContext> {
  const directory = await workingDirectoryService.findById(workingDirectoryId, userId);
  if (!directory || String(directory.controllerId ?? '') !== String(controllerId)) {
    throw new Error('Working directory not found');
  }
  const path = String(directory.path ?? '');
  const state = await controllerState(userId, controllerId);
  if (!state) throw new Error('Working directory not found');
  const online = state.online;

  let repoFullName: string | null = null;
  let unavailable = !online;
  try {
    repoFullName = await findBoundRepoFullName(controllerId, path);
  } catch {
    repoFullName = null;
  }
  if (!repoFullName) {
    if (online) {
      const status = await fetchGitStatus(controllerId, path);
      if (!status.ok) {
        unavailable = true;
        repoFullName = readMemo(userId, controllerId, workingDirectoryId);
      } else {
        const normalized = githubService.normalizeOriginToRepoFullName(status.originUrl);
        if (normalized) {
          repoFullName = normalized;
          writeMemo(userId, controllerId, workingDirectoryId, normalized);
        } else {
          repoFullName = null;
        }
      }
    } else {
      repoFullName = readMemo(userId, controllerId, workingDirectoryId);
    }
  }
  return {
    controllerId,
    workingDirectoryId,
    path,
    online,
    unavailable,
    repoFullName,
  };
}

async function resolveSessionContext(
  userId: string,
  sessionId: string,
  sessionPath?: string | null,
): Promise<{ controllerId: string; path: string; repoFullName: string | null; online: boolean }> {
  const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
  if (!session) throw new Error('Session not found');
  const controllerId = String((session as { controllerId?: unknown }).controllerId ?? '');
  const path = String(
    sessionPath ??
      (session as { worktreePath?: unknown; cwd?: unknown }).worktreePath ??
      (session as { cwd?: unknown }).cwd ??
      '',
  );
  if (!controllerId || !path) {
    throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
  }
  const state = await controllerState(userId, controllerId);
  if (!state) throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
  if (!state.online) throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');

  let repoFullName: string | null = null;
  try {
    repoFullName = await findBoundRepoFullName(controllerId, path);
  } catch {
    repoFullName = null;
  }
  if (!repoFullName) {
    const status = await fetchGitStatus(controllerId, path);
    if (!status.ok) throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
    repoFullName = githubService.normalizeOriginToRepoFullName(status.originUrl);
  }
  return { controllerId, path, repoFullName, online: state.online };
}

/**
 * 解析 Tracker 读取来源：App 授权快照优先（同工作区共享读）→ 否则工作目录/会话上下文只读 gh 回退。
 * 授权先于缓存：每次请求实时解析，不做负缓存。
 */
export async function resolveTrackerAuthorization(input: TrackerAuthInput): Promise<TrackerAuth> {
  const hasControllerId = typeof input.controllerId === 'string' && input.controllerId.length > 0;
  const hasWorkingDirectoryId =
    typeof input.workingDirectoryId === 'string' && input.workingDirectoryId.length > 0;
  if (hasControllerId !== hasWorkingDirectoryId) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'controllerId and workingDirectoryId must be provided together');
  }
  const repoFullName = input.repoFullName.trim();

  const appAuth = await githubService.resolveRepoReadAuthorization(input.userId, repoFullName);
  if (appAuth) {
    return {
      source: 'GITHUB_APP',
      repoFullName,
      accountId: appAuth.accountId,
      installationId: appAuth.installationId,
      managementUrl: appAuth.managementUrl,
    };
  }

  if (hasControllerId && hasWorkingDirectoryId) {
    const context = await resolveWorkingDirectoryContext(
      input.userId,
      input.controllerId!,
      input.workingDirectoryId!,
    );
    if (!context.online || context.unavailable) {
      throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
    }
    if (!context.repoFullName || normalizeRepo(context.repoFullName) !== normalizeRepo(repoFullName)) {
      throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
    }
    return {
      source: 'GH_CLI',
      repoFullName,
      controllerId: context.controllerId,
      path: context.path,
      contextKey: context.workingDirectoryId,
      workingDirectoryId: context.workingDirectoryId,
    };
  }

  if (typeof input.sessionId === 'string' && input.sessionId.length > 0) {
    const context = await resolveSessionContext(input.userId, input.sessionId, input.sessionPath);
    if (!context.repoFullName || normalizeRepo(context.repoFullName) !== normalizeRepo(repoFullName)) {
      throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
    }
    return {
      source: 'GH_CLI',
      repoFullName,
      controllerId: context.controllerId,
      path: context.path,
      contextKey: `session:${input.sessionId}`,
    };
  }

  const accounts = await GitHubAccount.find(actorFilter(input.userId)).select('_id').lean();
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new GitHubTrackerError('GITHUB_NOT_BOUND');
  }
  throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
}

/** 供服务日志/错误兜底使用的安全摘要（不泄露路径/token）。 */
export function safeLogText(value: string): string {
  return truncateUtf8HeadWithMarker(value, 512);
}
