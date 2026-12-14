import type { WorkgroupMessageDelivery } from '@/graphql/workgroup';

/**
 * 群消息投递方式的展示口径（#763）。
 *
 * 统一收敛在本模块，禁止在发送表单与消息列表内散落字符串映射。
 * `delivery` 是**发送期意图**（发送者是否要求打断），不是投递结果：
 * - `QUEUE`（默认）：排队，接收者当前回合结束后送达；
 * - `INTERRUPT`（紧急）：允许打断，等待接收者真正停下后再送达。
 */

/** 投递方式标签：普通 / 紧急 */
export function deliveryLabel(delivery?: WorkgroupMessageDelivery | string | null): string {
  return delivery === 'INTERRUPT' ? '紧急' : '普通';
}

/** 投递方式说明：回合结束后送达（不打断） / 立即打断并等待成员停下 */
export function deliveryHint(delivery?: WorkgroupMessageDelivery | string | null): string {
  return delivery === 'INTERRUPT'
    ? '立即打断并等待成员停下'
    : '回合结束后送达，不打断当前任务';
}

/**
 * 发送表单的投递方式选项（label / hint 全部由本模块派生，
 * 禁止在组件内硬编码第二套文案）。
 */
export const DELIVERY_OPTIONS: ReadonlyArray<{
  value: WorkgroupMessageDelivery;
  label: string;
  hint: string;
}> = [
  { value: 'QUEUE', label: deliveryLabel('QUEUE'), hint: deliveryHint('QUEUE') },
  { value: 'INTERRUPT', label: deliveryLabel('INTERRUPT'), hint: deliveryHint('INTERRUPT') },
];

/**
 * 表单草稿 → 契约枚举：缺省 / 非法值一律回落 `QUEUE`（安全默认）。
 * GraphQL 枚举不接受大小写混拼，因此归一后再比较。
 */
export function normalizeDeliveryDraft(value?: unknown): WorkgroupMessageDelivery {
  if (typeof value !== 'string') return 'QUEUE';
  const normalized = value.trim().toUpperCase();
  return normalized === 'INTERRUPT' ? 'INTERRUPT' : 'QUEUE';
}
