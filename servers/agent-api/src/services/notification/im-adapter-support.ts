import { config } from '../../config/index.js';
import { ImAppConnection } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { Session } from '../../models/session.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { decrypt } from '../crypto.js';
import {
  imActionTokenService,
  type ImActionTargetKind,
} from '../im/im-action-token-service.js';
import {
  formatShortCommands,
  renderImNotification,
  type RenderImAction,
  type RenderedImNotification,
} from './im-notification-renderer.js';
import type { NotificationEventEnvelope } from './types.js';

export interface ImAdapterPrepared {
  connection: Record<string, unknown>;
  binding: Record<string, unknown>;
  rendered: RenderedImNotification;
  actions: Array<RenderImAction & { token: string }>;
  shortCode: string | null;
  shortCommandsText: string;
  textMessage: string;
  workspaceId: string;
  interactiveButtons: boolean;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function plainText(rendered: RenderedImNotification, deepLink: string): string {
  return [rendered.title, rendered.summary, deepLink].filter(Boolean).join('\n');
}

export async function prepareImAdapterMessage(
  event: NotificationEventEnvelope,
  target: Record<string, unknown>,
): Promise<{ ok: true; prepared: ImAdapterPrepared } | { ok: false; reason: string }> {
  let connection = (target.connection ?? null) as Record<string, unknown> | null;
  if (!connection) {
    const doc = await ImAppConnection.findById(target.appConnectionId).lean();
    connection = (doc as unknown as Record<string, unknown>) ?? null;
  }
  if (!connection || connection.enabled === false || connection.deletedAt) {
    return { ok: false, reason: 'im-connection-disabled' };
  }
  const platform = String(target.platform ?? connection.platform ?? '');
  const tenantId = String(target.tenantId ?? event.tenantId);

  let interaction: Record<string, unknown> | null = null;
  let workflow: { nodeType?: string | null; isFirstNode?: boolean } | null = null;
  let workspaceId = event.workspaceId ? String(event.workspaceId) : '';
  let maxExpiresAt: Date | null = new Date(Date.now() + 1_800_000);

  const interactionId = event.data?.interactionId ?? null;
  if (interactionId) {
    interaction = (await SessionInteraction.findOne({
      interactionId,
      userId: String(target.userId),
      tenantId,
    }).lean()) as unknown as Record<string, unknown> | null;
    if (interaction) {
      const expiresAt = interaction.expiresAt ? new Date(String(interaction.expiresAt)) : null;
      if (expiresAt) maxExpiresAt = expiresAt;
      const session = await Session.findById(interaction.sessionId).select('workspaceId').lean();
      if (session?.workspaceId) workspaceId = String(session.workspaceId);
    }
  }

  const workflowInstanceId = event.data?.workflowInstanceId ?? null;
  const nodeId = event.data?.nodeId ?? null;
  if (
    event.eventType === 'workflow.human.pending' &&
    workflowInstanceId &&
    nodeId
  ) {
    const instance = (await WorkflowInstance.findOne({
      _id: workflowInstanceId,
      tenantId,
      deletedAt: null,
    }).lean()) as unknown as Record<string, unknown> | null;
    if (instance) {
      if (instance.resourceWorkspaceId) workspaceId = String(instance.resourceWorkspaceId);
      const node = (instance.nodes as Array<Record<string, unknown>> | undefined)?.find(
        (n) => String(n.nodeId) === String(nodeId),
      );
      const dependsOn = Array.isArray(node?.dependsOn) ? (node!.dependsOn as unknown[]) : [];
      workflow = {
        nodeType: (node?.type as string | null) ?? null,
        isFirstNode: dependsOn.length === 0,
      };
    }
    const humanWindowEnd = Date.parse(event.occurredAt) + config.humanNodeNotificationWindowMs;
    const cap = new Date(
      Math.min(
        Date.now() + 1_800_000,
        Number.isFinite(humanWindowEnd) ? humanWindowEnd : Number.POSITIVE_INFINITY,
        Date.now() + 86_400_000,
      ),
    );
    if (maxExpiresAt && maxExpiresAt.getTime() > cap.getTime()) maxExpiresAt = cap;
    else if (!maxExpiresAt) maxExpiresAt = cap;
  }

  const rendered = renderImNotification({
    event,
    platform: platform as never,
    interaction: interaction
      ? {
          kind: String(interaction.kind ?? ''),
          options: Array.isArray(interaction.options)
            ? (interaction.options as Array<Record<string, unknown>>)
            : null,
          requestedSchema: (interaction.requestedSchema as Record<string, unknown> | null) ?? null,
        }
      : null,
    workflow,
  });

  const targetKind: ImActionTargetKind =
    event.category === 'PERMISSION_REQUEST'
      ? 'PERMISSION'
      : event.category === 'ELICITATION_REQUEST'
        ? 'ELICITATION'
        : 'WORKFLOW_HUMAN';
  const bindingId = String(target._id);
  const userId = String(target.userId);
  const actions = rendered.actions.map((action) => {
    try {
      const signed = imActionTokenService.signToken({
        targetKind,
        interactionId,
        workflowInstanceId,
        nodeId,
        action: action.tokenAction,
        optionId: action.optionId ?? null,
        userId,
        tenantId,
        workspaceId,
        bindingId,
        ttlSeconds: 1_800,
        maxExpiresAt,
      });
      return { ...action, token: signed.token };
    } catch {
      return { ...action, token: '' };
    }
  });
  const usableActions = actions.filter((action) => action.token);
  const usableRendered = { ...rendered, actions: rendered.actions.filter((action) => actions.find((a) => a.id === action.id)?.token) };

  let shortCode: string | null = null;
  if (usableRendered.shortCommands.length > 0) {
    const ttl = Math.max(
      1,
      Math.min(
        1_800,
        Math.floor(((maxExpiresAt?.getTime() ?? Date.now()) - Date.now()) / 1000),
      ),
    );
    try {
      const issued = await imActionTokenService.issueCode({
        targetKind,
        interactionId,
        workflowInstanceId,
        nodeId,
        userId,
        tenantId,
        workspaceId,
        bindingId,
        platform,
        appConnectionId: String(connection._id ?? target.appConnectionId ?? ''),
        actionSet: [...new Set(actions.map((a) => a.tokenAction))],
        ttlSeconds: ttl,
      });
      shortCode = issued.code;
    } catch {
      shortCode = null;
    }
  }
  const shortCommandsText = shortCode
    ? formatShortCommands(usableRendered.shortCommands, shortCode)
    : '';
  const textMessage = [plainText(rendered, rendered.deepLink), shortCommandsText]
    .filter(Boolean)
    .join('\n');

  const publicConfig = (connection.publicConfig ?? {}) as Record<string, unknown>;
  const interactiveButtons = publicConfig.interactiveButtons !== false;

  return {
    ok: true,
    prepared: {
      connection,
      binding: target,
      rendered: usableRendered,
      actions: usableActions,
      shortCode,
      shortCommandsText,
      textMessage,
      workspaceId,
      interactiveButtons,
    },
  };
}

export function decryptWechatBindingCredential(encrypted: unknown): Record<string, string> {
  if (!encrypted || typeof encrypted !== 'object') return {};
  try {
    const parsed = JSON.parse(decrypt(encrypted as never)) as Record<string, unknown>;
    const result: Record<string, string> = {};
    if (typeof parsed.bot_token === 'string') result.botToken = parsed.bot_token;
    if (typeof parsed.botToken === 'string') result.botToken = parsed.botToken;
    return result;
  } catch {
    return {};
  }
}

export async function loadBindingFresh(
  bindingId: string,
): Promise<Record<string, unknown> | null> {
  const doc = await ImUserBinding.findById(bindingId).lean();
  return (doc as unknown as Record<string, unknown>) ?? null;
}

export { truncate };
