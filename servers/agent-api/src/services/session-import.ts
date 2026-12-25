import mongoose from 'mongoose';
import { Session, normalizeSessionRuntimeKind } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { SubagentNode } from '../models/subagent-node.js';
import { SessionInteraction } from '../models/session-interaction.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { Controller } from '../models/controller.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from './workspace-context.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from './working-directory-compat.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { sessionService } from './session.js';
import { isBotSessionOwnedBy } from './bot/session-ownership.js';

// 非 ended 的会话可能仍有存活（或即将拉起）的 ACP 进程：
// 删除前必须委托 sessionService.delete 走 acp:stop + ack 生命周期，否则进程泄漏
const LIVE_SESSION_STATUSES = ['creating', 'connecting', 'idling', 'disconnected'];

export interface HistorySessionInfo {
  sessionId: string;
  title: string | null;
  cwd: string;
  updatedAt: string | null;
}

export interface HistorySessionPage {
  sessions: HistorySessionInfo[];
  nextCursor: string | null;
}

export interface ImportSessionResult {
  sessionId: string;
  acpSessionId: string;
  title: string | null;
  success: boolean;
  error: string | null;
  messageCount: number;
}

export interface DeleteHistorySessionResult {
  success: boolean;
  syncedToAgent: boolean;
  error: string | null;
}

interface HistoryMessage {
  direction: 'input' | 'output';
  type: string;
  content: string;
}

export class SessionImportService {
  async listHistorySessions(
    userId: string,
    controllerId: string,
    workingDirectoryId: string,
    acpServerType: string = 'opencode',
    cursor?: string,
  ): Promise<HistorySessionPage> {
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    const query = getWorkspaceContext()
      ? { _id: workingDirectoryId, controllerId }
      : { _id: workingDirectoryId, userId, controllerId };
    const workspace = ((await WorkingDirectory.findOne(query).lean()) ??
      (await legacyFindOneWorkingDirectory(query as Record<string, unknown>))) as Record<string, unknown> | null;
    if (!workspace) {
      throw new Error('Working directory not found');
    }

    const cwd = String(workspace.path);

    // Publish list-sessions command via Redis Pub/Sub
    const requestId = `list_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await publish('session:command', {
      type: 'acp:list-sessions',
      requestId,
      controllerId,
      serverType: acpServerType,
      cwd,
      ...(cursor ? { cursor } : {}),
    });

    // Poll Redis cache for result
    const result = await this.pollRedisCache<{ success: boolean; sessions?: HistorySessionInfo[]; nextCursor?: string | null; error?: string }>(
      `acp:list-sessions:${requestId}`,
      120,
      500,
    );

    if (!result || !result.success) {
      throw new Error(result?.error || 'Failed to list history sessions');
    }

    const rawSessions = result.sessions ?? [];

    // Filter out sessions that already exist in the system
    const existingIds: string[] = await Session.find({
      ...actorFilter(userId),
      externalSessionId: { $exists: true, $ne: null },
    }).distinct('externalSessionId');

    return {
      sessions: rawSessions.filter((s) => !existingIds.includes(s.sessionId)),
      // 游标原样透出：单页被过滤后可能为空，但仍有下一页
      nextCursor: result.nextCursor ?? null,
    };
  }

  async deleteHistorySession(
    userId: string,
    sessionId: string,
    syncAgent: boolean = true,
  ): Promise<DeleteHistorySessionResult> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) });
    if (!session || !isBotSessionOwnedBy(session as unknown as Record<string, unknown>, userId)) {
      throw new Error('Session not found');
    }

    const sessionStatus = (session as unknown as { status?: string }).status;
    if (sessionStatus === 'running') {
      throw new Error(`Cannot delete session in 'running' status; stop the session before deleting`);
    }

    // 托管会话无控制器历史会话可同步；委托 sessionService.delete 统一收口（吊销 Key/清理消息/广播）
    if (
      normalizeSessionRuntimeKind((session as unknown as { runtimeKind?: string | null }).runtimeKind) ===
      'HOSTED_TOOL_LOOP'
    ) {
      const deleted = await sessionService.delete(sessionId, userId);
      if (!deleted) throw new Error('Session not found');
      return { success: true, syncedToAgent: false, error: null };
    }

    const record = session as unknown as {
      externalSessionId?: string | null;
      controllerId?: string;
      cwd?: string;
      acpServerType?: string;
    };

    if (sessionStatus && LIVE_SESSION_STATUSES.includes(sessionStatus)) {
      // 存活会话：委托 sessionService.delete（acp:stop + 等 ack + worktree 清理 +
      // MCP endpoint 撤销 + 删库删消息），否则 ACP 进程会被保留
      const deleted = await sessionService.delete(sessionId, userId);
      if (!deleted) {
        // 删除未生效时不得继续向控制器发送历史会话删除命令
        throw new Error('Session not found');
      }
    } else {
      await Session.deleteOne({ _id: sessionId, ...actorFilter(userId) });
      await AcpMessage.deleteMany({ sessionId });
      await SubagentNode.deleteMany({ sessionId });
      await SessionInteraction.deleteMany({ sessionId });
      await SessionTerminal.deleteMany({ sessionId });
    }

    let syncedToAgent = false;
    let syncError: string | null = null;
    if (syncAgent && record.externalSessionId) {
      const requestId = `delete_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      await publish('session:command', {
        type: 'acp:delete-history-session',
        requestId,
        controllerId: record.controllerId,
        sessionId,
        externalSessionId: record.externalSessionId,
        serverType: record.acpServerType ?? 'opencode',
        cwd: record.cwd,
      });

      const result = await this.pollRedisCache<{ success: boolean; supported?: boolean; error?: string }>(
        `acp:delete-session:${requestId}`,
        120,
        500,
      );

      syncedToAgent = Boolean(result && result.success && result.supported);
      if (result && !result.success && result.supported && result.error) {
        syncError = result.error;
      }
    }

