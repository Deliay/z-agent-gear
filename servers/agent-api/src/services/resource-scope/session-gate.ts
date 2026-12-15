import { ResourceScope } from '../../models/resource-scope.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'resource-scope-session-gate' });

export interface SessionScopeRef {
  _id?: unknown;
  id?: string;
  resourceScopeId?: unknown;
  controllerId?: unknown;
}

export interface SessionScopeDispatchGate {
  resourceScopeId?: string;
}

/**
 * 会话/ACP/PTY 作用域下发双重门控：
 * - 仅 ResourceScope.status === ACTIVE 且 session.controllerId === scope.controllerId 时携带；
 * - create/resume/rebuild 前若 scope 为 NONE/RELEASED 且控制器匹配，先按需 ensureProvisioned；
 * - 其他情况（DEGRADED/失配/缺失）省略字段，但保留 Session.resourceScopeId 供平台收尾。
 */
export async function prepareSessionScopeDispatch(
  session: SessionScopeRef,
  options?: { pollIntervalMs?: number; timeoutMs?: number },
): Promise<SessionScopeDispatchGate> {
  const scopeId = session.resourceScopeId ? String(session.resourceScopeId) : null;
  if (!scopeId) return {};
  let scope = await ResourceScope.findById(scopeId)
    .select('_id controllerId status')
    .lean();
  if (!scope) return {};
  if (String(scope.controllerId) !== String(session.controllerId)) return {};
  if (scope.status === 'NONE' || scope.status === 'RELEASED') {
    try {
      const { resourceScopeService } = await import('./service.js');
      await resourceScopeService.ensureProvisioned(scopeId, options);
    } catch (err) {
      log.warn({ err, resourceScopeId: scopeId }, 'session scope ensureProvisioned failed, continue without scope field');
    }
    scope = await ResourceScope.findById(scopeId)
      .select('_id controllerId status')
      .lean();
  }
  if (!scope || scope.status !== 'ACTIVE') return {};
  if (String(scope.controllerId) !== String(session.controllerId)) return {};
  return { resourceScopeId: scopeId };
}

/** PTY 令牌签发门控：不触发 ensureProvisioned，仅 ACTIVE 且控制器一致时携带。 */
export async function resolveSessionScopeForPty(
  session: SessionScopeRef,
): Promise<SessionScopeDispatchGate> {
  const scopeId = session.resourceScopeId ? String(session.resourceScopeId) : null;
  if (!scopeId) return {};
  const scope = await ResourceScope.findById(scopeId).select('_id controllerId status').lean();
  if (!scope || scope.status !== 'ACTIVE') return {};
  if (String(scope.controllerId) !== String(session.controllerId)) return {};
  return { resourceScopeId: scopeId };
}
