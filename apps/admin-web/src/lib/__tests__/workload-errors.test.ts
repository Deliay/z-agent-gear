import { describe, expect, it } from 'vitest';
import { mapHarnessConfigError } from '../harness-config';
import { mapWorkloadError } from '../workload-errors';

describe('workload-errors mapWorkloadError', () => {
  it('T-WL-ERR-LIB1: 映射 10 条静态容器镜像服务端错误', () => {
    const cases: Array<[string, string]> = [
      ['container key is required', '镜像标识必填'],
      [
        'invalid container key',
        '镜像标识格式无效：需以小写字母开头，仅含小写字母、数字、下划线与连字符，长度 1~32',
      ],
      ['container key already exists', '镜像标识已存在'],
      ['container key is immutable', '镜像标识创建后不可修改'],
      ['container image is required', '容器镜像地址必填'],
      ['invalid container image', '容器镜像地址格式无效：长度 1~512 且不能包含空白或控制字符'],
      [
        'container config is only allowed for container workload',
        '仅容器镜像类型工作负载允许配置容器镜像字段',
      ],
      ['container workload cannot have dependencies', '容器镜像工作负载不能依赖其他工作负载'],
      ['container workload cannot have scripts', '容器镜像工作负载不能配置脚本'],
      ['workload cannot depend on multiple containers', '工作负载不能同时依赖多个容器镜像'],
    ];
    for (const [raw, expected] of cases) {
      expect(mapWorkloadError(raw)).toBe(expected);
    }
  });

  it('T-WL-ERR-LIB2: 动态前缀保留镜像标识与工作负载名称后缀', () => {
    expect(mapWorkloadError('container image is not available: nixos-container')).toBe(
      '容器镜像不可用：nixos-container',
    );
    expect(
      mapWorkloadError('workload is incompatible with selected container: NixOS Setup'),
    ).toBe('工作负载与所选基础镜像不兼容：NixOS Setup');
  });

  it('T-WL-ERR-LIB3: 未命中容器映射时回退 Harness 映射，未知错误原样透出', () => {
    expect(mapWorkloadError('command contains shell metacharacters')).toBe(
      mapHarnessConfigError('command contains shell metacharacters'),
    );
    expect(mapWorkloadError('some totally unknown error')).toBe('some totally unknown error');
  });
});
