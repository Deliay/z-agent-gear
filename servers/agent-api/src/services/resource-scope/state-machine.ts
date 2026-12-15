import type {
  ResourceScopeIsolationMode,
  ResourceScopeRootKind,
  ResourceScopeStaleBindingStatus,
  ResourceScopeStatus,
} from '../../models/resource-scope.js';

export interface ScopeRuntimeLike {
  generation?: number;
  cgroupV2?: boolean;
  dockerProxy?: boolean;
  proxySocket?: string | null;
  tmpPath?: string | null;
  boundAt?: Date | string | null;
}

export interface StaleBindingLike {
  controllerId: unknown;
  generation: number;
  status: ResourceScopeStaleBindingStatus;
  error?: string | null;
  recordedAt: Date | string;
}

export interface ScopeLike {
  _id: unknown;
  userId?: unknown;
  tenantId?: unknown;
  resourceWorkspaceId?: unknown;
  rootKind: ResourceScopeRootKind;
  rootId: unknown;
  rootName: string;
  controllerId: unknown;
  isolationMode: ResourceScopeIsolationMode;
  status: ResourceScopeStatus;
  degradeReason?: string | null;
  releaseError?: string | null;
  releaseReason?: string | null;
  releaseAttempts?: number;
  generation?: number;
  runtime?: ScopeRuntimeLike | null;
  staleBindings?: StaleBindingLike[];
  releasedAt?: Date | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export const UNRELEASED_STATUSES: ReadonlySet<ResourceScopeStatus> = new Set([
  'PROVISIONING',
  'ACTIVE',
  'DEGRADED',
  'RELEASING',
  'RELEASE_FAILED',
]);

export const RELEASABLE_STATUSES: ReadonlySet<ResourceScopeStatus> = new Set(['ACTIVE', 'DEGRADED']);

export const RELEASE_TRANSITION_SOURCES: readonly ResourceScopeStatus[] = [
  'NONE',
  'PROVISIONING',
  'ACTIVE',
  'DEGRADED',
  'RELEASE_FAILED',
];

export const PROVISIONING_SOURCES: readonly ResourceScopeStatus[] = ['NONE', 'RELEASED'];

export const SCOPE_ID_RE = /^[a-f0-9]{24}$/;

export function isValidScopeId(value: unknown): value is string {
  return typeof value === 'string' && SCOPE_ID_RE.test(value);
}

export function hasFailedStaleBinding(staleBindings?: StaleBindingLike[] | null): boolean {
  return (staleBindings ?? []).some((binding) => binding.status === 'RELEASE_FAILED');
}

export function deriveResourceUnreleased(
  status: ResourceScopeStatus,
  staleBindings?: StaleBindingLike[] | null,
): boolean {
  return UNRELEASED_STATUSES.has(status) || hasFailedStaleBinding(staleBindings);
}

export function deriveCanRelease(status: ResourceScopeStatus): boolean {
  return RELEASABLE_STATUSES.has(status);
}

export function deriveCanRetryRelease(
  status: ResourceScopeStatus,
  staleBindings?: StaleBindingLike[] | null,
): boolean {
  return (
    status === 'RELEASE_FAILED' ||
    (RELEASABLE_STATUSES.has(status) && hasFailedStaleBinding(staleBindings))
  );
}

export function deriveRuntimeProjection(scope: {
  status: ResourceScopeStatus;
  runtime?: ScopeRuntimeLike | null;
}): { cgroupV2: boolean; dockerProxy: boolean } | null {
  if (scope.status !== 'ACTIVE' || !scope.runtime) return null;
  return {
    cgroupV2: scope.runtime.cgroupV2 === true,
    dockerProxy: scope.runtime.dockerProxy === true,
  };
}

export function resolveDefaultIsolationMode(controller: {
  type?: string | null;
} | null | undefined): ResourceScopeIsolationMode {
  return controller?.type === 'cloud' ? 'SUB_WORKER' : 'SHARED';
}

export function mergeStaleBinding(
  existing: StaleBindingLike[] | null | undefined,
  binding: StaleBindingLike,
): StaleBindingLike[] {
  const key = `${String(binding.controllerId)}:${binding.generation}`;
  const result = (existing ?? []).map((item) => ({ ...item }));
  const index = result.findIndex(
    (item) => `${String(item.controllerId)}:${item.generation}` === key,
  );
  if (index >= 0) result[index] = { ...binding };
  else result.push({ ...binding });
  return result;
}

export function nextStaleBindingMerge(
  existing: StaleBindingLike[] | null | undefined,
  binding: StaleBindingLike,
): StaleBindingLike[] {
  return mergeStaleBinding(existing, binding);
}

export function resolveRetryMode(
  status: ResourceScopeStatus,
  staleBindings?: StaleBindingLike[] | null,
): 'FULL' | 'STALE_ONLY' | 'INVALID' {
  if (status === 'RELEASE_FAILED') return 'FULL';
  if (RELEASABLE_STATUSES.has(status) && hasFailedStaleBinding(staleBindings)) return 'STALE_ONLY';
  return 'INVALID';
}
