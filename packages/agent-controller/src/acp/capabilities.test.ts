import { describe, it, expect } from 'vitest';
import {
  CLIENT_CAPABILITIES,
  FEATURE_IDS,
  extractV1Capabilities,
  extractV2Capabilities,
  normalizeCapabilities,
  RAW_SNAPSHOT_MAX_BYTES,
  type AgentCapabilitySnapshot,
} from './capabilities.js';
import opencodeFixture from './__fixtures__/opencode-2.0.31-capabilities.json' with { type: 'json' };

type Fixture = {
  protocolVersion: number;
  agentCapabilities: Record<string, unknown>;
  authMethods: unknown[];
  agentInfo: { name: string; version: string };
};

const fixture = opencodeFixture as Fixture;

const MODEL_CONFIG = [
  { id: 'model', type: 'select', category: 'model' },
  { id: 'mode', type: 'select', category: 'mode' },
];

function normalizeWith(overrides: {
  protocolVersion?: number;
  agentCapabilities?: unknown;
  authMethods?: unknown;
  clientCapabilities?: unknown;
  configOptions?: Array<{ id: string; type: string; category?: string | null }>;
  modes?: Array<{ id: string; name: string }>;
} = {}): AgentCapabilitySnapshot {
  return normalizeCapabilities({
    protocolVersion: overrides.protocolVersion ?? fixture.protocolVersion,
    agentInfo: fixture.agentInfo,
    agentCapabilities: overrides.agentCapabilities === undefined
      ? fixture.agentCapabilities
      : overrides.agentCapabilities,
    authMethods: overrides.authMethods === undefined ? fixture.authMethods : overrides.authMethods,
    clientCapabilities: overrides.clientCapabilities === undefined
      ? CLIENT_CAPABILITIES
      : overrides.clientCapabilities,
    configOptions: overrides.configOptions ?? MODEL_CONFIG,
    modes: overrides.modes ?? [],
  });
}

function statusOf(snapshot: AgentCapabilitySnapshot, id: string) {
  return snapshot.features.find((f) => f.id === id);
}

