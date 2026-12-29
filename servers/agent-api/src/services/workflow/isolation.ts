import type { WorkflowIsolationPreference } from '../../models/configured-workflow.js';
import type { InstantiateSource } from './instance.js';

export type WorkflowIsolationResolutionSource =
  | 'EXPLICIT'
  | 'CONFIGURED_PREFERENCE'
  | 'CONFIGURED_CAPABILITY_FALLBACK'
  | 'DEFAULT'
  | 'SESSION'
  | 'AUTOMATION';

export interface ResolveWorkflowIsolationInput {
  creationOrigin: 'USER' | 'SESSION' | 'AUTOMATION' | 'ISSUE_TRIGGER';
  source: InstantiateSource;
  requestedIsolationMode?: 'SUB_WORKER' | 'SHARED' | null;
  configuredPreference?: WorkflowIsolationPreference | null;
  controllerSupportsResourceScope?: boolean;
}

export interface ResolvedWorkflowIsolation {
  isolationMode: 'SUB_WORKER' | 'SHARED' | null;
  resolutionSource: WorkflowIsolationResolutionSource;
}

/**
 * 实例化隔离模式解析纯函数（提案 §3.1.2）：
 * 1) SESSION / AUTOMATION 忽略偏好与显式入参，返回 null 交由既有继承/共享口径；
 * 2) 显式 requestedIsolationMode 优先级最高；
 * 3) 仅 USER / ISSUE_TRIGGER + CONFIGURED 未显式时应用已配置工作流偏好：
 *    SHARED 恒普通共享；SUB_WORKER_PREFERRED 且控制器支持 → SUB_WORKER，
 *    否则直接 SHARED（不建域、不进入 DEGRADED）；
 * 4) USER + TEMPLATE/BLANK 未显式返回 null，交由既有默认规则。
 */
export function resolveWorkflowIsolationMode(
  input: ResolveWorkflowIsolationInput,
): ResolvedWorkflowIsolation {
  if (input.creationOrigin === 'SESSION') {
    return { isolationMode: null, resolutionSource: 'SESSION' };
  }
  if (input.creationOrigin === 'AUTOMATION') {
    return { isolationMode: null, resolutionSource: 'AUTOMATION' };
  }
  if (input.requestedIsolationMode) {
    return { isolationMode: input.requestedIsolationMode, resolutionSource: 'EXPLICIT' };
  }
  if (input.source === 'CONFIGURED') {
    const preference: WorkflowIsolationPreference =
      input.configuredPreference === 'SHARED' ? 'SHARED' : 'SUB_WORKER_PREFERRED';
    if (preference === 'SHARED') {
      return { isolationMode: 'SHARED', resolutionSource: 'CONFIGURED_PREFERENCE' };
    }
    if (input.controllerSupportsResourceScope === true) {
      return { isolationMode: 'SUB_WORKER', resolutionSource: 'CONFIGURED_PREFERENCE' };
    }
    return { isolationMode: 'SHARED', resolutionSource: 'CONFIGURED_CAPABILITY_FALLBACK' };
  }
  return { isolationMode: null, resolutionSource: 'DEFAULT' };
}
