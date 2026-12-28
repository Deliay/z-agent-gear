import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizePtyFeatures } from './pty-features.js';

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'),
) as {
  register: {
    withPtyFeatures: { ptyAvailable: boolean; ptyFeatures?: { tuiAttach: boolean; ptyCliHook: boolean } };
    withoutPtyFeatures: { ptyAvailable: boolean; ptyFeatures?: { tuiAttach: boolean; ptyCliHook: boolean } };
  };
};

describe('normalizePtyFeatures', () => {
  it('白名单严格布尔且 ptyAvailable=false 强制双 false', () => {
    expect(normalizePtyFeatures({ tuiAttach: true, ptyCliHook: true }, true)).toEqual({ tuiAttach: true, ptyCliHook: true });
    expect(normalizePtyFeatures({ tuiAttach: 'true', ptyCliHook: 1 }, true)).toEqual({ tuiAttach: false, ptyCliHook: false });
    expect(normalizePtyFeatures({ tuiAttach: true, ptyCliHook: true }, false)).toEqual({ tuiAttach: false, ptyCliHook: false });
    expect(normalizePtyFeatures(null, true)).toEqual({ tuiAttach: false, ptyCliHook: false });
  });

  it('共享 fixture register.withPtyFeatures / withoutPtyFeatures 合法与非法向量真实消费', () => {
    const withFeatures = fixture.register.withPtyFeatures;
    expect(normalizePtyFeatures(withFeatures.ptyFeatures, withFeatures.ptyAvailable)).toEqual({
      tuiAttach: true,
      ptyCliHook: true,
    });
    const withoutFeatures = fixture.register.withoutPtyFeatures;
    expect(normalizePtyFeatures(withoutFeatures.ptyFeatures, withoutFeatures.ptyAvailable)).toEqual({
      tuiAttach: false,
      ptyCliHook: false,
    });
    // 非法：缺能力位但 ptyAvailable=false、非严格布尔、数组/字符串伪装
    expect(normalizePtyFeatures(withFeatures.ptyFeatures, false)).toEqual({ tuiAttach: false, ptyCliHook: false });
    expect(normalizePtyFeatures({ tuiAttach: 'true', ptyCliHook: 1 }, true)).toEqual({ tuiAttach: false, ptyCliHook: false });
    expect(normalizePtyFeatures([true, true], true)).toEqual({ tuiAttach: false, ptyCliHook: false });
  });
});
