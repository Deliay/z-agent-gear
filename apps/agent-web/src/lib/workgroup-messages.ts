import type { WorkgroupMemberData, WorkgroupMessageData } from '@/graphql/workgroup';

/**
 * 群消息接收者与展示派生纯函数层（#765 / PRD 功能点 4、5 / 提案 §5.7）。
 *
 * 口径（单一来源，禁止在组件内复制）：
 * - 可投递成员 = 非 HUMAN 且 `state === 'ACTIVE'`；`CREATING` 展示但不可选；
 *   失效成员（`DESTROYED` / `FAILED`）单独分组、默认折叠且不可选；
 * - 默认接收者 = `@orchestrator` 为 ACTIVE 时取 orchestrator，否则首个 ACTIVE 成员；
 *   无任何 ACTIVE 成员时为空（禁止发送，避免空数组被解释为全员广播）；
 * - 消息筛选：`仅看未读` 按 `unreadForHuman`；按成员匹配发送者或接收者，
 *   广播（`receivers` 为空）视为命中任意成员筛选；
 * - 排序：默认「最新在前」，本地派生，不改变服务端返回顺序。
 */

export interface ReceiverPartition {
  /** 可选接收者（非 HUMAN + ACTIVE） */
  selectable: WorkgroupMemberData[];
  /** 创建中：展示标注「创建中」但不可选 */
  creating: WorkgroupMemberData[];
  /** 失效：已销毁 / 拉起失败；默认折叠、不可选，仅用于查看历史协作关系 */
  inactive: WorkgroupMemberData[];
}

function isAgentMember(member: WorkgroupMemberData): boolean {
  return member.kind !== 'HUMAN';
}

/** 按可投递性分组接收者；HUMAN 自身不进入任何分组 */
export function partitionReceivers(members: WorkgroupMemberData[]): ReceiverPartition {
  const partition: ReceiverPartition = { selectable: [], creating: [], inactive: [] };
  for (const member of members) {
    if (!isAgentMember(member)) continue;
    if (member.state === 'ACTIVE') partition.selectable.push(member);
    else if (member.state === 'CREATING') partition.creating.push(member);
    else partition.inactive.push(member);
  }
  return partition;
}

/** 默认接收者：@orchestrator 为 ACTIVE 优先，否则首个 ACTIVE 成员；无活跃成员返回空数组 */
export function resolveDefaultReceivers(members: WorkgroupMemberData[]): string[] {
  const { selectable } = partitionReceivers(members);
  if (selectable.length === 0) return [];
  const orchestrator = selectable.find(
    (member) => member.kind === 'ORCHESTRATOR' || member.slug === 'orchestrator',
  );
  return [orchestrator ? orchestrator.slug : selectable[0].slug];
}

/** 失效成员标注文案 */
export function inactiveMemberLabel(member: WorkgroupMemberData): string {
  return member.state === 'DESTROYED' ? '已销毁' : '拉起失败';
}

export type WorkgroupMessageOrder = 'newest' | 'oldest';

export interface WorkgroupMessageFilterOptions {
  /** 仅展示 @人类 未读消息 */
  unreadOnly?: boolean;
  /** 按成员筛选（发送者或接收者；广播视为命中任意成员） */
  memberSlug?: string | null;
  /** 展示顺序：默认最新在前 */
  order?: WorkgroupMessageOrder;
}

function matchesMember(message: WorkgroupMessageData, memberSlug: string): boolean {
  if (message.sender === memberSlug) return true;
  // receivers 为空 = 全员广播：任意成员筛选下均命中
  return message.receivers.length === 0 || message.receivers.includes(memberSlug);
}

/**
 * 过滤并排序消息（本地派生）：`unreadOnly` → `memberSlug` → `order`。
 * 输入数组不变；相同时间戳保持原有相对顺序（稳定）。
 */
export function filterAndSortMessages(
  messages: WorkgroupMessageData[],
  options: WorkgroupMessageFilterOptions = {},
): WorkgroupMessageData[] {
  const { unreadOnly = false, memberSlug = null, order = 'newest' } = options;
  const indexed = messages.map((message, index) => ({ message, index }));

  const filtered = indexed.filter(({ message }) => {
    if (unreadOnly && !message.unreadForHuman) return false;
    if (memberSlug && !matchesMember(message, memberSlug)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    const delta = Date.parse(a.message.createdAt) - Date.parse(b.message.createdAt);
    const ordered = Number.isNaN(delta) ? 0 : delta;
    if (ordered !== 0) return order === 'newest' ? -ordered : ordered;
    return a.index - b.index;
  });

  return filtered.map(({ message }) => message);
}

/** 接收者展示文案：广播优先；空数组（无可用接收者）用中性占位，告警由调用方单独展示 */
export function receiversSummary(receivers: string[]): string {
  if (receivers.length === 0) return '选择接收者';
  if (receivers.includes('@all')) return '@all（全员广播）';
  return receivers.map((slug) => `@${slug}`).join('、');
}
