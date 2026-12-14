import mongoose from 'mongoose';
import { Session } from '../../models/session.js';
import { Controller } from '../../models/controller.js';
import { ControllerWorkspace } from '../../models/controller-workspace.js';
import { Workgroup, type WorkgroupStatus } from '../../models/workgroup.js';
import {
  WorkgroupMember,
  HUMAN_SLUG,
  ORCHESTRATOR_SLUG,
  type WorkgroupMemberState,
} from '../../models/workgroup-member.js';
import { WorkgroupMessage } from '../../models/workgroup-message.js';
import { WorkgroupMessageRead } from '../../models/workgroup-message-read.js';
import {
  actorFilter,
  assertWorkspaceWritable,
  getWorkspaceContext,
  WORKSPACE_READ_ONLY_MESSAGE,
} from '../workspace-context.js';
import { sessionService } from '../session.js';
import { controllerWorkspaceService } from '../controller-workspace.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { ensureMemberToolsServer, ensureOrchestratorToolsServer } from './platform-servers.js';
import {
  buildHumanNudgeMessage,
  buildMemberPrompt,
  buildMessageNotification,
  buildOrchestratorPrompt,
  buildRecoveryPrompt,
} from './workgroup-prompts.js';
import {
  applyMemberRuntime,
  loadMemberRuntime,
  type MemberRuntimeSnapshot,
} from './member-runtime.js';
import { deriveHumanMessageDefaults } from './human-message-defaults.js';
import {
  buildHumanUnreadFlags,
  countHumanUnread,
  humanUnreadMessageFilter,
  isHumanUnread,
} from './human-unread.js';
import { resolveMemberAgentConfig, type ResolvedMemberAgentConfig } from './harness-capability.js';
import { cleanupGroupWorktreesBestEffort } from './worktree-cleanup.js';
import { workgroupMemberStateMutex } from './member-state-lock.js';
import { WorkgroupError } from './errors.js';
import { commitSettingsService } from '../commit-settings-service.js';
import {
  provisionWorktree,
  rollbackProvisionedWorktree,
} from '../worktree-provisioner.js';
import {
  deriveGroupWorktreeMode,
  deriveMemberWorktreeScope,
  mirrorInitNewWorktree,
  resolveGroupWorktreeMode,
  resolveMemberWorktreeMode,
  resolveMemberWorktreeScope,
  type WorkgroupMemberWorktreeMode,
  type WorkgroupWorktreeScope,
  type WorktreeMode,
} from './worktree-mode.js';

export { WorkgroupError };

const logger = rootLogger.child({ component: 'workgroup-service' });

/** 工作组 slug / 消息 slug 规则（工作组内唯一） */
const SLUG_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const WORKGROUP_NAME_MAX_LENGTH = 64;
/** 工作组目标上限（Issue #765；与 role_create.initial_prompt 统一 32,000） */
export const WORKGROUP_GOAL_MAX_LENGTH = 32_000;
/** 成员初始任务上限（Issue #765；短文本 STATUS_DESCRIPTION 仍 2,000） */
export const MEMBER_INITIAL_PROMPT_MAX_LENGTH = 32_000;
const STATUS_SUBJECT_MAX_LENGTH = 200;
const STATUS_DESCRIPTION_MAX_LENGTH = 2000;
const MESSAGE_SUBJECT_MAX_LENGTH = 200;
const MESSAGE_DESCRIPTION_MAX_LENGTH = 1000;
const MESSAGE_BODY_MAX_LENGTH = 200_000;
/** 人工催促备注上限（可选、单行化后校验） */
const NUDGE_NOTE_MAX_LENGTH = 500;

/** 落库后「先停后发」调度的进程内串行锁（按 workgroupId + 接收者 slug 串行保序） */
const dispatchMutex = new KeyedMutex();

export interface WorkgroupView {
  id: string;
  name: string;
  status: WorkgroupStatus;
  controllerId: string;
  workspaceId: string;
  /** 工作组目标（只读投影；历史缺失归一空串） */
  goal: string;
  /** 组默认 Agent 配置（只读投影；历史缺失/空对象归一 null） */
  agentConfig: WorkgroupAgentConfigView | null;
  /** 项目工作区摘要（按请求字段惰性装配；关联行缺失为 null） */
  projectWorkspace: WorkgroupProjectWorkspaceView | null;
  /** 组级 Worktree 三态策略（权威事实源；存量按派生） */
  worktreeMode: WorktreeMode;
  /** 兼容镜像：恒等于 worktreeMode === PER_MEMBER */
  initNewWorktree: boolean;
  /** 组级共享副本快照（仅 GROUP_SHARED；清理后保留） */
  worktreePath: string | null;
  worktreeBranch: string | null;
  worktreeCleanupState: 'NONE' | 'PENDING' | 'FAILED' | 'REMOVED';
  worktreeCleanupError: string | null;
  worktreeCleanupAttemptedAt: string | null;
  worktreeRemovedAt: string | null;
  createdAt: string;
  unreadForHuman: number;
  members: WorkgroupMemberView[];
  messages: WorkgroupMessageView[];
}

export interface WorkgroupMemberView {
  id: string;
  slug: string;
  kind: 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN';
  subject: string;
  statusSubject: string | null;
  statusDescription: string | null;
  /** 自我申报状态更新时间（status_update 写入；null = 从未申报） */
  statusUpdatedAt: string | null;
  /** 成员会话运行态镜像（Session.status；HUMAN/无会话/会话行缺失为 null） */
  sessionStatus: string | null;
  /** 成员会话最后活动时间（Acpmessage.createdAt MAX；近似口径） */
  lastSessionActivityAt: string | null;
  /** 本停滞周期系统已自动处理次数（0..2） */
  idleActionCount: number;
  /** 本停滞周期最近一次自动处理时间 */
  idleActionAt: string | null;
  /** 自动推进已用尽且会话仍空闲（派生状态，不落库） */
  idleStalled: boolean;
  state: WorkgroupMemberState;
  sessionId: string | null;
  /** 拉起失败 / 意外失效原因（FAILED 时非空；恢复成功后清空） */
  failReason: string | null;
  agentConfig: ResolvedMemberAgentConfig | null;
  /** 成员级覆盖请求（缺省 INHERIT） */
  worktreeMode: WorkgroupMemberWorktreeMode;
  /** 生效范围（物化；null = 不持有副本） */
  worktreeScope: WorkgroupWorktreeScope | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  createdAt: string;
  destroyedAt: string | null;
}

export interface WorkgroupMessageView {
  id: string;
  slug: string;
  subject: string;
  description: string;
  sender: string;
  receivers: string[];
  unreadForHuman: boolean;
  createdAt: string;
}

/** 组默认 Agent 配置只读投影（不暴露 initNewWorktree 兼容镜像） */
export interface WorkgroupAgentConfigView {
  acpServerType: string;
  modeId: string;
  modelId: string;
}

/** 项目工作区摘要只读投影（非持久化，读时 join） */
export interface WorkgroupProjectWorkspaceView {
  id: string;
  name: string;
  path: string;
  controllerName: string | null;
}

export interface WorkgroupSummary {
  workgroupId: string;
  name: string;
  status: WorkgroupStatus;
  memberCount: number;
}

/** 成员会话快照（从调用会话推导 controller / 项目工作区 / agentConfig） */
interface CallerSessionSnapshot {
  controllerId: string;
  controllerWorkspaceId: string;
  workspaceId: string;
  acpServerType: string;
  modeId?: string;
  modelId?: string;
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as {
    code?: number;
    writeErrors?: Array<{ code?: number; err?: { code?: number } }>;
  };
  if (candidate.code === 11000) return true;
  return (
    Array.isArray(candidate.writeErrors) &&
    candidate.writeErrors.length > 0 &&
    candidate.writeErrors.every(
      (writeError) =>
        writeError.code === 11000 || writeError.err?.code === 11000,
    )
  );
}

function assertSlug(slug: unknown, label: string): string {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
    throw new WorkgroupError(
      'INVALID_PARAMS',
      `${label} 必须为 1~64 位字母/数字/下划线/短横线（当前：${String(slug)}）`,
    );
  }
  return slug;
}

function requireText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new WorkgroupError('INVALID_PARAMS', `${label} 不能为空`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new WorkgroupError('INVALID_PARAMS', `${label} 最多 ${maxLength} 个字符`);
  }
  return text;
}

/**
 * 成员级 harness 快照归一（Mongoose 空对象物化防护）：
 * 子文档从未赋值会物化为 `{}`，缺 `acpServerType` 时统一归一 `null`（= 继承组默认）。
 */
export function normalizeMemberAgentConfig(value: unknown): ResolvedMemberAgentConfig | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.acpServerType !== 'string' || record.acpServerType === '') return null;
  return {
    acpServerType: record.acpServerType,
    modeId: typeof record.modeId === 'string' ? record.modeId : '',
    modelId: typeof record.modelId === 'string' ? record.modelId : '',
  };
}

/**
 * 组默认 Agent 配置归一（Mongoose 空对象物化防护，与成员快照同口径）：
 * 缺失、空对象或缺少 `acpServerType` → null；`modeId/modelId` 非字符串归一空串。
 */
export function normalizeGroupAgentConfig(value: unknown): WorkgroupAgentConfigView | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.acpServerType !== 'string' || record.acpServerType === '') return null;
  return {
    acpServerType: record.acpServerType,
    modeId: typeof record.modeId === 'string' ? record.modeId : '',
    modelId: typeof record.modelId === 'string' ? record.modelId : '',
  };
}

function mapMember(
  member: Record<string, unknown>,
  runtime: Map<string, MemberRuntimeSnapshot> = new Map(),
): WorkgroupMemberView {
  const idleActionCount =
    typeof member.idleActionCount === 'number' && Number.isFinite(member.idleActionCount)
      ? member.idleActionCount
      : 0;
  const runtimeFields = applyMemberRuntime(member, runtime, idleActionCount);
  return {
    id: String(member._id),
    slug: String(member.slug),
    kind: member.kind as 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN',
    subject: String(member.subject),
    statusSubject: (member.statusSubject as string | null) ?? null,
    statusDescription: (member.statusDescription as string | null) ?? null,
    statusUpdatedAt: iso(member.statusUpdatedAt),
    ...runtimeFields,
    idleActionCount,
    idleActionAt: iso(member.idleActionAt),
    state: member.state as WorkgroupMemberState,
    sessionId: member.sessionId ? String(member.sessionId) : null,
    failReason: (member.failReason as string | null) ?? null,
    agentConfig: normalizeMemberAgentConfig(member.agentConfig),
    worktreeMode: resolveMemberWorktreeMode(member.worktreeMode),
    worktreeScope: deriveMemberWorktreeScope(member as {
      worktreeScope?: unknown;
      worktreeBranch?: string | null;
      worktreePath?: string | null;
    }),
    worktreePath: member.worktreePath ? String(member.worktreePath) : null,
    worktreeBranch: member.worktreeBranch ? String(member.worktreeBranch) : null,
    createdAt: iso(member.createdAt) ?? '',
    destroyedAt: iso(member.destroyedAt),
  };
}

function mapMessage(
  message: Record<string, unknown>,
  unreadForHuman = false,
): WorkgroupMessageView {
  return {
    id: String(message._id),
    slug: String(message.slug),
    subject: String(message.subject),
    description: String(message.description),
    sender: String(message.senderSlug),
    receivers: ((message.receiverSlugs ?? []) as string[]).map(String),
    unreadForHuman,
    createdAt: iso(message.createdAt) ?? '',
  };
}

