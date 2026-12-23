import mongoose from 'mongoose';
import { Controller } from '../models/controller.js';
import {
  actorFilter,
  assertWorkspaceWritable,
  getWorkspaceContext,
} from './workspace-context.js';
import { workflowConcurrencyScheduler } from './workflow/workflow-concurrency-scheduler.js';
import { logger as rootLogger } from '../observability/logger.js';
import { ControllerKey } from '../models/controller-key.js';
import { CloudHost } from '../models/cloud-host.js';
import { McpServer } from '../models/mcp-server.js';
import { CustomMcpServer } from '../models/custom-mcp-server.js';
import { evictKeyById } from './key-cache.js';
import { commandService } from './command.js';
import { PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES } from './platform-mcp-servers.js';

export interface ControllerDefaultMcpInput {
  useAllEnabled: boolean;
  serverIds?: string[] | null;
  /** 未传（undefined）时保留控制器既有自定义 MCP 配置（旧客户端兼容） */
  customMcpServerIds?: string[] | null;
}

/** 云控制器（type=cloud）拒绝文案（契约错误表逐字；resolver 白名单透传的单一来源）。 */
export const CLOUD_CONTROLLER_RENAME_REJECTED = 'cloud controller cannot be renamed';
export const CLOUD_CONTROLLER_UNBIND_REJECTED = 'cloud controller cannot be unbound';

const log = rootLogger.child({ component: 'controller-service' });

export const MAX_CONCURRENT_WORKFLOWS_INVALID_MESSAGE =
  'maxConcurrentWorkflows must be an integer between 1 and 100';

const DEFAULT_MAX_CONCURRENT_WORKFLOWS = 2;
const MIN_MAX_CONCURRENT_WORKFLOWS = 1;
const MAX_MAX_CONCURRENT_WORKFLOWS = 100;

/** 读侧归一：仅合法整数 1..100 原样返回，缺失/非法/历史脏值统一归一为默认 2。 */
export function normalizeMaxConcurrentWorkflows(raw: unknown): number {
  if (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= MIN_MAX_CONCURRENT_WORKFLOWS &&
    raw <= MAX_MAX_CONCURRENT_WORKFLOWS
  ) {
    return raw;
  }
  return DEFAULT_MAX_CONCURRENT_WORKFLOWS;
}

export class ControllerService {
  async findAllByUser(userId: string): Promise<Record<string, unknown>[]> {
    const controllers = await Controller.find({ ...actorFilter(userId) }).sort({ createdAt: -1 }).lean();
    // 软删除的云容器不再展示（Controller/会话保留）。普通主机不受影响。
    const cloudControllerIds = controllers
      .filter((controller) => controller.type === 'cloud')
      .map((controller) => controller._id);
    if (cloudControllerIds.length === 0) {
      return controllers.map(this.mapController.bind(this));
    }
    const deletedHosts = await CloudHost.find({
      controllerId: { $in: cloudControllerIds },
      deletedAt: { $ne: null },
    })
      .select('controllerId')
      .lean();
    const deleted = new Set(deletedHosts.map((host) => String(host.controllerId)));
    return controllers
      .filter((controller) => !deleted.has(String(controller._id)))
      .map(this.mapController.bind(this));
  }

  /** 预创建云容器 Controller（由 agent-api 编排；register upsert 不覆盖用户命名）。 */
  async createCloudHostController(
    userId: string,
    controllerId: string,
    name: string,
    keyId: string,
  ): Promise<Record<string, unknown>> {
    const controller = await Controller.create({
      _id: controllerId,
      userId,
      name,
      hostname: name,
      type: 'cloud',
      status: 'registering',
      keyId,
      version: '0.0.0',
    });
    return this.mapController(controller.toObject());
  }

  /** 云容器删除后 Controller 留档：仅置连接态 offline。 */
  async markCloudHostOffline(controllerId: string, userId: string): Promise<boolean> {
    const result = await Controller.findOneAndUpdate(
      { _id: controllerId, ...actorFilter(userId), type: 'cloud' },
      { $set: { status: 'offline' } },
    );
    return result !== null;
  }

