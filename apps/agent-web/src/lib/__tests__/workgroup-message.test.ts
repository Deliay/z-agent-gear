import { describe, expect, it } from 'vitest';
import {
  DELIVERY_OPTIONS,
  deliveryHint,
  deliveryLabel,
  normalizeDeliveryDraft,
} from '../workgroup-message';

describe('workgroup message delivery（T-WGSTB-WEB1）', () => {
  it('普通 / 紧急两态标签与提示', () => {
    expect(deliveryLabel('QUEUE')).toBe('普通');
    expect(deliveryLabel('INTERRUPT')).toBe('紧急');
    expect(deliveryHint('QUEUE')).toBe('回合结束后送达，不打断当前任务');
    expect(deliveryHint('INTERRUPT')).toBe('立即打断并等待成员停下');
  });

  it('缺省 / 空值按普通展示', () => {
    expect(deliveryLabel(undefined)).toBe('普通');
    expect(deliveryLabel(null)).toBe('普通');
    expect(deliveryHint(undefined)).toBe('回合结束后送达，不打断当前任务');
  });

  it('发送表单选项由同一来源派生（label / hint 不硬编码第二套文案）', () => {
    expect(DELIVERY_OPTIONS).toEqual([
      { value: 'QUEUE', label: '普通', hint: '回合结束后送达，不打断当前任务' },
      { value: 'INTERRUPT', label: '紧急', hint: '立即打断并等待成员停下' },
    ]);
  });

  it('表单草稿归一：缺省 / 空串回落 QUEUE，大小写混拼可识别', () => {
    expect(normalizeDeliveryDraft(undefined)).toBe('QUEUE');
    expect(normalizeDeliveryDraft(null)).toBe('QUEUE');
    expect(normalizeDeliveryDraft('')).toBe('QUEUE');
    expect(normalizeDeliveryDraft('queue')).toBe('QUEUE');
    expect(normalizeDeliveryDraft('Interrupt')).toBe('INTERRUPT');
    expect(normalizeDeliveryDraft(' INTERRUPT ')).toBe('INTERRUPT');
  });

  it('非法草稿回落 QUEUE（安全默认：不打断）', () => {
    expect(normalizeDeliveryDraft('steer')).toBe('QUEUE');
    expect(normalizeDeliveryDraft(123)).toBe('QUEUE');
    expect(normalizeDeliveryDraft({ delivery: 'INTERRUPT' })).toBe('QUEUE');
  });
});
