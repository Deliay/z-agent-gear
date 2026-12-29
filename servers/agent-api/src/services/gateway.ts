import mongoose from 'mongoose';
import { Gateway } from '../models/gateway.js';
import { Controller } from '../models/controller.js';
import { actorFilter } from './workspace-context.js';
import { publish } from '../middleware/publish.js';
import { config } from '../config/index.js';
import { buildGatewayEndpoint } from './gateway-endpoint.js';
import { Session } from '../models/session.js';
import {
  assertWorkspaceWritable,
  getWorkspaceContext,
  type WorkspaceContext,
} from './workspace-context.js';
import { signGatewayPreviewToken } from './gateway-preview-token.js';
import { logger as rootLogger } from '../observability/logger.js';

const COMMAND_CHANNEL = 'port-forward:command';
const logger = rootLogger.child({ component: 'gateway-preview' });

export type GatewayServiceErrorCode = 'NOT_FOUND' | 'BAD_USER_INPUT' | 'FORBIDDEN';

export class GatewayServiceError extends Error {
  readonly code: GatewayServiceErrorCode;

  constructor(message: string, code: GatewayServiceErrorCode) {
    super(message);
    this.name = 'GatewayServiceError';
    this.code = code;
  }
}

function isPersonalGlobalContext(context: WorkspaceContext | undefined, userId: string): boolean {
  return Boolean(
    context &&
      context.type === 'global' &&
      context.tenantId === userId &&
      context.id === context.globalWorkspaceId,
  );
}

