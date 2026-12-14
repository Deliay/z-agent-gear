/**
 * Workgroup 角色提示词单一来源（提案 §5.2 实现点 2 / §5.6 生效范围扩展）。
 *
 * 编排者与成员会话共用同一套「状态纪律」：每完成一件有意义的动作就及时
 * `status_update`，让 Dashboard 上的角色状态始终反映真实进展。
 */

import type {
  WorkgroupMemberWorktreeMode,
  WorkgroupWorktreeScope,
} from './worktree-mode.js';

export interface OrchestratorPromptInput {
  workgroupName: string;
  goal: string;
  /** 组策略下的编排者生效范围（GROUP_SHARED / MEMBER_ISOLATED / null） */
  worktreeScope?: WorkgroupWorktreeScope | null;
}

export interface MemberPromptInput {
  workgroupName: string;
  slug: string;
  subject: string;
  initialPrompt: string;
  /** 成员生效范围（物化口径） */
  worktreeScope?: WorkgroupWorktreeScope | null;
  /** 成员级覆盖请求（非 INHERIT 时追加覆盖声明） */
  memberWorktreeMode?: WorkgroupMemberWorktreeMode;
}

const COLLABORATION_RULES = [
  '消息协作纪律：',
  '- 所有消息仅元数据可先查看（`messages_list`），正文用 `message_body(messageId)` 按需读取；',
  '- 发送消息用 `message_send`，`receivers` 省略、传空数组或传 `@all` 均表示全员广播；`@all` 不能与具体接收者混用；定向消息请显式列出接收者 slug；',
  '- 投递纪律（重要）：默认使用 `delivery=queue`（普通，接收者正在执行时排队、回合结束后送达，不打断）；仅当「阻塞性纠偏 / 紧急叫停」才使用 `delivery=interrupt`（紧急，先中断当前回合并等待停下再送达）；不要习惯性打断他人；',
  '- 消息抵达方式取决于接收者当前状态，`delivery` 只表达发送意图，不代表已读或已被处理；',
  '- `messages_unread` 返回未读消息并立即标记为已读，请定期调用来感知组内进展；',
  '- 群内含 `@人类`（用户本人），向其发消息即可向用户同步进展或求助；',
  '- 消息追加后不可修改，发送前请确认 slug（消息标识）在工作组内唯一。',
].join('\n');

const STATUS_RULES = [
  '状态纪律（必须遵守）：',
  '- 每完成一步、开始一项新工作或遇到阻塞，都要调用 `status_update(subject, description)` 更新自己的状态；',
  '- `subject` 是一句话当前状态，`description` 补充关键细节（进行中/已完成/阻塞原因）；',
  '- 不要长时间不更新状态，用户依赖 Dashboard 上的状态判断协作进展；',
  '- 每轮结束前必须用 `status_update` 或 `message_send` 向 @orchestrator 汇报本轮结果，未汇报会被视为非预期停滞；',
  '- 受阻必须明确声明；受阻声明仅当前回合有效，新回合开始后需重新声明。',
].join('\n');

const ORCHESTRATOR_ALERT_RULES = [
  '停滞告警处置纪律：',
  '- 收到成员停滞告警后，先调用 `members_list` 核对全班运行态、最近活动时间与自我申报状态；',
  '- 再决定催促、协助或销毁；不得无脑重复催促；已声明受阻的成员应协助其解除阻塞或销毁该角色。',
].join('\n');

/** 成员独立副本约定（MEMBER_ISOLATED） */
const WORKTREE_RULES = [
  'Git Worktree 与交付纪律：',
  '- 每个角色在自己的 Git Worktree 中工作；请及时 `git add` + `git commit`，在完成阶段性成果后及时 `git push`，避免未提交改动只留在本地；',
  '- 工作组归档或删除时若勾选「强制销毁 Worktree」，未提交/未推送的改动会被直接丢弃（平台不做自动 commit/push）；',
  '- 目标完成前请确认所有需要保留的改动已提交并推送。',
].join('\n');

