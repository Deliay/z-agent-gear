import mongoose from 'mongoose';
import { Session } from '../../models/session.js';
import { Controller } from '../../models/controller.js';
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
  buildMemberPrompt,
  buildMessageNotification,
  buildOrchestratorPrompt,
} from './workgroup-prompts.js';
import { deriveHumanMessageDefaults } from './human-message-defaults.js';
import { buildHumanUnreadFlags } from './human-unread.js';

const logger = rootLogger.child({ component: 'workgroup-service' });

/** 工作组 slug / 消息 slug 规则（工作组内唯一） */
const SLUG_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const WORKGROUP_NAME_MAX_LENGTH = 64;
const STATUS_SUBJECT_MAX_LENGTH = 200;
const STATUS_DESCRIPTION_MAX_LENGTH = 2000;
const MESSAGE_SUBJECT_MAX_LENGTH = 200;
const MESSAGE_DESCRIPTION_MAX_LENGTH = 1000;
const MESSAGE_BODY_MAX_LENGTH = 200_000;

/** 落库后「先停后发」调度的进程内串行锁（按 workgroupId + 接收者 slug 串行保序） */
const dispatchMutex = new KeyedMutex();

/** 工具/服务层错误：code + 面向 LLM 的中文 message（对齐 workflow tool-handlers 范式） */
export class WorkgroupError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WorkgroupError';
  }
}