export class WorkgroupService {
  /** 调用会话快照：`workgroup_create` 的 controller/项目工作区/agentConfig 唯一事实源（D7） */
  private async loadCallerSession(userId: string, sessionId: string): Promise<CallerSessionSnapshot> {
    if (!sessionId) {
      throw new WorkgroupError('INVALID_PARAMS', '缺少调用会话 sessionId，无法创建工作组');
    }
    const session = await Session.findOne({ _id: sessionId, userId }).lean();
    if (!session) {
      throw new WorkgroupError('NOT_FOUND', '调用会话不存在或无权限');
    }
    if (!session.controllerWorkspaceId) {
      throw new WorkgroupError('INVALID_STATE', '调用会话缺少项目工作区，无法拉起工作组成员会话');
    }
    if (!session.workspaceId) {
      throw new WorkgroupError('INVALID_STATE', '调用会话缺少租户工作区，无法创建工作组');
    }
    return {
      controllerId: String(session.controllerId),
      controllerWorkspaceId: String(session.controllerWorkspaceId),
      workspaceId: String(session.workspaceId),
      acpServerType: String(session.acpServerType),
      modeId: session.currentModeId ? String(session.currentModeId) : undefined,
      modelId: session.currentModelId ? String(session.currentModelId) : undefined,
    };
  }

  private worktreeSuffix(name: string, slug: string): string {
    const groupSlug =
      name
        .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'workgroup';
    return `${groupSlug}/${slug}`;
  }

  /** 拉起成员会话（orchestrator / role），成功后 CAS CREATING→ACTIVE */
  private async startMemberSession(
    userId: string,
    group: {
      _id: unknown;
      name: string;
      workspaceId: unknown;
      controllerId: unknown;
      controllerWorkspaceId: unknown;
      worktreeMode?: unknown;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
      worktreeCleanupState?: string | null;
      agentConfig: {
        acpServerType: string;
        modeId?: string | null;
        modelId?: string | null;
        initNewWorktree?: boolean | null;
      };
    },
    member: { _id: unknown; slug: string; agentConfig?: unknown; worktreeMode?: unknown },
    prompt: string,
  ): Promise<string> {
    let sessionId: string | undefined;
    // 快照优先、缺省回退组默认（Issue #648）：成员快照 `''` = 沿用该 harness 默认（不覆盖）
    const snapshot = normalizeMemberAgentConfig(member.agentConfig);
    const effective = {
      acpServerType: snapshot?.acpServerType ?? group.agentConfig.acpServerType,
      modeId: snapshot ? snapshot.modeId : (group.agentConfig.modeId ?? ''),
      modelId: snapshot ? snapshot.modelId : (group.agentConfig.modelId ?? ''),
    };

    // Worktree 生效范围：组策略 × 成员覆盖（Issue #760；编排者恒 INHERIT）
    const groupMode = deriveGroupWorktreeMode(group);
    const memberMode = resolveMemberWorktreeMode(member.worktreeMode);
    const worktreeScope = resolveMemberWorktreeScope(groupMode, memberMode);
    let existingWorktreePath: string | undefined;
    let enableWorktree = false;
    let worktreeBranchSuffix: string | undefined;
    if (worktreeScope === 'GROUP_SHARED') {
      const groupWorktreePath = group.worktreePath ? String(group.worktreePath) : null;
      // REMOVED 为终态：不重建、不指向已删除目录（D4）
      if (!groupWorktreePath || group.worktreeCleanupState === 'REMOVED') {
        throw new WorkgroupError(
          'INVALID_STATE',
          '组共享 Worktree 已不可用，请先归档或删除工作组后新建工作组',
        );
      }
      existingWorktreePath = groupWorktreePath;
    } else if (worktreeScope === 'MEMBER_ISOLATED') {
      enableWorktree = true;
      worktreeBranchSuffix = this.worktreeSuffix(group.name, member.slug);
    }

    try {
      const session = await sessionService.create(userId, {
        controllerId: String(group.controllerId),
        acpServerType: effective.acpServerType,
        workspaceId: String(group.controllerWorkspaceId),
        ...(existingWorktreePath ? { existingWorktreePath } : {}),
        ...(enableWorktree
          ? { enableWorktree: true, worktreeBranchSuffix }
          : {}),
        resourceWorkspaceId: String(group.workspaceId),
        workgroupInstanceId: String(group._id),
        workgroupMemberId: String(member._id),
        workgroupMemberSlug: member.slug,
        mcpServerIds: [
          await ensureMemberToolsServer(userId),
          ...(member.slug === ORCHESTRATOR_SLUG ? [await ensureOrchestratorToolsServer(userId)] : []),
        ],
        ...(effective.modeId ? { modeId: effective.modeId } : {}),
        ...(effective.modelId ? { modelId: effective.modelId } : {}),
      });
      sessionId = String(session.id);
      // 生效范围与工作目录快照回写成员行（C0 不变量 14 / D-B9）：
      // GROUP_SHARED 复用组路径且不写分支；MEMBER_ISOLATED 写独立路径+分支；null 清空三者。
      await WorkgroupMember.updateOne(
        { _id: member._id },
        {
          $set: {
            worktreeScope,
            worktreePath:
              worktreeScope === 'GROUP_SHARED'
                ? existingWorktreePath ?? null
                : worktreeScope === 'MEMBER_ISOLATED'
                  ? session.worktreePath ?? null
                  : null,
            worktreeBranch:
              worktreeScope === 'MEMBER_ISOLATED' ? session.worktreeBranch ?? null : null,
          },
        },
      );
      await sessionService.addMessage(sessionId, {
        direction: 'input',
        type: 'text',
        content: prompt,
      });
      const activated = await WorkgroupMember.findOneAndUpdate(
        { _id: member._id, state: 'CREATING' },
        { $set: { state: 'ACTIVE', sessionId } },
        { returnDocument: 'after' },
      );
      if (!activated) {
        throw new WorkgroupError('INVALID_STATE', '成员状态已变化，无法激活');
      }
      return sessionId;
    } catch (err) {
      // 拉起半途失败：关闭已创建的会话，避免孤儿会话继续运行（成员行随后由调用方置 FAILED）
      if (sessionId) {
        await this.closeMemberSession(userId, sessionId, 'workgroup_member_start_failed');
      }
      throw err;
    }
  }

  /** 写路径统一拦截（D4）：普通 Error 归一为 WorkgroupError 逐字透传 */
  private assertWritable(): void {
    try {
      assertWorkspaceWritable(getWorkspaceContext());
    } catch {
      throw new WorkgroupError('FORBIDDEN', WORKSPACE_READ_ONLY_MESSAGE);
    }
  }

