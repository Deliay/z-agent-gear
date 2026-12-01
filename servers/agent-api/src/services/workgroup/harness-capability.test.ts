import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../session.js', () => ({
  sessionService: {
    getAcpServerOptions: vi.fn(async () => ({
      modes: [],
      models: [],
      currentModeId: null,
      currentModelId: null,
      probedAt: null,
    })),
  },
}));

vi.mock('../workflow/capability.js', () => ({
  getAvailableServerTypes: vi.fn(async () => ['opencode']),
}));

const { sessionService } = await import('../session.js');
const { getAvailableServerTypes } = await import('../workflow/capability.js');
const {
  validateMemberAgentConfig,
  resolveMemberAgentConfig,
  listAvailableHarnesses,
  getHarnessOptions,
} = await import('./harness-capability.js');
const { WorkgroupError } = await import('./errors.js');

const CONTROLLER_ID = '507f1f77bcf86cd799439013';
const USER_ID = '507f1f77bcf86cd799439011';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAvailableServerTypes).mockResolvedValue(['opencode', 'kimi_code']);
  vi.mocked(sessionService.getAcpServerOptions).mockResolvedValue({
    modes: [
      { id: 'build', name: 'Build' },
      { id: 'plan', name: 'Plan', description: '规划' },
    ],
    models: [
      { id: 'mimo', name: 'MiMo' },
      { id: 'gpt', name: 'GPT', provider: 'openai' },
    ],
    currentModeId: 'build',
    currentModelId: 'mimo',
    probedAt: '2026-11-30T00:00:00.000Z',
  });
});

describe('validateMemberAgentConfig（T-WGH1~4 纯函数）', () => {
  const available = {
    harnesses: ['opencode', 'kimi_code'],
    modes: ['build', 'plan'],
    models: ['mimo', 'gpt'],
  };

  it('三项全不传 → null（完整继承组默认）', () => {
    expect(validateMemberAgentConfig({}, available)).toBeNull();
    expect(
      validateMemberAgentConfig({ acpServerType: null, modeId: null, modelId: null }, available),
    ).toBeNull();
  });

  it('只传部分 → INVALID_PARAMS，且不返回快照', () => {
    for (const input of [
      { acpServerType: 'opencode' },
      { acpServerType: 'opencode', modeId: '' },
      { modeId: '', modelId: '' },
      { acpServerType: 'opencode', modelId: '' },
    ]) {
      expect(() => validateMemberAgentConfig(input, available)).toThrowError(
        /三项需一并指定或全部不指定/,
      );
    }
  });

  it('harness 不在可用清单 → HARNESS_NOT_AVAILABLE + availableHarnesses', () => {
    try {
      validateMemberAgentConfig(
        { acpServerType: 'nope', modeId: '', modelId: '' },
        available,
      );
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkgroupError);
      expect((err as InstanceType<typeof WorkgroupError>).code).toBe('HARNESS_NOT_AVAILABLE');
      expect((err as InstanceType<typeof WorkgroupError>).details).toEqual({
        availableHarnesses: ['opencode', 'kimi_code'],
      });
    }
  });

  it('mode/model 未命中 → MODE_NOT_AVAILABLE / MODEL_NOT_AVAILABLE', () => {
    expect(() =>
      validateMemberAgentConfig(
        { acpServerType: 'opencode', modeId: 'nope', modelId: '' },
        available,
      ),
    ).toThrowError(/MODE|模式/);
    expect(() =>
      validateMemberAgentConfig(
        { acpServerType: 'opencode', modeId: '', modelId: 'nope' },
        available,
      ),
    ).toThrowError(/模型/);
  });

  it('清单为空时跳过 mode/model 命中校验；空串恒合法', () => {
    expect(
      validateMemberAgentConfig(
        { acpServerType: 'opencode', modeId: 'anything', modelId: 'whatever' },
        { harnesses: ['opencode'], modes: [], models: [] },
      ),
    ).toEqual({ acpServerType: 'opencode', modeId: 'anything', modelId: 'whatever' });
    expect(
      validateMemberAgentConfig(
        { acpServerType: 'opencode', modeId: '', modelId: '' },
        available,
      ),
    ).toEqual({ acpServerType: 'opencode', modeId: '', modelId: '' });
  });
});