export interface WorkgroupView {
  id: string;
  name: string;
  status: WorkgroupStatus;
  controllerId: string;
  workspaceId: string;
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
  state: WorkgroupMemberState;
  sessionId: string | null;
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
  return Boolean(err && typeof err === 'object' && (err as { code?: number }).code === 11000);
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

function mapMember(member: Record<string, unknown>): WorkgroupMemberView {
  return {
    id: String(member._id),
    slug: String(member.slug),
    kind: member.kind as 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN',
    subject: String(member.subject),
    statusSubject: (member.statusSubject as string | null) ?? null,
    statusDescription: (member.statusDescription as string | null) ?? null,
    state: member.state as WorkgroupMemberState,
    sessionId: member.sessionId ? String(member.sessionId) : null,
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
      agentConfig: {
        acpServerType: string;
        modeId?: string | null;
        modelId?: string | null;
        initNewWorktree?: boolean | null;
      };
    },
    member: { _id: unknown; slug: string },
    prompt: string,
  ): Promise<string> {
    let sessionId: string | undefined;
    try {
      const session = await sessionService.create(userId, {
        controllerId: String(group.controllerId),
        acpServerType: group.agentConfig.acpServerType,
        workspaceId: String(group.controllerWorkspaceId),
        enableWorktree: group.agentConfig.initNewWorktree !== false,
        worktreeBranchSuffix: this.worktreeSuffix(group.name, member.slug),
        resourceWorkspaceId: String(group.workspaceId),
        workgroupInstanceId: String(group._id),
        workgroupMemberId: String(member._id),
        workgroupMemberSlug: member.slug,
        mcpServerIds: [
          await ensureMemberToolsServer(userId),
          ...(member.slug === ORCHESTRATOR_SLUG ? [await ensureOrchestratorToolsServer(userId)] : []),
        ],
        ...(group.agentConfig.modeId ? { modeId: group.agentConfig.modeId } : {}),
        ...(group.agentConfig.modelId ? { modelId: group.agentConfig.modelId } : {}),
      });
      sessionId = String(session.id);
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
   * 失败把 orchestrator 行 CAS 置 `FAILED` 并保留行（与一期口径逐字一致）。
   */
  private async createGroupCore(
    userId: string,
    params: {
      name: string;
      goal: string;
      workspaceId: string;
      controllerWorkspaceId: string;
      controllerId: string;
      agentConfig: {
        acpServerType: string;
        modeId?: string;
        modelId?: string;
        initNewWorktree: boolean;
      };
    },
  ): Promise<{ workgroupId: string; name: string }> {
    const { name, goal } = params;
    const group = await Workgroup.create({
      userId,
      workspaceId: params.workspaceId,
      controllerWorkspaceId: params.controllerWorkspaceId,
      name,
      goal,
      controllerId: params.controllerId,
      agentConfig: params.agentConfig,
      status: 'ACTIVE',
    });

    const orchestrator = await WorkgroupMember.create({
      userId,
      workgroupId: group._id,
      slug: ORCHESTRATOR_SLUG,
      kind: 'ORCHESTRATOR',
      subject: '@orchestrator',
      initialPrompt: goal,
      state: 'CREATING',
    });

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

    try {
      await this.startMemberSession(
        userId,
        group.toObject() as never,
        { _id: orchestrator._id, slug: ORCHESTRATOR_SLUG },
        buildOrchestratorPrompt({ workgroupName: name, goal }),
      );
      await Workgroup.updateOne(
        { _id: group._id },
        { $set: { orchestratorMemberId: orchestrator._id } },
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await WorkgroupMember.updateOne(
        { _id: orchestrator._id, state: 'CREATING' },
        { $set: { state: 'FAILED', failReason: reason } },
      );
      throw err instanceof WorkgroupError
        ? err
        : new WorkgroupError('WORKGROUP_CREATE_FAILED', `编排者会话拉起失败：${reason}`);
    }

    return { workgroupId: String(group._id), name };
  }

  /** `workgroup_create`：建组 + 默认 @orchestrator（+ @人类）并拉起 orchestrator 会话 */
  async create(
    userId: string,
    callerSessionId: string,
    input: { name: unknown; goal: unknown },
  ): Promise<{ workgroupId: string; name: string }> {
    const name = requireText(input.name, 'name', WORKGROUP_NAME_MAX_LENGTH);
    const goal = requireText(input.goal, 'goal', STATUS_DESCRIPTION_MAX_LENGTH);
    const snapshot = await this.loadCallerSession(userId, callerSessionId);

    return this.createGroupCore(userId, {
      name,
      goal,
      workspaceId: snapshot.workspaceId,
      controllerWorkspaceId: snapshot.controllerWorkspaceId,
      controllerId: snapshot.controllerId,
      agentConfig: {
        acpServerType: snapshot.acpServerType,
        modeId: snapshot.modeId,
        modelId: snapshot.modelId,
        initNewWorktree: true,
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
    },
  ): Promise<WorkgroupView> {
    this.assertWritable();
    const name = requireText(input.name, 'name', WORKGROUP_NAME_MAX_LENGTH);
    const goal = requireText(input.goal, 'goal', STATUS_DESCRIPTION_MAX_LENGTH);
    const acpServerType = requireText(input.acpServerType, 'acpServerType', 64);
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
      agentConfig: {
        acpServerType,
        ...(typeof input.modeId === 'string' ? { modeId: input.modeId } : {}),
        ...(typeof input.modelId === 'string' ? { modelId: input.modelId } : {}),
        initNewWorktree: true,
      },
    });

    const view = await this.get(userId, group.workgroupId);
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

  /** `role_create`：创建角色并拉起会话；同 slug FAILED 允许重试 */
  async createMember(
    userId: string,
    workgroupId: string,
    input: { slug: unknown; subject: unknown; initialPrompt: unknown },
  ): Promise<{ slug: string }> {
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
    if (initialPrompt.length > STATUS_DESCRIPTION_MAX_LENGTH) {
      throw new WorkgroupError(
        'INVALID_PARAMS',
        `initial_prompt 最多 ${STATUS_DESCRIPTION_MAX_LENGTH} 个字符`,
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
          },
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
        { _id: memberId, slug },
        buildMemberPrompt({
          workgroupName: String(group.name),
          slug,
          subject,
          initialPrompt,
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

    return { slug };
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
    // 幂等：已销毁直接成功（归档后的重复销毁同样安全）
    if (member.state === 'DESTROYED') {
      return { ok: true };
    }
    if (group.status === 'ARCHIVED') {
      throw new WorkgroupError('INVALID_STATE', '工作组已归档，不能销毁角色');
    }
    const destroyed = await WorkgroupMember.findOneAndUpdate(
      { _id: member._id, state: { $in: ['CREATING', 'ACTIVE', 'FAILED'] } },
      { $set: { state: 'DESTROYED', destroyedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!destroyed) {
      throw new WorkgroupError('INVALID_STATE', `角色「${slug}」状态已变化，请刷新后重试`);
    }
    if (member.sessionId) {
      await this.closeMemberSession(userId, String(member.sessionId), 'workgroup_role_destroy');
    }
    return { ok: true };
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
  ): Promise<void> {
    if (messageIds.length === 0) return;
    const now = new Date();
    try {
      await WorkgroupMessageRead.bulkWrite(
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
    } catch (err) {
      // 并发重复标记：唯一约束兜底，视为已读
      if (!isDuplicateKeyError(err)) throw err;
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
        },
      },
    );
    if (updated.matchedCount === 0) {
      throw new WorkgroupError('NOT_FOUND', `角色「${memberSlug}」不存在`);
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

  async archive(userId: string, workgroupId: string): Promise<WorkgroupView> {
    const group = await this.loadGroup(userId, workgroupId);
    await this.archiveGroup(userId, group as Record<string, unknown>);
    return (await this.get(userId, workgroupId))!;
  }

  /** 软删：先幂等归档，再标记 deletedAt；重复调用幂等 */
  async delete(userId: string, workgroupId: string): Promise<boolean> {
    const group = await this.loadGroup(userId, workgroupId, true);
    await this.archiveGroup(userId, group as Record<string, unknown>);
    if (!group.deletedAt) {
      await Workgroup.updateOne({ _id: group._id }, { $set: { deletedAt: new Date() } });
    }
    return true;
  }

  /** 查询单个工作组（含成员与消息元数据）；不可见/不存在返回 null（读口径对齐知识库先例） */
  async get(userId: string, workgroupId: string): Promise<WorkgroupView | null> {
    if (!mongoose.isValidObjectId(workgroupId)) return null;
    const group = await Workgroup.findOne({
      _id: workgroupId,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean();
    if (!group) return null;
    const [members, messages] = await Promise.all([
      WorkgroupMember.find({ workgroupId }).sort({ kind: -1, createdAt: 1 }).lean(),
      WorkgroupMessage.find({ workgroupId }).sort({ createdAt: 1 }).lean(),
    ]);
    const readIds = await this.loadHumanReadIds(
      workgroupId,
      messages.map((message) => message._id),
    );
    const flags = buildHumanUnreadFlags(messages as never, readIds);
    return {
      id: String(group._id),
      name: String(group.name),
      status: group.status as WorkgroupStatus,
      controllerId: String(group.controllerId),
      workspaceId: String(group.workspaceId),
      createdAt: iso(group.createdAt) ?? '',
      unreadForHuman: flags.count,
      members: members.map((member) => mapMember(member as Record<string, unknown>)),
      messages: messages.map((message) =>
        mapMessage(
          message as Record<string, unknown>,
          flags.messageUnread.get(String(message._id)) ?? false,
        ),
      ),
    };
  }

  /** 列出工作组（GraphQL） */
  async listViews(userId: string): Promise<WorkgroupView[]> {
    const groups = await Workgroup.find({ ...actorFilter(userId), deletedAt: null })
      .sort({ createdAt: -1 })
      .lean();
    const views: WorkgroupView[] = [];
    for (const group of groups) {
      const view = await this.get(userId, String(group._id));
      if (view) views.push(view);
    }
    return views;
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
