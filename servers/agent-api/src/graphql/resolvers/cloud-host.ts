import { GraphQLError } from 'graphql';
import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { CloudHost } from '../../models/cloud-host.js';
import { CloudHostSetupOperation } from '../../models/cloud-host-setup-operation.js';
import {
  cloudHostService,
  resolveDefaultWorkingDirectoryPath,
  toCloudHostGraphQLError,
} from '../../services/cloud-host-service.js';
import {
  buildCloudHostSpecSnapshot,
  cloudHostSpecService,
  fallbackSpecHourlyCredits,
} from '../../services/cloud-host-spec-service.js';
import {
  cloudHostWorkloadService,
  mapOperation,
  toCloudHostSetupGraphQLError,
} from '../../services/cloud-host-workload-service.js';
import { cloudHostGithubService } from '../../services/cloud-host-github-service.js';
import { billingClient } from '../../services/billing-client.js';
import { cloudHostIssuesLinkageService, type CloudHostIssuesLinkageInput } from '../../services/cloud-host-issues-linkage.js';
import { getCloudHostLoaders } from '../loaders/cloud-host-loaders.js';
import type { AuthContext } from './auth.js';
import { actorFilter, getWorkspaceContext } from '../../services/workspace-context.js';
import { resolveOptionalWorkingDirectoryId } from '../../services/working-directory-alias.js';

type Doc = Record<string, unknown>;

