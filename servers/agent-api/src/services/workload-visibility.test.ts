import { describe, it, expect } from 'vitest';
import {
  HARNESS_KEY_PATTERN,
  assertHarnessKey,
  isVisible,
  visibleFilter,
} from './workload-visibility.js';

describe('workload-visibility (T-VIS)', () => {
  it('T-VIS1: 缺省字段（无 visibility）视为 public', () => {
    expect(isVisible({}, 'tenant-a')).toBe(true);
    expect(isVisible({ visibility: 'public' }, 'tenant-a')).toBe(true);
  });

  it('T-VIS2: hidden + 命中名单可见；hidden + 空名单/他人不可见', () => {
    expect(isVisible({ visibility: 'hidden', visibleTenantIds: ['tenant-a'] }, 'tenant-a')).toBe(true);
    expect(isVisible({ visibility: 'hidden', visibleTenantIds: [] }, 'tenant-a')).toBe(false);
    expect(isVisible({ visibility: 'hidden', visibleTenantIds: ['tenant-b'] }, 'tenant-a')).toBe(false);
  });

  it('T-VIS3: 无租户上下文返回空集合（不降级为全量）', () => {
    expect(visibleFilter(undefined)).toEqual({ _id: { $in: [] } });
    expect(visibleFilter(null)).toEqual({ _id: { $in: [] } });
    expect(visibleFilter('')).toEqual({ _id: { $in: [] } });
  });

  it('T-VIS4: 有租户时 $or 兼容存量缺省字段', () => {
    expect(visibleFilter('tenant-a')).toEqual({
      $or: [{ visibility: { $ne: 'hidden' } }, { visibleTenantIds: 'tenant-a' }],
    });
  });

  it('T-VIS5: harness key 格式与错误文案', () => {
    expect(HARNESS_KEY_PATTERN.test('my_agent')).toBe(true);
    expect(HARNESS_KEY_PATTERN.test('My_Agent')).toBe(false);
    expect(assertHarnessKey('my_agent')).toBe('my_agent');
    expect(() => assertHarnessKey('My_Agent')).toThrow('invalid harness key: My_Agent');
  });
});
