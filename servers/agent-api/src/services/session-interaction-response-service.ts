import { SessionInteraction } from '../models/session-interaction.js';
import { sessionInteractionService } from './session-interaction-service.js';
import { todoService } from './todo-service.js';
import { sessionSSEService } from './session-sse.js';
import { publish } from '../middleware/publish.js';
import type {
  RespondElicitationInput,
  RespondPermissionInput,
} from './session-interaction-service.js';

export type SessionInteractionResponseResult =
  | { ok: true; interaction: Record<string, unknown> }
  | { ok: false; reason: 'expired' | 'already_handled' };

export interface SessionInteractionResponseDeps {
  respondPermission?: typeof sessionInteractionService.respondPermission.bind;
  respondElicitation?: typeof sessionInteractionService.respondElicitation.bind;
  markTodoAsResponded?: typeof todoService.markTodoAsResponded;
  markElicitationResolved?: typeof todoService.markElicitationResolved;
  publishEvent?: typeof publish;
  pushToUser?: typeof sessionSSEService.pushToUser;
  findInteraction?: (filter: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  now?: () => Date;
}

function defaultFindInteraction() {
  return async (filter: Record<string, unknown>) =>
    (await SessionInteraction.findOne(filter).lean()) as unknown as Record<string, unknown> | null;
}

export class SessionInteractionResponseService {
  private readonly deps: Required<SessionInteractionResponseDeps>;

  constructor(deps: SessionInteractionResponseDeps = {}) {
    this.deps = {
      respondPermission: sessionInteractionService.respondPermission.bind(sessionInteractionService),
      respondElicitation: sessionInteractionService.respondElicitation.bind(sessionInteractionService),
      markTodoAsResponded: todoService.markTodoAsResponded.bind(todoService),
      markElicitationResolved: todoService.markElicitationResolved.bind(todoService),
      publishEvent: publish,
      pushToUser: sessionSSEService.pushToUser.bind(sessionSSEService),
      findInteraction: defaultFindInteraction(),
      now: () => new Date(),
      ...deps,
    } as Required<SessionInteractionResponseDeps>;
  }

  private async classifyMiss(
    userId: string,
    interactionId: string,
  ): Promise<'expired' | 'already_handled'> {
    const existing = await this.deps.findInteraction({ interactionId, userId }).catch(() => null);
    if (existing && existing.status === 'PENDING') {
      const expiresAt = existing.expiresAt ? new Date(String(existing.expiresAt)) : null;
      if (expiresAt && expiresAt.getTime() <= this.deps.now().getTime()) return 'expired';
    }
    if (existing && existing.status === 'EXPIRED') return 'expired';
    return 'already_handled';
  }

  private pushRespondedInteraction(
    userId: string,
    kind: 'PERMISSION' | 'ELICITATION',
    interaction: Record<string, unknown>,
  ): void {
    try {
      this.deps.pushToUser(userId, {
        type: 'session_interaction',
        data: {
          sessionId: interaction.sessionId,
          interactionId: interaction.interactionId,
          kind,
          status: interaction.status,
        },
      });
    } catch {
      // SSE push failure must not break CAS response
    }
  }

  async respondPermission(input: RespondPermissionInput): Promise<SessionInteractionResponseResult> {
    const interaction = (await this.deps.respondPermission(input)) as Record<string, unknown> | null;
    if (!interaction) {
      return {
        ok: false,
        reason: await this.classifyMiss(input.userId, input.interactionId),
      };
    }
    await this.deps.publishEvent('permission:response', {
      requestId: input.interactionId,
      outcome: { outcome: input.outcome, optionId: input.optionId },
    });
    await this.deps.markTodoAsResponded(input.interactionId, input.userId);
    this.pushRespondedInteraction(input.userId, 'PERMISSION', interaction);
    return { ok: true, interaction };
  }

  async respondElicitation(input: RespondElicitationInput): Promise<SessionInteractionResponseResult> {
    const interaction = (await this.deps.respondElicitation(input)) as Record<string, unknown> | null;
    if (!interaction) {
      return {
        ok: false,
        reason: await this.classifyMiss(input.userId, input.interactionId),
      };
    }
    await this.deps.publishEvent('elicitation:response', {
      requestId: input.interactionId,
      action: input.action,
      ...(input.action === 'accept' && input.values ? { content: input.values } : {}),
    });
    await this.deps.markTodoAsResponded(input.interactionId, input.userId);
    const resolution =
      input.action === 'accept'
        ? 'accepted'
        : input.action === 'decline'
          ? 'declined'
          : 'cancelled';
    await this.deps.markElicitationResolved(input.interactionId, resolution, {
      userId: input.userId,
    });
    this.pushRespondedInteraction(input.userId, 'ELICITATION', interaction);
    return { ok: true, interaction };
  }
}

export const sessionInteractionResponseService = new SessionInteractionResponseService();
