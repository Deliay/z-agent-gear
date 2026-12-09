import { resolve as resolvePath, sep } from 'path';
import { Session } from '../models/session.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';

/**
 * Git 仓库根定位与共享仓库判定（P0-2 `CheckpointService` 抽取的单一来源）。
 *
 * - `git:root:{controllerId}:{path}` Redis memo（EX 3600）+ `'-'` sentinel；
 * - `resolveGitRoot` 经 `git:check` RPC 取 `topLevel`；
 * - `isGitWriteTargetShared` 判定非 Worktree 会话是否与其他活跃会话共享 Git 根。
 */
export const GIT_ROOT_MEMO_TTL_SECONDS = 3_600;
const RPC_POLL_INTERVAL_MS = 1_000;
const RPC_POLL_ATTEMPTS = 30;

export interface SharedRepoSession {
  _id: unknown;
  controllerId: unknown;
  cwd?: string | null;
  worktreePath?: string | null;
}

export function normalizePath(path: string): string {
  if (!path) return '';
  try {
    return resolvePath(path);
  } catch {
    return path;
  }
}

export function pathsOverlap(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`);
}

function requestId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function waitForResult<T>(key: string): Promise<T | null> {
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

export async function resolveGitRoot(controllerId: string, path: string): Promise<string | null> {
  if (!path) return null;
  const redis = getRedisClient();
  const key = `git:root:${controllerId}:${path}`;
  const cached = await redis.get(key);
  if (cached) return cached === '-' ? null : cached;
  const id = requestId('gitroot');
  await publish('session:command', {
    type: 'git:check',
    requestId: id,
    controllerId,
    path,
  });
  const result = await waitForResult<{ isGitRepo?: boolean; topLevel?: string }>(`git:check:${id}`);
  const topLevel = result?.isGitRepo && result.topLevel ? normalizePath(result.topLevel) : null;
  await redis.set(key, topLevel ?? '-', 'EX', GIT_ROOT_MEMO_TTL_SECONDS);
  return topLevel;
}

/**
 * 共享仓库写目标判定：Worktree 会话天然隔离；非 Worktree 会话按「路径前缀重叠 ∪ 同 Git top-level」
 * 双通道判定是否与其他活跃（running / idling）会话共享工作区。
 */
export async function isGitWriteTargetShared(session: SharedRepoSession): Promise<boolean> {
  if (session.worktreePath) return false;
  const basePath = normalizePath(session.cwd ?? '');
  if (!basePath) return false;
  const candidates = (await Session.find({
    _id: { $ne: session._id },
    controllerId: session.controllerId,
    status: { $in: ['running', 'idling'] },
    $or: [{ worktreePath: null }, { worktreePath: '' }, { worktreePath: { $exists: false } }],
  } as never).lean()) as unknown as SharedRepoSession[];
  if (candidates.length === 0) return false;

  let baseRoot: string | null | undefined;
  for (const candidate of candidates) {
    const candidatePath = normalizePath(candidate.cwd ?? '');
    if (candidatePath && pathsOverlap(basePath, candidatePath)) return true;
    if (baseRoot === undefined) {
      baseRoot = await resolveGitRoot(String(session.controllerId), basePath);
    }
    if (!baseRoot) continue;
    const candidateRoot = await resolveGitRoot(String(session.controllerId), candidatePath);
    if (candidateRoot && candidateRoot === baseRoot) return true;
  }
  return false;
}
