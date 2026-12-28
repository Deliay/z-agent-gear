import { GraphQLError } from 'graphql';
import {
  controllerKeyService,
  CLOUD_CONTROLLER_KEY_REGENERATE_REJECTED,
} from '../../services/controller-key.js';
import {
  controllerService,
  CLOUD_CONTROLLER_RENAME_REJECTED,
  CLOUD_CONTROLLER_UNBIND_REJECTED,
  MAX_CONCURRENT_WORKFLOWS_INVALID_MESSAGE,
} from '../../services/controller.js';
import {
  normalizeMaxConcurrentWorkflows,
  DEFAULT_MAX_CONCURRENT_WORKFLOWS,
} from '../../models/controller.js';
import { WORKSPACE_READ_ONLY_MESSAGE } from '../../services/workspace-context.js';
import {
  emptyWorkflowConcurrency,
  loadWorkflowConcurrencyForControllers,
} from '../../services/workflow/workflow-concurrency-query.js';
import { McpServer } from '../../models/mcp-server.js';
import { CustomMcpServer } from '../../models/custom-mcp-server.js';
import { getLatestAgentGearVersion } from '../../services/agent-gear-version.js';
import type { AuthContext } from './auth.js';

type Doc = Record<string, unknown>;

/** 云控制器拒绝文案白名单：仅这些文案逐字透传为 GraphQLError，其余错误按现状冒泡。 */
const CLOUD_REJECT_MESSAGES = new Set<string>([
  CLOUD_CONTROLLER_RENAME_REJECTED,
  CLOUD_CONTROLLER_UNBIND_REJECTED,
  CLOUD_CONTROLLER_KEY_REGENERATE_REJECTED,
]);

function rethrowCloudReject(err: unknown): never {
  if (err instanceof GraphQLError) throw err;
  if (err instanceof Error && CLOUD_REJECT_MESSAGES.has(err.message)) {
    throw new GraphQLError(err.message);
  }
  throw err;
}

