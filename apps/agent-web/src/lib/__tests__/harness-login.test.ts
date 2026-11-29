import { describe, it, expect } from 'vitest';
import {
  HARNESS_TYPE_FOR_SERVER,
  hasHarnessLoginCandidate,
  isHarnessLoginCandidate,
  isHarnessLoginSupported,
  mapHarnessLoginError,
} from '../harness-login';

describe('lib/harness-login', () => {
  it('版本门禁：≥ 2.26.0 才支持设置项主动登录', () => {
    expect(isHarnessLoginSupported('2.26.0')).toBe(true);
    expect(isHarnessLoginSupported('2.27.1')).toBe(true);
    expect(isHarnessLoginSupported('2.25.9')).toBe(false);
    expect(isHarnessLoginSupported('')).toBe(false);
    expect(isHarnessLoginSupported(null)).toBe(false);
  });

  it('HarnessType 映射为契约大写枚举（ACP slug → KIMI_CODE）', () => {
    expect(HARNESS_TYPE_FOR_SERVER.kimi_code).toBe('KIMI_CODE');
  });

  it('候选判定：在线 + 版本；云电脑需 KIMI_CODE 且未软删', () => {
    const local = { status: 'online', type: 'local', version: '2.26.0' };
    expect(isHarnessLoginCandidate(local)).toBe(true);
    expect(isHarnessLoginCandidate({ ...local, status: 'offline' })).toBe(false);
    expect(isHarnessLoginCandidate({ ...local, version: '2.25.0' })).toBe(false);

    const cloud = (harnessTypes: Array<'KIMI_CODE' | 'OPENCODE'>, deletedAt: string | null = null) => ({
      status: 'online',
      type: 'cloud',
      version: '2.26.0',
      cloudHost: { harnessTypes, deletedAt },
    });
    expect(isHarnessLoginCandidate(cloud(['KIMI_CODE']))).toBe(true);
    expect(isHarnessLoginCandidate(cloud(['OPENCODE']))).toBe(false);
    expect(isHarnessLoginCandidate(cloud(['KIMI_CODE'], '2026-01-01T00:00:00Z'))).toBe(false);
    expect(isHarnessLoginCandidate({ ...cloud(['KIMI_CODE']), cloudHost: null })).toBe(false);
    expect(hasHarnessLoginCandidate([cloud(['KIMI_CODE'])])).toBe(true);
    expect(hasHarnessLoginCandidate(null)).toBe(false);
  });

  it('契约错误文案映射为中文，未命中回退原文/缺省提示', () => {
    expect(mapHarnessLoginError('login already in progress')).toBe('登录进行中，请完成当前登录或取消后再试');
    expect(mapHarnessLoginError('controller offline')).toBe('控制器离线，请稍后重试');
    expect(mapHarnessLoginError('controller agent-gear version too old')).toContain('2.26.0');
    expect(mapHarnessLoginError('unsupported harness server type')).toBe('不支持的 Harness 类型');
    expect(mapHarnessLoginError('some unexpected')).toBe('some unexpected');
    expect(mapHarnessLoginError(null)).toBe('操作失败，请重试');
  });
});
