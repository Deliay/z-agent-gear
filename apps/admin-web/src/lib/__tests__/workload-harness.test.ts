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
    containerKey: '',
    containerImage: '',
    displayName: 'My Agent',
    protocolMode: 'ACP',
    acpCommand: 'my-agent',
    acpArgsText: '--acp\n--stdio',
    ptyCliCommand: [],
    hookEnvName: '',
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

  it('T-WL-FORM-INPUT1: 新建 Harness 提交类型/key/命令/形态/可见性，public 清空名单', () => {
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
      protocolMode: 'ACP',
      acpCommand: 'my-agent',
      acpArgs: ['--acp', '--stdio'],
      ptyCliCommand: [],
      hookEnvName: null,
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

  it('T-WL-FORM-INPUT4: 更新内置 Harness 不提交只读命令字段与形态字段，但保留压缩指令', () => {
    const input = toWorkloadInput(base, harnessForm(), { mode: 'update', isPreset: true });
    expect(input).not.toHaveProperty('acpCommand');
    expect(input).not.toHaveProperty('acpArgs');
    expect(input).not.toHaveProperty('probeCommand');
    expect(input).not.toHaveProperty('protocolMode');
    expect(input).not.toHaveProperty('ptyCliCommand');
    expect(input).not.toHaveProperty('hookEnvName');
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
      containerKey: '',
      containerImage: '',
      displayName: 'My Agent',
      protocolMode: 'ACP',
      acpCommand: 'my-agent',
      acpArgsText: '--acp\n--stdio',
      ptyCliCommand: [],
      hookEnvName: '',
      probeCommand: 'my-agent --version',
      compactCommand: '',
      visibility: 'HIDDEN',
      visibleTenantIds: ['t1'],
    });
    expect(toHarnessFormValues(null)).toMatchObject({
      workloadKind: 'STANDARD',
      protocolMode: 'ACP',
      acpCommand: '',
      ptyCliCommand: [],
      hookEnvName: '',
      visibility: 'PUBLIC',
      compactCommand: '/compact',
    });
  });

  it('T-WL-FORM-VALID3: PTY_CLI 形态必填 ptyCliCommand，acpCommand 可空，Hook 环境变量名校验', () => {
    const ptyCli = harnessForm({
      protocolMode: 'PTY_CLI',
      acpCommand: '',
      ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
      hookEnvName: 'CLI_HOOK',
    });
    expect(validateHarnessFields(ptyCli)).toEqual({});

    expect(validateHarnessFields(harnessForm({ protocolMode: 'PTY_CLI', ptyCliCommand: [] }))).toHaveProperty(
      'ptyCliCommand',
    );
    expect(
      validateHarnessFields(
        harnessForm({ protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli', 'a;b'] }),
      ),
    ).toHaveProperty('ptyCliCommand');
    expect(
      validateHarnessFields(
        harnessForm({ protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli', '{{acpSessionId}}'] }),
      ),
    ).toHaveProperty('ptyCliCommand');
    expect(
      validateHarnessFields(
        harnessForm({
          protocolMode: 'PTY_CLI',
          ptyCliCommand: ['fake-cli'],
          hookEnvName: 'bad-name',
        }),
      ),
    ).toHaveProperty('hookEnvName');
    expect(
      validateHarnessFields(
        harnessForm({
          protocolMode: 'PTY_CLI',
          ptyCliCommand: ['fake-cli'],
          hookEnvName: 'ZAG_HOOK_TOKEN',
        }),
      ),
    ).toHaveProperty('hookEnvName');
    expect(
      validateHarnessFields(
        harnessForm({
          protocolMode: 'PTY_CLI',
          acpCommand: 'x'.repeat(257),
          ptyCliCommand: ['fake-cli'],
        }),
      ),
    ).toHaveProperty('acpCommand');
  });

  it('T-WL-FORM-VALID4: ACP 形态禁止 ptyCliCommand / hookEnvName；预设锁定 ACP', () => {
    expect(
      validateHarnessFields(
        harnessForm({ protocolMode: 'ACP', ptyCliCommand: ['fake-cli'] }),
      ),
    ).toHaveProperty('ptyCliCommand');
    expect(
      validateHarnessFields(harnessForm({ protocolMode: 'ACP', hookEnvName: 'CLI_HOOK' })),
    ).toHaveProperty('hookEnvName');
    expect(
      validateHarnessFields(
        harnessForm({ protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli'] }),
        { isPreset: true, mode: 'update' },
      ),
    ).toHaveProperty('protocolMode');
  });

  it('T-WL-FORM-INPUT6: PTY_CLI 提交形态/清洗后的 ptyCliCommand/hookEnvName', () => {
    const input = toWorkloadInput(
      base,
      harnessForm({
        protocolMode: 'PTY_CLI',
        acpCommand: '  ',
        acpArgsText: '',
        ptyCliCommand: ['  fake-cli  ', '  --cwd={{cwd}}  '],
        hookEnvName: '  CLI_HOOK  ',
        probeCommand: '',
        compactCommand: '  ',
      }),
      { mode: 'update' },
    );
    expect(input).toMatchObject({
      protocolMode: 'PTY_CLI',
      acpCommand: '',
      acpArgs: [],
      ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
      hookEnvName: 'CLI_HOOK',
      probeCommand: null,
    });
    expect(input).not.toHaveProperty('compactCommand');

    const noHook = toWorkloadInput(
      base,
      harnessForm({
        protocolMode: 'PTY_CLI',
        acpCommand: '',
        ptyCliCommand: ['fake-cli'],
        hookEnvName: '   ',
      }),
      { mode: 'create' },
    );
    expect(noHook.hookEnvName).toBeNull();
    expect(noHook.protocolMode).toBe('PTY_CLI');
    expect(noHook.acpCommand).toBe('');
    expect(noHook.ptyCliCommand).toEqual(['fake-cli']);
  });

  it('T-WL-FORM-INPUT7: ACP 序列化强制清空 ptyCliCommand 与 hookEnvName', () => {
    const input = toWorkloadInput(
      base,
      harnessForm({
        protocolMode: 'ACP',
        ptyCliCommand: ['should-ignore'],
        hookEnvName: 'IGNORED',
      }),
      { mode: 'create' },
    );
    expect(input.protocolMode).toBe('ACP');
    expect(input.ptyCliCommand).toEqual([]);
    expect(input.hookEnvName).toBeNull();
  });

  it('T-WL-FORM-INPUT8: 容器镜像工作负载提交时脚本强制为 null、参数空数组且清空依赖', () => {
    const input = toWorkloadInput(
      {
        ...base,
        initScript: 'echo init',
        postScript: 'echo cleanup',
        paramSchema: [
          { key: 'mode', label: '模式', type: 'TEXT', options: [], defaultValue: 'dev' },
        ],
      },
      harnessForm({
        workloadKind: 'CONTAINER',
        containerKey: ' ubuntu-container ',
        containerImage: ' ubuntu:22.04 ',
        displayName: ' Ubuntu ',
      }),
      { mode: 'create' },
    );
    expect(input).toMatchObject({
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
      containerImage: 'ubuntu:22.04',
      displayName: 'Ubuntu',
      initScript: null,
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
    });
    expect(input).not.toHaveProperty('harnessKey');
    expect(input).not.toHaveProperty('acpCommand');
  });

  it('T-WL-FORM-INPUT9: 更新容器镜像不提交 containerKey 且归一参数/脚本/依赖', () => {
    const input = toWorkloadInput(
      {
        ...base,
        initScript: 'echo legacy',
        postScript: 'echo legacy-post',
        paramSchema: [{ key: 'p', label: 'P', type: 'TEXT', options: [], defaultValue: 'x' }],
        dependsOnWorkloadIds: ['img-u'],
      },
      harnessForm({
        workloadKind: 'CONTAINER',
        containerKey: 'nixos-container',
        containerImage: ' nixos:latest ',
        displayName: '',
      }),
      { mode: 'update' },
    );
    expect(input).toMatchObject({
      containerImage: 'nixos:latest',
      displayName: null,
      initScript: null,
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
    });
    expect(input).not.toHaveProperty('workloadKind');
    expect(input).not.toHaveProperty('containerKey');
  });

  it('T-WL-FORM-INIT2: 回填 PTY_CLI 形态与命令/Hook，带空值归一', () => {
    const workload: CloudWorkloadData = {
      id: 'w2',
      name: 'Fake CLI',
      initScript: 'echo ok',
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      isPreset: false,
      workloadKind: 'HARNESS',
      harnessKey: 'fake_cli',
      displayName: 'Fake CLI',
      protocolMode: 'PTY_CLI',
      acpCommand: '',
      acpArgs: [],
      ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
      hookEnvName: 'CLI_HOOK',
      probeCommand: '',
      visibility: 'PUBLIC',
      visibleTenantIds: [],
      createdAt: '',
      updatedAt: '',
    };
    expect(toHarnessFormValues(workload)).toMatchObject({
      protocolMode: 'PTY_CLI',
      acpCommand: '',
      ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
      hookEnvName: 'CLI_HOOK',
    });

    const preset = toHarnessFormValues({ ...workload, isPreset: true });
    expect(preset.protocolMode).toBe('ACP');
    expect(preset.ptyCliCommand).toEqual([]);
    expect(preset.hookEnvName).toBe('');
  });
});