  async findById(id: string, userId: string): Promise<Record<string, unknown> | null> {
    const controller = await Controller.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!controller) return null;
    return this.mapController(controller);
  }

  /**
   * 请求级批量读取控制器（列表关联字段 Loader 单源）：
   * 单次 `$in` + 与 findById 相同的 actorFilter 可见性口径；不可见/不存在项不进入 Map。
   */
  async findByIds(
    ids: string[],
    userId: string,
  ): Promise<Map<string, Record<string, unknown>>> {
    const validIds = [...new Set(ids.filter((id) => mongoose.isValidObjectId(id)))];
    if (validIds.length === 0) return new Map();
    const controllers = await Controller.find({
      _id: { $in: validIds },
      ...actorFilter(userId),
    }).lean();
    const result = new Map<string, Record<string, unknown>>();
    for (const controller of controllers) {
      const mapped = this.mapController(controller);
      result.set(String(mapped.id), mapped);
    }
    return result;
  }

  async rename(id: string, userId: string, name: string): Promise<Record<string, unknown> | null> {
    // 先查存在性与类型：云容器名称由 createCloudHost 编排，拒绝改名且零副作用。
    const existing = await Controller.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!existing) return null;
    if (existing.type === 'cloud') {
      throw new Error(CLOUD_CONTROLLER_RENAME_REJECTED);
    }
    const controller = await Controller.findOneAndUpdate(
      { _id: id, ...actorFilter(userId) },
      { name },
      { returnDocument: 'after' },
    ).lean();
    if (!controller) return null;
    return this.mapController(controller);
  }

  async unbind(id: string, userId: string): Promise<boolean> {
    const controller = await Controller.findOne({ _id: id, ...actorFilter(userId) });
    if (!controller) return false;
    // 拒绝必须先于任何副作用（sendShutdown / evict / 删除）：云容器凭据与档案由生命周期流程管理。
    if (controller.type === 'cloud') {
      throw new Error(CLOUD_CONTROLLER_UNBIND_REJECTED);
    }

    const keyId = controller.keyId.toString();
    const controllerType = String(controller.type ?? '');

    // 解绑级联（D5）：清理该控制器下 REPO 来源已配置工作流与 Issues 联动配置（含仓库标签），
    // best-effort——失败只告警、不阻断解绑（对齐 cloudHostService.delete 先例）。
    await this.cascadeRepoScopedResources(id, userId, controllerType);

    // Send shutdown to connected controller
    await commandService.sendShutdown(keyId);

    // Evict key from Redis cache
    await evictKeyById(keyId);

    // Delete the key and controller
    await ControllerKey.deleteOne({ _id: keyId });
    await Controller.deleteOne({ _id: id });

    return true;
  }

  /**
   * 解绑 / 删除前级联清理控制器下的关联资源（best-effort，D5）：
   * - REPO 来源已配置工作流（`deleteRepoScopedByController`）；
   * - GitHub Issues 联动配置 + 仓库触发标签（`cleanup` → 失败仍 `deleteByController` 兜底）。
   *
   * 使用动态 import 规避「controller ↔ controller-workspace ↔ configured」模块环；
   * 单步失败只告警，不阻断解绑（工作流平台来源与实例历史不受影响）。
   */
  private async cascadeRepoScopedResources(
    controllerId: string,
    userId: string,
    controllerType: string,
  ): Promise<void> {
    if (controllerType !== 'local' && controllerType !== 'cloud') return;
    try {
      const { configuredWorkflowService } = await import('./workflow/configured.js');
      await configuredWorkflowService.deleteRepoScopedByController(controllerId);
    } catch (err) {
      log.warn({ err, controllerId }, 'cascade configured workflows failed');
    }
    if (controllerType !== 'local') return;
    try {
      const { cloudHostIssuesLinkageService } = await import('./cloud-host-issues-linkage.js');
      try {
        await cloudHostIssuesLinkageService.cleanup(userId, controllerId);
      } catch (err) {
        log.warn({ err, controllerId }, 'cascade issues linkage cleanup failed');
      }
      await cloudHostIssuesLinkageService.deleteByController(controllerId);
    } catch (err) {
      log.warn({ err, controllerId }, 'cascade issues linkage delete failed');
    }
  }

  /**
   * 设置控制器最大同时执行工作流数（Issue #882）。
   * 顺序：只读工作区断言（零副作用）→ 整数范围校验 → 归属可见性查询 → 保存 → 异步 wake。
   */
  async setMaxConcurrentWorkflows(
    userId: string,
    controllerId: string,
    value: number,
  ): Promise<Record<string, unknown> | null> {
    assertWorkspaceWritable(getWorkspaceContext());
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < (MIN_MAX_CONCURRENT_WORKFLOWS ?? 1) ||
      value > (MAX_MAX_CONCURRENT_WORKFLOWS ?? 100)
    ) {
      throw new Error(MAX_CONCURRENT_WORKFLOWS_INVALID_MESSAGE);
    }
    if (!mongoose.isValidObjectId(controllerId)) {
      return null;
    }
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) });
    if (!controller) return null;
    controller.set('maxConcurrentWorkflows', value);
    await controller.save();
    workflowConcurrencyScheduler.wake(controllerId);
    log.info(
      {
        event: 'controller.settings.updated',
        controllerId,
        maxConcurrentWorkflows: value,
        userId,
      },
      'controller concurrency setting updated',
    );
    return this.mapController(controller.toObject() as Record<string, unknown>);
  }

  async setWorktreeDir(id: string, userId: string, worktreeDir: string): Promise<Record<string, unknown> | null> {
    const controller = await Controller.findOneAndUpdate(
      { _id: id, ...actorFilter(userId) },
      { worktreeDir },
      { returnDocument: 'after' },
    ).lean();
    if (!controller) return null;
    return this.mapController(controller);
  }

  /**
   * 保存控制器默认 MCP。
   * - useAllEnabled=true：忽略入参 serverIds 并归一为 []（保持动态跟随新增 MCP）
   * - useAllEnabled=false：serverIds 去重后逐个校验归属与启用状态，非法/停用/不存在统一 MCP_SERVER_NOT_FOUND
   * - customMcpServerIds：与 useAllEnabled 独立（自定义 MCP 无启用开关）；去重后校验当前工作区可见，
   *   非法/不可见统一 CUSTOM_MCP_SERVER_NOT_FOUND；未传时保留既有配置。
   */
  async setDefaultMcp(
    userId: string,
    controllerId: string,
    input: ControllerDefaultMcpInput,
  ): Promise<Record<string, unknown> | null> {
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) });
    if (!controller) return null;

    const useAllEnabled = input.useAllEnabled !== false;
    let serverIds: string[] = [];
    if (!useAllEnabled) {
      serverIds = Array.from(
        new Set((input.serverIds ?? []).filter((id): id is string => typeof id === 'string' && id.length > 0)),
      );
      if (serverIds.some((id) => !mongoose.isValidObjectId(id))) {
        throw new Error('MCP_SERVER_NOT_FOUND');
      }
      if (serverIds.length > 0) {
        const selectable = await McpServer.countDocuments({
          _id: { $in: serverIds },
          userId,
          enabled: true,
          name: { $nin: PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES },
        });
        if (selectable !== serverIds.length) {
          // C-11：系统自动注入的平台服务不可手动选择——给出专用错误，
          // 而不是笼统的「MCP 不存在」，便于前端提示可操作的原因。
          const platformSelected = await McpServer.exists({
            _id: { $in: serverIds },
            userId,
            name: { $in: PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES },
          });
          throw new Error(platformSelected ? 'MCP_SERVER_NOT_SELECTABLE' : 'MCP_SERVER_NOT_FOUND');
        }
      }
    }

    const existingDefaultMcp = (controller.defaultMcp ?? {}) as {
      customMcpServerIds?: unknown[] | null;
    };
    let customMcpServerIds: string[] = (existingDefaultMcp.customMcpServerIds ?? []).map(String);
    if (input.customMcpServerIds !== undefined) {
      customMcpServerIds = Array.from(
        new Set(
          (input.customMcpServerIds ?? []).filter(
            (id): id is string => typeof id === 'string' && id.length > 0,
          ),
        ),
      );
      if (customMcpServerIds.some((id) => !mongoose.isValidObjectId(id))) {
        throw new Error('CUSTOM_MCP_SERVER_NOT_FOUND');
      }
      if (customMcpServerIds.length > 0) {
        const visible = await CustomMcpServer.find({ _id: { $in: customMcpServerIds } })
          .select('_id')
          .lean();
        if (visible.length !== customMcpServerIds.length) {
          throw new Error('CUSTOM_MCP_SERVER_NOT_FOUND');
        }
      }
    }

    controller.set('defaultMcp', { useAllEnabled, serverIds, customMcpServerIds });
    await controller.save();
    return this.mapController(controller.toObject());
  }

  private mapController(controller: Record<string, unknown>): Record<string, unknown> {
    const rawDefaultMcp = (controller.defaultMcp ?? {}) as {
      useAllEnabled?: boolean | null;
      serverIds?: unknown[] | null;
      customMcpServerIds?: unknown[] | null;
    };
    return {
      id: (controller._id as mongoose.Types.ObjectId).toString(),
      name: controller.name,
      hostname: controller.hostname,
      type: controller.type,
      status: controller.status,
      keyId: (controller.keyId as mongoose.Types.ObjectId).toString(),
      version: controller.version,
      maxConcurrentWorkflows: normalizeMaxConcurrentWorkflows(controller.maxConcurrentWorkflows),
      worktreeDir: (controller as any).worktreeDir || null,
      // 交互式 PTY 终端能力（存量文档缺字段归一 false，非空 GraphQL 字段防崩）
      ptyAvailable: controller.ptyAvailable === true,
      resourceScopeCapabilities:
        controller.resourceScopeCapabilities &&
        typeof controller.resourceScopeCapabilities === 'object'
          ? {
              supported:
                (controller.resourceScopeCapabilities as { supported?: unknown }).supported === true,
              cgroupV2:
                (controller.resourceScopeCapabilities as { cgroupV2?: unknown }).cgroupV2 === true,
              dockerProxy:
                (controller.resourceScopeCapabilities as { dockerProxy?: unknown }).dockerProxy ===
                true,
              platform:
                typeof (controller.resourceScopeCapabilities as { platform?: unknown }).platform ===
                'string'
                  ? String((controller.resourceScopeCapabilities as { platform: string }).platform)
                  : null,
            }
          : null,
      lastHeartbeatAt: controller.lastHeartbeatAt ? (controller.lastHeartbeatAt as Date).toISOString() : null,
      createdAt: (controller.createdAt as Date).toISOString(),
      updatedAt: (controller.updatedAt as Date).toISOString(),
      defaultMcp: {
        useAllEnabled: rawDefaultMcp.useAllEnabled !== false,
        serverIds: (rawDefaultMcp.serverIds ?? []).map((id) => String(id)),
        customMcpServerIds: (rawDefaultMcp.customMcpServerIds ?? []).map((id) => String(id)),
      },
    };
  }
}

export const controllerService = new ControllerService();