describe('编排检索适配（T-WGH1/2/3/5）', () => {
  it('listAvailableHarnesses 映射展示名', async () => {
    await expect(listAvailableHarnesses(USER_ID, CONTROLLER_ID)).resolves.toEqual([
      { id: 'opencode', label: 'OpenCode' },
      { id: 'kimi_code', label: 'Kimi Code' },
    ]);
  });

  it('探测失败 → HARNESS_OPTIONS_UNAVAILABLE（可重试，不返回空列表）', async () => {
    vi.mocked(getAvailableServerTypes).mockRejectedValueOnce(new Error('controller offline'));
    await expect(listAvailableHarnesses(USER_ID, CONTROLLER_ID)).rejects.toMatchObject({
      code: 'HARNESS_OPTIONS_UNAVAILABLE',
    });
  });

  it('getHarnessOptions 返回清单与默认值', async () => {
    await expect(getHarnessOptions(USER_ID, CONTROLLER_ID, 'opencode')).resolves.toEqual({
      harness: 'opencode',
      modes: [
        { id: 'build', name: 'Build' },
        { id: 'plan', name: 'Plan', description: '规划' },
      ],
      models: [
        { id: 'mimo', name: 'MiMo' },
        { id: 'gpt', name: 'GPT', provider: 'openai' },
      ],
      defaultModeId: 'build',
      defaultModelId: 'mimo',
    });
  });

  it('getHarnessOptions 未知 harness → HARNESS_NOT_AVAILABLE + availableHarnesses', async () => {
    await expect(getHarnessOptions(USER_ID, CONTROLLER_ID, 'nope')).rejects.toMatchObject({
      code: 'HARNESS_NOT_AVAILABLE',
      details: { availableHarnesses: ['opencode', 'kimi_code'] },
    });
  });

  it('选项探测超时（probedAt=null）→ HARNESS_OPTIONS_UNAVAILABLE', async () => {
    vi.mocked(sessionService.getAcpServerOptions).mockResolvedValueOnce({
      modes: [],
      models: [],
      currentModeId: null,
      currentModelId: null,
      probedAt: null,
    });
    await expect(getHarnessOptions(USER_ID, CONTROLLER_ID, 'opencode')).rejects.toMatchObject({
      code: 'HARNESS_OPTIONS_UNAVAILABLE',
    });
  });
});

describe('resolveMemberAgentConfig（落库前校验，D-B7）', () => {
  it('全不传不触发探测', async () => {
    await expect(
      resolveMemberAgentConfig(USER_ID, CONTROLLER_ID, {}),
    ).resolves.toBeNull();
    expect(getAvailableServerTypes).not.toHaveBeenCalled();
  });

  it('只传部分先于探测拒绝', async () => {
    await expect(
      resolveMemberAgentConfig(USER_ID, CONTROLLER_ID, { acpServerType: 'opencode' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(getAvailableServerTypes).not.toHaveBeenCalled();
  });

  it('命中清单返回快照；探测失败时跳过 mode/model 校验', async () => {
    await expect(
      resolveMemberAgentConfig(USER_ID, CONTROLLER_ID, {
        acpServerType: 'opencode',
        modeId: 'build',
        modelId: 'mimo',
      }),
    ).resolves.toEqual({ acpServerType: 'opencode', modeId: 'build', modelId: 'mimo' });

    vi.mocked(sessionService.getAcpServerOptions).mockRejectedValueOnce(new Error('timeout'));
    await expect(
      resolveMemberAgentConfig(USER_ID, CONTROLLER_ID, {
        acpServerType: 'opencode',
        modeId: 'unknown',
        modelId: 'unknown',
      }),
    ).resolves.toEqual({
      acpServerType: 'opencode',
      modeId: 'unknown',
      modelId: 'unknown',
    });
  });
});
