import { GraphQLError } from 'graphql';
import { logger as rootLogger } from '../../observability/logger.js';
import { runWithLogContext } from '../../observability/log-context.js';
import {
  cloudControllerClient,
  ControlPlaneUnavailableError,
  CONTROL_PLANE_UNAVAILABLE,
} from '../../services/cloud-controller-client.js';
import {
  cloudWorkloadService,
  mapWorkloadLog,
  type CreateCloudWorkloadInput,
  type UpdateCloudWorkloadInput,
} from '../../services/cloud-workload.js';
import { notifyHarnessRegistryChanged } from '../../services/harness-registry-refresh.js';
import { assertAdmin } from './guard.js';
import type { AdminAuthContext } from './auth.js';

/** 控制面离线提示文案（与容器列表降级口径一致） */
const CONTROL_PLANE_OFFLINE_HINT = '控制面离线';

const logger = rootLogger.child({ component: 'cloud-workload' });

function isDuplicateKeyError(err: unknown): boolean {
  return (err as Error).message.includes('E11000');
}

/** 依据唯一索引字段映射重复键文案（harnessKey/name 同事务可能同时命中）。 */
function mapDuplicateKeyMessage(err: unknown): string {
  const keyPattern = (err as { keyPattern?: Record<string, unknown> } | null)?.keyPattern;
  if (keyPattern && Object.prototype.hasOwnProperty.call(keyPattern, 'harnessKey')) {
    return 'harness key already exists';
  }
  if (keyPattern && Object.prototype.hasOwnProperty.call(keyPattern, 'containerKey')) {
    return 'container key already exists';
  }
  return 'Workload name already exists';
}

/** 管理端校验拒绝的结构化告警（plan §7.3；不打印脚本/命令原文）。 */
function logAdminValidationRejection(
  entryPoint: string,
  err: unknown,
  input: { harnessKey?: string | null } | undefined,
): void {
  const message = err instanceof Error ? err.message : String(err);
  const reason =
    message === 'harness key is reserved'
      ? 'reserved_key'
      : message.startsWith('invalid harness key') || message === 'harness key already exists'
        ? 'invalid_key'
        : message === 'invalid tenant in visible tenants' ||
            message === 'too many visible tenants'
          ? 'not_visible'
          : null;
  if (!reason) return;
  logger.warn(
    {
      component: 'workload-visibility',
      entryPoint,
      reason,
      harnessKey: input?.harnessKey ?? null,
    },
    'admin workload validation rejected',
  );
}

function isControlPlaneUnavailable(err: unknown): boolean {
  return (
    err instanceof ControlPlaneUnavailableError ||
    (err as { code?: string } | null)?.code === CONTROL_PLANE_UNAVAILABLE
  );
}

