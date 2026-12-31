import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { Bot } from '../../models/bot.js';
import { Session } from '../../models/session.js';
import { AcpMessage } from '../../models/acp-message.js';
import { User } from '../../models/user.js';
import { modelSummaryClient, ModelSummaryError } from '../model-summary-client.js';
import { resolveWorkspaceContext } from '../../middleware/auth.js';
import {
  assertWorkspaceWritable,
  getWorkspaceContext,
  runWithRequestAuth,
  runWithWorkspace,
} from '../workspace-context.js';
import { BOT_ERRORS, createBotError, PROJECT_MEMORY_NOTICE } from './bot-errors.js';
import { ModelResolutionError, resolveBotModel } from './bot-model-resolver.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
import type { ProjectBotMemoryView } from './project-bot-runtime.js';

const log = rootLogger.child({ component: 'bot-distill' });

const DISTILL_PROPOSAL_TTL_SECONDS = 600;
const DISTILL_MESSAGE_LIMIT = 200;
const DISTILL_TEXT_BUDGET = 60_000;
const PROPOSAL_KEY_PREFIX = 'bot:distill:';

export interface ProjectMemoryPort {
  readProjectMemory(userId: string, botId: string): Promise<ProjectBotMemoryView>;
  writeProjectMemory(
    userId: string,
    botId: string,
    contentMarkdown: string,
    expectedSha256?: string | null,
  ): Promise<ProjectBotMemoryView>;
}

interface StoredDistillProposal {
  userId: string;
  tenantId: string;
  workspaceId: string;
  botId: string;
  sessionId: string;
  target: 'WORKSPACE' | 'PROJECT';
  baseVersion: number | null;
  baseSha256: string | null;
  proposedContentMarkdown: string;
  diff: string;
}

export interface DistillBotMemoryPayload {
  proposalId: string | null;
  previewOnly: boolean;
  applied: boolean;
  target: 'WORKSPACE' | 'PROJECT';
  baseVersion: number | null;
  proposedContentMarkdown: string | null;
  diff: string | null;
  notice: string | null;
}

function computeSimpleDiff(before: string, after: string): string {
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  const lines: string[] = [];
  for (const line of oldLines) {
    if (!newSet.has(line)) lines.push(`- ${line}`);
  }
  for (const line of newLines) {
    if (!oldSet.has(line)) lines.push(`+ ${line}`);
    else lines.push(`  ${line}`);
  }
  return lines.join('\n');
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!content || typeof content !== 'object') return '';
  const rec = content as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  return '';
}

async function resolveUserName(userId: string): Promise<string> {
  if (!mongoose.isValidObjectId(userId)) return '用户';
  const user = await User.findById(userId)
    .select('displayName name username email')
    .lean() as { displayName?: string; name?: string; username?: string; email?: string } | null;
  return user?.displayName || user?.name || user?.username || user?.email || '用户';
}

export class BotDistillService {
  private projectMemoryPort: ProjectMemoryPort | null = null;

  setProjectMemoryPort(port: ProjectMemoryPort | null): void {
    this.projectMemoryPort = port;
  }