describe('normalizeCapabilities', () => {
  it('T-C1: OpenCode 2.0.31 fixture 全量归一化', () => {
    const snapshot = normalizeWith();
    const fixtureFeatures = fixture.agentCapabilities as {
      promptCapabilities: { image: boolean };
      sessionCapabilities: Record<string, unknown>;
    };
    expect(fixtureFeatures.promptCapabilities.image).toBe(true);
    expect(fixtureFeatures.sessionCapabilities.fork).toEqual({});

    expect(snapshot.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);

    for (const id of ['session.load', 'session.resume', 'session.close', 'session.list', 'session.delete']) {
      expect(statusOf(snapshot, id)?.status).toBe('supported');
    }
    expect(statusOf(snapshot, 'prompt.image')?.status).toBe('supported');
    expect(statusOf(snapshot, 'prompt.embeddedContext')?.status).toBe('partial');
    expect(statusOf(snapshot, 'prompt.audio')?.status).toBe('unsupported');
    expect(statusOf(snapshot, 'session.fork')?.status).toBe('supported');
    expect(statusOf(snapshot, 'session.additionalDirectories')?.status).toBe('supported');
    expect(statusOf(snapshot, 'config.model')?.status).toBe('supported');
    expect(statusOf(snapshot, 'config.mode')?.status).toBe('supported');
    expect(statusOf(snapshot, 'mcp.http')?.status).toBe('supported');
    expect(statusOf(snapshot, 'mcp.sse')?.status).toBe('unsupported');
    expect(statusOf(snapshot, 'commands')?.status).toBe('partial');
    expect(statusOf(snapshot, 'elicitation.form')?.status).toBe('supported');
    expect(statusOf(snapshot, 'elicitation.url')?.status).toBe('supported');
  });

  it('T-C2: agentCapabilities 为 null（旧 Agent）时仍返回全集，声明类全部 unsupported', () => {
    const snapshot = normalizeWith({ agentCapabilities: null, authMethods: [], configOptions: [], modes: [] });

    expect(snapshot.features).toHaveLength(FEATURE_IDS.length);
    for (const id of [
      'session.load',
      'session.resume',
      'session.close',
      'session.list',
      'session.delete',
      'session.fork',
      'session.additionalDirectories',
      'prompt.image',
      'prompt.audio',
      'prompt.embeddedContext',
      'auth.login',
      'auth.logout',
      'mcp.http',
      'mcp.sse',
      'config.model',
      'config.mode',
    ]) {
      const feature = statusOf(snapshot, id);
      expect(feature?.status, id).toBe('unsupported');
      expect(feature?.detail, id).toMatch(/^未声明 /);
    }
    // 本端声明的能力仍为 supported
    expect(statusOf(snapshot, 'elicitation.form')?.status).toBe('supported');
    expect(statusOf(snapshot, 'elicitation.url')?.status).toBe('supported');
    expect(statusOf(snapshot, 'config.boolean')?.status).toBe('supported');
  });

  it('T-C3: {} 与 false 区分', () => {
    const snapshot = normalizeWith({
      agentCapabilities: { sessionCapabilities: { resume: {}, close: false } },
    });

    expect(statusOf(snapshot, 'session.resume')?.status).toBe('supported');
    expect(statusOf(snapshot, 'session.close')?.status).toBe('unsupported');
    expect(statusOf(snapshot, 'session.close')?.detail).toContain('sessionCapabilities.close');
  });

  it('T-C4: authMethods 非空时 auth.login=partial，auth.logout=unsupported', () => {
    const snapshot = normalizeWith({
      authMethods: [{ id: 'login' }],
      agentCapabilities: {},
    });

    expect(statusOf(snapshot, 'auth.login')?.status).toBe('partial');
    expect(statusOf(snapshot, 'auth.login')?.detail).toContain('平台');
    expect(statusOf(snapshot, 'auth.logout')?.status).toBe('unsupported');
    expect(statusOf(snapshot, 'auth.logout')?.detail).toMatch(/^未声明 /);
  });

  it('T-C5: 无 mode 配置项但 modes[] 非空时 config.mode=supported', () => {
    const snapshot = normalizeWith({
      configOptions: [{ id: 'model', type: 'select', category: 'model' }],
      modes: [{ id: 'build', name: 'Build' }],
    });

    expect(statusOf(snapshot, 'config.mode')?.status).toBe('supported');
  });

  it('T-C6: _meta 扩展键原样进入 raw，不产生 feature', () => {
    const snapshot = normalizeWith();

    expect(snapshot.features).toHaveLength(FEATURE_IDS.length);
    expect(snapshot.features.some((f) => f.id.includes('_meta'))).toBe(false);
    expect((snapshot.raw.agentCapabilities as { _meta?: unknown })._meta).toEqual({
      'opencode/child-session-updates': true,
    });
  });

  it('T-C7: raw 保真（三份声明与入参深相等）', () => {
    const snapshot = normalizeWith();

    expect(snapshot.raw.agentCapabilities).toEqual(fixture.agentCapabilities);
    expect(snapshot.raw.authMethods).toEqual(fixture.authMethods);
    // 显式值断言（非自引用常量），防止常量被改空后测试恒绿
    expect(snapshot.raw.clientCapabilities).toEqual({
      session: {
        configOptions: { boolean: {} },
        notices: {},
        compaction: {},
      },
      plan: {},
      elicitation: { form: {}, url: {} },
      subagents: {},
    });
    expect(snapshot.protocolVersion).toBe(1);
    expect(snapshot.agentInfo).toEqual({ name: 'OpenCode', version: '2.0.31' });
  });

  it('T-C9: 超限 raw 只保留截断摘要，不原样外露', () => {
    const hugeKey = 'x'.repeat(64);
    const huge = { [hugeKey]: 'y'.repeat(RAW_SNAPSHOT_MAX_BYTES * 2) };
    const snapshot = normalizeCapabilities({
      protocolVersion: 1,
      agentInfo: { name: 'A', version: null },
      agentCapabilities: huge,
      authMethods: [],
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: [],
      modes: [],
    });

    const raw = snapshot.raw.agentCapabilities as { truncated?: boolean; originalBytes?: number; preview?: string };
    expect(raw).toMatchObject({ truncated: true });
    expect(raw.originalBytes).toBeGreaterThan(RAW_SNAPSHOT_MAX_BYTES);
    expect(raw.preview?.length).toBeLessThanOrEqual(512);
    // 超限时不得保留原文键
    expect(raw).not.toHaveProperty(hugeKey);
  });

  it('T-C8: detail 文案（unsupported 以「未声明 <字段>」开头；partial 含「平台」）', () => {
    const snapshot = normalizeWith();

    for (const feature of snapshot.features) {
      if (feature.status === 'unsupported') {
        expect(feature.detail, feature.id).toMatch(/^未声明 /);
      }
      if (feature.status === 'partial') {
        expect(feature.detail, feature.id).toContain('平台');
      }
    }
  });

  it('T-C9: extractV2Capabilities 映射 v2 capabilities（含 baseline session={} 语义）并保留 protocolVersion=2', () => {
    const snapshot = extractV2Capabilities({
      protocolVersion: 2,
      agentInfo: { name: 'v2-agent', version: '2.1.0' },
      agentCapabilities: {
        session: {
          prompt: { image: true, embeddedContext: true },
          mcp: { http: true },
          delete: {},
          additionalDirectories: {},
        },
        auth: { logout: {} },
      },
      authMethods: [{ id: 'oauth', type: 'agent' }],
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: MODEL_CONFIG,
      modes: [],
    });

    expect(snapshot.protocolVersion).toBe(2);
    expect(snapshot.agentInfo).toEqual({ name: 'v2-agent', version: '2.1.0' });
    expect(snapshot.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);

    expect(statusOf(snapshot, 'session.load')?.status).toBe('unsupported');
    expect(statusOf(snapshot, 'session.resume')?.status).toBe('supported');
    expect(statusOf(snapshot, 'session.close')?.status).toBe('supported');
    expect(statusOf(snapshot, 'session.list')?.status).toBe('supported');
    expect(statusOf(snapshot, 'session.delete')?.status).toBe('supported');
    expect(statusOf(snapshot, 'session.additionalDirectories')?.status).toBe('supported');
    expect(statusOf(snapshot, 'prompt.image')?.status).toBe('supported');
    expect(statusOf(snapshot, 'prompt.embeddedContext')?.status).toBe('partial');
    expect(statusOf(snapshot, 'prompt.audio')?.status).toBe('unsupported');
    expect(statusOf(snapshot, 'mcp.http')?.status).toBe('supported');
    expect(statusOf(snapshot, 'auth.login')?.status).toBe('partial');
    expect(statusOf(snapshot, 'auth.logout')?.status).toBe('partial');
  });

  it('T-C10: extractV1Capabilities 与 normalizeCapabilities(v1) 结果一致', () => {
    const input = {
      protocolVersion: 1,
      agentInfo: fixture.agentInfo,
      agentCapabilities: fixture.agentCapabilities,
      authMethods: fixture.authMethods,
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: MODEL_CONFIG,
      modes: [],
    };
    expect(extractV1Capabilities(input)).toEqual(normalizeCapabilities(input));
  });

  it('T-SAGC1: 能力矩阵 26 项且 FEATURE_IDS 末位为 terminal.stream', () => {
    expect(FEATURE_IDS).toHaveLength(26);
    expect(FEATURE_IDS[24]).toBe('subagents.native');
    expect(FEATURE_IDS[25]).toBe('terminal.stream');
    const snapshot = normalizeWith();
    expect(snapshot.features).toHaveLength(26);
    expect(snapshot.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);
  });

  it('T-SAGC2: v1 声明 agentCapabilities.subagents 非空→supported；空/未声明→unsupported', () => {
    const declared = normalizeWith({
      protocolVersion: 1,
      agentCapabilities: { subagents: {} },
    });
    expect(statusOf(declared, 'subagents.native')?.status).toBe('supported');

    const undeclared = normalizeWith({ protocolVersion: 1, agentCapabilities: {} });
    expect(statusOf(undeclared, 'subagents.native')?.status).toBe('unsupported');

    const nullDeclared = normalizeWith({ protocolVersion: 1, agentCapabilities: { subagents: null } });
    expect(statusOf(nullDeclared, 'subagents.native')?.status).toBe('unsupported');
  });

  it('T-SAGC3: v2 baseline 恒 supported；CLIENT_CAPABILITIES 声明 subagents 且出现在 initialize raw', () => {
    const snapshot = normalizeWith({ protocolVersion: 2, agentCapabilities: {} });
    expect(statusOf(snapshot, 'subagents.native')?.status).toBe('supported');
    expect(CLIENT_CAPABILITIES).toHaveProperty('subagents');
    expect((snapshot.raw.clientCapabilities as Record<string, unknown>).subagents).toEqual({});
  });
});