/** CloudHostIssuesLinkageInput 归一（Optional 组：仅新/仅旧/同值归一；冲突双传 BAD_USER_INPUT）。 */
function normalizeIssuesLinkageInput<T extends { workingDirectoryId?: string | null; controllerWorkspaceId?: string | null }>(
  input: T,
): T {
  let resolved: string | null;
  try {
    resolved = resolveOptionalWorkingDirectoryId(
      { workingDirectoryId: input.workingDirectoryId, legacyId: input.controllerWorkspaceId },
      'controllerWorkspaceId',
      { surface: 'graphql', legacyName: 'controllerWorkspaceId', canonicalName: 'workingDirectoryId' },
    );
  } catch (err) {
    throw new GraphQLError(err instanceof Error ? err.message : 'invalid parameters', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
  return { ...input, workingDirectoryId: resolved, controllerWorkspaceId: resolved };
}

/** 报价降级默认值（价目档以 admin-api pricing.ts 为准）。 */
const FALLBACK_CREATE_CREDITS = 5;
const FALLBACK_PER_MINUTE_CREDITS = 1;

function requireUser(context: AuthContext): string {
  if (!context.currentUser) {
    throw new GraphQLError('Not authenticated');
  }
  return context.currentUser.id;
}

function hostDirectoryId(parent: Doc): string {
  // CloudHost DTO 的 workspaceId 是资源工作区（不是旧工作目录别名）；只有工作目录字段缺失的历史
  // 原始文档才回退 legacy workspaceId，null 明确表示无默认工作目录。
  if (parent.workingDirectoryId !== undefined) {
    const value = parent.workingDirectoryId;
    return value ? String(value) : '';
  }
  const raw = parent.workspaceId;
  return raw ? String(raw) : '';
}

function hostUserId(context: AuthContext | undefined, parent: Doc): string {
  return context?.currentUser?.id ?? (parent.userId ? String(parent.userId) : '');
}

export const cloudHostResolvers = {
  Query: {
    cloudHostCapabilities: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      const tenantId =
        context.workspaceAccess?.tenantId ?? context.currentUser?.tenantId ?? userId;
      return cloudHostService.getCapabilities(tenantId);
    },
    myCloudHosts: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      return cloudHostService.list(userId);
    },
    cloudHostBillingQuote: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      const billingTenantId = context.workspaceAccess?.tenantId ?? context.currentUser?.tenantId ?? userId;
      let createCredits = FALLBACK_CREATE_CREDITS;
      let perMinuteCredits = FALLBACK_PER_MINUTE_CREDITS;
      let availableBalance: number | null = null;
      const [prices, account] = await Promise.allSettled([
        billingClient.getPriceQuote(['cloud_host.create', 'container.minute']),
        billingClient.getAccount('tenant', billingTenantId),
      ]);
      if (prices.status === 'fulfilled') {
        for (const item of prices.value) {
          if (item.productId === 'cloud_host.create') createCredits = item.unitPrice;
          if (item.productId === 'container.minute') perMinuteCredits = item.unitPrice;
        }
      } else {
        rootLogger.warn(
          { component: 'cloud-host', event: 'price-fallback', err: prices.reason },
          'billing quote price fallback',
        );
      }
      if (account.status === 'fulfilled') {
        availableBalance = account.value.availableBalance;
      } else {
        rootLogger.warn(
          { component: 'cloud-host', event: 'balance-unavailable', err: account.reason },
          'billing quote balance unavailable',
        );
      }
      return { createCredits, perMinuteCredits, availableBalance };
    },
    cloudHostSpecs: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      requireUser(context);
      return cloudHostSpecService.listVisible();
    },
    cloudHostSpecBillingQuote: async (
      _parent: unknown,
      args: { specId: string },
      context: AuthContext,
    ) => {
      requireUser(context);
      try {
        return await cloudHostSpecService.quoteById(args.specId);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    cloudHost: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      if (!mongoose.isValidObjectId(args.id)) return null;
      // 软删除仍返回（与 Session.cloudHost 留档口径一致）；不存在/非本工作区成员返回 null（成员口径）。
      const doc = await CloudHost.findOne({ _id: args.id, ...actorFilter(userId) }).lean();
      if (!doc) return null;
      const loaders = getCloudHostLoaders(context, userId);
      const activeSessionCount = await loaders.activeSessionCount.load(String(doc.controllerId ?? ''));
      return cloudHostService.mapCloudHost(doc as Doc, activeSessionCount);
    },
    cloudHostStopImpact: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostService.stopImpact(args.id, userId);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    cloudHostWorkloads: async (
      _parent: unknown,
      args: { controllerId: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostWorkloadService.list(userId, args.controllerId);
      } catch (err) {
        toCloudHostSetupGraphQLError(err);
      }
    },
    cloudHostWorkloadCatalog: async (
      _parent: unknown,
      args: { containerKey?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      const tenantId =
        context.workspaceAccess?.tenantId ?? context.currentUser?.tenantId ?? userId;
      try {
        return await cloudHostWorkloadService.listCatalog(tenantId, args?.containerKey);
      } catch (err) {
        toCloudHostSetupGraphQLError(err);
      }
    },
    cloudHostSetupOperation: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      if (!mongoose.isValidObjectId(args.id)) return null;
      const doc = await CloudHostSetupOperation.findOne({ _id: args.id }).lean();
      if (!doc) return null;
      // 操作单无 workspaceId：经 host 的工作区归属校验（成员可操作本工作区资源）
      const hostVisible = await CloudHost.findOne({
        _id: doc.hostId,
        ...actorFilter(userId),
      })
        .select('_id')
        .lean();
      if (!hostVisible) return null;
      if (doc.status === 'RUNNING') {
        const updatedAt = doc.updatedAt instanceof Date ? doc.updatedAt.getTime() : 0;
        if (Date.now() - updatedAt > config.cloudHostSetupStaleMs) {
          await CloudHostSetupOperation.updateOne(
            { _id: args.id },
            {
              $set: {
                status: 'FAILED',
                error: '操作已中断，请重试',
                'steps.$[failed].status': 'FAILED',
              },
            },
            { arrayFilters: [{ 'failed.status': 'RUNNING' }] },
          ).catch(() => undefined);
          const refreshed = await CloudHostSetupOperation.findById(args.id).lean();
          return refreshed ? mapOperation(refreshed as Record<string, unknown>) : null;
        }
      }
      return mapOperation(doc as Record<string, unknown>);
    },
    cloudHostIssuesLinkages: async (
      _parent: unknown,
      args: { controllerId: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostIssuesLinkageService.list(userId, args.controllerId);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
  },
  Mutation: {
    createCloudHost: async (
      _parent: unknown,
      args: { input: { name: string; harnessKeys?: string[]; harnessTypes?: string[]; workloadIds?: string[]; createDefaultSession?: boolean | null; githubAccountId?: string | null; storageId?: string | null; specId: string; containerKey?: string | null } },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostService.create(userId, {
          name: args.input.name,
          harnessKeys: args.input.harnessKeys,
          harnessTypes: args.input.harnessTypes,
          workloadIds: args.input.workloadIds,
          githubAccountId: args.input.githubAccountId,
          storageId: args.input.storageId,
          specId: args.input.specId,
          ...(args.input.createDefaultSession === undefined || args.input.createDefaultSession === null
            ? {}
            : { createDefaultSession: args.input.createDefaultSession }),
          ...(args.input.containerKey === undefined
            ? {}
            : { containerKey: args.input.containerKey }),
        });
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    stopCloudHost: async (
      _parent: unknown,
      args: { id: string; force?: boolean | null; archiveStorage?: boolean | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostService.stop(
          args.id,
          userId,
          args.force === true,
          args.archiveStorage,
        );
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    deleteCloudHost: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostService.delete(args.id, userId);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    installCloudHostWorkload: async (
      _parent: unknown,
      args: { input: { controllerId: string; workloadId: string; params?: Record<string, unknown> } },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostWorkloadService.createInstallOperation({
          userId,
          controllerId: args.input.controllerId,
          workloadId: args.input.workloadId,
          params: args.input.params ?? undefined,
        });
      } catch (err) {
        toCloudHostSetupGraphQLError(err);
      }
    },
    setupCloudHostGithubProject: async (
      _parent: unknown,
      args: {
        input: {
          controllerId: string;
          accountId: string;
          repoFullName: string;
          targetPath: string;
          workloadIds?: string[];
          createSession?: boolean | null;
        };
      },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostGithubService.createOperation({
          userId,
          controllerId: args.input.controllerId,
          accountId: args.input.accountId,
          repoFullName: args.input.repoFullName,
          targetPath: args.input.targetPath,
          workloadIds: args.input.workloadIds,
          ...(args.input.createSession === undefined || args.input.createSession === null
            ? {}
            : { createSession: args.input.createSession }),
        });
      } catch (err) {
        toCloudHostSetupGraphQLError(err);
      }
    },
    retryCloudHostSetupOperation: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        const operation = await CloudHostSetupOperation.findOne({ _id: args.id }).lean();
        // 越界与不存在统一返回 Operation not found（不泄露存在性）
        if (!operation) throw new Error('Operation not found');
        // 操作单无 workspaceId：经 host 工作区归属校验（与详情口径一致）
        const hostVisible = await CloudHost.findOne({
          _id: (operation as unknown as { hostId: unknown }).hostId,
          ...actorFilter(userId),
        })
          .select('_id')
          .lean();
        if (!hostVisible) throw new Error('Operation not found');
        if (operation.kind === 'githubSetup') {
          return await cloudHostGithubService.retry(args.id, userId);
        }
        return await cloudHostWorkloadService.retryInstall(args.id, userId);
      } catch (err) {
        toCloudHostSetupGraphQLError(err);
      }
    },
    createCloudHostIssuesLinkage: async (
      _parent: unknown,
      args: { input: CloudHostIssuesLinkageInput },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      const input = normalizeIssuesLinkageInput(args.input);
      try {
        return await cloudHostIssuesLinkageService.create(userId, input);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    updateCloudHostIssuesLinkage: async (
      _parent: unknown,
      args: { id: string; input: CloudHostIssuesLinkageInput },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      const input = normalizeIssuesLinkageInput(args.input);
      try {
        return await cloudHostIssuesLinkageService.update(userId, args.id, input);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    deleteCloudHostIssuesLinkage: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostIssuesLinkageService.remove(userId, args.id);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    cleanupCloudHostIssuesLabels: async (
      _parent: unknown,
      args: { controllerId: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostIssuesLinkageService.cleanup(userId, args.controllerId);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
    upgradeCloudHostAgentGear: async (
      _parent: unknown,
      args: { controllerId: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      try {
        return await cloudHostService.upgradeCloudHostAgentGear(args.controllerId, userId);
      } catch (err) {
        toCloudHostGraphQLError(err);
      }
    },
  },
  CloudHost: {
    defaultWorkingDirectory: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const directoryId = hostDirectoryId(parent);
      const userId = hostUserId(context, parent);
      if (!directoryId || !userId) return config.cloudHostDefaultWorkspace;
      const loaders = getCloudHostLoaders(context ?? ({} as AuthContext), userId);
      const directory = await loaders.workingDirectory.load(directoryId);
      return resolveDefaultWorkingDirectoryPath(
        parent,
        directory,
        userId,
        Boolean(getWorkspaceContext()),
      );
    },
    defaultWorkspace: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const directoryId = hostDirectoryId(parent);
      const userId = hostUserId(context, parent);
      if (!directoryId || !userId) return config.cloudHostDefaultWorkspace;
      const loaders = getCloudHostLoaders(context ?? ({} as AuthContext), userId);
      const directory = await loaders.workingDirectory.load(directoryId);
      return resolveDefaultWorkingDirectoryPath(
        parent,
        directory,
        userId,
        Boolean(getWorkspaceContext()),
      );
    },
    hasDefaultWorkingDirectory: (parent: Doc) => Boolean(hostDirectoryId(parent)),
    hasDefaultWorkspace: (parent: Doc) => Boolean(hostDirectoryId(parent)),
    // 工作组件版本信息（字段级）：loader 取 current + service 组装 latest；单字段失败降级兜底。
    agentGearVersion: async (parent: Doc, _args: unknown, context: AuthContext) => {
      try {
        const userId = context?.currentUser?.id;
        let currentVersionOverride: string | null | undefined;
        if (userId) {
          const loaders = getCloudHostLoaders(context, userId);
          const containerId = parent.containerId ? String(parent.containerId) : '';
          currentVersionOverride = containerId
            ? await loaders.containerAgentGearVersion.load(containerId)
            : null;
        }
        return await cloudHostService.getAgentGearVersionInfo(parent, currentVersionOverride);
      } catch (err) {
        rootLogger.warn(
          { event: 'agent-gear-version-field-failed', err },
          'agentGearVersion field degraded',
        );
        return {
          currentVersion: null,
          latestVersion: null,
          upgradeAvailable: false,
          autoUpdateIntervalMinutes: config.agentGearAutoUpdateIntervalMinutes,
        };
      }
    },
    storage: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const storageId = parent.storageId ? String(parent.storageId) : '';
      const userId = context?.currentUser?.id;
      if (!storageId || !userId) return null;
      const loaders = getCloudHostLoaders(context, userId);
      const entry = await loaders.hostStorage.load(storageId);
      return entry?.summary ?? null;
    },
    spec: async (parent: Doc) => {
      const snapshot = buildCloudHostSpecSnapshot(parent);
      if (!snapshot) return null;
      try {
        return {
          ...snapshot,
          hourlyCredits: await cloudHostSpecService.quoteHourlyCredits({
            cpu: snapshot.cpu,
            memoryGi: snapshot.memoryGi,
            ephemeralStorageGi: snapshot.ephemeralStorageGi,
          }),
        };
      } catch {
        return { ...snapshot, hourlyCredits: fallbackSpecHourlyCredits(snapshot) };
      }
    },
    storageRestoring: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (parent.status !== 'STARTING') return false;
      const storageId = parent.storageId ? String(parent.storageId) : '';
      const userId = context?.currentUser?.id;
      if (!storageId || !userId) return false;
      const loaders = getCloudHostLoaders(context, userId);
      const entry = await loaders.hostStorage.load(storageId);
      return Boolean(entry?.hasCurrentArchive);
    },
    workloadInstalling: async (parent: Doc, _args: unknown, context: AuthContext) => {
      // currentWorkloadName 仅在 STARTING 初始化阶段写入；非 STARTING 直接返回 null，零查询。
      if (parent.status !== 'STARTING') return null;
      const hostId = String(parent.id ?? parent._id ?? '');
      const userId = hostUserId(context, parent);
      if (!hostId || !userId) return null;
      const loaders = getCloudHostLoaders(context ?? ({} as AuthContext), userId);
      return loaders.workloadInstalling.load(hostId);
    },
  },
  Controller: {
    cloudHost: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      if (!userId || parent.type !== 'cloud') return null;
      const controllerId = String(parent.id ?? parent._id ?? '');
      if (!controllerId) return null;
      // 工作区上下文内按工作区可见集查询（团队成员可查看他人创建的云容器）；
      // 无上下文（引擎/内部/迁移）仍回退 userId 归属校验。
      const loaders = getCloudHostLoaders(context, userId);
      const host = await loaders.controllerCloudHost.load(controllerId);
      if (!host) return null;
      const activeSessionCount = await loaders.activeSessionCount.load(controllerId);
      return cloudHostService.mapCloudHost(host as Doc, activeSessionCount);
    },
  },
};
