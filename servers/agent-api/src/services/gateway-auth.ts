import mongoose from 'mongoose';
import type { IncomingMessage } from 'node:http';
import { User } from '../models/user.js';
import { Controller } from '../models/controller.js';
import { Gateway } from '../models/gateway.js';
import { Workspace } from '../models/workspace.js';
import { TenantMember } from '../models/tenant-member.js';
import { WorkspaceMember } from '../models/workspace-member.js';
import { verifyToken } from './auth.js';
import { resolveWorkspaceContext } from '../middleware/auth.js';
import type { TenantRole, WorkspaceContext } from './workspace-context.js';
import { logger as rootLogger } from '../observability/logger.js';
import {
  verifyGatewayPreviewToken,
  type GatewayPreviewTokenClaims,
  type VerifyGatewayPreviewExpected,
} from './gateway-preview-token.js';
import { buildGatewayBasePath } from './gateway-endpoint.js';

const logger = rootLogger.child({ component: 'gateway-proxy' });

export interface GatewayAccessUser {
  id: string;
  username: string;
  tenantId: string;
}

export type GatewayAccessReason =
  | 'gateway_not_found'
  | 'tenant_mismatch'
  | 'workspace_denied'
  | 'invalid_preview_token';

export class GatewayAccessError extends Error {
  readonly statusCode: number;
  readonly reason: GatewayAccessReason;

  constructor(statusCode: number, message: string, reason: GatewayAccessReason) {
    super(message);
    this.name = 'GatewayAccessError';
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

export interface GatewayAuthorizationInput {
  user: GatewayAccessUser;
  controllerId: string;
  gatewayName: string;
  workspaceHeader?: string | null;
  previewFlag?: boolean;
  previewToken?: string | null;
}

export interface GatewayAuthorizationGrant {
  controller: {
    id: string;
    userId: string;
    tenantId: string;
    workspaceId: string | null;
  };
  gateway: {
    id: string;
    controllerId: string;
    name: string;
    port: number;
    status: string;
    tenantId: string | null;
  };
  preview: {
    previewNonce: string;
    basePath: string;
  } | null;
}

/** 解析原始 Cookie 头（WebSocket Upgrade 绕过 Express cookieParser）。 */
export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

interface AuthenticateRequestLike {
  headers?: IncomingMessage['headers'] | Record<string, string | string[] | undefined>;
  cookies?: Record<string, string>;
}

/**
 * 统一端口网关登录态鉴权：Bearer 优先 → Cookie 其次。
 * 同时兼容 Express（req.cookies，经 cookieParser）与裸 Upgrade 请求（解析 Cookie 头）。
 */
export async function authenticateGatewayRequest(
  req: AuthenticateRequestLike,
): Promise<GatewayAccessUser | null> {
  const headers = (req.headers ?? {}) as Record<string, string | string[] | undefined>;
  let token: string | undefined;

  const authHeader = headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7);
  }
  if (!token) {
    const cookieToken = req.cookies?.token;
    if (typeof cookieToken === 'string' && cookieToken) token = cookieToken;
  }
  if (!token) {
    const parsed = parseCookieHeader(typeof headers.cookie === 'string' ? headers.cookie : undefined);
    if (parsed.token) token = parsed.token;
  }
  if (!token) return null;

  try {
    const payload = verifyToken(token);
    const user = await User.findById(payload.userId).select('username tenantId');
    if (!user) return null;
    const id = user._id.toString();
    const tenantIdRaw = (user as unknown as { tenantId?: unknown }).tenantId;
    return {
      id,
      username: user.username,
      tenantId: tenantIdRaw ? String(tenantIdRaw) : id,
    };
  } catch {
    return null;
  }
}

function deny(
  input: GatewayAuthorizationInput,
  statusCode: number,
  message: string,
  reason: GatewayAccessReason,
): never {
  logger.warn(
    {
      userId: input.user.id,
      controllerId: input.controllerId,
      gatewayName: input.gatewayName,
      reason,
      statusCode,
    },
    'gateway access denied',
  );
  throw new GatewayAccessError(statusCode, message, reason);
}

/**
 * 串行正交授权（提案 §3.6 A2–A9）：
 * Controller 存在（404）→ 租户归属（403）→ 工作区归属（403）→ 可选 X-Workspace-Id 强一致（403）
 * → 可选预览标记令牌验签（403 Invalid preview token）→ 活跃 Gateway（404）。
 * 跨租户/跨工作区一律在查询 Gateway 名之前拒绝，避免存在性探测。
 */