describe('会话体验增强能力门控（T-SXPCAP1~4）', () => {
  const enhancedV1Caps = {
    sessionCapabilities: {
      fork: {},
      title: {},
      systemPrompt: {},
    },
  };

  it('T-SXPCAP1: FEATURE_IDS 26 项、session.fork 平台支持翻转为 supported、无平台限制条目', () => {
    expect(FEATURE_IDS).toHaveLength(26);
    expect(FEATURE_IDS).toContain('session.setTitle');
    expect(FEATURE_IDS).toContain('session.systemPrompt');
    expect(FEATURE_IDS.indexOf('session.setTitle')).toBeLessThan(
      FEATURE_IDS.indexOf('session.systemPrompt'),
    );

    const snapshot = normalizeWith({ agentCapabilities: enhancedV1Caps });
    expect(snapshot.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);
    expect(statusOf(snapshot, 'session.fork')).toEqual({ id: 'session.fork', status: 'supported', detail: null });
    expect(statusOf(snapshot, 'session.fork')?.detail ?? '').not.toContain('平台暂未提供入口');
  });

  it('T-SXPCAP2: v1 title/systemPrompt 声明判定（`{}` 即 supported，缺声明 unsupported）', () => {
    const declared = normalizeWith({ agentCapabilities: enhancedV1Caps });
    expect(statusOf(declared, 'session.setTitle')?.status).toBe('supported');
    expect(statusOf(declared, 'session.systemPrompt')?.status).toBe('supported');

    const missing = normalizeWith({ agentCapabilities: { sessionCapabilities: {} } });
    expect(statusOf(missing, 'session.setTitle')?.status).toBe('unsupported');
    expect(statusOf(missing, 'session.setTitle')?.detail).toContain(
      'agentCapabilities.sessionCapabilities.title',
    );
    expect(statusOf(missing, 'session.systemPrompt')?.status).toBe('unsupported');
    expect(statusOf(missing, 'session.systemPrompt')?.detail).toContain(
      'agentCapabilities.sessionCapabilities.systemPrompt',
    );
  });

  it('T-SXPCAP3: v2 title/systemPrompt 与 v1 双栈等价', () => {
    const v2 = extractV2Capabilities({
      protocolVersion: 2,
      agentInfo: null,
      agentCapabilities: { session: { fork: {}, title: {}, systemPrompt: {} } },
      authMethods: [],
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: [],
      modes: [],
    });
    expect(statusOf(v2, 'session.fork')?.status).toBe('supported');
    expect(statusOf(v2, 'session.setTitle')?.status).toBe('supported');
    expect(statusOf(v2, 'session.systemPrompt')?.status).toBe('supported');

    const v2Missing = extractV2Capabilities({
      protocolVersion: 2,
      agentInfo: null,
      agentCapabilities: { session: {} },
      authMethods: [],
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: [],
      modes: [],
    });
    expect(statusOf(v2Missing, 'session.setTitle')?.status).toBe('unsupported');
    expect(statusOf(v2Missing, 'session.systemPrompt')?.status).toBe('unsupported');
  });

  it('T-SXPCAP4: v1 客户端能力宣告扩展 plan/notices/compaction，v2 不需要额外声明', () => {
    expect(CLIENT_CAPABILITIES).toMatchObject({
      plan: {},
      session: {
        configOptions: { boolean: {} },
        notices: {},
        compaction: {},
      },
    });
    // v2 适配器携带同一常量不应报错（形状容错）
    const v2 = extractV2Capabilities({
      protocolVersion: 2,
      agentInfo: null,
      agentCapabilities: {},
      authMethods: [],
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: [],
      modes: [],
    });
    expect(v2.features).toHaveLength(26);
  });
});