export const cloudWorkloadResolvers = {
  Query: {
    adminCloudWorkloads: async (_parent: unknown, _args: unknown, context: AdminAuthContext) => {
      assertAdmin(context);
      // 日志上下文经 mixin 自动注入；已有键不覆盖（契约 §5.3）。
      // tenantId 不可得：跨租户工作负载列表，无租户入参。
      return runWithLogContext({ userId: context.currentAdmin!.id }, () => cloudWorkloadService.list());
    },
    adminCloudContainerWorkloadLogs: async (
      _parent: unknown,
      args: { containerId: string },
      context: AdminAuthContext,
    ) => {
      assertAdmin(context);
      // tenantId 不可得：仅有 containerId，数据面无租户归属字段。
      return runWithLogContext({ userId: context.currentAdmin!.id }, async () => {
        try {
          // 优先经 cloud-controller 内部 API（单一事实源）
          const raw = await cloudControllerClient.listWorkloadLogs(args.containerId);
          return raw.map((record) => mapWorkloadLog(record));
        } catch (err) {
          if (!isControlPlaneUnavailable(err)) {
            throw new GraphQLError((err as Error).message);
          }
          // 降级直读 Mongo 只读模型（与容器列表降级同口径，裁决 14）
          logger.warn(
            { hint: CONTROL_PLANE_OFFLINE_HINT, containerId: args.containerId },
            'cloud-controller 不可达，降级直读 Mongo 工作负载日志',
          );
          return cloudWorkloadService.listByContainerLogs(args.containerId);
        }
      });
    },
  },
  Mutation: {
    adminCreateCloudWorkload: async (
      _parent: unknown,
      args: { input: CreateCloudWorkloadInput },
      context: AdminAuthContext,
    ) => {
      assertAdmin(context);
      // tenantId 不可得：创建入参与结果（CloudWorkloadDTO）均不含租户归属。
      return runWithLogContext({ userId: context.currentAdmin!.id }, async () => {
        try {
          const result = await cloudWorkloadService.create(args.input);
          if (result.workloadKind === 'HARNESS' && result.harnessKey) {
            logger.info(
              {
                component: 'harness-registry',
                harnessKey: result.harnessKey,
                workloadId: result.id,
                visibility: result.visibility,
                entryPoint: 'adminCreateCloudWorkload',
              },
              'harness workload created',
            );
            void notifyHarnessRegistryChanged(result.harnessKey);
          }
          return result;
        } catch (err) {
          logAdminValidationRejection('adminCreateCloudWorkload', err, args.input);
          if (isDuplicateKeyError(err)) {
            throw new GraphQLError(mapDuplicateKeyMessage(err));
          }
          throw new GraphQLError((err as Error).message);
        }
      });
    },
    adminUpdateCloudWorkload: async (
      _parent: unknown,
      args: { id: string; input: UpdateCloudWorkloadInput },
      context: AdminAuthContext,
    ) => {
      assertAdmin(context);
      // tenantId 不可得：入参与结果（CloudWorkloadDTO）均不含租户归属。
      return runWithLogContext({ userId: context.currentAdmin!.id }, async () => {
        try {
          const result = await cloudWorkloadService.update(args.id, args.input);
          if (!result) {
            throw new GraphQLError('Workload not found');
          }
          if (result.workloadKind === 'HARNESS' && result.harnessKey) {
            logger.info(
              {
                component: 'harness-registry',
                harnessKey: result.harnessKey,
                workloadId: result.id,
                visibility: result.visibility,
                entryPoint: 'adminUpdateCloudWorkload',
              },
              'harness workload updated',
            );
            void notifyHarnessRegistryChanged(result.harnessKey);
          }
          return result;
        } catch (err) {
          if (err instanceof GraphQLError) throw err;
          logAdminValidationRejection('adminUpdateCloudWorkload', err, args.input);
          if (isDuplicateKeyError(err)) {
            throw new GraphQLError(mapDuplicateKeyMessage(err));
          }
          throw new GraphQLError((err as Error).message);
        }
      });
    },
    adminDeleteCloudWorkload: async (
      _parent: unknown,
      args: { id: string },
      context: AdminAuthContext,
    ) => {
      assertAdmin(context);
      // tenantId 不可得：入参与删除结果均不含租户归属。
      return runWithLogContext({ userId: context.currentAdmin!.id }, async () => {
        try {
          const removed = await cloudWorkloadService.get(args.id);
          const deleted = await cloudWorkloadService.delete(args.id);
          if (deleted && removed?.workloadKind === 'HARNESS' && removed.harnessKey) {
            logger.info(
              {
                component: 'harness-registry',
                harnessKey: removed.harnessKey,
                workloadId: removed.id,
                entryPoint: 'adminDeleteCloudWorkload',
              },
              'harness workload deleted',
            );
            void notifyHarnessRegistryChanged(removed.harnessKey);
          }
          return deleted;
        } catch (err) {
          if (err instanceof GraphQLError) throw err;
          logAdminValidationRejection('adminDeleteCloudWorkload', err, undefined);
          throw new GraphQLError((err as Error).message);
        }
      });
    },
  },
};