export const controllerResolvers = {
  Controller: {
    /**
     * 交互式终端能力（Issue #725）：存量文档缺字段时归一为 false，避免非空字段崩查询。
     */
    ptyAvailable: (parent: Doc) => parent.ptyAvailable === true,
    ptyFeatures: (parent: Doc) => {
      const raw = parent.ptyFeatures as { tuiAttach?: unknown; ptyCliHook?: unknown } | null | undefined;
      return {
        tuiAttach: raw?.tuiAttach === true,
        ptyCliHook: raw?.ptyCliHook === true,
      };
    },
    resourceScopeCapabilities: (parent: Doc) => {
      const raw = parent.resourceScopeCapabilities as
        | { supported?: unknown; cgroupV2?: unknown; dockerProxy?: unknown; platform?: unknown }
        | null
        | undefined;
      if (!raw || typeof raw !== 'object') return null;
      return {
        supported: raw.supported === true,
        cgroupV2: raw.cgroupV2 === true,
        dockerProxy: raw.dockerProxy === true,
        platform: typeof raw.platform === 'string' ? raw.platform : null,
      };
    },
    /**
     * 默认 MCP 归一：历史行缺失 → { useAllEnabled: true, serverIds: [], customMcpServerIds: [] }；
     * serverIds / customMcpServerIds 输出为字符串数组，并过滤已被删除的服务
     * （展示口径，保存时校验严格）。customMcpServerIds 与 useAllEnabled 独立。
     */
    defaultMcp: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const raw = (parent.defaultMcp ?? {}) as {
        useAllEnabled?: boolean | null;
        serverIds?: unknown[] | null;
        customMcpServerIds?: unknown[] | null;
      };
      const useAllEnabled = raw.useAllEnabled !== false;
      const serverIds = (raw.serverIds ?? []).map((id) => String(id));
      const customMcpServerIds = (raw.customMcpServerIds ?? []).map((id) => String(id));
      const userId = context.currentUser?.id;
      if (!userId) return { useAllEnabled, serverIds, customMcpServerIds };

      const [existingServers, existingCustom] = await Promise.all([
        serverIds.length === 0
          ? Promise.resolve([])
          : McpServer.find({ _id: { $in: serverIds }, userId })
              .select('_id')
              .lean(),
        customMcpServerIds.length === 0
          ? Promise.resolve([])
          : CustomMcpServer.find({ _id: { $in: customMcpServerIds } })
              .select('_id')
              .lean(),
      ]);
      const existingIds = new Set(existingServers.map((server) => String(server._id)));
      const existingCustomIds = new Set(existingCustom.map((server) => String(server._id)));
      return {
        useAllEnabled,
        serverIds: serverIds.filter((id) => existingIds.has(id)),
        customMcpServerIds: customMcpServerIds.filter((id) => existingCustomIds.has(id)),
      };
    },
    /**
     * 本地控制器 agent-gear 版本信息（只读派生，D12）：
     * 仅 `type=local` 求值；云容器 / 其它类型返回 null（云走 `CloudHost.agentGearVersion`）。
     * 最新版本获取失败只降级 `latestVersion=null`，不拖垮 `controllers` 查询。
     */
    agentGearVersion: async (parent: Doc) => {
      if (parent.type !== 'local') return null;
      const currentVersion =
        typeof parent.version === 'string' && parent.version.trim() !== ''
          ? parent.version
          : null;
      let latestVersion: string | null = null;
      try {
        latestVersion = await getLatestAgentGearVersion();
      } catch {
        latestVersion = null;
      }
      return {
        currentVersion,
        latestVersion,
        upgradeAvailable: Boolean(
          currentVersion && latestVersion && currentVersion !== latestVersion,
        ),
      };
    },
    /** 单个控制器最大同时执行工作流数；存量缺失/非法读侧归一为 2。 */
    maxConcurrentWorkflows: (parent: Doc) =>
      normalizeMaxConcurrentWorkflows(parent.maxConcurrentWorkflows),
    /** 只读派生并发概览（按请求工作区可见性；请求级 loader 批量装载，降级安全空概览）。 */
    workflowConcurrency: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const controllerId = parent.id ? String(parent.id) : parent._id ? String(parent._id) : '';
      if (!controllerId) {
        return emptyWorkflowConcurrency(
          normalizeMaxConcurrentWorkflows(parent.maxConcurrentWorkflows),
        );
      }
      const fallbackMax = normalizeMaxConcurrentWorkflows(
        parent.maxConcurrentWorkflows ?? DEFAULT_MAX_CONCURRENT_WORKFLOWS,
      );
      try {
        if (context.loaders?.controllerWorkflowConcurrency) {
          return await context.loaders.controllerWorkflowConcurrency.load(controllerId);
        }
        const userId = context.currentUser?.id ?? '';
        const controllers = new Map<string, Doc>([[controllerId, parent]]);
        const map = await loadWorkflowConcurrencyForControllers([controllerId], {
          userId,
          controllers,
        });
        return map.get(controllerId) ?? emptyWorkflowConcurrency(fallbackMax);
      } catch {
        return emptyWorkflowConcurrency(fallbackMax);
      }
    },
  },
  Query: {
    controllerKeys: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return controllerKeyService.findAllByUser(context.currentUser.id);
    },
    controllers: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return controllerService.findAllByUser(context.currentUser.id);
    },
    controller: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return controllerService.findById(args.id, context.currentUser.id);
    },
  },
  Mutation: {
    createControllerKey: async (
      _parent: unknown,
      args: { input: { name: string; type: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return controllerKeyService.create(context.currentUser.id, args.input);
    },
    renameControllerKey: async (
      _parent: unknown,
      args: { input: { id: string; name: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const result = await controllerKeyService.rename(
        args.input.id,
        context.currentUser.id,
        args.input.name,
      );
      if (!result) {
        throw new GraphQLError('Key not found');
      }
      return result;
    },
    renameController: async (
      _parent: unknown,
      args: { input: { id: string; name: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        const result = await controllerService.rename(
          args.input.id,
          context.currentUser.id,
          args.input.name,
        );
        if (!result) {
          throw new GraphQLError('Controller not found');
        }
        return result;
      } catch (err) {
        rethrowCloudReject(err);
      }
    },
    unbindController: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await controllerService.unbind(args.id, context.currentUser.id);
      } catch (err) {
        rethrowCloudReject(err);
      }
    },
    setControllerWorktreeDir: async (
      _parent: unknown,
      args: { controllerId: string; worktreeDir: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const result = await controllerService.setWorktreeDir(
        args.controllerId,
        context.currentUser.id,
        args.worktreeDir,
      );
      if (!result) {
        throw new GraphQLError('Controller not found');
      }
      return result;
    },
    setControllerDefaultMcp: async (
      _parent: unknown,
      args: {
        controllerId: string;
        useAllEnabled: boolean;
        serverIds?: string[] | null;
        customMcpServerIds?: string[] | null;
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        const result = await controllerService.setDefaultMcp(
          context.currentUser.id,
          args.controllerId,
          {
            useAllEnabled: args.useAllEnabled,
            serverIds: args.serverIds,
            customMcpServerIds: args.customMcpServerIds,
          },
        );
        if (!result) {
          throw new GraphQLError('Controller not found');
        }
        return result;
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        if (
          (err as Error).message === 'MCP_SERVER_NOT_FOUND' ||
          (err as Error).message === 'MCP_SERVER_NOT_SELECTABLE' ||
          (err as Error).message === 'CUSTOM_MCP_SERVER_NOT_FOUND'
        ) {
          throw new GraphQLError((err as Error).message);
        }
        throw new GraphQLError((err as Error).message);
      }
    },
    setControllerMaxConcurrentWorkflows: async (
      _parent: unknown,
      args: { controllerId: string; maxConcurrentWorkflows: number },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        const result = await controllerService.setMaxConcurrentWorkflows(
          context.currentUser.id,
          args.controllerId,
          args.maxConcurrentWorkflows,
        );
        if (!result) {
          throw new GraphQLError('Controller not found');
        }
        return result;
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        const message = (err as Error).message;
        if (
          message === MAX_CONCURRENT_WORKFLOWS_INVALID_MESSAGE ||
          message === WORKSPACE_READ_ONLY_MESSAGE ||
          message === 'Controller not found'
        ) {
          throw new GraphQLError(message);
        }
        throw err;
      }
    },
    regenerateControllerKey: async (
      _parent: unknown,
      args: { input: { controllerId: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        const result = await controllerKeyService.regenerate(
          args.input.controllerId,
          context.currentUser.id,
        );
        if (!result) {
          throw new GraphQLError('Controller not found');
        }
        return result;
      } catch (err) {
        rethrowCloudReject(err);
      }
    },
  },
};
