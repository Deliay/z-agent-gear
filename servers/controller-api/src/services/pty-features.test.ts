import { describe, it, expect } from 'vitest';
import { normalizePtyFeatures } from './pty-features.js';

describe('normalizePtyFeatures', () => {
  it('白名单严格布尔且 ptyAvailable=false 强制双 false', () => {
    expect(normalizePtyFeatures({ tuiAttach: true, ptyCliHook: true }, true)).toEqual({ tuiAttach: true, ptyCliHook: true });
    expect(normalizePtyFeatures({ tuiAttach: 'true', ptyCliHook: 1 }, true)).toEqual({ tuiAttach: false, ptyCliHook: false });
    expect(normalizePtyFeatures({ tuiAttach: true, ptyCliHook: true }, false)).toEqual({ tuiAttach: false, ptyCliHook: false });
    expect(normalizePtyFeatures(null, true)).toEqual({ tuiAttach: false, ptyCliHook: false });
  });
});
