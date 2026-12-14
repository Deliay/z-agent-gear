import { describe, expect, it } from 'vitest';
import {
  MODEL_SWITCH_STEPS,
  MODEL_SWITCH_STEP_LABELS,
  SWITCH_MODEL_FALLBACK_ERROR,
  extractWorkgroupError,
  initialSwitchStep,
  modelSwitchStepStates,
  parseAvailableModes,
  parseAvailableModels,
  switchFailureStage,
} from '../workgroup-model-switch';

function apolloError(
  message: string,
  extensions?: Record<string, unknown>,
): Error {
  return Object.assign(new Error(message), {
    graphQLErrors: [{ message, extensions }],
  });
}

describe('工作组成员更换模型三阶段词表（#762 / T-WGWEB12）', () => {
  it('三阶段顺序与中文标签唯一来源', () => {
    expect(MODEL_SWITCH_STEPS).toEqual(['stop', 'switch', 'continue']);
    expect(MODEL_SWITCH_STEP_LABELS).toEqual({
      stop: '停止中',
      switch: '切换模型',
      continue: '继续对话',
    });
  });

  it('起始步骤随成员运行态：执行中从「停止中」开始，空闲直接从「切换模型」开始', () => {
    expect(initialSwitchStep('running')).toBe('stop');
    expect(initialSwitchStep('idling')).toBe('switch');
    expect(initialSwitchStep(null)).toBe('switch');
    expect(initialSwitchStep(undefined)).toBe('switch');
    expect(initialSwitchStep('connecting')).toBe('switch');
  });

  it('步骤状态：起始前步骤完成、起始步骤进行中；失败步骤标红且保留前置完成态', () => {
    expect(modelSwitchStepStates('stop', null)).toEqual({
      stop: 'active',
      switch: 'pending',
      continue: 'pending',
    });
    expect(modelSwitchStepStates('switch', null)).toEqual({
      stop: 'done',
      switch: 'active',
      continue: 'pending',
    });
    expect(modelSwitchStepStates('stop', 'switch')).toEqual({
      stop: 'done',
      switch: 'failed',
      continue: 'pending',
    });
    expect(modelSwitchStepStates('switch', 'continue')).toEqual({
      stop: 'done',
      switch: 'done',
      continue: 'failed',
    });
    expect(modelSwitchStepStates('stop', null, true)).toEqual({
      stop: 'done',
      switch: 'done',
      continue: 'done',
    });
  });

  it('失败步骤由 extensions.code 映射（禁止解析中文文案）', () => {
    expect(switchFailureStage('SESSION_STOP_TIMEOUT')).toBe('stop');
    expect(switchFailureStage('MODEL_NOT_AVAILABLE')).toBe('switch');
    expect(switchFailureStage('MODE_NOT_AVAILABLE')).toBe('switch');
    expect(switchFailureStage('HARNESS_OPTIONS_UNAVAILABLE')).toBe('switch');
    expect(switchFailureStage('CONTINUE_PROMPT_FAILED')).toBe('continue');
    expect(switchFailureStage('INVALID_PARAMS')).toBe('switch');
    expect(switchFailureStage('INVALID_STATE')).toBe('switch');
    expect(switchFailureStage(null)).toBe('switch');
  });
});

describe('extractWorkgroupError（#762 / T-WGWEB13）', () => {
  it('读取 Apollo graphQLErrors 逐字 message、extensions.code 与 details', () => {
    const details = {
      availableModels: [{ id: 'gpt-5', name: 'GPT-5' }],
    };
    const info = extractWorkgroupError(
      apolloError('目标模型不在可选清单', {
        code: 'MODEL_NOT_AVAILABLE',
        details,
      }),
    );

    expect(info.message).toBe('目标模型不在可选清单');
    expect(info.code).toBe('MODEL_NOT_AVAILABLE');
    expect(info.details).toEqual(details);
  });

  it('无 extensions 的 GraphQL 错误回退 message 且 code 为 null', () => {
    const info = extractWorkgroupError(apolloError('会话不可写'));
    expect(info).toEqual({ message: '会话不可写', code: null, details: null });
  });

  it('普通 Error 透传 message，非 Error 使用统一兜底文案', () => {
    expect(extractWorkgroupError(new Error('network down'))).toEqual({
      message: 'network down',
      code: null,
      details: null,
    });
    expect(extractWorkgroupError('boom')).toEqual({
      message: SWITCH_MODEL_FALLBACK_ERROR,
      code: null,
      details: null,
    });
  });
});

describe('extensions.details 权威清单解析（#762 / T-WGWEB14d-f）', () => {
  it('availableModels 合法条目映射为选项，非法条目忽略', () => {
    expect(
      parseAvailableModels({
        availableModels: [
          { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
          { id: 'no-name' },
          { name: 'no-id' },
          'not-an-object',
          { id: 'claude-opus-4', name: 'Claude Opus 4' },
        ],
      }),
    ).toEqual([
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
      { id: 'claude-opus-4', name: 'Claude Opus 4', provider: null },
    ]);
  });

  it('availableModes 合法条目映射为选项，description 缺省为 null', () => {
    expect(
      parseAvailableModes({
        availableModes: [
          { id: 'build', name: 'Build', description: '实现模式' },
          { id: 'review', name: 'Review' },
          { id: '', name: '空 id' },
        ],
      }),
    ).toEqual([
      { id: 'build', name: 'Build', description: '实现模式' },
      { id: 'review', name: 'Review', description: null },
    ]);
  });

  it('结构非法 / 无有效条目 / 缺字段时返回 null（调用方保持原清单）', () => {
    expect(parseAvailableModels(null)).toBeNull();
    expect(parseAvailableModels({})).toBeNull();
    expect(parseAvailableModels({ availableModels: 'nope' })).toBeNull();
    expect(parseAvailableModels({ availableModels: [{}] })).toBeNull();
    expect(parseAvailableModes(undefined)).toBeNull();
    expect(parseAvailableModes({ availableModes: [] })).toBeNull();
    expect(parseAvailableModes({ availableModes: [{ id: 1, name: 2 }] })).toBeNull();
  });
});
