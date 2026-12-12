import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  MIN_DEEPSEEK_HARNESS_WORKER_VERSION,
  MIN_HARNESS_MODELS_WORKER_VERSION,
  MIN_HARNESS_VERSION_BY_TYPE,
  MIN_HARNESS_WORKER_VERSION,
  MIN_KIMI_HARNESS_WORKER_VERSION,
  MIN_UPGRADE_WORKER_VERSION,
  MIN_WORKER_VERSION,
  SUPPORTED_MAJOR,
  harnessMinVersion,
  isSupportedHarnessWorkerVersion,
  isSupportedWorkerVersion,
  maxWorkerVersion,
  parseWorkerVersion,
  sanitizeVersionForLog,
  supportsHarnessModelPush,
} from './worker-version.js';

describe('worker-version constants', () => {
  it('T-V0: 最低版本与 supported major 是代码常量（harness 门禁 2.17.1 覆盖 worktree committer 能力）', () => {
    expect(MIN_WORKER_VERSION).toBe('2.2.0');
    expect(MIN_HARNESS_WORKER_VERSION).toBe('2.17.1');
    expect(SUPPORTED_MAJOR).toBe(2);
  });

  it('T-V0b: 按类型常量 2.8.0 / 2.17.1（kimi 维持 2.8.0，deepseek 同步基线 2.17.1）', () => {
    expect(MIN_KIMI_HARNESS_WORKER_VERSION).toBe('2.8.0');
    expect(MIN_DEEPSEEK_HARNESS_WORKER_VERSION).toBe('2.17.1');
    expect(MIN_HARNESS_VERSION_BY_TYPE).toEqual({
      kimi_code: '2.8.0',
      deepseek_harness: '2.17.1',
    });
  });
});

describe('harnessMinVersion', () => {
  it('T-V6: 内置 key 取基线 2.17.1；自定义 key 上调到 2.30.0', () => {
    expect(harnessMinVersion(['opencode'])).toBe('2.17.1');
    expect(harnessMinVersion(['opencode', 'kimi_code'])).toBe('2.17.1');
    expect(harnessMinVersion(['kimi_code'])).toBe('2.17.1');
    expect(harnessMinVersion(['kimi_code', 'opencode'])).toBe('2.17.1');
    expect(harnessMinVersion(['bogus'])).toBe('2.30.0');
    expect(harnessMinVersion(['opencode', 'my_agent'])).toBe('2.30.0');
    expect(harnessMinVersion([])).toBe('2.17.1');
  });

  it('T-V6b: 含 deepseek_harness 取 2.17.1（与其它 harness 混合仍取最大）', () => {
    expect(harnessMinVersion(['deepseek_harness'])).toBe('2.17.1');
    expect(harnessMinVersion(['opencode', 'deepseek_harness'])).toBe('2.17.1');
    expect(harnessMinVersion(['kimi_code', 'deepseek_harness'])).toBe('2.17.1');
    expect(harnessMinVersion(['opencode', 'kimi_code', 'deepseek_harness'])).toBe('2.17.1');
  });
});

describe('parseWorkerVersion', () => {
  it('T-V1: 合法三段数字被解析为数字段（2.10.0 不被字典序误判）', () => {
    expect(parseWorkerVersion('2.2.0')).toEqual({
      ok: true,
      major: 2,
      minor: 2,
      patch: 0,
      raw: '2.2.0',
    });
    expect(parseWorkerVersion('2.10.0')).toMatchObject({ ok: true, major: 2, minor: 10, patch: 0 });
    expect(parseWorkerVersion('2.2.1')).toMatchObject({ ok: true, major: 2, minor: 2, patch: 1 });
    expect(parseWorkerVersion('0.0.0')).toMatchObject({ ok: true, major: 0, minor: 0, patch: 0 });
  });

  it('T-V4a: 缺失版本与非法版本分别归类为 missing / malformed', () => {
    for (const raw of [undefined, null, '']) {
      const parsed = parseWorkerVersion(raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.reason).toBe('missing');
    }

    for (const raw of [
      ' 2.2.0',
      '2.2.0 ',
      'v2.2.0',
      '2.2',
      '2.2.0.0',
      '2.2.0-beta.1',
      '2.2.0+build',
      '02.2.0',
      '2.02.0',
      'a.b.c',
      2.2,
      {},
      ['2.2.0'],
      `${'1'.repeat(65)}`,
      `2.2.0${'x'.repeat(60)}`,
    ]) {
      const parsed = parseWorkerVersion(raw);
      expect(parsed.ok, `expected malformed for ${JSON.stringify(raw)}`).toBe(false);
      if (!parsed.ok) expect(parsed.reason).toBe('malformed');
    }
  });
});

