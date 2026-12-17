import { WorkgroupError } from './errors.js';
import {
  WORKGROUP_MEMBER_WORKTREE_MODES,
  WORKGROUP_WORKTREE_SCOPES,
  type WorkgroupMemberWorktreeMode,
  type WorkgroupWorktreeScope,
} from '../../models/workgroup-member.js';
import { WORKTREE_MODES, type WorktreeMode } from '../../models/workgroup.js';
import { config } from '../../config/index.js';
import { normalizeMemberWorktreeMode } from '../working-directory-alias.js';

/**
 * 工作组 Worktree 策略解析单一来源（提案 §5.1；计划 D2/D3）。
 *
 * - 组级：`worktreeMode` 为权威策略，`agentConfig.initNewWorktree` 仅兼容镜像；
 * - 成员级：`worktreeMode` 为覆盖请求快照，`worktreeScope` 为启动会话时物化的生效范围；
 * - 所有调用点（GraphQL / MCP / 迁移 / 读模型）必须经本模块，禁止各自判断布尔。
 *
 * 枚举常量与类型归 Mongoose 模型所有，本模块只负责解析/派生，避免循环依赖。
 */

export { WORKTREE_MODES, type WorktreeMode };
export {
  WORKGROUP_MEMBER_WORKTREE_MODES,
  WORKGROUP_WORKTREE_SCOPES,
  type WorkgroupMemberWorktreeMode,
  type WorkgroupWorktreeScope,
};

const WORKTREE_MODE_SET = new Set<string>(WORKTREE_MODES);
const MEMBER_WORKTREE_MODE_SET = new Set<string>(WORKGROUP_MEMBER_WORKTREE_MODES);
const WORKTREE_SCOPE_SET = new Set<string>(WORKGROUP_WORKTREE_SCOPES);

export function isWorktreeMode(value: unknown): value is WorktreeMode {
  return typeof value === 'string' && WORKTREE_MODE_SET.has(value);
}

export function isMemberWorktreeMode(value: unknown): value is WorkgroupMemberWorktreeMode {
  return typeof value === 'string' && MEMBER_WORKTREE_MODE_SET.has(value);
}

/** 写值 helper：按兼容开关返回 canonical 或旧兼容值（窗口期滚动发布保护）。 */
export function toStoredMemberWorktreeMode(canonical: WorkgroupMemberWorktreeMode): WorkgroupMemberWorktreeMode {
  if (canonical === 'INHERIT' || canonical === 'ISOLATED') return canonical;
  if (canonical === 'WORKING_DIRECTORY') {
    return config.workgroupMemberWorktreeModeWriteCanonical ? 'WORKING_DIRECTORY' : 'WORKSPACE';
  }
  return canonical;
}

export function isWorktreeScope(value: unknown): value is WorkgroupWorktreeScope {
  return typeof value === 'string' && WORKTREE_SCOPE_SET.has(value);
}

function assertWorktreeMode(value: unknown): WorktreeMode {
  if (!isWorktreeMode(value)) {
    throw new WorkgroupError(
      'INVALID_PARAMS',
      `worktreeMode 仅支持 ${WORKTREE_MODES.join(' / ')}（当前：${String(value)}）`,
      { allowed: WORKTREE_MODES },
    );
  }
  return value;
}

/** 成员级覆盖请求解析（缺省 INHERIT；旧 WORKSPACE 归一为 WORKING_DIRECTORY；非法值回带允许集合） */
export function resolveMemberWorktreeMode(value: unknown): WorkgroupMemberWorktreeMode {
  if (value === undefined || value === null) return 'INHERIT';
  const normalized = normalizeMemberWorktreeMode(value);
  if (!normalized) {
    throw new WorkgroupError(
      'INVALID_PARAMS',
      `worktree_mode 仅支持 INHERIT / ISOLATED / WORKING_DIRECTORY（当前：${String(value)}）`,
      { allowed: ['INHERIT', 'ISOLATED', 'WORKING_DIRECTORY'] },
    );
  }
  return normalized;
}

/** 兼容映射：true → PER_MEMBER；false → NONE */
function mapInitNewWorktree(value: boolean): WorktreeMode {
  return value ? 'PER_MEMBER' : 'NONE';
}

/**
 * 组级策略解析：`worktreeMode` 优先；仅给 `initNewWorktree` 时按兼容映射；
 * 两者同时给出且映射冲突 → INVALID_PARAMS；都不给 → PER_MEMBER（与现状一致）。
 */
export function resolveGroupWorktreeMode(input: {
  worktreeMode?: unknown;
  initNewWorktree?: unknown;
}): WorktreeMode {
  const hasMode = input.worktreeMode !== undefined && input.worktreeMode !== null;
  const hasInit = input.initNewWorktree !== undefined && input.initNewWorktree !== null;

  if (hasMode) {
    const mode = assertWorktreeMode(input.worktreeMode);
    if (hasInit) {
      if (typeof input.initNewWorktree !== 'boolean') {
        throw new WorkgroupError('INVALID_PARAMS', 'initNewWorktree 必须为布尔值');
      }
      const mapped = mapInitNewWorktree(input.initNewWorktree);
      if (mapped !== mode) {
        throw new WorkgroupError(
          'INVALID_PARAMS',
          'worktreeMode 与 initNewWorktree 不能同时指定且语义冲突',
        );
      }
    }
    return mode;
  }

  if (hasInit) {
    if (typeof input.initNewWorktree !== 'boolean') {
      throw new WorkgroupError('INVALID_PARAMS', 'initNewWorktree 必须为布尔值');
    }
    return mapInitNewWorktree(input.initNewWorktree);
  }

  return 'PER_MEMBER';
}

/** 存量/读取派生：缺失 worktreeMode 时按兼容镜像解释（C0 不变量 16） */
export function deriveGroupWorktreeMode(group: {
  worktreeMode?: unknown;
  agentConfig?: { initNewWorktree?: boolean | null } | null;
} | null | undefined): WorktreeMode {
  if (isWorktreeMode(group?.worktreeMode)) return group.worktreeMode;
  return group?.agentConfig?.initNewWorktree === false ? 'NONE' : 'PER_MEMBER';
}

/** 兼容镜像：恒等于 worktreeMode === PER_MEMBER */
export function mirrorInitNewWorktree(mode: WorktreeMode): boolean {
  return mode === 'PER_MEMBER';
}

/** 成员生效范围矩阵（提案 §3.2；组模式 × 成员覆盖 → 生效范围） */
export function resolveMemberWorktreeScope(
  groupMode: WorktreeMode,
  memberMode: WorkgroupMemberWorktreeMode,
): WorkgroupWorktreeScope | null {
  if (memberMode === 'ISOLATED') return 'MEMBER_ISOLATED';
  if (memberMode === 'WORKING_DIRECTORY' || memberMode === 'WORKSPACE') return null;
  // INHERIT：跟随组策略
  if (groupMode === 'GROUP_SHARED') return 'GROUP_SHARED';
  if (groupMode === 'PER_MEMBER') return 'MEMBER_ISOLATED';
  return null; // NONE
}

/** 成员生效范围派生：优先读物化 scope，缺失时按路径/分支形态推导（D3） */
export function deriveMemberWorktreeScope(member: {
  worktreeScope?: unknown;
  worktreeBranch?: string | null;
  worktreePath?: string | null;
} | null | undefined): WorkgroupWorktreeScope | null {
  if (isWorktreeScope(member?.worktreeScope)) return member.worktreeScope;
  if (member?.worktreeBranch) return 'MEMBER_ISOLATED';
  if (member?.worktreePath) return 'GROUP_SHARED';
  return null;
}