describe('terminal.stream 能力归一化（T-TSC1/T-TSC2）', () => {
  it('v2 baseline → supported，且快照含 26 项', () => {
    const snapshot = normalizeCapabilities({
      protocolVersion: 2,
      agentInfo: fixture.agentInfo,
      agentCapabilities: { session: { prompt: { image: true } } },
      authMethods: fixture.authMethods,
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: MODEL_CONFIG,
      modes: [],
    });
    expect(statusOf(snapshot, 'terminal.stream')?.status).toBe('supported');
    expect(snapshot.features).toHaveLength(26);
  });

  it('v1 → unsupported', () => {
    const snapshot = normalizeCapabilities({
      protocolVersion: 1,
      agentInfo: fixture.agentInfo,
      agentCapabilities: fixture.agentCapabilities,
      authMethods: fixture.authMethods,
      clientCapabilities: CLIENT_CAPABILITIES,
      configOptions: MODEL_CONFIG,
      modes: [],
    });
    expect(statusOf(snapshot, 'terminal.stream')?.status).toBe('unsupported');
  });
});

describe('prompt.midRunInject 预留能力位（T-PQC1/T-PQC2）', () => {
  const build = (protocolVersion: 1 | 2) => normalizeCapabilities({
    protocolVersion,
    agentInfo: fixture.agentInfo,
    agentCapabilities: {},
    authMethods: fixture.authMethods,
    clientCapabilities: CLIENT_CAPABILITIES,
    configOptions: MODEL_CONFIG,
    modes: [],
  });

  it('T-PQC1: 26 项且 prompt.midRunInject 落位 prompt.* 分组尾部、v1/v2 恒 unsupported', () => {
    expect(FEATURE_IDS).toHaveLength(26);
    expect(FEATURE_IDS.indexOf('prompt.midRunInject')).toBe(
      FEATURE_IDS.indexOf('prompt.embeddedContext') + 1,
    );
    for (const version of [1, 2] as const) {
      const snapshot = build(version);
      expect(snapshot.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);
      expect(statusOf(snapshot, 'prompt.midRunInject')?.status).toBe('unsupported');
    }
  });

  it('T-PQC2: 快照顺序恒等于 FEATURE_IDS（长度自适应）', () => {
    const snapshot = build(2);
    expect(snapshot.features).toHaveLength(FEATURE_IDS.length);
    expect(snapshot.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);
  });
});
