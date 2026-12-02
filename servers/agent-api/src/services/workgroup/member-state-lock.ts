import { KeyedMutex } from '../keyed-mutex.js';

/**
 * 工作组成员状态迁移串行化（进程内，按 memberId）。
 *
 * 恢复钩子（`connecting` → CAS `FAILED→ACTIVE`）与失效同步
 * （`ended/removed` → CAS `ACTIVE→FAILED`）会并发处理同一成员：
 * - 若 `ended` 先拿到锁：其 DB 写入先于 publish，恢复钩子随后在锁内重读
 *   `Session.status` 必为终态 → 跳过 CAS；
 * - 若恢复钩子先拿到锁：CAS `ACTIVE` 后释放，`ended` 再 CAS 回 `FAILED`。
 * 两种顺序最终都收敛为 `FAILED`，不会出现「成员 ACTIVE + 会话 ended」。
 *
 * 单实例部署约束同 `keyed-mutex.ts`。
 */
export const workgroupMemberStateMutex = new KeyedMutex();