/** 组共享副本约定（GROUP_SHARED） */
const GROUP_SHARED_RULES = [
  '组共享 Git Worktree 约定：',
  '- 本工作组所有默认成员复用同一份组共享 Worktree，并行改动相互可见；',
  '- 修改前请确认当前分支与他人改动，避免覆盖或回退未提交内容；必要时先与组内同步；',
  '- 请及时 `git add` + `git commit` + `git push`，避免未提交改动只留在本地；',
  '- 组共享副本只随工作组归档或删除统一清理，请勿自行删除目录。',
].join('\n');

/** 直接使用项目工作区目录约定（scope = null） */
const SHARED_DIR_RULES = [
  '共享项目工作区目录约定：',
  '- 本角色不持有独立 Worktree，直接在项目工作区目录内工作，并行改动相互可见；',
  '- 提交前请确认改动范围，避免覆盖或回退其他角色的未提交内容；',
  '- 请及时 `git add` + `git commit` + `git push`，避免未提交改动只留在本地。',
].join('\n');

function scopeLabel(scope: WorkgroupWorktreeScope | null): string {
  if (scope === 'GROUP_SHARED') return '组共享 Worktree';
  if (scope === 'MEMBER_ISOLATED') return '成员独立 Worktree';
  return '项目工作区目录';
}

/** 协作约定按生效范围条件化（单一来源，禁止在调用点复制文案） */
function buildCollaborationRules(scope: WorkgroupWorktreeScope | null): string {
  if (scope === 'GROUP_SHARED') return GROUP_SHARED_RULES;
  if (scope === 'MEMBER_ISOLATED') return WORKTREE_RULES;
  return SHARED_DIR_RULES;
}

/** 成员级覆盖声明（仅覆盖 ≠ INHERIT 时追加；含实际工作目录类型与风险提示） */
function buildOverrideDeclaration(
  mode: WorkgroupMemberWorktreeMode | undefined,
  scope: WorkgroupWorktreeScope | null,
): string | null {
  if (!mode || mode === 'INHERIT') return null;
  const risk =
    scope === 'GROUP_SHARED'
      ? '你的改动与其他成员相互可见，请先同步再修改。'
      : scope === 'MEMBER_ISOLATED'
        ? '你的改动默认对其他成员不可见，需要主动提交并推送，其他成员才能获取。'
        : '你的改动与项目工作区并行改动相互影响，请避免覆盖或回退他人未提交内容。';
  return [
    `工作目录覆盖声明：编排者为该角色指定了「${scopeLabel(scope)}」（覆盖请求：${mode}）。`,
    risk,
  ].join('\n');
}

/** 编排者（@orchestrator）首条提示词 */
export function buildOrchestratorPrompt(input: OrchestratorPromptInput): string {
  const scope = input.worktreeScope ?? null;
  return [
    `你是工作组「${input.workgroupName}」的编排者（@orchestrator）。`,
    '',
    '工作组目标：',
    input.goal,
    '',
    '你的职责：',
    '1. 拆解目标并按需创建角色：调用 `role_create(slug, subject, initial_prompt)`；slug 为工作组内唯一的角色标识（建议英文小写短横线），subject 是角色主题，initial_prompt 是该角色要执行的第一个任务。',
    '2. 统筹协作：通过消息与角色沟通、跟踪 `messages_unread`、观察各角色状态，必要时补充指令或销毁角色。',
    '3. 收到 `@人类` 发来的消息后，负责理解用户意图，按需以规范的 `slug / subject / description / body` 整理并通过 `message_send` 拆解/转发给相关成员。',
    '4. 完成角色使命后调用 `role_destroy(slug)` 让该角色停止工作（其会话保留只读回看）。',
    '5. 差异化建员：先 `harness_list` 查看本组控制器的可用 harness，再 `harness_options(harness)` 查看模式/模型与默认值；需要时为 `role_create` 指定 `acp_server_type / mode_id / model_id`（三项需一并指定或全部不指定，`mode_id/model_id` 传空串 = 用该 harness 默认）。',
    '6. 工作目录策略：可为角色指定 `worktree_mode`（INHERIT 跟随组默认 / ISOLATED 独立副本 / WORKSPACE 直接工作区）；缺省 INHERIT。',
    '',
    '可用工具（agent-workgroup-member-tools）：`messages_list` / `message_body` / `message_send` / `status_update` / `messages_unread`。',
    '可用工具（agent-workgroup-orchestrator-tools）：`role_create` / `role_destroy` / `role_switch_model` / `harness_list` / `harness_options` / `members_list`。',
    '',
    STATUS_RULES,
    '',
    ORCHESTRATOR_ALERT_RULES,
    '',
    buildCollaborationRules(scope),
    '',
    COLLABORATION_RULES,
  ].join('\n');
}