  private async loadAndValidate(userId: string, botId: string, sessionId: string) {
    if (!mongoose.isValidObjectId(botId)) throw createBotError(BOT_ERRORS.botNotFound);
    if (!mongoose.isValidObjectId(sessionId)) throw createBotError(BOT_ERRORS.sessionNotFound);
    const bot = await Bot.findById(botId).lean();
    if (!bot) throw createBotError(BOT_ERRORS.botNotFound);
    const session = await Session.findById(sessionId).lean();
    if (!session || String(session.userId) !== String(userId)) {
      throw createBotError(BOT_ERRORS.sessionNotFound);
    }
    if (String(session.botId ?? '') !== String(bot._id)) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }
    return { bot, session };
  }

  private async readConversationTranscript(sessionId: string): Promise<string> {
    const msgs = await AcpMessage.find({
      sessionId,
      reverted: { $ne: true },
      type: 'text',
    })
      .sort({ createdAt: -1 })
      .limit(DISTILL_MESSAGE_LIMIT)
      .lean();
    msgs.reverse();
    const lines: string[] = [];
    let total = 0;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (
        m.content &&
        typeof m.content === 'object' &&
        (m.content as { sessionUpdate?: unknown }).sessionUpdate === 'usage_update'
      ) {
        continue;
      }
      const text = extractText(m.content).trim();
      if (!text) continue;
      const line = `[${m.direction === 'input' ? '用户' : '助手'}] ${text}`;
      if (total + line.length > DISTILL_TEXT_BUDGET) break;
      lines.unshift(line);
      total += line.length;
    }
    return lines.join('\n\n');
  }

  private async generateProposedMemory(params: {
    sessionId: string;
    tenantId: string;
    botDefaultModelId?: string | null;
    currentMemory: string;
    transcript: string;
  }): Promise<string> {
    try {
      const model = await resolveBotModel(params.botDefaultModelId ?? null);
      const res = await modelSummaryClient.generateText({
        sessionId: params.sessionId,
        tenantId: params.tenantId,
        candidates: [model.name],
        name: `distill:${params.sessionId}`.slice(0, 64),
        messages: [
          {
            role: 'system',
            content:
              '你是长期记忆提炼助手。请根据当前长期记忆与最近对话，输出合并后的完整 Markdown 长期记忆正文，仅保留持久有效的偏好、事实、约定与排错经验；不要输出多余解释。',
          },
          {
            role: 'user',
            content: `## 当前长期记忆\n${params.currentMemory || '(空)'}\n\n## 最近对话\n${params.transcript || '(空)'}`,
          },
        ],
      });
      return res.content.trim();
    } catch (err) {
      if (err instanceof ModelResolutionError) {
        throw createBotError(err.code);
      }
      if (err instanceof ModelSummaryError) {
        throw createBotError(err.code);
      }
      throw createBotError(BOT_ERRORS.modelUnavailable);
    }
  }

  async distill(params: {
    userId: string;
    sessionId: string;
    botId: string;
    previewOnly?: boolean | null;
    proposalId?: string | null;
    summary?: string | null;
  }): Promise<DistillBotMemoryPayload> {
    const ctx = getWorkspaceContext();
    if (!ctx) throw createBotError(BOT_ERRORS.workspaceNotFound);
    assertWorkspaceWritable(ctx);

    const previewOnly = params.previewOnly !== false;
    const { bot, session } = await this.loadAndValidate(params.userId, params.botId, params.sessionId);
    const target = bot.scope as 'WORKSPACE' | 'PROJECT';

    // 确认已预览提案
    if (!previewOnly && params.proposalId) {
      const redis = getRedisClient();
      const key = `${PROPOSAL_KEY_PREFIX}${params.proposalId}`;
      const raw = await redis.get(key);
      if (!raw) {
        log.info({ botId: params.botId, proposalId: params.proposalId }, 'distill.expired');
        throw createBotError(BOT_ERRORS.distillProposalExpired);
      }
      let proposal: StoredDistillProposal;
      try {
        proposal = JSON.parse(raw) as StoredDistillProposal;
      } catch {
        throw createBotError(BOT_ERRORS.distillProposalExpired);
      }

      if (
        proposal.userId !== String(params.userId) ||
        proposal.workspaceId !== ctx.id ||
        proposal.botId !== String(bot._id) ||
        proposal.sessionId !== String(session._id) ||
        proposal.target !== target
      ) {
        throw createBotError(BOT_ERRORS.distillProposalMismatch);
      }

      let notice: string | null = null;
      if (target === 'WORKSPACE') {
        const actorName = await resolveUserName(params.userId);
        await workspaceBotMemoryService.distillApply({
          botId: String(bot._id),
          contentMarkdown: proposal.proposedContentMarkdown,
          expectedVersion: proposal.baseVersion,
          actor: { id: params.userId, name: actorName },
          summary: params.summary ?? '会话提炼记忆',
          sourceSessionId: String(session._id),
        });
      } else {
        if (!this.projectMemoryPort) throw createBotError(BOT_ERRORS.controllerOffline);
        const written = await this.projectMemoryPort.writeProjectMemory(
          params.userId,
          String(bot._id),
          proposal.proposedContentMarkdown,
          proposal.baseSha256,
        );
        notice = written.notice ?? PROJECT_MEMORY_NOTICE(bot.slug);
      }

      await redis.del(key).catch(() => undefined);
      log.info({ botId: params.botId, sessionId: params.sessionId, target }, 'distill.applied');
      return {
        proposalId: params.proposalId,
        previewOnly: false,
        applied: true,
        target,
        baseVersion: proposal.baseVersion,
        proposedContentMarkdown: proposal.proposedContentMarkdown,
        diff: proposal.diff,
        notice,
      };
    }

    // 读取当前记忆
    let currentMemory = '';
    let baseVersion: number | null = null;
    let baseSha256: string | null = null;

    if (target === 'WORKSPACE') {
      const mem = await workspaceBotMemoryService.getMemory(String(bot._id));
      currentMemory = mem?.contentMarkdown ?? '';
      baseVersion = mem?.version ?? 1;
    } else {
      if (!this.projectMemoryPort) throw createBotError(BOT_ERRORS.controllerOffline);
      const mem = await this.projectMemoryPort.readProjectMemory(params.userId, String(bot._id));
      if (mem.isOfflineSnapshot) {
        throw createBotError(BOT_ERRORS.controllerOffline);
      }
      currentMemory = mem.contentMarkdown;
      baseSha256 = mem.sha256;
    }

    const transcript = await this.readConversationTranscript(String(session._id));
    const proposedContentMarkdown = await this.generateProposedMemory({
      sessionId: String(session._id),
      tenantId: ctx.tenantId,
      botDefaultModelId: bot.defaultModelId ? String(bot.defaultModelId) : null,
      currentMemory,
      transcript,
    });
    const diff = computeSimpleDiff(currentMemory, proposedContentMarkdown);

    if (previewOnly) {
      const proposalId = crypto.randomUUID();
      const stored: StoredDistillProposal = {
        userId: String(params.userId),
        tenantId: ctx.tenantId,
        workspaceId: ctx.id,
        botId: String(bot._id),
        sessionId: String(session._id),
        target,
        baseVersion,
        baseSha256,
        proposedContentMarkdown,
        diff,
      };
      await getRedisClient().set(
        `${PROPOSAL_KEY_PREFIX}${proposalId}`,
        JSON.stringify(stored),
        'EX',
        DISTILL_PROPOSAL_TTL_SECONDS,
      );
      log.info({ botId: params.botId, sessionId: params.sessionId, target }, 'distill.preview');
      return {
        proposalId,
        previewOnly: true,
        applied: false,
        target,
        baseVersion,
        proposedContentMarkdown,
        diff,
        notice: null,
      };
    }

    // 即时提炼并应用
    let notice: string | null = null;
    if (target === 'WORKSPACE') {
      const actorName = await resolveUserName(params.userId);
      await workspaceBotMemoryService.distillApply({
        botId: String(bot._id),
        contentMarkdown: proposedContentMarkdown,
        expectedVersion: baseVersion,
        actor: { id: params.userId, name: actorName },
        summary: params.summary ?? '会话提炼记忆',
        sourceSessionId: String(session._id),
      });
    } else {
      if (!this.projectMemoryPort) throw createBotError(BOT_ERRORS.controllerOffline);
      const written = await this.projectMemoryPort.writeProjectMemory(
        params.userId,
        String(bot._id),
        proposedContentMarkdown,
        baseSha256,
      );
      notice = written.notice ?? PROJECT_MEMORY_NOTICE(bot.slug);
    }

    log.info({ botId: params.botId, sessionId: params.sessionId, target }, 'distill.applied');
    return {
      proposalId: null,
      previewOnly: false,
      applied: true,
      target,
      baseVersion,
      proposedContentMarkdown,
      diff,
      notice,
    };
  }

  /**
   * 轮次结束后自动沉淀：按本轮发起用户重建 `WorkspaceContext`，只读用户直接跳过。
   */
  async autoDistill(params: {
    userId: string;
    sessionId: string;
    botId: string;
  }): Promise<boolean> {
    const session = await Session.findById(params.sessionId)
      .select('workspaceId tenantId userId botId')
      .lean();
    if (!session || !session.workspaceId) return false;

    const ws = await resolveWorkspaceContext(
      { id: params.userId, email: '', name: '', role: 'user', tenantId: String(session.tenantId ?? '') } as never,
      String(session.workspaceId),
    );
    if (ws.readOnly) {
      log.info({ botId: params.botId, sessionId: params.sessionId }, 'distill.skipped_readonly');
      return false;
    }

    const userDoc = (await User.findById(params.userId)
      .select('username displayName name email')
      .lean()
      .catch(() => null)) as { displayName?: string; name?: string; username?: string; email?: string } | null;
    const authUser = {
      id: params.userId,
      tenantId: ws.tenantId,
      name: userDoc?.displayName || userDoc?.name || userDoc?.username || userDoc?.email || '用户',
    };

    return runWithRequestAuth({ user: authUser, workspace: ws }, () =>
      runWithWorkspace(ws, async () => {
      const bot = await Bot.findById(params.botId).lean();
      if (!bot || !bot.autoDistillMemory) return false;

      if (bot.scope === 'WORKSPACE') {
        const mem = await workspaceBotMemoryService.getMemory(String(bot._id));
        const transcript = await this.readConversationTranscript(params.sessionId);
        if (!transcript) return false;
        const proposed = await this.generateProposedMemory({
          sessionId: params.sessionId,
          tenantId: ws.tenantId,
          botDefaultModelId: bot.defaultModelId ? String(bot.defaultModelId) : null,
          currentMemory: mem?.contentMarkdown ?? '',
          transcript,
        });
        await workspaceBotMemoryService.distillApply({
          botId: String(bot._id),
          contentMarkdown: proposed,
          expectedVersion: mem?.version ?? 1,
          actor: { id: null, name: '系统自动提炼' },
          summary: '自动沉淀长期记忆',
          sourceSessionId: params.sessionId,
        });
        log.info({ botId: params.botId, sessionId: params.sessionId, target: 'WORKSPACE' }, 'distill.auto');
        return true;
      }

      if (!this.projectMemoryPort) return false;
      const mem = await this.projectMemoryPort.readProjectMemory(params.userId, String(bot._id));
      if (mem.isOfflineSnapshot) return false;
      const transcript = await this.readConversationTranscript(params.sessionId);
      if (!transcript) return false;
      const proposed = await this.generateProposedMemory({
        sessionId: params.sessionId,
        tenantId: ws.tenantId,
        botDefaultModelId: bot.defaultModelId ? String(bot.defaultModelId) : null,
        currentMemory: mem.contentMarkdown,
        transcript,
      });
      await this.projectMemoryPort.writeProjectMemory(
        params.userId,
        String(bot._id),
        proposed,
        mem.sha256,
      );
      log.info({ botId: params.botId, sessionId: params.sessionId, target: 'PROJECT' }, 'distill.auto');
      return true;
    }),
    );
  }
}

export const botDistillService = new BotDistillService();
