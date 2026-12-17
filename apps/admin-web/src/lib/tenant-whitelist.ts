/**
 * 租户白名单/可见租户的共享上限。
 *
 * 云容器规格白名单（`cloud-host-spec.ts`）与工作负载可见租户（`workload-harness.ts`）共用同一口径，
 * 避免两套上限漂移；服务端仍是唯一事实源。
 */
export const MAX_VISIBLE_TENANTS = 200;