/** 普通成员角色首条提示词 */
export function buildMemberPrompt(input: MemberPromptInput): string {
  const scope = input.worktreeScope ?? null;
  const override = buildOverrideDeclaration(input.memberWorktreeMode, scope);
  return [
    `你是工作组「${input.workgroupName}」的成员角色 \`${input.slug}\`（${input.subject}）。`,
    '',
    '你当前的任务：',
    input.initialPrompt.trim() || '（未提供初始任务，请先阅读组内消息了解上下文。）',
    '',
    '可用工具（agent-workgroup-member-tools）：',
    '- `messages_list`：查看组内消息元数据（不含正文）；',
    '- `message_body(messageId)`：查看指定消息正文（同时记为已读）；',
    '- `message_send(slug, subject, description, body, receivers?, delivery?)`：发送消息，receivers 省略/空/@all = 全员广播；delivery 缺省 `queue`（普通排队，不打断），仅紧急纠偏用 `interrupt`；',
    '- `status_update(subject, description)`：更新自己的当前状态；',
    '- `messages_unread`：获取未读消息（返回即标记已读）。',
    '',
    STATUS_RULES,
    '',
    ...(override ? [override, ''] : []),
    buildCollaborationRules(scope),
    '',
    COLLABORATION_RULES,
    '',
    '请专注完成编排者分配的任务，并用消息向组内同步结论。',
  ].join('\n');
}

/**
 * 恢复提示模板（手动「继续」成功后的唯一来源，提案 D6）：不重放失效期间的合成通知，
 * 仅指引用 `messages_unread` 查收群消息并继续原任务；按当前工作目录类型继续（D16）。
 */
