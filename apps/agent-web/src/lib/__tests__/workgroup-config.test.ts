import { describe, expect, it } from 'vitest';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import {
  effectiveModeLabel,
  effectiveModelLabel,
  memberConfigSource,
  resolveEffectiveMemberAgentConfig,
} from '../workgroup-config';

function makeMember(overrides: Partial<WorkgroupMemberData> = {}): WorkgroupMemberData {
  return {
    id: 'm-1',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    destroyedAt: null,
    ...overrides,
  };
}

describe('workgroup-config（继承/覆盖生效配置纯函数，T-WGFB-WEB2）', () => {
  it('继承成员回退组默认配置，并标注继承', () => {
    const effective = resolveEffectiveMemberAgentConfig(makeMember(), {
      acpServerType: 'opencode',
      modeId: 'build',
      modelId: 'claude-sonnet-4',
    });

    expect(effective).toEqual({
      source: 'inherit',
      acpServerType: 'opencode',
      modeId: 'build',
      modelId: 'claude-sonnet-4',
    });
    expect(memberConfigSource(makeMember())).toBe('inherit');
  });

  it('覆盖成员使用自身快照（忽略组默认）', () => {
    const member = makeMember({
      agentConfig: { acpServerType: 'codex', modeId: null, modelId: 'gpt-5' },
    });

    expect(memberConfigSource(member)).toBe('override');
    expect(
      resolveEffectiveMemberAgentConfig(member, {
        acpServerType: 'opencode',
        modeId: 'build',
        modelId: 'claude-sonnet-4',
      }),
    ).toEqual({
      source: 'override',
      acpServerType: 'codex',
      modeId: null,
      modelId: 'gpt-5',
    });
  });

  it('组默认与成员快照均缺失时全部字段为 null（展示未记录，不臆造）', () => {
    expect(resolveEffectiveMemberAgentConfig(makeMember(), null)).toEqual({
      source: 'inherit',
      acpServerType: null,
      modeId: null,
      modelId: null,
    });
  });

  it('空串/null 模式与模型统一展示为默认模式/默认模型', () => {
    expect(effectiveModeLabel({ modeId: '' })).toBe('默认模式');
    expect(effectiveModeLabel({ modeId: null })).toBe('默认模式');
    expect(effectiveModelLabel({ modelId: null })).toBe('默认模型');
    // 名称优先从可用清单反查，缺失回退 id
    expect(
      effectiveModelLabel({ modelId: 'm-1' }, [{ id: 'm-1', name: '模型一' }]),
    ).toBe('模型一');
    expect(effectiveModelLabel({ modelId: 'm-1' })).toBe('m-1');
  });
});