    return { success: true, syncedToAgent, error: syncError };
  }

  async importSessions(
    userId: string,
    controllerId: string,
    controllerName: string,
    workingDirectoryId: string,
    acpSessionIds: string[],
    acpServerType: string = 'opencode',
  ): Promise<ImportSessionResult[]> {
    assertWorkspaceWritable(getWorkspaceContext());
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    const query = getWorkspaceContext()
      ? { _id: workingDirectoryId, controllerId }
      : { _id: workingDirectoryId, userId, controllerId };
    const workspace = ((await WorkingDirectory.findOne(query).lean()) ??
      (await legacyFindOneWorkingDirectory(query as Record<string, unknown>))) as Record<string, unknown> | null;
    if (!workspace) {
      throw new Error('Working directory not found');
    }

    // 租户工作区归属与 create 同口径：上下文优先，后台/内部链路从控制器继承。
    const workspaceContext = getWorkspaceContext();
    const targetTenantId =
      workspaceContext?.tenantId ??
      (controller.tenantId ? String(controller.tenantId) : undefined);
    const targetWorkspaceId =
      workspaceContext?.id ??
      (controller.workspaceId ? String(controller.workspaceId) : undefined);

    const cwd = String(workspace.path);
    const results: ImportSessionResult[] = [];

    for (const acpSessionId of acpSessionIds) {
      const platformSessionId = new mongoose.Types.ObjectId().toString();
      try {
        const loadResult = await this.loadSessionFromController(controllerId, acpSessionId, cwd, acpServerType, platformSessionId);

        const title = loadResult.title || `历史会话 - ${acpSessionId.slice(0, 8)}`;

        const session = await Session.create({
          _id: platformSessionId,
          userId,
          controllerId,
          controllerName,
          acpServerType: acpServerType as any,
          status: 'ended' as const,
          title,
          externalSessionId: acpSessionId,
          cwd,
          // 工作目录归属（D3：导入落库点之一，与 create 同口径）
          workingDirectoryId,
          controllerWorkspaceId: workingDirectoryId,
          ...(targetTenantId ? { tenantId: targetTenantId } : {}),
          ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
          endedAt: new Date(),
        });

        const messages = (loadResult.messages ?? []).map((msg) => ({
          sessionId: (session as any)._id,
          direction: msg.direction,
          type: msg.type,
          content: msg.content,
        }));

        if (messages.length > 0) {
          await AcpMessage.insertMany(messages);
        }

        results.push({
          sessionId: (session as any)._id.toString(),
          acpSessionId,
          title,
          success: true,
          error: null,
          messageCount: messages.length,
        });
      } catch (error) {
        results.push({
          sessionId: '',
          acpSessionId,
          title: null,
          success: false,
          error: (error as Error).message,
          messageCount: 0,
        });
      }
    }

    return results;
  }

  private async loadSessionFromController(
    controllerId: string,
    acpSessionId: string,
    cwd: string,
    acpServerType: string = 'opencode',
    platformSessionId?: string,
  ): Promise<{ title?: string | null; messages: HistoryMessage[] }> {
    const requestId = `load_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await publish('session:command', {
      type: 'acp:load-session',
      requestId,
      controllerId,
      serverType: acpServerType,
      sessionId: acpSessionId,
      cwd,
      ...(platformSessionId ? { platformSessionId } : {}),
    });

    const result = await this.pollRedisCache<{
      success: boolean;
      sessionId?: string;
      title?: string | null;
      messages?: HistoryMessage[];
      error?: string;
    }>(`acp:load-session:${requestId}`, 300, 1000);

    if (!result || !result.success) {
      throw new Error(result?.error || 'Failed to load session');
    }

    return {
      title: result.title,
      messages: result.messages ?? [],
    };
  }

  private async pollRedisCache<T>(
    key: string,
    maxSeconds: number,
    intervalMs: number,
  ): Promise<T | null> {
    const redis = getRedisClient();
    const maxAttempts = Math.ceil((maxSeconds * 1000) / intervalMs);

    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      const cached = await redis.get(key);
      if (cached) {
        return JSON.parse(cached) as T;
      }
    }

    return null;
  }
}

export const sessionImportService = new SessionImportService();