  /**
   * 建组共用下层私有方法（计划 D1）：MCP `workgroup_create` 与用户 `createWorkgroup` 共用。
   *
   * 建组 → 生成 @orchestrator + @人类 两行 → `startMemberSession` → 回写 `orchestratorMemberId`；
   * `Workgroup.create` 之后任一步失败均补偿清理（不保留工作组/成员行，Issue #765）。
   * 会话激活成功后的 `orchestratorMemberId` 回写失败不回滚，仅告警（无自动补齐；
   * 历史残废组可经用户「重试拉起」成功后再回写）。
   *
   * GROUP_SHARED：在写入 `Workgroup` 行**之前**供给组级副本（D5）；写库失败 best-effort 回滚，
   * 不留 DB 行。组级副本归 `Workgroup` 行所有，不依附编排者会话。
   */
  private async createGroupCore(
    userId: string,
    params: {
      name: string;
      goal: string;
      workspaceId: string;
      controllerWorkspaceId: string;
      controllerId: string;
      worktreeMode: WorktreeMode;
      agentConfig: {
        acpServerType: string;
        modeId?: string;
        modelId?: string;
      };
    },
  ): Promise<{ workgroupId: string; name: string }> {
    const { name, goal, worktreeMode } = params;

    let provisioned: { worktreePath: string; worktreeBranch: string } | null = null;
    let provisionController: { worktreeDir?: string | null; homeDir?: string | null } | null = null;
    let provisionRepoPath: string | null = null;
    if (worktreeMode === 'GROUP_SHARED') {
      const controller = await Controller.findOne({
        _id: params.controllerId,
        ...actorFilter(userId),
      }).lean();
      const controllerWorkspace = controller
        ? await ControllerWorkspace.findOne({
            _id: params.controllerWorkspaceId,
            controllerId: params.controllerId,
          }).lean()
        : null;
      if (!controller || !controllerWorkspace) {
        throw new WorkgroupError(
          'WORKGROUP_CREATE_FAILED',
          '工作组控制器或项目工作区不可用，无法创建组共享 Worktree',
        );
      }
      provisionController = controller as { worktreeDir?: string | null; homeDir?: string | null };
      provisionRepoPath = String(controllerWorkspace.path);
      let worktreeCommitter = null;
      try {
        worktreeCommitter = await commitSettingsService.resolveWorktreeCommitter(userId);
      } catch (err) {
        logger.warn({ event: 'resolve-committer-failed', err }, 'resolve worktree committer failed');
      }
      try {
        provisioned = await provisionWorktree({
          controllerId: params.controllerId,
          controller: provisionController,
          workspace: { name: String(controllerWorkspace.name), path: provisionRepoPath },
          branchSuffix: this.worktreeSuffix(name, 'group-shared'),
          worktreeCommitter,
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new WorkgroupError(
          'WORKGROUP_CREATE_FAILED',
          `组共享 Worktree 创建失败：${reason}`,
        );
      }
    }

    let group: { _id: mongoose.Types.ObjectId } & Record<string, unknown>;
    try {
      group = (await Workgroup.create({
        userId,
        workspaceId: params.workspaceId,
        controllerWorkspaceId: params.controllerWorkspaceId,
        name,
        goal,
        controllerId: params.controllerId,
        agentConfig: {
          ...params.agentConfig,
          initNewWorktree: mirrorInitNewWorktree(worktreeMode),
        },
        worktreeMode,
        ...(provisioned
          ? {
              worktreePath: provisioned.worktreePath,
              worktreeBranch: provisioned.worktreeBranch,
              worktreeCleanupState: 'NONE',
            }
          : {}),
        status: 'ACTIVE',
      })) as never;
    } catch (err) {
      if (provisioned) {
        await rollbackProvisionedWorktree({
          controllerId: params.controllerId,
          repoPath: provisionRepoPath,
          worktreePath: provisioned.worktreePath,
        });
      }
      throw err instanceof WorkgroupError
        ? err
        : new WorkgroupError(
            'WORKGROUP_CREATE_FAILED',
            `工作组创建失败：${err instanceof Error ? err.message : String(err)}`,
          );
    }

    const orchestratorMode = resolveMemberWorktreeScope(worktreeMode, 'INHERIT');
    let orchestratorMemberId: string | null = null;
    try {
      const orchestrator = await WorkgroupMember.create({
        userId,
        workgroupId: group._id,
        slug: ORCHESTRATOR_SLUG,
        kind: 'ORCHESTRATOR',
        subject: '@orchestrator',
        initialPrompt: goal,
        state: 'CREATING',
      });
      orchestratorMemberId = String(orchestrator._id);

      // @人类：工作组级单一人类参与者（不可销毁、不可占用、无会话，恒 ACTIVE）
      await WorkgroupMember.create({
        userId,
        workgroupId: group._id,
        slug: HUMAN_SLUG,
        kind: 'HUMAN',
        subject: '@人类',
        initialPrompt: '',
        state: 'ACTIVE',
        sessionId: null,
        destroyedAt: null,
      });

      await this.startMemberSession(
        userId,
        group as never,
        { _id: orchestrator._id, slug: ORCHESTRATOR_SLUG },
        buildOrchestratorPrompt({
          workgroupName: name,
          goal,
          worktreeScope: orchestratorMode,
        }),
      );
    } catch (err) {
      await this.compensateCreatedGroup({
        userId,
        group: group as never,
        orchestratorMemberId,
        provisioned,
        provisionRepoPath,
      });
      const reason = err instanceof Error ? err.message : String(err);
      throw err instanceof WorkgroupError
        ? err
        : new WorkgroupError('WORKGROUP_CREATE_FAILED', `编排者会话拉起失败：${reason}`);
    }

    // 会话激活成功后的组级引用回写失败不回滚（组已可用），仅告警；无自动补齐路径，
    // 历史残废组需由用户「重试拉起」成功后回写。
    try {
      await Workgroup.updateOne(
        { _id: group._id },
        { $set: { orchestratorMemberId: orchestratorMemberId } },
      );
    } catch (err) {
      logger.warn(
        {
          event: 'workgroup-orchestrator-reference-writeback-failed',
          workgroupId: String(group._id),
          memberId: orchestratorMemberId,
          err,
        },
        'workgroup orchestrator reference writeback failed',
      );
    }

    return { workgroupId: String(group._id), name };
  }

  /**
   * 建组失败补偿清理（Issue #765 / 提案 §5.2 / C0 不变量 22）：
   * 先删从属数据再删组行；组级共享副本与本次编排者独立副本 best-effort 回滚；
   * 失败仅告警，不改变向用户返回的失败结果。
   */
  private async compensateCreatedGroup(input: {
    userId: string;
    group: {
      _id: mongoose.Types.ObjectId;
      controllerId: mongoose.Types.ObjectId;
      controllerWorkspaceId: mongoose.Types.ObjectId;
    };
    orchestratorMemberId: string | null;
    provisioned: { worktreePath: string; worktreeBranch: string } | null;
    provisionRepoPath: string | null;
  }): Promise<void> {
    const workgroupId = String(input.group._id);
    const controllerId = String(input.group.controllerId);
    logger.warn(
      { event: 'workgroup create rollback started', workgroupId, controllerId },
      'workgroup create rollback started',
    );

    let orchestratorWorktreePath: string | null = null;
    try {
      if (input.orchestratorMemberId) {
        // startMemberSession 失败分支已关闭半成品会话；这里读取会话快照判断是否留下独立副本。
        const session = await Session.findOne({
          userId: input.userId,
          workgroupInstanceId: input.group._id,
          workgroupMemberId: input.orchestratorMemberId,
        })
          .select('worktreePath worktreeBranch')
          .lean();
        if (session?.worktreeBranch && session.worktreePath) {
          orchestratorWorktreePath = String(session.worktreePath);
        }
      }
    } catch (err) {
      logger.warn(
        { event: 'workgroup create rollback session lookup failed', workgroupId, err },
        'workgroup create rollback session lookup failed',
      );
    }

    try {
      await WorkgroupMessageRead.deleteMany({ workgroupId });
      await WorkgroupMessage.deleteMany({ workgroupId });
      await WorkgroupMember.deleteMany({ workgroupId });
      await Workgroup.deleteOne({ _id: input.group._id });
    } catch (err) {
      logger.warn(
        { event: 'workgroup create rollback failed', workgroupId, err },
        'workgroup create rollback failed',
      );
    }

    if (input.provisioned) {
      await rollbackProvisionedWorktree({
        controllerId,
        repoPath: input.provisionRepoPath,
        worktreePath: input.provisioned.worktreePath,
      }).catch((err: unknown) => {
        logger.warn(
          {
            event: 'workgroup create rollback worktree failed',
            workgroupId,
            worktreePath: input.provisioned?.worktreePath,
            err,
          },
          'workgroup create rollback worktree failed',
        );
      });
    }

    if (orchestratorWorktreePath) {
      let repoPath: string | null = input.provisionRepoPath;
      if (!repoPath) {
        try {
          const workspace = await ControllerWorkspace.findOne({
            _id: input.group.controllerWorkspaceId,
            controllerId: input.group.controllerId,
          })
            .select('path')
            .lean();
          repoPath = workspace?.path ? String(workspace.path) : null;
        } catch (err) {
          logger.warn(
            {
              event: 'workgroup create rollback worktree failed',
              workgroupId,
              worktreePath: orchestratorWorktreePath,
              err,
            },
            'workgroup create rollback worktree failed',
          );
        }
      }
      await rollbackProvisionedWorktree({
        controllerId,
        repoPath,
        worktreePath: orchestratorWorktreePath,
      }).catch((err: unknown) => {
        logger.warn(
          {
            event: 'workgroup create rollback worktree failed',
            workgroupId,
            worktreePath: orchestratorWorktreePath,
            err,
          },
          'workgroup create rollback worktree failed',
        );
      });
    }

    logger.info(
      {
        event: 'workgroup create rollback succeeded',
        workgroupId,
        orchestratorMemberId: input.orchestratorMemberId,
        groupWorktreeRolledBack: Boolean(input.provisioned),
        memberWorktreeRolledBack: Boolean(orchestratorWorktreePath),
      },
      'workgroup create rollback succeeded',
    );
  }

  /** `workgroup_create`：建组 + 默认 @orchestrator（+ @人类）并拉起 orchestrator 会话 */
  async create(
    userId: string,
    callerSessionId: string,
    input: { name: unknown; goal: unknown; worktreeMode?: unknown },
  ): Promise<{ workgroupId: string; name: string }> {
    const name = requireText(input.name, 'name', WORKGROUP_NAME_MAX_LENGTH);
    const goal = requireText(input.goal, 'goal', WORKGROUP_GOAL_MAX_LENGTH);
    const worktreeMode = resolveGroupWorktreeMode({ worktreeMode: input.worktreeMode });
    const snapshot = await this.loadCallerSession(userId, callerSessionId);

    return this.createGroupCore(userId, {
      name,
      goal,
      workspaceId: snapshot.workspaceId,
      controllerWorkspaceId: snapshot.controllerWorkspaceId,
      controllerId: snapshot.controllerId,
      worktreeMode,
      agentConfig: {
        acpServerType: snapshot.acpServerType,
        modeId: snapshot.modeId,
        modelId: snapshot.modelId,
      },
    });
  }

  /** 用户主动创建（GraphQL `createWorkgroup`）：显式入参，与 MCP 链路共用 `createGroupCore`。 */
  async createByUser(
    userId: string,
    input: {
      name: unknown;
      goal: unknown;
      controllerId: unknown;
      acpServerType: unknown;
      controllerWorkspaceId: unknown;
      modeId?: unknown;
      modelId?: unknown;
      /** 组级 Worktree 三态策略（优先；与 initNewWorktree 二选一） */
      worktreeMode?: unknown;
      /** 兼容入参：true = PER_MEMBER、false = NONE（缺省按组策略解析） */
      initNewWorktree?: unknown;
    },
    opts: { withRuntime?: boolean; withEnvironment?: boolean } = {},
  ): Promise<WorkgroupView> {
    this.assertWritable();
    const name = requireText(input.name, 'name', WORKGROUP_NAME_MAX_LENGTH);
    const goal = requireText(input.goal, 'goal', WORKGROUP_GOAL_MAX_LENGTH);
    const acpServerType = requireText(input.acpServerType, 'acpServerType', 64);
    const worktreeMode = resolveGroupWorktreeMode({
      worktreeMode: input.worktreeMode,
      initNewWorktree: input.initNewWorktree,
    });
    const controllerId = requireText(input.controllerId, 'controllerId', 64);
    const controllerWorkspaceId = requireText(
      input.controllerWorkspaceId,
      'controllerWorkspaceId',
      64,
    );
    const workspaceId = getWorkspaceContext()?.id;
    if (!workspaceId) {
      throw new WorkgroupError('NOT_FOUND', 'workspace not found');
    }

    const controller = mongoose.isValidObjectId(controllerId)
      ? await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean()
      : null;
    if (!controller) {
      throw new WorkgroupError('NOT_FOUND', 'Workspace not found');
    }
    const workspace = await controllerWorkspaceService.findById(controllerWorkspaceId, userId);
    if (!workspace || String(workspace.controllerId) !== String(controller._id)) {
      throw new WorkgroupError('NOT_FOUND', 'Workspace not found');
    }

    const group = await this.createGroupCore(userId, {
      name,
      goal,
      workspaceId,
      controllerWorkspaceId,
      controllerId,
      worktreeMode,
      agentConfig: {
        acpServerType,
        ...(typeof input.modeId === 'string' ? { modeId: input.modeId } : {}),
        ...(typeof input.modelId === 'string' ? { modelId: input.modelId } : {}),
      },
    });

    const view = await this.get(userId, group.workgroupId, opts);
    if (!view) {
      throw new WorkgroupError('WORKGROUP_CREATE_FAILED', '工作组创建后不可见');
    }
    return view;
  }

  /** `workgroup_list`：当前用户可见（未删除）工作组 */
  async list(userId: string): Promise<WorkgroupSummary[]> {
    const groups = await Workgroup.find({ ...actorFilter(userId), deletedAt: null })
      .sort({ createdAt: -1 })
      .lean();
    if (groups.length === 0) return [];
    const memberRows = await WorkgroupMember.find({
      workgroupId: { $in: groups.map((group) => group._id) },
      kind: { $ne: 'HUMAN' },
    })
      .select('workgroupId')
      .lean();
    const countByGroup = new Map<string, number>();
    for (const row of memberRows) {
      const key = String(row.workgroupId);
      countByGroup.set(key, (countByGroup.get(key) ?? 0) + 1);
    }
    return groups.map((group) => ({
      workgroupId: String(group._id),
      name: String(group.name),
      status: group.status as WorkgroupStatus,
      memberCount: countByGroup.get(String(group._id)) ?? 0,
    }));
  }

  /** 读取工作组原始行（删除态可选；默认过滤软删） */
  private async loadGroup(userId: string, workgroupId: string, includeDeleted = false) {
    if (!mongoose.isValidObjectId(workgroupId)) {
      throw new WorkgroupError('NOT_FOUND', '工作组不存在');
    }
    const query: Record<string, unknown> = { _id: workgroupId, ...actorFilter(userId) };
    if (!includeDeleted) query.deletedAt = null;
    const group = await Workgroup.findOne(query).lean();
    if (!group) {
      throw new WorkgroupError('NOT_FOUND', '工作组不存在或无权限');
    }
    return group;
  }

  /** 校验成员存在且非销毁态，返回成员行（鉴权链第二环） */
  async requireActiveMember(workgroupId: string, memberSlug: string) {
    if (!mongoose.isValidObjectId(workgroupId)) {
      throw new WorkgroupError('NOT_FOUND', '工作组不存在或无权限');
    }
    const group = await Workgroup.findOne({ _id: workgroupId, deletedAt: null }).lean();
    if (!group) {
      throw new WorkgroupError('NOT_FOUND', '工作组不存在或无权限');
    }
    if (group.status === 'ARCHIVED') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能继续操作');
    }
    const member = await WorkgroupMember.findOne({ workgroupId, slug: memberSlug }).lean();
    if (!member) {
      throw new WorkgroupError('FORBIDDEN', `角色「${memberSlug}」不属于当前工作组`);
    }
    if (member.state === 'DESTROYED') {
      throw new WorkgroupError('INVALID_STATE', `角色「${memberSlug}」已销毁`);
    }
    return { group, member };
  }

  /** 成员会话归属校验（token scope 与库内一致） */
  async assertMemberScope(workgroupId: string, memberSlug: string): Promise<void> {
    if (!workgroupId || !memberSlug) {
      throw new WorkgroupError('SCOPE_REQUIRED', '当前会话缺少工作组作用域，无法调用工作组工具');
    }
    await this.requireActiveMember(workgroupId, memberSlug);
  }

  /** 编排检索作用域：本工作组所在控制器（MCP 能力面锁定，不允许探测其他控制器） */
  async getGroupControllerId(userId: string, workgroupId: string): Promise<string> {
    const group = await this.loadGroup(userId, workgroupId);
    return String(group.controllerId);
  }

  /** `role_create`：创建角色并拉起会话；同 slug FAILED 允许重试 */
  async createMember(
    userId: string,
    workgroupId: string,
    input: {
      slug: unknown;
      subject: unknown;
      initialPrompt: unknown;
      acpServerType?: unknown;
      modeId?: unknown;
      modelId?: unknown;
      /** 成员级 Worktree 覆盖请求（INHERIT / ISOLATED / WORKSPACE；缺省沿用成员行快照或 INHERIT） */
      worktreeMode?: unknown;
    },
  ): Promise<{
    slug: string;
    agentConfig: ResolvedMemberAgentConfig | null;
    worktreeMode: WorkgroupMemberWorktreeMode;
    worktreeScope: WorkgroupWorktreeScope | null;
  }> {
    const slug = assertSlug(input.slug, 'slug');
    if (slug === ORCHESTRATOR_SLUG) {
      throw new WorkgroupError('INVALID_PARAMS', `slug「${ORCHESTRATOR_SLUG}」为编排者保留标识`);
    }
    if (slug === HUMAN_SLUG) {
      throw new WorkgroupError('INVALID_PARAMS', `slug「${HUMAN_SLUG}」为 @人类 保留标识`);
    }
    const subject = requireText(input.subject, 'subject', STATUS_SUBJECT_MAX_LENGTH);
    if (typeof input.initialPrompt !== 'string') {
      throw new WorkgroupError('INVALID_PARAMS', 'initial_prompt 必须为字符串');
    }
    const initialPrompt = input.initialPrompt.trim();
    if (initialPrompt.length > MEMBER_INITIAL_PROMPT_MAX_LENGTH) {
      throw new WorkgroupError(
        'INVALID_PARAMS',
        `initial_prompt 最多 ${MEMBER_INITIAL_PROMPT_MAX_LENGTH} 个字符`,
      );
    }
    const group = await this.loadGroup(userId, workgroupId);
    if (group.status === 'ARCHIVED') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能创建角色');
    }

    const existing = await WorkgroupMember.findOne({ workgroupId, slug }).lean();
    if (existing && existing.state !== 'FAILED') {
      throw new WorkgroupError('SLUG_CONFLICT', `角色 slug「${slug}」已存在`);
    }

    // 成员级覆盖快照：显式入参优先；FAILED 重试未携带则沿用成员行快照（提案 §5.3）
    const requestedMode =
      input.worktreeMode !== undefined && input.worktreeMode !== null
        ? resolveMemberWorktreeMode(input.worktreeMode)
        : existing
          ? resolveMemberWorktreeMode(existing.worktreeMode)
          : 'INHERIT';
    const groupMode = deriveGroupWorktreeMode(group);
    const worktreeScope = resolveMemberWorktreeScope(groupMode, requestedMode);

    // 跨模式重试防孤儿（D5）：已有独立副本时禁止切换到不持有该副本的范围
    if (
      existing &&
      deriveMemberWorktreeScope(existing) === 'MEMBER_ISOLATED' &&
      existing.worktreePath &&
      worktreeScope !== 'MEMBER_ISOLATED'
    ) {
      throw new WorkgroupError(
        'INVALID_PARAMS',
        '该成员已有独立 Worktree，请先销毁该成员的独立 Worktree 后再切换工作目录策略',
      );
    }

    // 组共享副本不可用（REMOVED 或缺失）时，GROUP_SHARED 成员创建直接拒绝（D4）
    if (worktreeScope === 'GROUP_SHARED') {
      const groupWorktreePath = group.worktreePath ? String(group.worktreePath) : null;
      if (!groupWorktreePath || group.worktreeCleanupState === 'REMOVED') {
        throw new WorkgroupError(
          'INVALID_STATE',
          '组共享 Worktree 已不可用，请先归档或删除工作组后新建工作组',
        );
      }
    }

    // 成员配置快照校验（D-B7：落库前完成，失败不产生半成品成员）
    const agentConfig = await resolveMemberAgentConfig(userId, String(group.controllerId), {
      acpServerType: input.acpServerType,
      modeId: input.modeId,
      modelId: input.modelId,
    });

    let memberId: string;
    if (existing) {
      // 失败重试：复用同一成员行（Dashboard 可见失败行，编排者可重试）
      const retried = await WorkgroupMember.findOneAndUpdate(
        { _id: existing._id, state: 'FAILED' },
        {
          $set: {
            state: 'CREATING',
            subject,
            initialPrompt,
            failReason: null,
            destroyedAt: null,
            worktreeMode: requestedMode,
            ...(agentConfig ? { agentConfig } : {}),
          },
          ...(agentConfig ? {} : { $unset: { agentConfig: '' } }),
        },
        { returnDocument: 'after' },
      );
      if (!retried) {
        throw new WorkgroupError('SLUG_CONFLICT', `角色 slug「${slug}」状态已变化，请刷新后重试`);
      }
      memberId = String(retried._id);
    } else {
      try {
        const member = await WorkgroupMember.create({
          userId,
          workgroupId,
          slug,
          kind: 'MEMBER',
          subject,
          initialPrompt,
          state: 'CREATING',
          worktreeMode: requestedMode,
          ...(agentConfig ? { agentConfig } : {}),
        });
        memberId = String(member._id);
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          throw new WorkgroupError('SLUG_CONFLICT', `角色 slug「${slug}」已存在`);
        }
        throw err;
      }
    }