describe('isSupportedWorkerVersion', () => {
  it('T-V1: >=2.2.0 且 major=2 的版本被接受', () => {
    for (const version of ['2.2.0', '2.2.1', '2.10.0', '2.100.0']) {
      const result = isSupportedWorkerVersion(version);
      expect(result.supported, version).toBe(true);
      expect(result.reason).toBe('supported');
      expect(result.parsed).toMatchObject({ ok: true, raw: version });
    }
  });

  it('T-V2: 低于最低版本的版本被拒绝（含自定义 minimum 生效）', () => {
    for (const version of ['2.1.9', '2.1.0', '2.0.0']) {
      expect(isSupportedWorkerVersion(version).supported, version).toBe(false);
      expect(isSupportedWorkerVersion(version).reason).toBe('below-minimum');
    }

    expect(isSupportedWorkerVersion('2.5.0', '2.10.0')).toMatchObject({
      supported: false,
      reason: 'below-minimum',
    });
    expect(isSupportedWorkerVersion('2.10.0', '2.10.0').supported).toBe(true);
  });

  it('T-V3: major 不在兼容范围时被拒绝（含自定义 supportedMajor 生效）', () => {
    for (const version of ['3.0.0', '1.2.3', '0.9.9']) {
      expect(isSupportedWorkerVersion(version)).toMatchObject({
        supported: false,
        reason: 'unsupported-major',
      });
    }

    expect(isSupportedWorkerVersion('3.2.0', '2.2.0', 3).supported).toBe(true);
    expect(isSupportedWorkerVersion('2.2.0', '2.2.0', 3)).toMatchObject({
      supported: false,
      reason: 'unsupported-major',
    });
  });

  it('T-V4b: 缺失/非法版本被拒绝且 reason 可区分', () => {
    expect(isSupportedWorkerVersion(undefined)).toMatchObject({
      supported: false,
      reason: 'missing',
    });
    expect(isSupportedWorkerVersion('')).toMatchObject({ supported: false, reason: 'missing' });
    expect(isSupportedWorkerVersion('x.y.z')).toMatchObject({
      supported: false,
      reason: 'malformed',
    });
    expect(isSupportedWorkerVersion(' 2.2.0')).toMatchObject({
      supported: false,
      reason: 'malformed',
    });
  });
});

describe('isSupportedHarnessWorkerVersion', () => {
  it('T-CC9: harness 门禁为 >=2.17.1 且 major=2（不影响普通容器）', () => {
    for (const version of ['2.4.9', '2.2.0', '2.1.0', '2.10.0', '2.11.0', '2.12.1', '2.13.0', '2.17.0']) {
      expect(isSupportedHarnessWorkerVersion(version).supported, version).toBe(false);
      expect(isSupportedHarnessWorkerVersion(version).reason).toBe('below-minimum');
    }
    for (const version of ['2.17.1', '2.17.2', '2.18.0']) {
      expect(isSupportedHarnessWorkerVersion(version).supported, version).toBe(true);
    }
    expect(isSupportedHarnessWorkerVersion('3.0.0')).toMatchObject({
      supported: false,
      reason: 'unsupported-major',
    });
    expect(isSupportedHarnessWorkerVersion(undefined)).toMatchObject({
      supported: false,
      reason: 'missing',
    });
    // 普通容器门禁不被上调
    expect(isSupportedWorkerVersion('2.2.0').supported).toBe(true);
  });
});