export async function authorizeControllerGatewayAccess(
  input: GatewayAuthorizationInput,
): Promise<GatewayAuthorizationGrant> {
  const { user, controllerId, gatewayName } = input;
  if (!mongoose.isValidObjectId(controllerId)) {
    deny(input, 404, 'Gateway not found or not active', 'gateway_not_found');
  }

  let controller: Record<string, unknown> | null = null;
  try {
    controller = await Controller.findOne({ _id: controllerId }).lean();
  } catch {
    controller = null;
  }
  if (!controller) {
    deny(input, 404, 'Gateway not found or not active', 'gateway_not_found');
  }

  const controllerTenantId = controller.tenantId ? String(controller.tenantId) : null;
  const controllerUserId = controller.userId ? String(controller.userId) : '';
  const controllerWorkspaceId = controller.workspaceId ? String(controller.workspaceId) : null;

  // A3：租户归属（含个人租户存量兜底：缺失 tenantId 时仅本人可访问）
  let membership: { role?: string } | null = null;
  if (controllerTenantId) {
    membership = await TenantMember.findOne({
      tenantId: controllerTenantId,
      userId: user.id,
    }).lean();
  }
  if (!membership) {
    if (controllerTenantId && controllerTenantId === user.tenantId) {
      membership = { role: 'admin' };
    } else if (!controllerTenantId && controllerUserId === user.id) {
      membership = { role: 'admin' };
    }
  }
  if (!membership) {
    deny(input, 403, 'Forbidden', 'tenant_mismatch');
  }
  const tenantRole: TenantRole = membership.role === 'admin' ? 'admin' : 'developer';

  // A4：工作区归属（workspaceId 为空时仅 controller.userId 本人）
  if (controllerWorkspaceId === null) {
    if (controllerUserId !== user.id) {
      deny(input, 403, 'Forbidden', 'workspace_denied');
    }
  } else {
    const workspace = await Workspace.findById(controllerWorkspaceId).lean();
    if (!workspace || String(workspace.tenantId ?? '') !== (controllerTenantId ?? '')) {
      // 多租户隔离加固：控制器归属租户与工作区所属租户必须强一致（防跨租户错挂工作区）
      deny(input, 403, 'Forbidden', 'workspace_denied');
    }
    if (workspace.type !== 'global' && tenantRole !== 'admin') {
      const member = await WorkspaceMember.findOne({
        workspaceId: controllerWorkspaceId,
        userId: user.id,
      }).lean();
      if (!member) {
        deny(input, 403, 'Forbidden', 'workspace_denied');
      }
    }
  }

  // A5/A6：可选显式工作区头（与预览令牌严格串行，互不短路）
  const workspaceHeader = input.workspaceHeader?.trim();
  if (workspaceHeader) {
    let resolved: WorkspaceContext | undefined;
    try {
      resolved = await resolveWorkspaceContext(
        { id: user.id, tenantId: user.tenantId, name: user.username },
        workspaceHeader,
      );
    } catch {
      resolved = undefined;
    }
    if (!resolved) {
      deny(input, 403, 'Forbidden', 'workspace_denied');
    }
    if (controllerWorkspaceId === null) {
      // 存量个人控制器：仅匹配该用户个人租户的 global 工作区
      const isPersonalGlobal =
        resolved.tenantId === user.tenantId &&
        resolved.type === 'global' &&
        resolved.id === resolved.globalWorkspaceId;
      if (!isPersonalGlobal) {
        deny(input, 403, 'Forbidden', 'workspace_denied');
      }
    } else if (resolved.id !== controllerWorkspaceId) {
      deny(input, 403, 'Forbidden', 'workspace_denied');
    }
  }

  // A7/A8：可选预览标记 → 强校验令牌
  let preview: GatewayAuthorizationGrant['preview'] = null;
  if (input.previewFlag) {
    if (!input.previewToken) {
      deny(input, 403, 'Invalid preview token', 'invalid_preview_token');
    }
    const expected: VerifyGatewayPreviewExpected = {
      userId: user.id,
      tenantId: controllerTenantId ?? user.tenantId,
      workspaceId: controllerWorkspaceId,
      controllerId,
      gatewayName,
    };
    let claims: GatewayPreviewTokenClaims;
    try {
      claims = verifyGatewayPreviewToken(input.previewToken, expected);
    } catch {
      deny(input, 403, 'Invalid preview token', 'invalid_preview_token');
    }
    if (controllerWorkspaceId === null && controllerUserId !== user.id) {
      deny(input, 403, 'Invalid preview token', 'invalid_preview_token');
    }
    preview = {
      previewNonce: claims.previewNonce,
      basePath: buildGatewayBasePath(controllerId, gatewayName),
    };
  }

  // A9：活跃网关（仅在上述授权全部通过后查询网关名）
  const tenantFilter = { tenantId: controllerTenantId ?? user.tenantId };
  const gateway = await Gateway.findOne({
    controllerId,
    name: gatewayName,
    status: 'active',
    ...tenantFilter,
  }).lean();
  if (!gateway) {
    deny(input, 404, 'Gateway not found or not active', 'gateway_not_found');
  }

  return {
    controller: {
      id: String(controller._id ?? controllerId),
      userId: controllerUserId,
      tenantId: controllerTenantId ?? user.tenantId,
      workspaceId: controllerWorkspaceId,
    },
    gateway: {
      id: String(gateway._id ?? ''),
      controllerId: String(gateway.controllerId ?? controllerId),
      name: String(gateway.name ?? gatewayName),
      port: Number(gateway.port),
      status: String(gateway.status ?? 'active'),
      tenantId: gateway.tenantId ? String(gateway.tenantId) : controllerTenantId ?? user.tenantId,
    },
    preview,
  };
}