    try {
      await this.startMemberSession(
        userId,
        group as never,
        {
          _id: memberId,
          slug,
          agentConfig: agentConfig ?? undefined,
          worktreeMode: requestedMode,
        },
        buildMemberPrompt({
          workgroupName: String(group.name),
          slug,
          subject,
          initialPrompt,
          worktreeScope,
          memberWorktreeMode: requestedMode,
        }),
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await WorkgroupMember.updateOne(
        { _id: memberId, state: 'CREATING' },
        { $set: { state: 'FAILED', failReason: reason } },
      );
      throw err instanceof WorkgroupError
        ? err
        : new WorkgroupError('WORKGROUP_MEMBER_START_FAILED', `角色会话拉起失败：${reason}`);
    }

    return { slug, agentConfig, worktreeMode: requestedMode, worktreeScope };
  }

  /** `role_destroy`：CAS 收敛 DESTROYED 并关闭会话（保留只读回看） */
  async destroyMember(
    userId: string,
    workgroupId: string,
    slug: string,
  ): Promise<{ ok: true }> {
    if (slug === ORCHESTRATOR_SLUG) {
      throw new WorkgroupError('INVALID_PARAMS', '不能销毁编排者角色');
    }
    if (slug === HUMAN_SLUG) {
      throw new WorkgroupError('INVALID_PARAMS', '不能销毁 @人类 角色');
    }
    const group = await this.loadGroup(userId, workgroupId);
    const member = await WorkgroupMember.findOne({ workgroupId, slug }).lean();
    if (!member) {
      throw new WorkgroupError('NOT_FOUND', `角色「${slug}」不存在`);
    }
    await this.destroyMemberCore(userId, group as never, member as never, {
      archivedBeforeIdempotent: false,
    });
    return { ok: true };
  }