describe('maxWorkerVersion (C-4)', () => {
  it('取常量与请求值的较大者（数字段比较，非字典序）', () => {
    expect(maxWorkerVersion('2.1.0', '2.5.0')).toBe('2.5.0');
    expect(maxWorkerVersion('2.5.0', '2.5.0')).toBe('2.5.0');
    expect(maxWorkerVersion('2.10.0', '2.5.0')).toBe('2.10.0');
    expect(maxWorkerVersion('2.5.0', '2.10.0')).toBe('2.10.0');
    expect(maxWorkerVersion('2.10.0', '2.9.0')).toBe('2.10.0');
    // 非法输入回退到合法一侧
    expect(maxWorkerVersion('bad', '2.5.0')).toBe('2.5.0');
    expect(maxWorkerVersion('2.10.0', 'bad')).toBe('2.10.0');
    expect(maxWorkerVersion('bad', 'bad')).toBe(MIN_HARNESS_WORKER_VERSION);
  });
});

describe('supportsHarnessModelPush（运行期模型下发短路）', () => {
  it('仅做版本比较：2.19.9 → 否，2.20.0/2.20.1/3.0.0 → 是，不可得/畸形 → 不短路', () => {
    expect(MIN_HARNESS_MODELS_WORKER_VERSION).toBe('2.20.0');
    expect(supportsHarnessModelPush('2.19.9')).toBe(false);
    expect(supportsHarnessModelPush('2.20.0')).toBe(true);
    expect(supportsHarnessModelPush('2.20.1')).toBe(true);
    expect(supportsHarnessModelPush('2.99.0')).toBe(true);
    // 未来 major 仍具备该能力：不能复用注册门禁的 major 限制
    expect(supportsHarnessModelPush('3.0.0')).toBe(true);
    expect(supportsHarnessModelPush(undefined)).toBe(true);
    expect(supportsHarnessModelPush(null)).toBe(true);
    expect(supportsHarnessModelPush('')).toBe(true);
    expect(supportsHarnessModelPush('2.20')).toBe(true);
    expect(supportsHarnessModelPush('v2.20.0')).toBe(true);
    expect(supportsHarnessModelPush(220)).toBe(true);
  });
});

describe('sanitizeVersionForLog', () => {
  it('T-V5: 去除控制字符、截断到 64，缺失/非法回退 unknown', () => {
    expect(sanitizeVersionForLog('2.2.0')).toBe('2.2.0');
    expect(sanitizeVersionForLog('2.1.0\u0000')).toBe('2.1.0');
    expect(sanitizeVersionForLog('2.1.0\nINJECTED\tlog')).toBe('2.1.0INJECTEDlog');
    expect(sanitizeVersionForLog('a'.repeat(100))).toHaveLength(64);
    expect(sanitizeVersionForLog(undefined)).toBe('unknown');
    expect(sanitizeVersionForLog(null)).toBe('unknown');
    expect(sanitizeVersionForLog('')).toBe('unknown');
    expect(sanitizeVersionForLog({})).toBe('unknown');
    expect(sanitizeVersionForLog('\u0001\u0002')).toBe('unknown');
  });
});

describe('MIN_UPGRADE_WORKER_VERSION（T-UPG-V，契约 §3.4 / A.2.14）', () => {
  it('T-UPG-V1: 常量 2.20.0；2.20.0 通过、2.19.0 拒绝', () => {
    expect(MIN_UPGRADE_WORKER_VERSION).toBe('2.20.0');
    expect(isSupportedWorkerVersion('2.20.0', MIN_UPGRADE_WORKER_VERSION).supported).toBe(true);
    expect(isSupportedWorkerVersion('2.21.0', MIN_UPGRADE_WORKER_VERSION).supported).toBe(true);
    expect(isSupportedWorkerVersion('2.19.0', MIN_UPGRADE_WORKER_VERSION).supported).toBe(false);
    expect(isSupportedWorkerVersion(undefined, MIN_UPGRADE_WORKER_VERSION).supported).toBe(false);
  });

  it('T-UPG-V2: 防漂移——当前 agent-gear 版本必须满足升级门禁常量（不得低于常量）', () => {
    // 跨包不可 import：读同仓 package.json 字面量比对。门禁常量是「可接收升级事件」的下限，
    // 发版后当前包版本只会 >= 该常量（不强制常量随每次补丁发版提升，避免无谓收紧门禁）。
    const pkgPath = new URL('../../../../packages/agent-controller/package.json', import.meta.url);
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };
    expect(isSupportedWorkerVersion(pkg.version, MIN_UPGRADE_WORKER_VERSION).supported).toBe(true);
  });
});
