import { describe, it, expect } from 'vitest';
import {
  NOTIFICATION_CATEGORY_HINTS,
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_CATEGORY_ORDER,
  categoryLabel,
} from '../notification-labels';

describe('通知类别 11 类契约', () => {
  it('顺序覆盖全部 11 类且包含终端 CLI 需要关注', () => {
    expect(NOTIFICATION_CATEGORY_ORDER).toHaveLength(11);
    expect(new Set(NOTIFICATION_CATEGORY_ORDER).size).toBe(11);
    expect(NOTIFICATION_CATEGORY_ORDER).toContain('CLI_ATTENTION_REQUEST');
    expect(NOTIFICATION_CATEGORY_ORDER[NOTIFICATION_CATEGORY_ORDER.length - 1]).toBe('CLI_ATTENTION_REQUEST');
    for (const category of NOTIFICATION_CATEGORY_ORDER) {
      expect(NOTIFICATION_CATEGORY_LABELS[category]).toBeTruthy();
      expect(NOTIFICATION_CATEGORY_HINTS[category]).toBeTruthy();
    }
    expect(NOTIFICATION_CATEGORY_LABELS.CLI_ATTENTION_REQUEST).toBe('终端 CLI 需要关注');
    expect(NOTIFICATION_CATEGORY_HINTS.CLI_ATTENTION_REQUEST).toContain('终端 CLI');
    expect(categoryLabel('CLI_ATTENTION_REQUEST')).toBe('终端 CLI 需要关注');
  });
});
