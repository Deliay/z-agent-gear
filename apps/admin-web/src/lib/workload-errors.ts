// 工作负载/容器镜像服务端错误 → 中文提示的共享纯函数映射。
// 容器镜像动态/静态映射优先；未命中时回退既有 Harness 错误映射，仍未命中则原样透出。

import { mapHarnessConfigError } from '@/lib/harness-config';

const CONTAINER_IMAGE_NOT_AVAILABLE_PREFIX = 'container image is not available: ';
const WORKLOAD_INCOMPATIBLE_PREFIX = 'workload is incompatible with selected container: ';

const CONTAINER_ERROR_MESSAGE_MAP: Array<[string, string]> = [
  ['container key is required', '镜像标识必填'],
  [
    'invalid container key',
    '镜像标识格式无效：需以小写字母开头，仅含小写字母、数字、下划线与连字符，长度 1~32',
  ],
  ['container key already exists', '镜像标识已存在'],
  ['container key is immutable', '镜像标识创建后不可修改'],
  ['container image is required', '容器镜像地址必填'],
  ['invalid container image', '容器镜像地址格式无效：长度 1~512 且不能包含空白或控制字符'],
  ['container config is only allowed for container workload', '仅容器镜像类型工作负载允许配置容器镜像字段'],
  ['container workload cannot have dependencies', '容器镜像工作负载不能依赖其他工作负载'],
  ['container workload cannot have scripts', '容器镜像工作负载不能配置脚本'],
  ['workload cannot depend on multiple containers', '工作负载不能同时依赖多个容器镜像'],
];

/** 服务端错误映射为中文提示（保留动态后缀）；未命中容器映射时回退 Harness 映射。 */
export function mapWorkloadError(message: string): string {
  if (message.startsWith(CONTAINER_IMAGE_NOT_AVAILABLE_PREFIX)) {
    const suffix = message.slice(CONTAINER_IMAGE_NOT_AVAILABLE_PREFIX.length).trim();
    return `容器镜像不可用：${suffix}`;
  }
  if (message.startsWith(WORKLOAD_INCOMPATIBLE_PREFIX)) {
    const suffix = message.slice(WORKLOAD_INCOMPATIBLE_PREFIX.length).trim();
    return `工作负载与所选基础镜像不兼容：${suffix}`;
  }
  for (const [token, translated] of CONTAINER_ERROR_MESSAGE_MAP) {
    if (message.includes(token)) return translated;
  }
  return mapHarnessConfigError(message);
}
