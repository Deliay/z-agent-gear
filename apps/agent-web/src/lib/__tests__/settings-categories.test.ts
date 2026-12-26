import { describe, expect, it } from 'vitest';
import {
  SETTINGS_CATEGORIES,
  resolveSettingsCategory,
  sectionAnchor,
} from '../settings-categories';

describe('settings-categories IM 集成分类', () => {
  it('分类清单包含 IM 集成且为移动端可用分类', () => {
    const im = SETTINGS_CATEGORIES.find((category) => category.key === 'im');
    expect(im).toMatchObject({
      key: 'im',
      label: 'IM 集成',
      heavyOnMobile: false,
    });
    expect(im?.description).toContain('IM 平台接入');
  });

  it('?category=im 与旧版 ?section= im / im-section / im-integration 均映射到 im', () => {
    expect(resolveSettingsCategory(new URLSearchParams('category=im'))).toBe('im');
    expect(resolveSettingsCategory(new URLSearchParams('section=im'))).toBe('im');
    expect(resolveSettingsCategory(new URLSearchParams('section=im-section'))).toBe('im');
    expect(resolveSettingsCategory(new URLSearchParams('section=im-integration'))).toBe('im');
    expect(sectionAnchor('im-section')).toBe('im-section');
    expect(sectionAnchor('im')).toBeNull();
  });
});
