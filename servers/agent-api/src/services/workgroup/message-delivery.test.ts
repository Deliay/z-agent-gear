import { describe, it, expect } from 'vitest';
import {
  normalizeMessageDelivery,
  planDelivery,
  type DeliveryPlanInput,
} from './message-delivery.js';
import { WorkgroupError } from './errors.js';

/**
 * T-WGSTB1~3：投递方式归一与「会话状态 × 投递方式」判决矩阵（纯函数，无 IO）。
 */
describe('message-delivery（T-WGSTB1~3）', () => {
  it('T-WGSTB1: 省略/null/空串归一 QUEUE；大小写归一；非法值回带允许集合', () => {
    expect(normalizeMessageDelivery(undefined)).toBe('QUEUE');
    expect(normalizeMessageDelivery(null)).toBe('QUEUE');
    expect(normalizeMessageDelivery('')).toBe('QUEUE');
    expect(normalizeMessageDelivery('QUEUE')).toBe('QUEUE');
    expect(normalizeMessageDelivery('queue')).toBe('QUEUE');
    expect(normalizeMessageDelivery('Interrupt')).toBe('INTERRUPT');
    expect(normalizeMessageDelivery('INTERRUPT')).toBe('INTERRUPT');

    for (const invalid of ['STEER', 'broadcast', 42, {}]) {
      try {
        normalizeMessageDelivery(invalid);
        throw new Error('expected INVALID_PARAMS');
      } catch (err) {
        expect(err).toBeInstanceOf(WorkgroupError);
        const error = err as WorkgroupError;
        expect(error.code).toBe('INVALID_PARAMS');
        expect(error.details).toEqual({ allowed: ['queue', 'interrupt'] });
      }
    }
  });

  it('T-WGSTB2: 6 态 × 2 方式矩阵逐格断言', () => {
    const matrix: Array<[DeliveryPlanInput['sessionStatus'], 'QUEUE' | 'INTERRUPT', string]> = [
      ['idling', 'QUEUE', 'ENQUEUE_DISPATCH'],
      ['idling', 'INTERRUPT', 'STEER'],
      ['running', 'QUEUE', 'ENQUEUE'],
      ['running', 'INTERRUPT', 'STEER'],
      ['creating', 'QUEUE', 'SKIP'],
      ['creating', 'INTERRUPT', 'SKIP'],
      ['connecting', 'QUEUE', 'SKIP'],
      ['connecting', 'INTERRUPT', 'SKIP'],
      ['disconnected', 'QUEUE', 'SKIP'],
      ['disconnected', 'INTERRUPT', 'SKIP'],
      ['ended', 'QUEUE', 'SKIP'],
      ['ended', 'INTERRUPT', 'SKIP'],
    ];
    for (const [sessionStatus, delivery, action] of matrix) {
      expect(planDelivery({ sessionStatus, delivery }).action).toBe(action);
    }
  });

  it('T-WGSTB3: requires_action 为事件级标记，不构成第 7 态；未知/缺失状态安全跳过', () => {
    // requires_action 语义归入 running（事件级布尔，不进状态枚举）
    expect(planDelivery({ sessionStatus: 'running', delivery: 'QUEUE' }).action).toBe('ENQUEUE');
    expect(planDelivery({ sessionStatus: 'running', delivery: 'INTERRUPT' }).action).toBe('STEER');
    // STEER 分支不自行判 cancel（由会话域纠偏统一发起）
    const steer = planDelivery({ sessionStatus: 'running', delivery: 'INTERRUPT' });
    expect(steer).toEqual({ action: 'STEER', reason: 'session-running' });

    for (const status of [undefined, null, '', 'unknown', 'requires_action']) {
      const plan = planDelivery({ sessionStatus: status as never, delivery: 'QUEUE' });
      expect(plan.action).toBe('SKIP');
      expect(plan.reason).toBeTruthy();
    }
  });
});
