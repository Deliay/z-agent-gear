import type { NotificationEventEnvelope } from './types.js';
import { NOTIFICATION_EVENT_TYPES } from './types.js';
import type { ImPlatform } from '../../models/im-app-connection.js';

export interface RenderImAction {
  id: string;
  label: string;
  tokenAction: string;
  optionId?: string | null;
}

export interface ImNotificationRenderInput {
  event: NotificationEventEnvelope;
  platform: ImPlatform;
  interaction?: {
    kind?: string;
    options?: Array<Record<string, unknown>> | null;
    requestedSchema?: Record<string, unknown> | null;
  } | null;
  workflow?: {
    nodeType?: string | null;
    isFirstNode?: boolean;
  } | null;
}

export interface RenderedImNotification {
  title: string;
  summary: string;
  deepLink: string;
  actions: RenderImAction[];
  shortCommands: string[];
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function sanitize(value: string, max: number): string {
  return truncate(value.replace(/\s+/g, ' ').trim(), max);
}

function permissionActions(
  options: Array<Record<string, unknown>> | null | undefined,
): { actions: RenderImAction[]; commands: string[] } {
  const actions: RenderImAction[] = [];
  const commands: string[] = [];
  for (const option of options ?? []) {
    const optionId = String(option.optionId ?? option.kind ?? '');
    const kind = String(option.kind ?? optionId);
    const label = truncate(String(option.name ?? option.label ?? optionId), 32);
    if (!optionId) continue;
    let tokenAction: string;
    let command: string;
    if (kind.startsWith('allow') || /allow/i.test(optionId)) {
      if (/always/i.test(kind) || /always/i.test(optionId)) {
        tokenAction = 'always';
        command = '/always {{code}}';
      } else {
        tokenAction = 'allow_once';
        command = '/approve {{code}}';
      }
    } else if (kind.startsWith('reject') || /reject|deny/i.test(optionId)) {
      tokenAction = 'deny';
      command = '/deny {{code}}';
    } else {
      tokenAction = optionId;
      command = '/approve {{code}}';
    }
    actions.push({ id: optionId, label, tokenAction, optionId });
    if (!commands.includes(`${command}|${label}`)) commands.push(`${command}|${label}`);
  }
  return {
    actions,
    commands: commands.map((entry) => entry.split('|')[0]),
  };
}

function elicitationActions(
  interaction: ImNotificationRenderInput['interaction'],
): { actions: RenderImAction[]; commands: string[]; complex: boolean } {
  const schema = (interaction?.requestedSchema ?? {}) as Record<string, unknown>;
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const propertyKeys = Object.keys(properties);
  const hasOptions = Array.isArray(interaction?.options) && interaction.options.length > 0;
  const firstKey = propertyKeys[0];
  const firstProp = firstKey ? properties[firstKey] : undefined;
  const enumValues = Array.isArray(firstProp?.enum) ? (firstProp!.enum as unknown[]) : null;
  const complex =
    !hasOptions &&
    !enumValues &&
    (propertyKeys.length > 1 || (firstProp && firstProp.type && firstProp.type !== 'string'));
  if (complex && !hasOptions) {
    return { actions: [], commands: [], complex: true };
  }
  const actions: RenderImAction[] = [];
  const commands: string[] = [];
  if (hasOptions) {
    interaction!.options!.forEach((option, index) => {
      const label = truncate(String(option.name ?? option.label ?? option.optionId ?? index + 1), 32);
      actions.push({
        id: `pick-${index + 1}`,
        label,
        tokenAction: 'pick',
        optionId: String(index + 1),
      });
      if (!commands.includes('/pick {{code}}') && index === 0) commands.push('/pick {{code}} <编号>');
    });
  } else if (enumValues) {
    enumValues.forEach((value, index) => {
      actions.push({
        id: `pick-${index + 1}`,
        label: truncate(String(value), 32),
        tokenAction: 'pick',
        optionId: String(index + 1),
      });
    });
    commands.push('/pick {{code}} <编号>');
  }
  actions.push({ id: 'accept', label: '接受', tokenAction: 'accept' });
  actions.push({ id: 'decline', label: '拒绝', tokenAction: 'decline' });
  commands.push('/accept {{code}}', '/decline {{code}}');
  return { actions, commands, complex: false };
}

export function renderImNotification(input: ImNotificationRenderInput): RenderedImNotification {
  const { event, platform } = input;
  const title = sanitize(event.title || '通知', 80);
  const summary = sanitize(event.summary || event.title || '', 200);
  const deepLink = event.deepLink || '';
  let actions: RenderImAction[] = [];
  const shortCommands: string[] = [];

  const isAiFailure =
    event.eventType === NOTIFICATION_EVENT_TYPES.todoCreated &&
    event.data?.workflowNodeType === 'AI';
  const isHumanPending = event.eventType === NOTIFICATION_EVENT_TYPES.humanPending;

  if (isAiFailure) {
    return { title, summary, deepLink, actions: [], shortCommands: [] };
  }

  if (event.category === 'PERMISSION_REQUEST') {
    if (event.data?.interactionId) {
      const result = permissionActions(input.interaction?.options);
      actions = result.actions;
      shortCommands.push(...result.commands);
    }
  } else if (event.category === 'ELICITATION_REQUEST') {
    if (event.data?.interactionId) {
      const result = elicitationActions(input.interaction);
      actions = result.actions;
      shortCommands.push(...result.commands);
    }
  } else if (isHumanPending) {
    const firstNode = input.workflow?.isFirstNode === true;
    actions.push({ id: 'approve', label: '批准', tokenAction: 'approve' });
    shortCommands.push('/approve {{code}}');
    const nodeType = input.workflow?.nodeType ?? event.data?.workflowNodeType;
    if (!firstNode && nodeType !== 'AI') {
      actions.push({ id: 'reject', label: '打回', tokenAction: 'reject' });
      shortCommands.push('/reject {{code}} <原因>');
    }
  }

  // 保留平台维度参数以便调用方扩展平台上限降级
  void platform;
  return { title, summary, deepLink, actions, shortCommands };
}

export function formatShortCommands(
  commands: string[],
  code: string,
  max = 5,
): string {
  return commands
    .slice(0, max)
    .map((command) => command.replace(/\{\{code\}\}/g, code))
    .join('\n');
}