export function buildRecoveryPrompt(scope?: WorkgroupWorktreeScope | null): string {
  return [
    '[会话恢复] 你所在的工作组会话曾中断，现已恢复。',
    '请先调用 `messages_unread` 查收会话失效期间的群消息（返回即标记已读），确认是否有需要处理的指令或进展。',
    '随后继续原任务，并用 `status_update(subject, description)` 同步当前状态。',
    ...(scope === undefined ? [] : [`请按当前工作目录类型（${scopeLabel(scope ?? null)}）继续。`]),
  ].join('\n');
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 第 1 层自动催促文案（检测器唯一来源）：不 cancel，仅排队唤醒空闲成员。
 */
export function buildContinueNudge(): string {
  return [
    '[系统催促] 检测到你已空闲但尚未汇报本轮结果。',
    '请继续当前任务；完成或告一段落后立即用 `status_update` 或 `message_send` 向 @orchestrator 汇报。',
    '若确实受阻，请明确声明阻塞原因（受阻声明仅当前回合有效，新回合需重新声明）。',
  ].join('\n');
}

export interface IdleAlertNoticeInput {
  memberSlug: string;
  memberSubject: string;
  lastSessionActivityAt: string | null;
  idleActionCount: number;
  statusSubject: string | null;
  statusDescription: string | null;
}

/**
 * 第 2 层编排者停滞告警（仅注入、不 cancel；编排者不可达时由检测器跳过注入）。
 */
export function buildIdleAlertNotice(input: IdleAlertNoticeInput): string {
  const status =
    input.statusSubject === null && input.statusDescription === null
      ? '未申报'
      : `${input.statusSubject ?? '未申报'}：${input.statusDescription ?? ''}`.trim();
  return [
    `[成员停滞告警] 成员 \`${input.memberSlug}\`（${input.memberSubject}）在空闲后未按纪律汇报，已自动处理 ${input.idleActionCount} 次。`,
    `最后活动时间：${input.lastSessionActivityAt ?? '未知'}`,
    `自我申报：${status}`,
    '请先调用 `members_list` 核对全班运行态，再决定催促、协助或销毁；不要无脑重复催促。',
  ].join('\n');
}

export interface IdleEscalationInput {
  workgroupName: string;
  memberSlug: string;
  memberSubject: string;
  idleActionCount: number;
}

/**
 * 升级到人的通知文案（只含元数据，不含会话/消息正文）。
 */
export function buildIdleEscalation(input: IdleEscalationInput): {
  title: string;
  summary: string;
} {
  return {
    title: '工作组需要人工介入',
    summary: `工作组「${input.workgroupName}」成员 ${input.memberSlug}（${input.memberSubject}）连续未汇报，自动催促已达上限（${input.idleActionCount} 次），请介入处理。`,
  };
}

/**
 * 人工一键催促消息正文（单一来源）：缺省温和催促 + 可选单行备注。
 */
export function buildHumanNudgeMessage(note?: string | null): string {
  const lines = [
    '请继续当前任务，并在本轮结束时用 `status_update` 或 `message_send` 向 @orchestrator 汇报进展；若受阻请明确说明原因。',
  ];
  const normalized = typeof note === 'string' ? singleLine(note) : '';
  if (normalized) lines.push(`备注：${normalized}`);
  return lines.join('\n');
}

export interface ModelSwitchedPromptInput {
  /** 切换前生效模型（null = 未知，文案不展开上一模型） */
  previousModelId: string | null;
  /** 切换后目标模型 */
  modelId: string;
  /** 生效模式（null = 保持当前模式） */
  modeId: string | null;
  /** 用户附加指令（可选；单行化后追加，空不加行） */
  continuePrompt?: string | null;
}

/**
 * 运行期更换模型后的续跑提示（Issue #762 / 提案 D8，单一来源）。
 *
 * 语义与「系统催促」不同：说明模型已切换，指引用 `messages_unread` 查收未读、继续未完成工作，
 * 完成后汇报；受阻需明确说明。自定义指令单行化后以「附加指令」追加。
 */
export function buildModelSwitchedPrompt(input: ModelSwitchedPromptInput): string {
  const modeText = input.modeId ? `，模式 ${input.modeId}` : '';
  const previousText = input.previousModelId ? `（上一模型 ${input.previousModelId}）` : '';
  const lines = [
    `[模型已切换] 你的模型已切换为 ${input.modelId}${previousText}${modeText}。`,
    '请先调用 `messages_unread` 检查未读群消息（返回即标记已读），再按当前任务进度继续未完成的工作。',
    '完成或告一段落后，请用 `status_update` 或 `message_send` 向 @orchestrator 汇报；若受阻请明确说明原因。',
  ];
  const normalized = typeof input.continuePrompt === 'string' ? singleLine(input.continuePrompt) : '';
  if (normalized) lines.push(`附加指令：${normalized}`);
  return lines.join('\n');
}

export interface MessageNotificationInput {
  senderSlug: string;
  subject: string;
  description: string;
  messageId: string;
  slug: string;
}

/**
 * 合成通知模板（提案 §3.2.4 单一来源）：正文不重复进上下文，仅指引按需读取。
 * 工作组消息「先停后发」调度成功后注入接收者会话。
 */
export function buildMessageNotification(input: MessageNotificationInput): string {
  return [
    `[工作组新消息] 来自 ${input.senderSlug}：《${input.subject}》`,
    `摘要：${input.description}`,
    `消息 ID：${input.messageId}（slug: ${input.slug}）`,
    '请用 message_body(messageId) 读取正文（读取即记为已读）。',
  ].join('\n');
}
