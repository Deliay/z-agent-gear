import { KeyedMutex } from '../keyed-mutex.js';

/**
 * 成员级命令串行锁（Issue #762 / 提案 D2）。
 *
 * 同一把锁、同一个 key 同时供两条链路消费：
 * - 群消息「先停后发」调度（`dispatchMessage`）；
 * - 运行期更换模型（`switchMemberModel`）。
 *
 * 拆成两把锁会让「停止 / 切换模型 / 注入提示」与消息投递交错，产生「换模型途中被群消息打断」
 * 或「投递中模型被覆盖」。key 只在此处拼装，禁止各调用点自写。
 */
export const memberCommandMutex = new KeyedMutex();

/** 成员级命令串行 key（唯一拼装点） */
export function memberCommandKey(workgroupId: string, memberSlug: string): string {
  return `workgroup-command:${workgroupId}:${memberSlug}`;
}
