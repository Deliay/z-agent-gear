/**
 * 认证方式形态归一（#628）：契约 `AuthMethodKind`（env_var | terminal | agent）可空，
 * 未知/缺失 kind 一律降级为通用形态（D11：不阻断用户完成认证）。
 */
export type AuthMethodForm = 'env_var' | 'terminal' | 'agent' | 'generic';

export function authMethodFormOf(kind: string | null | undefined): AuthMethodForm {
  if (kind === 'env_var' || kind === 'terminal' || kind === 'agent') return kind;
  return 'generic';
}
