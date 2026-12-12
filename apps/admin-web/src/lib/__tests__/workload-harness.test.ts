import { describe, expect, it } from 'vitest';
import {
  ACP_ARGS_MAX,
  DISPLAY_NAME_MAX_LENGTH,
  isReservedHarnessKey,
  joinAcpArgs,
  splitAcpArgs,
  toHarnessFormValues,
  toWorkloadInput,
  validateAcpArgs,
  validateHarnessFields,
  validateHarnessKey,
  validateVisibleTenants,
  type HarnessFormValues,
} from '../workload-harness';
import type { CloudWorkloadData } from '@/graphql/types';

function harnessForm(overrides: Partial<HarnessFormValues> = {}): HarnessFormValues {
  return {
    workloadKind: 'HARNESS',
    harnessKey: 'my_agent',
    displayName: 'My Agent',
    acpCommand: 'my-agent',
    acpArgsText: '--acp\n--stdio',
    probeCommand: 'my-agent --version',
    compactCommand: '/compact',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    ...overrides,
  };
}

const base = {
  name: '  my workload  ',
  initScript: '  echo init  ',
  postScript: ' ',
  paramSchema: [],
  dependsOnWorkloadIds: ['w1'],
};

describe('workload-harness 纯函数', () => {
  it('T-WL-FORM-KEY1: 合法 key 通过，格式非法/为空/保留字被拒', () => {
    expect(validateHarnessKey('my_agent')).toBeNull();
    expect(validateHarnessKey('a1-b_c')).toBeNull();
    expect(validateHarnessKey('1agent')).toContain('小写字母开头');
    expect(validateHarnessKey('My_Agent')).toContain('小写字母开头');
    expect(validateHarnessKey('agent!')).toContain('小写字母开头');
    expect(validateHarnessKey('a'.repeat(33))).toContain('1~32');
    expect(validateHarnessKey('   ')).toContain('必填');
    expect(validateHarnessKey('opencode')).toContain('保留');
    expect(validateHarnessKey('KIMI_CODE')).toContain('保留');
    expect(isReservedHarnessKey('DeepSeek_Harness')).toBe(true);
    expect(isReservedHarnessKey('my_agent')).toBe(false);
  });

  it('T-WL-FORM-ARGS1: ACP 参数按行拆分/拼接并校验上限', () => {
    expect(splitAcpArgs(' --acp \n\n --stdio \r\n')).toEqual(['--acp', '--stdio']);
    expect(joinAcpArgs(['--acp', '--stdio'])).toBe('--acp\n--stdio');
    expect(joinAcpArgs(undefined)).toBe('');
    expect(validateAcpArgs(Array.from({ length: ACP_ARGS_MAX }, () => 'a'))).toBeNull();
    expect(validateAcpArgs(Array.from({ length: ACP_ARGS_MAX + 1 }, () => 'a'))).toContain('最多');
    expect(validateAcpArgs(['a'.repeat(129)])).toContain('128');
  });

  it('T-WL-FORM-VIS1: 可见租户校验仅约束隐藏态与上限', () => {
    expect(validateVisibleTenants('PUBLIC', Array.from({ length: 201 }, String))).toBeNull();
    expect(validateVisibleTenants('HIDDEN', [])).toBeNull();
    expect(validateVisibleTenants('HIDDEN', Array.from({ length: 200 }, String))).toBeNull();
    expect(validateVisibleTenants('HIDDEN', Array.from({ length: 201 }, String))).toContain('200');
  });

  it('T-WL-FORM-VALID1: Harness 字段组校验必填命令、args、probe、displayName 与压缩指令', () => {
    expect(validateHarnessFields(harnessForm())).toEqual({});
    expect(validateHarnessFields(harnessForm({ acpCommand: '  ' }))).toHaveProperty('acpCommand');
    expect(
      validateHarnessFields(harnessForm({ probeCommand: 'p'.repeat(513) })),
    ).toHaveProperty('probeCommand');
    expect(
      validateHarnessFields(harnessForm({ displayName: 'd'.repeat(DISPLAY_NAME_MAX_LENGTH + 1) })),
    ).toHaveProperty('displayName');
    expect(validateHarnessFields(harnessForm({ compactCommand: 'compact' }))).toHaveProperty(
      'compactCommand',
    );
    expect(
      validateHarnessFields(harnessForm({ acpArgsText: Array.from({ length: 21 }, () => 'a').join('\n') })),
    ).toHaveProperty('acpArgs');
  });

  it('T-WL-FORM-VALID2: 编辑内置 Harness 跳过只读 key/命令校验', () => {
    expect(
      validateHarnessFields(
        harnessForm({ harnessKey: 'opencode', acpCommand: '', probeCommand: 'p'.repeat(513) }),
        { isPreset: true, mode: 'update' },
      ),
    ).toEqual({});
    // 新建仍会拒绝保留字
    expect(
      validateHarnessFields(harnessForm({ harnessKey: 'opencode' }), { mode: 'create' }),
    ).toHaveProperty('harnessKey');
  });

  it('T-WL-FORM-INPUT1: 新建 Harness 提交类型/key/命令/可见性，public 清空名单', () => {
    expect(
      toWorkloadInput(base, harnessForm({ visibleTenantIds: ['t1'], visibility: 'PUBLIC' }), {
        mode: 'create',
      }),
    ).toEqual({
      name: 'my workload',
      initScript: '  echo init  ',
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: ['w1'],
      workloadKind: 'HARNESS',
      harnessKey: 'my_agent',
      displayName: 'My Agent',
      acpCommand: 'my-agent',
      acpArgs: ['--acp', '--stdio'],
      probeCommand: 'my-agent --version',
      compactCommand: '/compact',
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    });
  });

  it('T-WL-FORM-INPUT2: 新建标准负载不提交 Harness 字段', () => {
    const input = toWorkloadInput(base, harnessForm({ workloadKind: 'STANDARD' }), {
      mode: 'create',
    });
    expect(input).toMatchObject({
      name: 'my workload',
      workloadKind: 'STANDARD',
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    });
    expect(input).not.toHaveProperty('harnessKey');
    expect(input).not.toHaveProperty('acpCommand');
    expect(input).not.toHaveProperty('displayName');
  });

  it('T-WL-FORM-INPUT3: 更新不提交类型/key；隐藏名单去重保序', () => {
    const input = toWorkloadInput(
      base,
      harnessForm({ visibility: 'HIDDEN', visibleTenantIds: ['t1', ' t1 ', 't2'] }),
      { mode: 'update' },
    );
    expect(input).not.toHaveProperty('workloadKind');
    expect(input).not.toHaveProperty('harnessKey');
    expect(input.visibility).toBe('HIDDEN');
    expect(input.visibleTenantIds).toEqual(['t1', 't2']);
  });

  it('T-WL-FORM-INPUT4: 更新内置 Harness 不提交只读命令字段，但保留压缩指令', () => {
    const input = toWorkloadInput(base, harnessForm(), { mode: 'update', isPreset: true });
    expect(input).not.toHaveProperty('acpCommand');
    expect(input).not.toHaveProperty('acpArgs');
    expect(input).not.toHaveProperty('probeCommand');
    expect(input).toMatchObject({ displayName: 'My Agent', compactCommand: '/compact' });
  });

  it('T-WL-FORM-INPUT5: 编辑时压缩指令留空不提交', () => {
    const input = toWorkloadInput(base, harnessForm({ compactCommand: '  ' }), { mode: 'update' });
    expect(input).not.toHaveProperty('compactCommand');
  });

  it('T-WL-FORM-INIT1: 编辑回填 Harness 字段，压缩指令留空表示不修改', () => {
    const workload: CloudWorkloadData = {
      id: 'w1',
      name: 'My Agent',
      initScript: 'echo ok',
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      isPreset: false,
      workloadKind: 'HARNESS',
      harnessKey: 'my_agent',
      displayName: 'My Agent',
      acpCommand: 'my-agent',
      acpArgs: ['--acp', '--stdio'],
      probeCommand: 'my-agent --version',
      visibility: 'HIDDEN',
      visibleTenantIds: ['t1'],
      createdAt: '',
      updatedAt: '',
    };
    expect(toHarnessFormValues(workload)).toEqual({
      workloadKind: 'HARNESS',
      harnessKey: 'my_agent',
      displayName: 'My Agent',
      acpCommand: 'my-agent',
      acpArgsText: '--acp\n--stdio',
      probeCommand: 'my-agent --version',
      compactCommand: '',
      visibility: 'HIDDEN',
      visibleTenantIds: ['t1'],
    });
    expect(toHarnessFormValues(null)).toMatchObject({
      workloadKind: 'STANDARD',
      visibility: 'PUBLIC',
      compactCommand: '/compact',
    });
  });
});