  /**
   * 销毁成员共用实现（Issue #765 / 计划 D1）：
   * - MCP `role_destroy` 保持既有顺序（已销毁幂等先于归档判定）；
   * - 用户侧 `destroyWorkgroupMember` 传 `archivedBeforeIdempotent: true`（归档组一律 INVALID_STATE）。
   */
  private async destroyMemberCore(
    userId: string,
    group: { status?: WorkgroupStatus },
    member: {
      _id: unknown;
      slug: string;
      state: WorkgroupMemberState;
      sessionId?: unknown;
    },
    opts: { archivedBeforeIdempotent: boolean },
  ): Promise<void> {
    if (opts.archivedBeforeIdempotent && group.status === 'ARCHIVED') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能销毁角色');
    }
    // 幂等：已销毁直接成功（归档后的重复销毁同样安全）
    if (member.state === 'DESTROYED') return;
    if (!opts.archivedBeforeIdempotent && group.status === 'ARCHIVED') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能销毁角色');
    }
    const destroyed = await WorkgroupMember.findOneAndUpdate(
      { _id: member._id, state: { $in: ['CREATING', 'ACTIVE', 'FAILED'] } },
      { $set: { state: 'DESTROYED', destroyedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!destroyed) {
      throw new WorkgroupError('INVALID_STATE', `角色「${member.slug}」状态已变化，请刷新后重试`);
    }
    if (member.sessionId) {
      await this.closeMemberSession(userId, String(member.sessionId), 'workgroup_role_destroy');
    }
  }

  /**
   * 用户侧销毁成员（GraphQL `destroyWorkgroupMember`）：
   * 归档判定先于已销毁幂等；HUMAN/ORCHESTRATOR 拒绝；会话转只读回看，不删除工作副本。
   */
  async destroyMemberForUser(
    userId: string,
    workgroupId: string,
    memberId: string,
    opts: { withRuntime?: boolean } = {},
  ): Promise<WorkgroupMemberView> {
    this.assertWritable();
    const group = await this.loadGroup(userId, workgroupId);
    if (!mongoose.isValidObjectId(memberId)) {
      throw new WorkgroupError('NOT_FOUND', '成员不存在');
    }
    const member = await WorkgroupMember.findOne({ _id: memberId, workgroupId }).lean();
    if (!member) {
      throw new WorkgroupError('NOT_FOUND', '成员不存在');
    }
    if (member.kind === 'ORCHESTRATOR') {
      throw new WorkgroupError('INVALID_PARAMS', '不能销毁编排者角色，请归档或删除工作组');
    }
    if (member.kind === 'HUMAN') {
      throw new WorkgroupError('INVALID_PARAMS', '不能销毁 @人类 角色');
    }
    await this.destroyMemberCore(userId, group as never, member as never, {
      archivedBeforeIdempotent: true,
    });
    logger.info(
      {
        event: 'workgroup member destroyed by user',
        workgroupId,
        memberId: String(member._id),
        memberSlug: String(member.slug),
        memberKind: String(member.kind),
        state: 'DESTROYED',
        sessionId: member.sessionId ? String(member.sessionId) : null,
      },
      'workgroup member destroyed by user',
    );
    const refreshed = await WorkgroupMember.findById(member._id).lean();
    return this.toMemberView((refreshed ?? member) as Record<string, unknown>, opts.withRuntime);
  }

  private async toMemberView(
    member: Record<string, unknown>,
    withRuntime?: boolean,
  ): Promise<WorkgroupMemberView> {
    if (!withRuntime) return mapMember(member);
    const sessionId =
      member.kind !== 'HUMAN' && member.sessionId ? String(member.sessionId) : null;
    const runtime = sessionId ? await loadMemberRuntime([sessionId]) : new Map();
    return mapMember(member, runtime);
  }

  /**
   * 用户侧重试拉起（GraphQL `retryWorkgroupMember`，Issue #765 / 提案 §5.3 / C0 不变量 23）：
   * 仅 `FAILED && sessionId == null`（创建阶段失败、无可恢复会话）；有会话走「继续」。
   *
   * 前置可用性校验（CAS 之前，零副作用）：GROUP_SHARED 副本缺失/REMOVED 拒绝；
   * 历史组默认配置与成员快照均缺失时返回可读 INVALID_STATE（避免 startMemberSession 空指针）。
   * CAS `FAILED → CREATING`（同清 failReason），成功后 `CREATING → ACTIVE` 并写 sessionId；
   * 失败先条件回写 `FAILED + failReason`（已并发销毁为 DESTROYED 时 0 命中不覆盖），再透传错误。
   */
  async retryMember(
    userId: string,
    workgroupId: string,
    memberId: string,
    opts: { withRuntime?: boolean } = {},
  ): Promise<WorkgroupMemberView> {
    this.assertWritable();
    const group = await this.loadGroup(userId, workgroupId);
    if (!mongoose.isValidObjectId(memberId)) {
      throw new WorkgroupError('NOT_FOUND', '成员不存在');
    }
    const member = await WorkgroupMember.findOne({
      _id: memberId,
      workgroupId,
    }).lean();
    if (!member) {
      throw new WorkgroupError('NOT_FOUND', '成员不存在');
    }
    if (member.kind === 'HUMAN') {
      throw new WorkgroupError('INVALID_PARAMS', '不能重试拉起 @人类 成员');
    }
    if (group.status === 'ARCHIVED') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能重试拉起成员');
    }
    if (member.state !== 'FAILED') {
      throw new WorkgroupError('INVALID_STATE', '成员不在失败状态，无法重试拉起');
    }
    if (member.sessionId) {
      throw new WorkgroupError(
        'INVALID_PARAMS',
        '成员仍有会话，请使用「继续」恢复会话，不能重复拉起',
      );
    }

    const groupAgentConfig = normalizeGroupAgentConfig(group.agentConfig);
    const memberAgentConfig = normalizeMemberAgentConfig(member.agentConfig);
    if (!groupAgentConfig && !memberAgentConfig) {
      throw new WorkgroupError(
        'INVALID_STATE',
        '组默认 Agent 配置缺失，无法重试拉起，请归档或删除工作组后重新创建',
      );
    }

    const groupMode = deriveGroupWorktreeMode(group);
    const memberMode = resolveMemberWorktreeMode(member.worktreeMode);
    const worktreeScope = resolveMemberWorktreeScope(groupMode, memberMode);
    if (worktreeScope === 'GROUP_SHARED') {
      const groupWorktreePath = group.worktreePath ? String(group.worktreePath) : null;
      if (!groupWorktreePath || group.worktreeCleanupState === 'REMOVED') {
        throw new WorkgroupError(
          'INVALID_STATE',
          '组共享 Worktree 已不可用，请先归档或删除工作组后新建工作组',
        );
      }
    }

    const retried = await WorkgroupMember.findOneAndUpdate(
      { _id: member._id, workgroupId, state: 'FAILED' },
      { $set: { state: 'CREATING', failReason: null } },
      { returnDocument: 'after' },
    );
    if (!retried) {
      throw new WorkgroupError('INVALID_STATE', '成员状态已变化，请刷新后重试');
    }

    logger.info(
      {
        event: 'workgroup member retry started',
        workgroupId,
        memberId: String(member._id),
        memberSlug: String(member.slug),
        memberKind: String(member.kind),
        sessionId: null,
      },
      'workgroup member retry started',
    );

    // startMemberSession 读取组默认配置：组配置存在时沿用原始子文档（保留 initNewWorktree
    // 兼容镜像，避免存量组 worktreeMode=null 的派生策略漂移）；仅缺失时才用成员快照兜底。
    const groupForStart = {
      ...(group as Record<string, unknown>),
      agentConfig: groupAgentConfig
        ? group.agentConfig
        : {
            acpServerType: memberAgentConfig!.acpServerType,
            modeId: memberAgentConfig!.modeId,
            modelId: memberAgentConfig!.modelId,
          },
    };

    try {
      const goal = typeof group.goal === 'string' ? group.goal : '';
      const prompt =
        member.kind === 'ORCHESTRATOR'
          ? buildOrchestratorPrompt({
              workgroupName: String(group.name),
              goal,
              worktreeScope,
            })
          : buildMemberPrompt({
              workgroupName: String(group.name),
              slug: String(member.slug),
              subject: String(member.subject),
              initialPrompt: String(member.initialPrompt ?? ''),
              worktreeScope,
              memberWorktreeMode: memberMode,
            });
      await this.startMemberSession(
        userId,
        groupForStart as never,
        {
          _id: member._id,
          slug: String(member.slug),
          agentConfig: memberAgentConfig ?? undefined,
          worktreeMode: memberMode,
        },
        prompt,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // 先条件回写（已并发销毁为 DESTROYED 时 0 命中，不覆盖终态），再决定透传/包装。
      await WorkgroupMember.updateOne(
        { _id: member._id, state: 'CREATING' },
        { $set: { state: 'FAILED', failReason: reason } },
      );
      logger.warn(
        {
          event: 'workgroup member retry failed',
          workgroupId,
          memberId: String(member._id),
          memberSlug: String(member.slug),
          memberKind: String(member.kind),
          err,
        },
        'workgroup member retry failed',
      );
      if (err instanceof WorkgroupError) throw err;
      throw new WorkgroupError(
        'WORKGROUP_MEMBER_START_FAILED',
        member.kind === 'ORCHESTRATOR'
          ? `编排者会话拉起失败：${reason}`
          : `角色会话拉起失败：${reason}`,
      );
    }

    // 历史残废组恢复后补齐组级编排者引用；失败仅告警不回滚（成员与组已可用）。
    if (member.kind === 'ORCHESTRATOR' && !group.orchestratorMemberId) {
      try {
        await Workgroup.updateOne(
          { _id: group._id },
          { $set: { orchestratorMemberId: member._id } },
        );
      } catch (err) {
        logger.warn(
          {
            event: 'workgroup-orchestrator-reference-writeback-failed',
            workgroupId,
            memberId: String(member._id),
            err,
          },
          'workgroup orchestrator reference writeback failed',
        );
      }
    }

    const refreshed = await WorkgroupMember.findById(member._id).lean();
    const view = await this.toMemberView(
      (refreshed ?? member) as Record<string, unknown>,
      opts.withRuntime,
    );
    logger.info(
      {
        event: 'workgroup member retry succeeded',
        workgroupId,
        memberId: String(member._id),
        memberSlug: String(member.slug),
        memberKind: String(member.kind),
        state: view.state,
        sessionId: view.sessionId,
      },
      'workgroup member retry succeeded',
    );
    return view;
  }

  /**
   * 一键全部已读（GraphQL `markWorkgroupMessagesRead`，Issue #765 / C0 不变量 25）：
   * 仅标记 `@人类` 当前未读（广播或定向 human、排除 human 自己发送、排除已有已读）；
   * `markedCount` 取 bulkWrite `upsertedCount`；归档组可调用（查看语义），不触发消息调度。
   */
  async markAllMessagesReadForHuman(
    userId: string,
    workgroupId: string,
  ): Promise<{ markedCount: number; unreadForHuman: number }> {
    await this.loadGroup(userId, workgroupId);
    // 候选集合与单条未读判定复用 human-unread 单一来源，避免全部已读与展示口径漂移。
    const candidateFilter = humanUnreadMessageFilter(workgroupId);
    const candidates = await WorkgroupMessage.find(candidateFilter as never)
      .select('_id senderSlug receiverSlugs')
      .lean();
    const existingReadIds = await this.loadHumanReadIds(
      workgroupId,
      candidates.map((message) => message._id),
    );
    const unreadIds = candidates
      .filter((message) =>
        isHumanUnread(message as never, existingReadIds.has(String(message._id))),
      )
      .map((message) => String(message._id));

    const result =
      unreadIds.length === 0
        ? { upsertedCount: 0, matchedCount: 0 }
        : await this.markRead(userId, workgroupId, HUMAN_SLUG, unreadIds);

    // 标记后重新按同一未读口径统计（并发新增消息时可能 > 0）。
    const remaining = await WorkgroupMessage.find(candidateFilter as never)
      .select('_id senderSlug receiverSlugs')
      .lean();
    const remainingReadIds = await this.loadHumanReadIds(
      workgroupId,
      remaining.map((message) => message._id),
    );
    const unreadForHuman = countHumanUnread(remaining as never, remainingReadIds);

    logger.info(
      {
        event: 'workgroup messages marked read',
        workgroupId,
        markedCount: result.upsertedCount,
        unreadForHuman,
      },
      'workgroup messages marked read',
    );
    return { markedCount: result.upsertedCount, unreadForHuman };
  }

  private async closeMemberSession(
    userId: string,
    sessionId: string,
    reason: string,
  ): Promise<void> {
    try {
      await sessionService.close(sessionId, userId, { suppressFallback: true, reason });
    } catch {
      // 归档/销毁以成员状态收敛为准；会话关闭失败不阻断（避免历史残留阻塞归档）
    }
  }

  /** `message_send`：slug 预检 + E11000 兜底（D8）；receivers 空/@all = 广播；落库后触发调度 */
  async sendMessage(
    userId: string,
    workgroupId: string,
    senderSlug: string,
    input: {
      slug: unknown;
      subject: unknown;
      description: unknown;
      body: unknown;
      receivers?: unknown;
    },
  ): Promise<{ messageId: string; slug: string }> {
    await this.requireActiveMember(workgroupId, senderSlug);
    const slug = assertSlug(input.slug, 'slug');
    const subject = requireText(input.subject, 'subject', MESSAGE_SUBJECT_MAX_LENGTH);
    const description = requireText(
      input.description,
      'description',
      MESSAGE_DESCRIPTION_MAX_LENGTH,
    );
    const body = requireText(input.body, 'body', MESSAGE_BODY_MAX_LENGTH);

    const members = await WorkgroupMember.find({ workgroupId }).select('slug').lean();
    const memberSlugs = new Set(members.map((member) => String(member.slug)));
    let receivers: string[] = [];
    if (input.receivers !== undefined && input.receivers !== null) {
      if (!Array.isArray(input.receivers)) {
        throw new WorkgroupError('INVALID_PARAMS', 'receivers 必须为角色 slug 数组（空数组=广播）');
      }
      const raw = input.receivers.map((value) => {
        if (typeof value !== 'string' || !value) {
          throw new WorkgroupError('INVALID_PARAMS', 'receivers 必须为非空字符串数组');
        }
        return value;
      });
      // `@all` 在成员存在性校验之前归一为广播，不参与成员校验（计划 D2）
      if (raw.includes('@all')) {
        if (raw.length > 1) {
          throw new WorkgroupError('INVALID_PARAMS', '@all 不能与具体接收者混用');
        }
        receivers = [];
      } else {
        receivers = Array.from(
          new Set(
            raw.map((value) => {
              if (!memberSlugs.has(value)) {
                throw new WorkgroupError('INVALID_PARAMS', `接收者「${value}」不是本工作组成员`);
              }
              return value;
            }),
          ),
        );
      }
    }

    const existing = await WorkgroupMessage.findOne({ workgroupId, slug }).select('_id').lean();
    if (existing) {
      throw new WorkgroupError('SLUG_CONFLICT', `消息 slug「${slug}」已存在`);
    }

    let message: Record<string, unknown> & { _id: unknown };
    try {
      message = (await WorkgroupMessage.create({
        userId,
        workgroupId,
        slug,
        subject,
        description,
        body,
        senderSlug,
        receiverSlugs: receivers,
      })) as never;
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new WorkgroupError('SLUG_CONFLICT', `消息 slug「${slug}」已存在`);
      }
      throw err;
    }

    // 复位入口 2/4：成员发出群消息 = 已汇报，清空本停滞周期（@人类 不参与计数）。
    if (senderSlug !== HUMAN_SLUG) {
      await this.resetIdleCycle(workgroupId, senderSlug).catch((err: unknown) => {
        logger.warn(
          { event: 'workgroup-idle-counter-reset-failed', workgroupId, memberSlug: senderSlug, err },
          'workgroup idle counter reset failed',
        );
      });
    }

    // fire-and-forget：调度失败仅 warn，不影响消息落库与工具返回（计划 D7/D12）
    void this.dispatchMessage(userId, workgroupId, senderSlug, {
      messageId: String(message._id),
      slug,
      subject,
      description,
      receiverSlugs: receivers,
    }).catch((err: unknown) => {
      logger.warn(
        { event: 'workgroup-message-dispatch-failed', workgroupId, err },
        'workgroup message dispatch failed',
      );
    });

    return { messageId: String(message._id), slug };
  }

  /**
   * 落库后「先停后发」调度（计划 D7/D12）。
   *
   * - 目标集合：定向接收者或广播 → 排除 sender 自身 / `HUMAN` / 非 ACTIVE / 空 sessionId；
   * - 轻量校验会话：文档不存在（已删除 ≙ removed）或 `status==='ended'` → 跳过；
   * - 每接收者经进程内 `KeyedMutex` 串行：先 cancelGeneration 再 addMessage，两步均 best-effort；
   * - 投递不写已读记录、不 resume 已结束会话。
   */
  private async dispatchMessage(
    userId: string,
    workgroupId: string,
    senderSlug: string,
    message: {
      messageId: string;
      slug: string;
      subject: string;
      description: string;
      receiverSlugs: string[];
    },
  ): Promise<void> {
    const members = await WorkgroupMember.find({ workgroupId }).lean();
    const receiverSet = new Set(message.receiverSlugs);
    const broadcast = message.receiverSlugs.length === 0;
    const targets = members.filter((member) => {
      const slug = String(member.slug);
      if (slug === senderSlug) return false;
      if (member.kind === 'HUMAN') return false;
      if (member.state !== 'ACTIVE') return false;
      if (!member.sessionId) return false;
      return broadcast || receiverSet.has(slug);
    });
    if (targets.length === 0) return;

    const notification = buildMessageNotification({
      senderSlug,
      subject: message.subject,
      description: message.description,
      messageId: message.messageId,
      slug: message.slug,
    });

    await Promise.all(
      targets.map(async (member) => {
        const sessionId = String(member.sessionId);
        const session = await Session.findById(sessionId).select('status').lean();
        if (!session || session.status === 'ended') return;

        await dispatchMutex.runExclusive(
          `workgroup-dispatch:${workgroupId}:${String(member.slug)}`,
          async () => {
            try {
              await sessionService.cancelGeneration(sessionId, userId);
            } catch (err) {
              logger.warn(
                {
                  event: 'workgroup-dispatch-cancel-failed',
                  workgroupId,
                  sessionId,
                  err,
                },
                'workgroup dispatch cancel failed',
              );
            }
            try {
              await sessionService.addMessage(sessionId, {
                direction: 'input',
                type: 'text',
                content: notification,
              });
            } catch (err) {
              logger.warn(
                {
                  event: 'workgroup-dispatch-send-failed',
                  workgroupId,
                  sessionId,
                  err,
                },
                'workgroup dispatch send failed',
              );
            }
          },
        );
      }),
    );
  }

  /** 人类发消息（GraphQL `sendWorkgroupMessage`）：缺省兜底 + 默认 @orchestrator，复用 sendMessage */
  async sendMessageByHuman(
    userId: string,
    workgroupId: string,
    input: {
      slug?: unknown;
      subject?: unknown;
      description?: unknown;
      body: unknown;
      receivers?: unknown;
    },
  ): Promise<WorkgroupMessageView> {
    this.assertWritable();
    await this.loadGroup(userId, workgroupId);
    const body = requireText(input.body, 'body', MESSAGE_BODY_MAX_LENGTH);
    const defaults = deriveHumanMessageDefaults(body);

    const slug =
      typeof input.slug === 'string' && input.slug.trim() !== '' ? input.slug : defaults.slug;
    const subject =
      typeof input.subject === 'string' && input.subject.trim() !== ''
        ? input.subject
        : defaults.subject;
    const description =
      typeof input.description === 'string' && input.description.trim() !== ''
        ? input.description
        : defaults.description;
    const receivers =
      input.receivers === undefined || input.receivers === null
        ? [ORCHESTRATOR_SLUG]
        : input.receivers;

    const created = await this.sendMessage(userId, workgroupId, HUMAN_SLUG, {
      slug,
      subject,
      description,
      body,
      receivers,
    });
    const message = await WorkgroupMessage.findById(created.messageId).lean();
    if (!message) {
      throw new WorkgroupError('NOT_FOUND', '消息不存在');
    }
    return mapMessage(message as Record<string, unknown>, false);
  }

  /**
   * 复位停滞周期（复位入口唯一助手）：仅 ACTIVE 成员行受影响。
   *
   * 4 个合法入口：成员自报（`updateStatus`）、成员发群消息（`sendMessage`）、
   * 人工催促（`nudgeMember`）、会话恢复钩子 CAS 成功后。`dispatchMessage` 显式不复位。
   */
  async resetIdleCycle(workgroupId: string, identifier: string): Promise<void> {
    if (!mongoose.isValidObjectId(workgroupId) || !identifier) return;
    const filter: Record<string, unknown> = { workgroupId, state: 'ACTIVE' };
    if (mongoose.isValidObjectId(identifier)) {
      filter._id = identifier;
    } else {
      filter.slug = identifier;
    }
    const result = await WorkgroupMember.updateOne(filter, {
      $set: { idleActionCount: 0, idleActionAt: null },
    });
    if (result.modifiedCount > 0) {
      logger.info(
        {
          event: 'workgroup-idle-counter-reset',
          workgroupId,
          member: identifier,
        },
        'workgroup idle counter reset',
      );
    }
  }

  /**
   * 人类一键催促（GraphQL `nudgeWorkgroupMember`）：
   * 校验组可见/成员归属/ACTIVE/idling → 以 @人类 身份落消息 → 直接注入成员会话（不 cancel）
   * → 复位停滞周期。注入失败仅告警，消息与复位照常生效。
   */
  async nudgeMember(
    userId: string,
    workgroupId: string,
    memberId: string,
    note?: string | null,
  ): Promise<WorkgroupMessageView> {
    this.assertWritable();
    const group = await this.loadGroup(userId, workgroupId);
    if (group.status !== 'ACTIVE') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能催促成员');
    }
    if (!mongoose.isValidObjectId(memberId)) {
      throw new WorkgroupError('NOT_FOUND', '成员不存在');
    }
    const member = await WorkgroupMember.findOne({ _id: memberId, workgroupId }).lean();
    if (!member) {
      throw new WorkgroupError('NOT_FOUND', '成员不存在');
    }
    if (member.kind === 'HUMAN') {
      throw new WorkgroupError('INVALID_STATE', '不能催促 @人类 成员');
    }
    if (member.state !== 'ACTIVE') {
      throw new WorkgroupError('INVALID_STATE', '成员不在活跃状态，无法催促');
    }
    if (!member.sessionId) {
      throw new WorkgroupError('INVALID_STATE', '成员会话不存在，无法催促');
    }
    const session = await Session.findById(String(member.sessionId))
      .select('status workgroupInstanceId workgroupMemberId')
      .lean();
    if (!session) {
      throw new WorkgroupError('INVALID_STATE', '成员会话不存在，无法催促');
    }
    const sessionRow = session as {
      status?: string;
      workgroupInstanceId?: unknown;
      workgroupMemberId?: unknown;
    };
    if (
      !sessionRow.workgroupInstanceId ||
      String(sessionRow.workgroupInstanceId) !== workgroupId ||
      (sessionRow.workgroupMemberId &&
        String(sessionRow.workgroupMemberId) !== String(member._id))
    ) {
      throw new WorkgroupError('INVALID_STATE', '成员会话与工作组不一致，无法催促');
    }
    if (sessionRow.status !== 'idling') {
      throw new WorkgroupError('INVALID_STATE', '成员不在空闲态，无法催促');
    }

    let noteText: string | null = null;
    if (note !== undefined && note !== null) {
      if (typeof note !== 'string') {
        throw new WorkgroupError('INVALID_PARAMS', 'note 必须为字符串');
      }
      // 备注单行化（与 body 同源），避免换行进入消息元数据。
      const normalized = note.replace(/\s+/g, ' ').trim();
      if (normalized.length > NUDGE_NOTE_MAX_LENGTH) {
        throw new WorkgroupError('INVALID_PARAMS', `note 最多 ${NUDGE_NOTE_MAX_LENGTH} 个字符`);
      }
      noteText = normalized || null;
    }

    const body = buildHumanNudgeMessage(noteText);
    const defaults = deriveHumanMessageDefaults(body);
    // 备注优先进入 subject/description（与 body 同源），保证消息列表无需展开正文即可看到催促原因。
    const subject = noteText
      ? noteText.slice(0, MESSAGE_SUBJECT_MAX_LENGTH)
      : defaults.subject;
    const description = noteText
      ? noteText.slice(0, MESSAGE_DESCRIPTION_MAX_LENGTH)
      : defaults.description;
    let message: Record<string, unknown> & { _id: unknown };
    try {
      message = (await WorkgroupMessage.create({
        userId,
        workgroupId,
        slug: defaults.slug,
        subject,
        description,
        body,
        senderSlug: HUMAN_SLUG,
        receiverSlugs: [String(member.slug)],
      })) as never;
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new WorkgroupError('SLUG_CONFLICT', `消息 slug「${defaults.slug}」已存在`);
      }
      throw err;
    }

    // 目标已强校验 idling：直接 addMessage，不下发 acp:cancel（避免多余命令与噪声事件）。
    try {
      await sessionService.addMessage(String(member.sessionId), {
        direction: 'input',
        type: 'text',
        content: body,
      });
    } catch (err) {
      logger.warn(
        {
          event: 'workgroup-member-nudge-injection-failed',
          workgroupId,
          memberId: String(member._id),
          sessionId: String(member.sessionId),
          err,
        },
        'workgroup member nudge injection failed',
      );
    }

    await this.resetIdleCycle(workgroupId, String(member._id));

    logger.info(
      {
        event: 'workgroup-member-nudge',
        workgroupId,
        memberId: String(member._id),
        memberSlug: String(member.slug),
        messageId: String(message._id),
      },
      'workgroup member nudged by human',
    );

    return mapMessage(message as Record<string, unknown>, false);
  }

  /** 消息已读 id 集合（@人类 共享已读，(messageId,'human')） */
  private async loadHumanReadIds(
    workgroupId: string,
    messageIds: unknown[],
  ): Promise<Set<string>> {
    if (messageIds.length === 0) return new Set();
    const reads = await WorkgroupMessageRead.find({
      workgroupId,
      memberSlug: HUMAN_SLUG,
      messageId: { $in: messageIds as mongoose.Types.ObjectId[] },
    })
      .select('messageId')
      .lean();
    return new Set(reads.map((read) => String((read as { messageId: unknown }).messageId)));
  }

  /** `messages_list`：全部消息元数据（不含正文），附带人类未读标记 */
  async listMessages(workgroupId: string): Promise<WorkgroupMessageView[]> {
    const messages = await WorkgroupMessage.find({ workgroupId }).sort({ createdAt: 1 }).lean();
    const readIds = await this.loadHumanReadIds(
      workgroupId,
      messages.map((message) => message._id),
    );
    const flags = buildHumanUnreadFlags(messages as never, readIds);
    return messages.map((message) =>
      mapMessage(
        message as Record<string, unknown>,
        flags.messageUnread.get(String(message._id)) ?? false,
      ),
    );
  }

  /** `message_body`：正文 + 记单条已读 */
  async getMessageBody(
    userId: string,
    workgroupId: string,
    memberSlug: string,
    messageId: string,
  ): Promise<{ id: string; body: string }> {
    await this.requireActiveMember(workgroupId, memberSlug);
    if (!mongoose.isValidObjectId(messageId)) {
      throw new WorkgroupError('NOT_FOUND', '消息不存在');
    }
    const message = await WorkgroupMessage.findOne({ _id: messageId, workgroupId }).lean();
    if (!message) {
      throw new WorkgroupError('NOT_FOUND', '消息不存在');
    }
    await this.markRead(userId, workgroupId, memberSlug, [String(message._id)]);
    return { id: String(message._id), body: String(message.body) };
  }

  /**
   * `messages_unread`：广播或定向含本人、且无已读记录，排除自己发送的消息；
   * 返回即批量写已读（D9）。
   */
  async listUnread(
    userId: string,
    workgroupId: string,
    memberSlug: string,
  ): Promise<WorkgroupMessageView[]> {
    await this.requireActiveMember(workgroupId, memberSlug);
    const candidates = await WorkgroupMessage.find({
      workgroupId,
      senderSlug: { $ne: memberSlug },
      $or: [{ receiverSlugs: { $size: 0 } }, { receiverSlugs: memberSlug }],
    })
      .sort({ createdAt: 1 })
      .lean();
    if (candidates.length === 0) return [];
    const reads = await WorkgroupMessageRead.find({
      workgroupId,
      memberSlug,
      messageId: { $in: candidates.map((message) => message._id) },
    })
      .select('messageId')
      .lean();
    const readIds = new Set(reads.map((read) => String(read.messageId)));
    const unread = candidates.filter((message) => !readIds.has(String(message._id)));
    if (unread.length === 0) return [];
    await this.markRead(
      userId,
      workgroupId,
      memberSlug,
      unread.map((message) => String(message._id)),
    );
    const humanReadIds = await this.loadHumanReadIds(
      workgroupId,
      unread.map((message) => message._id),
    );
    const flags = buildHumanUnreadFlags(unread as never, humanReadIds);
    return unread.map((message) =>
      mapMessage(
        message as Record<string, unknown>,
        flags.messageUnread.get(String(message._id)) ?? false,
      ),
    );
  }

  private async markRead(
    userId: string,
    workgroupId: string,
    memberSlug: string,
    messageIds: string[],
  ): Promise<{ upsertedCount: number; matchedCount: number }> {
    if (messageIds.length === 0) return { upsertedCount: 0, matchedCount: 0 };
    const now = new Date();
    try {
      const result = await WorkgroupMessageRead.bulkWrite(
        messageIds.map((messageId) => ({
          updateOne: {
            filter: { messageId, memberSlug },
            update: {
              $setOnInsert: {
                userId,
                tenantId: getWorkspaceContext()?.tenantId ?? userId,
                workgroupId,
                messageId,
                memberSlug,
                readAt: now,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      return {
        upsertedCount: result.upsertedCount ?? 0,
        matchedCount: result.matchedCount ?? 0,
      };
    } catch (err) {
      // 并发重复标记：唯一约束兜底。部分成功时读回 bulkWrite 已计入的计数，
      // 避免并发两次各成功一条却都返回 0（spec §4.6 合计 = 实际未读）。
      if (!isDuplicateKeyError(err)) throw err;
      const partial = err as { upsertedCount?: unknown; matchedCount?: unknown };
      return {
        upsertedCount:
          typeof partial.upsertedCount === 'number' ? partial.upsertedCount : 0,
        matchedCount:
          typeof partial.matchedCount === 'number' ? partial.matchedCount : 0,
      };
    }
  }

  /** `status_update`：仅更新调用方成员行 */
  async updateStatus(
    workgroupId: string,
    memberSlug: string,
    input: { subject: unknown; description: unknown },
  ): Promise<{ ok: true }> {
    await this.requireActiveMember(workgroupId, memberSlug);
    const subject = requireText(input.subject, 'subject', STATUS_SUBJECT_MAX_LENGTH);
    const description = requireText(
      input.description,
      'description',
      STATUS_DESCRIPTION_MAX_LENGTH,
    );
    const updated = await WorkgroupMember.updateOne(
      { workgroupId, slug: memberSlug, state: { $ne: 'DESTROYED' } },
      {
        $set: {
          statusSubject: subject,
          statusDescription: description,
          statusUpdatedAt: new Date(),
          // 复位入口 1/4：成员自报 = 已汇报，清空本停滞周期（与状态写入同一次原子更新）。
          idleActionCount: 0,
          idleActionAt: null,
        },
      },
    );
    if (updated.matchedCount === 0) {
      throw new WorkgroupError('NOT_FOUND', `角色「${memberSlug}」不存在`);
    }
    if (updated.modifiedCount > 0) {
      logger.info(
        {
          event: 'workgroup-idle-counter-reset',
          workgroupId,
          member: memberSlug,
          reason: 'status-update',
        },
        'workgroup idle counter reset',
      );
    }
    return { ok: true };
  }

  /** 归档语义（幂等）：关闭全部成员会话 + 成员收敛 DESTROYED + status=ARCHIVED */
  private async archiveGroup(userId: string, group: Record<string, unknown>): Promise<void> {
    const workgroupId = String(group._id);
    const members = await WorkgroupMember.find({ workgroupId }).lean();
    for (const member of members) {
      // @人类 无会话且恒 ACTIVE：归档不置 DESTROYED（计划 D8/实现点 4）
      if (member.kind === 'HUMAN') continue;
      if (member.state === 'DESTROYED') continue;
      const destroyed = await WorkgroupMember.findOneAndUpdate(
        { _id: member._id, state: { $in: ['CREATING', 'ACTIVE', 'FAILED'] } },
        { $set: { state: 'DESTROYED', destroyedAt: new Date() } },
        { returnDocument: 'after' },
      );
      if (destroyed && member.sessionId) {
        await this.closeMemberSession(userId, String(member.sessionId), 'workgroup_archive');
      }
    }
    if (group.status !== 'ARCHIVED' || !group.archivedAt) {
      await Workgroup.updateOne(
        { _id: group._id },
        { $set: { status: 'ARCHIVED', archivedAt: group.archivedAt ?? new Date() } },
      );
    }
  }

  async archive(
    userId: string,
    workgroupId: string,
    opts?: {
      destroyWorktrees?: boolean;
      withRuntime?: boolean;
      withEnvironment?: boolean;
    },
  ): Promise<WorkgroupView> {
    // 只读工作区（全局工作区 developer）拒绝且零副作用（归档会关闭会话、清理 worktree）
    this.assertWritable();
    const group = await this.loadGroup(userId, workgroupId);
    await this.archiveGroup(userId, group as Record<string, unknown>);
    if (opts?.destroyWorktrees === true) {
      // 归档语义先行且独立；清理为 best-effort 段，失败不回滚归档（D-B3 / 实现点 3）
      await cleanupGroupWorktreesBestEffort(userId, workgroupId);
    }
    return (await this.get(userId, workgroupId, {
      withRuntime: opts?.withRuntime,
      withEnvironment: opts?.withEnvironment,
    }))!;
  }

  /** 软删：先幂等归档，再按 destroyWorktrees 清理后标记 deletedAt；重复调用幂等 */
  async delete(
    userId: string,
    workgroupId: string,
    opts?: { destroyWorktrees?: boolean },
  ): Promise<boolean> {
    // 只读工作区拒绝且零副作用（软删会归档 + 可能清理 worktree）
    this.assertWritable();
    const group = await this.loadGroup(userId, workgroupId, true);
    await this.archiveGroup(userId, group as Record<string, unknown>);
    if (opts?.destroyWorktrees !== false) {
      // 缺省 true：软删前清理，避免磁盘孤儿（D-C7）
      await cleanupGroupWorktreesBestEffort(userId, workgroupId);
    }
    if (!group.deletedAt) {
      await Workgroup.updateOne({ _id: group._id }, { $set: { deletedAt: new Date() } });
    }
    return true;
  }

  /**
   * 批量装配工作组视图（读路径唯一装配点）：
   * 成员 / 消息 / 人类已读各一次批量查询；`withRuntime` 时再固定 2 次批量装配运行态。
   * `listViews` 复用以消除逐组 `get` 的 N+1；成员顺序 `kind desc, createdAt asc` 与消息顺序
   * `createdAt asc` 保持不变。
   */
  private async assembleViews(
    groups: Array<Record<string, unknown>>,
    opts: { withRuntime?: boolean; withEnvironment?: boolean } = {},
  ): Promise<WorkgroupView[]> {
    if (groups.length === 0) return [];
    const groupIds = groups.map((group) => group._id as mongoose.Types.ObjectId);

    const [members, messages] = await Promise.all([
      WorkgroupMember.find({ workgroupId: { $in: groupIds } })
        .sort({ kind: -1, createdAt: 1 })
        .lean(),
      WorkgroupMessage.find({ workgroupId: { $in: groupIds } })
        .sort({ createdAt: 1 })
        .lean(),
    ]);

    // 环境摘要：仅在选择集请求 `projectWorkspace` 时做固定 +2 次批量 join（无 N+1）。
    const workspacesById = new Map<string, Record<string, unknown>>();
    const controllersById = new Map<string, Record<string, unknown>>();
    if (opts.withEnvironment) {
      const workspaceIds = Array.from(
        new Set(
          groups
            .map((group) => group.controllerWorkspaceId)
            .filter((value) => Boolean(value) && mongoose.isValidObjectId(value)),
        ),
      );
      const controllerIds = Array.from(
        new Set(
          groups
            .map((group) => group.controllerId)
            .filter((value) => Boolean(value) && mongoose.isValidObjectId(value)),
        ),
      );
      const [workspaceRows, controllerRows] = await Promise.all([
        workspaceIds.length === 0
          ? []
          : ControllerWorkspace.find({ _id: { $in: workspaceIds } }).lean(),
        controllerIds.length === 0
          ? []
          : Controller.find({ _id: { $in: controllerIds } }).lean(),
      ]);
      for (const row of workspaceRows) {
        workspacesById.set(String(row._id), row as Record<string, unknown>);
      }
      for (const row of controllerRows) {
        controllersById.set(String(row._id), row as Record<string, unknown>);
      }
    }

    const messageIds = messages.map((message) => message._id);
    const reads =
      messageIds.length === 0
        ? []
        : await WorkgroupMessageRead.find({
            workgroupId: { $in: groupIds },
            memberSlug: HUMAN_SLUG,
            messageId: { $in: messageIds },
          })
            .select('messageId')
            .lean();
    const readIds = new Set(
      reads.map((read) => String((read as { messageId: unknown }).messageId)),
    );

    let runtime = new Map<string, MemberRuntimeSnapshot>();
    if (opts.withRuntime) {
      const sessionIds = members
        .filter((member) => member.kind !== 'HUMAN' && member.sessionId)
        .map((member) => String(member.sessionId));
      runtime = await loadMemberRuntime(sessionIds);
    }

    const membersByGroup = new Map<string, Array<Record<string, unknown>>>();
    for (const member of members) {
      const key = String(member.workgroupId);
      const list = membersByGroup.get(key) ?? [];
      list.push(member as Record<string, unknown>);
      membersByGroup.set(key, list);
    }
    const messagesByGroup = new Map<string, Array<Record<string, unknown>>>();
    for (const message of messages) {
      const key = String(message.workgroupId);
      const list = messagesByGroup.get(key) ?? [];
      list.push(message as Record<string, unknown>);
      messagesByGroup.set(key, list);
    }

    return groups.map((group) => {
      const groupId = String(group._id);
      const groupMessages = messagesByGroup.get(groupId) ?? [];
      const flags = buildHumanUnreadFlags(groupMessages as never, readIds);
      const worktreeMode = deriveGroupWorktreeMode(group as {
        worktreeMode?: unknown;
        agentConfig?: { initNewWorktree?: boolean | null } | null;
      });
      const workspace = workspacesById.get(String(group.controllerWorkspaceId));
      const controller = controllersById.get(String(group.controllerId));
      const projectWorkspace =
        workspace && String(workspace.controllerId) === String(group.controllerId)
          ? {
              id: String(workspace._id),
              name: String(workspace.name),
              path: String(workspace.path),
              controllerName:
                controller && controller.name !== undefined && controller.name !== null
                  ? String(controller.name)
                  : null,
            }
          : null;
      return {
        id: groupId,
        name: String(group.name),
        status: group.status as WorkgroupStatus,
        controllerId: String(group.controllerId),
        workspaceId: String(group.workspaceId),
        goal: typeof group.goal === 'string' ? group.goal : '',
        agentConfig: normalizeGroupAgentConfig(group.agentConfig),
        projectWorkspace,
        worktreeMode,
        initNewWorktree: mirrorInitNewWorktree(worktreeMode),
        worktreePath: group.worktreePath ? String(group.worktreePath) : null,
        worktreeBranch: group.worktreeBranch ? String(group.worktreeBranch) : null,
        worktreeCleanupState:
          group.worktreeCleanupState === 'PENDING' ||
          group.worktreeCleanupState === 'FAILED' ||
          group.worktreeCleanupState === 'REMOVED'
            ? group.worktreeCleanupState
            : 'NONE',
        worktreeCleanupError: group.worktreeCleanupError
          ? String(group.worktreeCleanupError)
          : null,
        worktreeCleanupAttemptedAt: iso(group.worktreeCleanupAttemptedAt),
        worktreeRemovedAt: iso(group.worktreeRemovedAt),
        createdAt: iso(group.createdAt) ?? '',
        unreadForHuman: flags.count,
        members: (membersByGroup.get(groupId) ?? []).map((member) =>
          mapMember(member, runtime),
        ),
        messages: groupMessages.map((message) =>
          mapMessage(message, flags.messageUnread.get(String(message._id)) ?? false),
        ),
      };
    });
  }

  /** 查询单个工作组（含成员与消息元数据）；不可见/不存在返回 null（读口径对齐知识库先例） */
  async get(
    userId: string,
    workgroupId: string,
    opts: { withRuntime?: boolean; withEnvironment?: boolean } = {},
  ): Promise<WorkgroupView | null> {
    if (!mongoose.isValidObjectId(workgroupId)) return null;
    const group = await Workgroup.findOne({
      _id: workgroupId,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean();
    if (!group) return null;
    const views = await this.assembleViews([group as Record<string, unknown>], opts);
    return views[0] ?? null;
  }

  /**
   * 列出工作组（GraphQL）。`archived` 省略 = 全部（兼容现状）；
   * true = 仅已归档；false = 仅活跃（D-C6）。
   */
  async listViews(
    userId: string,
    archived?: boolean,
    opts: { withRuntime?: boolean; withEnvironment?: boolean } = {},
  ): Promise<WorkgroupView[]> {
    const groups = await Workgroup.find({
      ...actorFilter(userId),
      deletedAt: null,
      ...(archived === undefined ? {} : { status: archived ? 'ARCHIVED' : 'ACTIVE' }),
    })
      .sort({ createdAt: -1 })
      .lean();
    return this.assembleViews(groups as Array<Record<string, unknown>>, opts);
  }

  /** 工作组只读摘要（`members_list` 返回 group 元数据；不做成员/消息装配） */
  async getGroupSummary(
    workgroupId: string,
  ): Promise<{ id: string; name: string; status: WorkgroupStatus } | null> {
    if (!mongoose.isValidObjectId(workgroupId)) return null;
    const group = await Workgroup.findOne({ _id: workgroupId, deletedAt: null })
      .select('_id name status')
      .lean();
    if (!group) return null;
    return {
      id: String(group._id),
      name: String(group.name),
      status: group.status as WorkgroupStatus,
    };
  }

  /**
   * 成员运行态列表（`members_list` 与 GraphQL 详情同源）：
   * 强制装配运行态，固定 2 次批量查询；含已销毁/异常成员，不含消息正文。
   */
  async listMemberRuntime(workgroupId: string): Promise<WorkgroupMemberView[]> {
    if (!mongoose.isValidObjectId(workgroupId)) return [];
    const members = await WorkgroupMember.find({ workgroupId })
      .sort({ kind: -1, createdAt: 1 })
      .lean();
    const sessionIds = members
      .filter((member) => member.kind !== 'HUMAN' && member.sessionId)
      .map((member) => String(member.sessionId));
    const runtime = await loadMemberRuntime(sessionIds);
    return members.map((member) => mapMember(member as Record<string, unknown>, runtime));
  }

  /**
   * 消息正文（GraphQL 预览）：不改变其他成员未读，但记 `@人类` 自身已读
   * `(messageId, 'human')`（幂等），用于展开正文后收敛高亮与徽标（计划 D5）。
   */
  async getMessageBodyForUser(
    userId: string,
    messageId: string,
  ): Promise<{ id: string; body: string } | null> {
    if (!mongoose.isValidObjectId(messageId)) return null;
    const message = await WorkgroupMessage.findOne({ _id: messageId }).lean();
    if (!message) return null;
    // 归属校验：消息所属工作组必须在当前用户可见范围内；不可见/不存在统一返回 null
    const group = await Workgroup.findOne({
      _id: message.workgroupId,
      ...actorFilter(userId),
      deletedAt: null,
    })
      .select('_id')
      .lean();
    if (!group) return null;
    await this.markRead(userId, String(message.workgroupId), HUMAN_SLUG, [String(message._id)]);
    return { id: String(message._id), body: String(message.body) };
  }
}

export const workgroupService = new WorkgroupService();

/**
 * 失效成员恢复钩子（注册 `sessionService.onSessionStatus`，提案 D5 / 评审返工）。
 *
 * - 触发点：controller **实际受理** resume 后回写的 `session:status connecting`
 *   （控制器离线/不应答的早退路径只发 `ended`，不会误触发）；
 * - 校验（任一不满足直接跳过并 debug 日志）：会话仍为工作组会话、工作组 ACTIVE 未软删、
 *   成员归属同一工作组且 `member.sessionId === 当前 sessionId`（防旧会话借尸还魂）；
 * - 唯一生效点：`findOneAndUpdate({_id, state:'FAILED'}, {state:'ACTIVE', failReason:null})`
 *   CAS 幂等；`sessionId` 不换；成功后经 `addMessage` 注入恢复提示（fire-and-forget，失败仅告警）。
 */
export function startWorkgroupSessionResumeHook(): () => void {
  return sessionService.onSessionStatus(async (event) => {
    if (event.status !== 'connecting') return;
    try {
      await handleMemberSessionResumed(event.sessionId);
    } catch (err) {
      logger.warn(
        { event: 'workgroup-member-resume-hook-failed', sessionId: event.sessionId, err },
        'workgroup member resume hook failed',
      );
    }
  });
}

async function handleMemberSessionResumed(sessionId: string): Promise<void> {
  const session = await Session.findById(sessionId)
    .select('_id status workgroupInstanceId workgroupMemberId')
    .lean();
  const typedSession = session as {
    _id?: unknown;
    status?: string;
    workgroupInstanceId?: unknown;
    workgroupMemberId?: unknown;
  } | null;
  const workgroupInstanceId = typedSession?.workgroupInstanceId;
  const memberId = typedSession?.workgroupMemberId;
  const sessionObjectId = typedSession?._id as mongoose.Types.ObjectId | undefined;
  if (!workgroupInstanceId || !memberId || !sessionObjectId) return;

  // 与 member-status-sync 共用成员级锁：锁内重读 Session 状态，保证
  // 「ended 先到 → 读到终态跳过」/「连接先到 → ACTIVE 后由 ended 回写 FAILED」二选一，
  // 不会出现成员 ACTIVE + 会话 ended。
  let recoveredWorktreeScope: WorkgroupWorktreeScope | null = null;
  const resumed = await workgroupMemberStateMutex.runExclusive(String(memberId), async () => {
    // controller-api 先写 Session 状态再 publish，锁内重读可判别连接事件是否已过期
    const fresh = await Session.findById(sessionId).select('status').lean();
    const currentStatus = (fresh as { status?: string } | null)?.status;
    if (
      currentStatus !== 'connecting' &&
      currentStatus !== 'idling' &&
      currentStatus !== 'running'
    ) {
      logger.debug(
        { event: 'workgroup-member-resume-session-not-live', sessionId, status: currentStatus },
        'workgroup member resume skipped: session not live',
      );
      return false;
    }

    // 组必须仍为 ACTIVE 且未软删（归档/删除后不得恢复成员态）
    const group = await Workgroup.findOne({
      _id: workgroupInstanceId as mongoose.Types.ObjectId,
      status: 'ACTIVE',
      deletedAt: null,
    })
      .select('_id')
      .lean();
    if (!group) {
      logger.debug(
        { event: 'workgroup-member-resume-group-inactive', sessionId, workgroupId: String(workgroupInstanceId) },
        'workgroup member resume skipped: group inactive',
      );
      return false;
    }

    // 成员必须归属该工作组且 sessionId 指向当前会话（role_create 同 slug 重试后旧会话不得恢复成员）
    const member = await WorkgroupMember.findOne({
      _id: memberId as mongoose.Types.ObjectId,
      workgroupId: workgroupInstanceId as mongoose.Types.ObjectId,
      sessionId: sessionObjectId,
      state: 'FAILED',
    })
      .select('_id worktreeScope worktreeBranch worktreePath')
      .lean();
    if (!member) {
      logger.debug(
        {
          event: 'workgroup-member-resume-mismatch',
          sessionId,
          workgroupId: String(workgroupInstanceId),
          memberId: String(memberId),
        },
        'workgroup member resume skipped: member mismatch',
      );
      return false;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- lean record 形态由派生函数收敛
    recoveredWorktreeScope = deriveMemberWorktreeScope(member as any);

    const updated = await WorkgroupMember.findOneAndUpdate(
      {
        _id: memberId as mongoose.Types.ObjectId,
        workgroupId: workgroupInstanceId as mongoose.Types.ObjectId,
        sessionId: sessionObjectId,
        state: 'FAILED',
      },
      { $set: { state: 'ACTIVE', failReason: null } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      logger.debug(
        { event: 'workgroup-member-resume-cas-miss', sessionId, workgroupInstanceId },
        'workgroup member resume skipped',
      );
      return false;
    }
    // 复位入口 4/4：会话恢复成功 = 新回合，清空停滞周期（与 CAS 同一串行域内）。
    await workgroupService.resetIdleCycle(
      String(workgroupInstanceId),
      String(memberId),
    );
    return true;
  });
  if (!resumed) return;

  logger.info(
    {
      event: 'workgroup-member-resumed',
      sessionId,
      workgroupId: String(workgroupInstanceId),
      memberId: String(memberId),
    },
    'workgroup member session resumed',
  );

  try {
    await sessionService.addMessage(sessionId, {
      direction: 'input',
      type: 'text',
      content: buildRecoveryPrompt(recoveredWorktreeScope),
    });
  } catch (err) {
    logger.warn(
      {
        event: 'workgroup-recovery-prompt-injection-failed',
        sessionId,
        workgroupId: String(workgroupInstanceId),
        err,
      },
      'workgroup recovery prompt injection failed',
    );
  }
}
