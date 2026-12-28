import { KeyedMutex } from '../keyed-mutex.js';
import { logger as rootLogger } from '../../observability/logger.js';

const logger = rootLogger.child({ component: 'workflow-node-session-gate' });

/** 等待超过该阈值记录 debug 冲突日志（仅观测，不影响语义） */
export const SESSION_GATE_CONFLICT_THRESHOLD_MS = 1_000;

/**
 * 节点会话闸门：按 `(instanceId, nodeId)` 短临界区串行节点会话动作与重启切换。
 * 不提供跨等待空闲持锁能力；调用方必须在短临界区使用并在需要时释放。
 * 同上下文重复取同一 key 由 KeyedMutex 立即抛结构化 re-entrant 错误。
 */
export class NodeSessionGate {
  private readonly mutex = new KeyedMutex();
  private readonly held = new Map<string, number>();

  async runExclusive<T>(instanceId: string, nodeId: string, task: () => Promise<T>): Promise<T> {
    const key = `node-session:${instanceId}:${nodeId}`;
    const startedAt = Date.now();
    return this.mutex.runExclusive(key, async () => {
      const waitedMs = Date.now() - startedAt;
      if (waitedMs >= SESSION_GATE_CONFLICT_THRESHOLD_MS) {
        logger.debug(
          { event: 'session-gate-conflict', workflowInstanceId: instanceId, nodeId, waiterStage: 'acquired', waitedMs },
          'node session gate wait observed',
        );
      }
      this.held.set(key, (this.held.get(key) ?? 0) + 1);
      try {
        return await task();
      } finally {
        const remaining = (this.held.get(key) ?? 1) - 1;
        if (remaining <= 0) this.held.delete(key);
        else this.held.set(key, remaining);
      }
    });
  }

  /** 仅调试/断言用：当前进程内是否正持有该节点闸门 */
  isHeld(instanceId: string, nodeId: string): boolean {
    return (this.held.get(`node-session:${instanceId}:${nodeId}`) ?? 0) > 0;
  }
}

export const nodeSessionGate = new NodeSessionGate();
