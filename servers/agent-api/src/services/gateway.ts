import mongoose from 'mongoose';
import { Gateway } from '../models/gateway.js';
import { Controller } from '../models/controller.js';
import { actorFilter } from './workspace-context.js';
import { publish } from '../middleware/publish.js';
import { config } from '../config/index.js';
import { buildGatewayEndpoint } from './gateway-endpoint.js';

const COMMAND_CHANNEL = 'port-forward:command';

export class GatewayService {
  async findAllByController(controllerId: string, userId: string): Promise<{ gateways: Record<string, unknown>[]; total: number; limit: number }> {
    const docs = await Gateway.find({ controllerId, userId }).sort({ name: 1 }).lean();
    return {
      gateways: docs.map(this.mapGateway),
      total: docs.length,
      limit: 0,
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
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }
    if (controller.status !== 'online') {
      throw new Error('Controller is not online');
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new Error('Name can only contain letters, numbers, hyphens, and underscores');
    }
    if (name.length < 1 || name.length > 50) {
      throw new Error('Name length must be 1-50 characters');
    }

    const count = await Gateway.countDocuments({ controllerId, userId });
    if (count >= maxPerController) {
      throw new Error(`Maximum ${maxPerController} gateways per controller`);
    }

    const existing = await Gateway.findOne({ controllerId, name });
    if (existing) {
      throw new Error('Gateway name already exists');
    }

    const doc = await Gateway.create({
      controllerId,
      userId,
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
    const result = await Gateway.findOneAndDelete({ controllerId, userId, name }).lean();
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