/** 个人租户存量控制器（workspaceId == null）兜底：必须绕过 workspace-scope 注入直接查原生集合。 */
async function findLegacyPersonalController(
  controllerId: string,
  userId: string,
): Promise<Record<string, unknown> | null> {
  if (!mongoose.isValidObjectId(controllerId) || !mongoose.isValidObjectId(userId)) return null;
  try {
    return (await (Controller as unknown as { collection: { findOne: (f: Record<string, unknown>) => Promise<Record<string, unknown> | null> } })
      .collection.findOne({
        _id: new mongoose.Types.ObjectId(controllerId),
        userId: new mongoose.Types.ObjectId(userId),
        workspaceId: null,
      })) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

async function findVisibleController(
  controllerId: string,
  userId: string,
): Promise<Record<string, unknown> | null> {
  const context = getWorkspaceContext();
  const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
  if (controller) return controller as Record<string, unknown>;
  if (isPersonalGlobalContext(context, userId)) {
    return findLegacyPersonalController(controllerId, userId);
  }
  return null;
}

export class GatewayService {
  async findAllByController(controllerId: string, userId: string): Promise<{ gateways: Record<string, unknown>[]; total: number; limit: number }> {
    const context = getWorkspaceContext();
    let docs: Record<string, unknown>[];
    if (context) {
      const controller = await findVisibleController(controllerId, userId);
      if (!controller) {
        throw new GatewayServiceError('Controller not found', 'NOT_FOUND');
      }
      docs = (await Gateway.find({ controllerId, tenantId: context.tenantId }).sort({ name: 1 }).lean()) as Record<string, unknown>[];
    } else {
      docs = (await Gateway.find({ controllerId, userId }).sort({ name: 1 }).lean()) as Record<string, unknown>[];
    }
    return {
      gateways: docs.map((doc) => this.mapGateway(doc)),
      total: docs.length,
      limit: config.gatewayMaxPerController,
    };
  }

  async create(
    controllerId: string,
    userId: string,
    name: string,
    port: number,
    maxPerController: number,
    resourceScopeId?: string | null,
  ): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const controller = await findVisibleController(controllerId, userId);
    if (!controller) {
      throw new GatewayServiceError('Controller not found', 'NOT_FOUND');
    }
    if (controller.status !== 'online') {
      throw new GatewayServiceError('Controller is not online', 'BAD_USER_INPUT');
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new GatewayServiceError('Name can only contain letters, numbers, hyphens, and underscores', 'BAD_USER_INPUT');
    }
    if (name.length < 1 || name.length > 50) {
      throw new GatewayServiceError('Name length must be 1-50 characters', 'BAD_USER_INPUT');
    }

    // 控制器级计数（与 { controllerId, name } 唯一索引对齐，覆盖 GraphQL 与 MCP 共享控制器）
    const count = await Gateway.countDocuments({ controllerId });
    if (count >= maxPerController) {
      throw new GatewayServiceError(`Maximum ${maxPerController} gateways per controller`, 'BAD_USER_INPUT');
    }

    const existing = await Gateway.findOne({ controllerId, name });
    if (existing) {
      throw new GatewayServiceError('Gateway name already exists', 'BAD_USER_INPUT');
    }

    const context = getWorkspaceContext();
    const doc = await Gateway.create({
      controllerId,
      userId,
      ...(context?.tenantId ? { tenantId: context.tenantId } : {}),
      name,
      port,
      status: 'active',
      ...(resourceScopeId ? { resourceScopeId } : {}),
    });

    await publish(COMMAND_CHANNEL, {
      type: 'tunnel:create',
      controllerId,
      port,
    });

    return this.mapGateway(doc.toObject());
  }

  /** 根进程域释放：按 resourceScopeId + tenantId 精确删除并逐条发送 tunnel:close。 */
  async deleteByScope(scope: {
    _id: string;
    tenantId: string;
  }): Promise<{ deleted: number; failed: number; errors: string[] }> {
    const errors: string[] = [];
    let deleted = 0;
    let failed = 0;
    const rows = await Gateway.find({
      resourceScopeId: scope._id,
      tenantId: scope.tenantId,
    }).lean();
    for (const row of rows) {
      try {
        const removed = await Gateway.findOneAndDelete({
          _id: row._id,
          resourceScopeId: scope._id,
          tenantId: scope.tenantId,
        }).lean();
        if (!removed) continue;
        deleted += 1;
        try {
          await publish(COMMAND_CHANNEL, {
            type: 'tunnel:close',
            controllerId: String(row.controllerId),
            port: row.port,
          });
        } catch (err) {
          failed += 1;
          errors.push(
            `gateway ${String(row._id)} tunnel close: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } catch (err) {
        failed += 1;
        errors.push(
          `gateway ${String(row._id)} delete: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { deleted, failed, errors };
  }

  async delete(controllerId: string, userId: string, name: string): Promise<boolean> {
    const context = getWorkspaceContext();
    assertWorkspaceWritable(context);
    let result: Record<string, unknown> | null;
    if (context) {
      const controller = await findVisibleController(controllerId, userId);
      if (!controller) {
        throw new GatewayServiceError('Controller not found', 'NOT_FOUND');
      }
      result = (await Gateway.findOneAndDelete({
        controllerId,
        name,
        tenantId: context.tenantId,
      }).lean()) as Record<string, unknown> | null;
    } else {
      result = (await Gateway.findOneAndDelete({ controllerId, userId, name }).lean()) as Record<string, unknown> | null;
    }
    if (!result) {
      return false;
    }

    await publish(COMMAND_CHANNEL, {
      type: 'tunnel:close',
      controllerId,
      port: result.port,
    });
    return true;
  }

  /** 签发会话内应用预览短时令牌（提案 §3.1 / §6.3）。 */
  async createPreviewToken(input: {
    userId: string;
    sessionId?: string | null;
    controllerId: string;
    gatewayName: string;
  }): Promise<{
    token: string;
    previewNonce: string;
    basePath: string;
    endpoint: string;
    expiresAt: string;
  }> {
    const { userId, controllerId, gatewayName } = input;
    const context = getWorkspaceContext();

    let sessionRecord: Record<string, unknown> | null = null;
    if (input.sessionId) {
      sessionRecord = (await Session.findOne({
        _id: input.sessionId,
        ...actorFilter(userId),
      }).lean()) as Record<string, unknown> | null;
      if (!sessionRecord) {
        throw new GatewayServiceError('Session not found', 'NOT_FOUND');
      }
      if (String(sessionRecord.controllerId) !== String(controllerId)) {
        throw new GatewayServiceError('Session controller mismatch', 'BAD_USER_INPUT');
      }
    }

    const controller = await findVisibleController(controllerId, userId);
    if (!controller) {
      throw new GatewayServiceError('Controller not found', 'NOT_FOUND');
    }
    if (controller.status !== 'online') {
      throw new GatewayServiceError('Controller is not online', 'BAD_USER_INPUT');
    }

    const workspaceId = controller.workspaceId ? String(controller.workspaceId) : null;
    // 个人租户存量 controller.workspaceId == null 兜底：仅本人且无上下文或个人 global 工作区放行
    if (workspaceId === null) {
      const owner = String(controller.userId ?? '') === userId;
      const allowedContext = !context || isPersonalGlobalContext(context, userId);
      if (!owner || !allowedContext) {
        throw new GatewayServiceError('Controller not found', 'NOT_FOUND');
      }
    }

    const tenantId = controller.tenantId
      ? String(controller.tenantId)
      : context?.tenantId ?? userId;
    const gateway = await Gateway.findOne({
      controllerId,
      name: gatewayName,
      status: 'active',
      tenantId,
    }).lean();
    if (!gateway) {
      throw new GatewayServiceError('Gateway not found or not active', 'NOT_FOUND');
    }

    const sessionId = input.sessionId ? String(input.sessionId) : null;
    const signed = signGatewayPreviewToken({
      userId,
      tenantId,
      workspaceId,
      controllerId,
      gatewayName,
      sessionId,
    });
    logger.info(
      { userId, tenantId, workspaceId, controllerId, gatewayName, sessionId },
      'gateway preview token issued',
    );
    return signed;
  }

  private mapGateway(doc: Record<string, unknown>): Record<string, unknown> {
    const controllerId = (doc.controllerId as mongoose.Types.ObjectId).toString();
    const name = doc.name as string;
    return {
      id: (doc._id as mongoose.Types.ObjectId).toString(),
      controllerId,
      name,
      port: doc.port,
      status: doc.status,
      createdAt: (doc.createdAt as Date).toISOString(),
      // 派生只读字段：与代理路由同源的完整外网地址（不落库，PUBLIC_BASE_URL 单一来源）
      endpoint: buildGatewayEndpoint(config.publicBaseUrl, controllerId, name),
      resourceScopeId: doc.resourceScopeId ? String(doc.resourceScopeId) : null,
    };
  }
}

export const gatewayService = new GatewayService();
