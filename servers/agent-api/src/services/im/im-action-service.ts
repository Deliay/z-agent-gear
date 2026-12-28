import { config } from '../../config/index.js';
import { Session } from '../../models/session.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { sessionInteractionResponseService } from '../session-interaction-response-service.js';
import { workflowInstanceService } from '../workflow/instance.js';
import { IM_ERRORS, IM_INTERNAL_REASONS } from './im-errors.js';
import {
  imActionTokenService,
  type ImActionCodePayload,
  type ImActionTargetKind,
  type ImActionTokenPayload,
} from './im-action-token-service.js';
import {
  loadImActorUser,
  resolveImActorWorkspace,
  runWithImUserWorkspace,
} from './im-workspace-context.js';
import { imUserBindingService } from './im-user-binding-service.js';
import { ImAppConnection } from '../../models/im-app-connection.js';

const log = rootLogger.child({ component: 'im-action' });

export type ImActionResultSemantic =
  | 'handled'
  | 'expired'
  | 'already_handled'
  | 'invalid'
  | 'denied'
  | 'needs_reason'
  | 'unavailable';

export interface ImActionResult {
  result: ImActionResultSemantic;
  targetKind?: ImActionTargetKind;
  errorCode?: string | null;
  message: string;
  deepLink?: string | null;
  updatedCard?: Record<string, unknown> | null;
}

export interface ImPlatformActionContext {
  platform: string;
  connectionId?: string | null;
  externalUserId?: string | null;
  channelId?: string | null;
  threadKey?: string | null;
  messageId?: string | null;
  input?: string | null;
  reason?: string | null;
  optionId?: string | null;
  actionOverride?: string | null;
}

export interface ImTextActionInput {
  binding: Record<string, unknown>;
  platform: string;
  connectionId: string;
  command: string;
  code: string;
  args?: string[];
  input?: string | null;
  reason?: string | null;
}

function frontendBase(): string {
  return config.frontendUrl.replace(/\/+$/, '');
}

function sessionDeepLink(sessionId: string | null | undefined, interactionId?: string | null): string | null {
  if (!sessionId) return null;
  return interactionId
    ? `${frontendBase()}/sessions/${sessionId}#interaction-${interactionId}`
    : `${frontendBase()}/sessions/${sessionId}`;
}

function workflowDeepLink(instanceId: string): string {
  return `${frontendBase()}/workflows/${instanceId}`;
}

function failure(
  result: ImActionResultSemantic,
  message: string,
  extra: Partial<ImActionResult> = {},
): ImActionResult {
  return { result, message, deepLink: null, errorCode: null, ...extra };
}

export class ImActionService {
  async executeFromButton(token: string, context: ImPlatformActionContext): Promise<ImActionResult> {
    const verified = imActionTokenService.verifyToken(token);
    if (!verified.ok) {
      return this.decorateResult(
        failure(
          verified.reason === 'IM_ACTION_TOKEN_EXPIRED' ? 'expired' : 'invalid',
          verified.reason === 'IM_ACTION_TOKEN_EXPIRED'
            ? '该操作已过期，请回到页面查看最新状态'
            : '操作凭证无效，请回到页面重新操作',
          { errorCode: verified.reason },
        ),
        context.platform,
      );
    }
    const payload = verified.payload;
    const bindingCheck = await this.verifyBinding(payload, context);
    if (!bindingCheck.ok) return this.decorateResult(bindingCheck.result, context.platform);
    const action = context.actionOverride || payload.action;
    const merged: ImActionTokenPayload = {
      ...payload,
      action,
      optionId: context.optionId ?? payload.optionId ?? null,
    };
    return this.decorateResult(
      await this.executePayload(merged, bindingCheck.binding, {
        ...context,
        platform: context.platform,
      }),
      context.platform,
    );
  }

  async executeFromText(input: ImTextActionInput): Promise<ImActionResult> {
    const rawBinding = input.binding;
    const bindingId = String(rawBinding._id ?? '');
    const userId = String(rawBinding.userId ?? '');
    const tenantId = String(rawBinding.tenantId ?? '');
    if (!bindingId || !tenantId || !userId) return failure('invalid', '账号绑定无效，请先完成显式绑定');

    // 服务级绑定复核（不依赖 router 前置）：ACTIVE/归属/租户/平台一致
    const fresh = await imUserBindingService.findBinding(bindingId);
    if (
      !fresh ||
      fresh.status !== 'ACTIVE' ||
      String(fresh.userId) !== userId ||
      String(fresh.tenantId) !== tenantId ||
      String(fresh.platform) !== input.platform
    ) {
      return failure('invalid', '操作凭证与当前账号绑定不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
      });
    }
    const appConnectionId = String(fresh.appConnectionId ?? '');
    if (!appConnectionId) return failure('invalid', '账号绑定所属接入无效');
    // 服务级连接复核：启用且未软删
    const connection = await ImAppConnection.findOne({
      _id: appConnectionId,
      tenantId,
      deletedAt: null,
    }).lean();
    if (!connection || !connection.enabled || String(connection.platform) !== String(input.platform)) {
      return failure('unavailable', 'IM 接入已停用或删除，请管理员恢复接入后再操作', {
        errorCode: IM_INTERNAL_REASONS.IM_CONNECTION_DISABLED,
      });
    }

    // 先只读校验短码与动作/参数，校验通过后最后才原子一次性消费（避免 needs_reason 等重试被烧码）
    const inspected = await imActionTokenService.inspectCode(input.code);
    if (!inspected.ok) return this.codeFailure(inspected.reason);
    const codePayload = inspected.payload;
    if (
      String(codePayload.bindingId) !== bindingId ||
      String(codePayload.userId) !== userId ||
      String(codePayload.tenantId) !== tenantId ||
      String(codePayload.platform) !== input.platform
    ) {
      return failure('invalid', '该操作凭证与当前账号绑定不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
      });
    }
    if (
      !codePayload.appConnectionId ||
      String(codePayload.appConnectionId) !== appConnectionId ||
      (input.connectionId && String(input.connectionId) !== appConnectionId)
    ) {
      return failure('invalid', '该操作凭证与当前接入不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
      });
    }

    const command = input.command;
    const action = this.mapCommandToAction(command, codePayload);
    if (!action) return failure('invalid', '不支持的审批快捷指令');
    if (codePayload.actionSet && codePayload.actionSet.length > 0) {
      const baseAction = action.startsWith('pick') ? 'pick' : action;
      if (!codePayload.actionSet.includes(baseAction) && !codePayload.actionSet.includes(action)) {
        return failure('invalid', '该操作不在当前凭证允许的动作范围内');
      }
    }
    const args = input.args ?? [];
    let optionId: string | null = null;
    let reason: string | null = input.reason ?? null;
    let textInput: string | null = input.input ?? null;

    if (action === 'pick') {
      if (args.length === 0) {
        return failure('invalid', '请指定要选择的选项编号，例如 /pick <短码> <编号>');
      }
      optionId = String(args[0]);
      const numeric = Number(optionId);
      if (!Number.isInteger(numeric) || numeric < 1) {
        return failure('invalid', '请选择有效的选项编号');
      }
      // pick 参数范围前置校验（若目标交互存在，越界不消费短码）
      if (codePayload.interactionId && codePayload.targetKind === 'ELICITATION') {
        const interaction = await SessionInteraction.findOne({
          interactionId: codePayload.interactionId,
          userId: codePayload.userId,
          tenantId: codePayload.tenantId,
        }).lean();
        if (interaction) {
          const candidate: ImActionTokenPayload = {
            v: 1,
            targetKind: codePayload.targetKind,
            interactionId: codePayload.interactionId,
            workflowInstanceId: codePayload.workflowInstanceId ?? null,
            nodeId: codePayload.nodeId ?? null,
            action,
            optionId,
            userId: codePayload.userId,
            tenantId: codePayload.tenantId,
            workspaceId: codePayload.workspaceId,
            bindingId: codePayload.bindingId,
            exp: Math.floor((codePayload.expiresAt ?? Date.now()) / 1000),
            nonce: 'code',
          };
          const check = this.resolveElicitationAction(candidate, interaction as unknown as Record<string, unknown>, {
            platform: input.platform,
            optionId,
          });
          if (!check.ok) return failure(check.result, check.message);
        }
      }
    } else if (action === 'reject') {
      if (reason === null) reason = args.join(' ').trim() || null;
      if (!reason) {
        return failure('needs_reason', '请填写打回原因，例如 /reject <短码> <原因>', {
          targetKind: codePayload.targetKind,
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_REJECT_REASON_REQUIRED,
        });
      }
    } else if (action === 'approve' || action === 'accept') {
      if (textInput === null && args.length > 0) textInput = args.join(' ').trim() || null;
    }

    // 全部校验通过后才原子一次性消费
    const consumed = await imActionTokenService.consumeCode(input.code, {
      bindingId,
      platform: input.platform,
      tenantId,
      userId,
    });
    if (!consumed.ok) return this.codeFailure(consumed.reason);
    const consumedPayload = consumed.payload;
    if (
      String(consumedPayload.bindingId) !== bindingId ||
      String(consumedPayload.userId) !== userId ||
      String(consumedPayload.tenantId) !== tenantId ||
      String(consumedPayload.platform) !== input.platform ||
      String(consumedPayload.appConnectionId ?? '') !== appConnectionId
    ) {
      return failure('invalid', '该操作凭证与当前上下文不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
      });
    }

    const payload: ImActionTokenPayload = {
      v: 1,
      targetKind: consumedPayload.targetKind,
      interactionId: consumedPayload.interactionId ?? null,
      workflowInstanceId: consumedPayload.workflowInstanceId ?? null,
      nodeId: consumedPayload.nodeId ?? null,
      action,
      optionId,
      userId: consumedPayload.userId,
      tenantId: consumedPayload.tenantId,
      workspaceId: consumedPayload.workspaceId,
      bindingId: consumedPayload.bindingId,
      exp: Math.floor((consumedPayload.expiresAt ?? Date.now() + 30_000) / 1000),
      nonce: 'code',
    };
    return this.decorateResult(
      await this.executePayload(payload, fresh, {
        platform: input.platform,
        connectionId: input.connectionId,
        externalUserId: String(fresh.externalUserId ?? ''),
        input: textInput,
        reason,
        optionId,
      }),
      input.platform,
    );
  }

  /** 执行已归一化事件载荷（入站 action callback 用）：按钮 token 取自 actionPayload.at。 */
  async executeFromActionPayload(
    event: Record<string, unknown>,
    connection: Record<string, unknown>,
  ): Promise<ImActionResult> {
    const actionPayload = (event.actionPayload ?? {}) as Record<string, unknown>;
    const token = (event.actionToken ?? actionPayload.at) as string | undefined;
    if (!token) return failure('invalid', '操作凭证缺失，请回到页面重新操作');
    const context: ImPlatformActionContext = {
      platform: String(event.platform ?? connection.platform ?? ''),
      connectionId: String(connection._id ?? ''),
      externalUserId: (event.externalUserId as string | null) ?? null,
      channelId: (event.channelId as string | null) ?? null,
      threadKey: (event.threadKey as string | null) ?? null,
      messageId: (event.messageId as string | null) ?? null,
      input: (actionPayload.input as string | null) ?? null,
      reason: (actionPayload.reason as string | null) ?? null,
      optionId: (actionPayload.optionId as string | null) ?? null,
    };
    return this.executeFromButton(token, context);
  }

  private codeFailure(reason: 'invalid' | 'expired' | 'mismatch'): ImActionResult {
    if (reason === 'expired') {
      return failure('expired', '该操作已过期，请回到页面查看最新状态', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_TOKEN_EXPIRED,
      });
    }
    if (reason === 'mismatch') {
      return failure('invalid', '该操作凭证与当前账号不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
      });
    }
    return failure('invalid', '操作凭证无效或已使用，请回到页面重新操作', {
      errorCode: IM_INTERNAL_REASONS.IM_ACTION_TOKEN_INVALID,
    });
  }

  private mapCommandToAction(command: string, code: ImActionCodePayload): string | null {
    const normalized = command.replace(/^\//, '').toLowerCase();
    if (normalized === 'approve') {
      if (code.targetKind === 'PERMISSION') return 'allow_once';
      if (code.targetKind === 'ELICITATION') return 'accept';
      return 'approve';
    }
    if (normalized === 'always') return 'always';
    if (normalized === 'deny') {
      if (code.targetKind === 'PERMISSION') return 'deny';
      if (code.targetKind === 'ELICITATION') return 'decline';
      return 'reject';
    }
    if (normalized === 'accept') return 'accept';
    if (normalized === 'decline') return 'decline';
    if (normalized === 'cancel') return 'cancel';
    if (normalized === 'pick') return 'pick';
    if (normalized === 'reject') return code.targetKind === 'WORKFLOW_HUMAN' ? 'reject' : 'deny';
    return null;
  }

  private async verifyBinding(
    payload: ImActionTokenPayload,
    context: ImPlatformActionContext,
  ): Promise<
    | { ok: true; binding: Record<string, unknown> }
    | { ok: false; result: ImActionResult }
  > {
    const binding = await imUserBindingService.findBinding(payload.bindingId);
    if (!binding) {
      return {
        ok: false,
        result: failure('invalid', '账号绑定不存在或已解绑，请重新绑定后再操作', {
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
        }),
      };
    }
    if (
      binding.status !== 'ACTIVE' ||
      String(binding.userId) !== String(payload.userId) ||
      String(binding.tenantId) !== String(payload.tenantId)
    ) {
      return {
        ok: false,
        result: failure('invalid', '操作凭证与当前账号绑定不匹配', {
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
        }),
      };
    }
    if (context.platform && String(binding.platform) !== String(context.platform)) {
      return {
        ok: false,
        result: failure('invalid', '操作凭证与当前平台不匹配', {
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
        }),
      };
    }
    if (context.connectionId && String(binding.appConnectionId) !== String(context.connectionId)) {
      return {
        ok: false,
        result: failure('invalid', '操作凭证与当前接入不匹配', {
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
        }),
      };
    }
    if (
      context.externalUserId &&
      String(binding.externalUserId) !== String(context.externalUserId)
    ) {
      return {
        ok: false,
        result: failure('denied', '无权操作该内容，请确认当前 IM 账号与绑定账号一致', {
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_BINDING_MISMATCH,
        }),
      };
    }
    const connection = await ImAppConnection.findOne({
      _id: binding.appConnectionId,
      deletedAt: null,
    }).select('_id enabled').lean();
    if (!connection || !connection.enabled) {
      return {
        ok: false,
        result: failure('unavailable', 'IM 接入已停用或删除，请管理员恢复接入后再操作', {
          errorCode: IM_INTERNAL_REASONS.IM_CONNECTION_DISABLED,
        }),
      };
    }
    return { ok: true, binding: binding as Record<string, unknown> };
  }

  private async executePayload(
    payload: ImActionTokenPayload,
    binding: Record<string, unknown>,
    context: ImPlatformActionContext,
  ): Promise<ImActionResult> {
    const actor = await loadImActorUser(payload.userId, payload.tenantId).catch(() => null);
    if (!actor) return failure('denied', '无权操作该内容，请确认账号归属与工作区访问权限');
    if (payload.targetKind === 'PERMISSION' || payload.targetKind === 'ELICITATION') {
      return this.executeInteractionAction(payload, context);
    }
    if (payload.targetKind === 'WORKFLOW_HUMAN') {
      return this.executeWorkflowHumanAction(payload, context);
    }
    return failure('invalid', '不支持的操作目标类型');
  }

  private async executeInteractionAction(
    payload: ImActionTokenPayload,
    context: ImPlatformActionContext,
  ): Promise<ImActionResult> {
    if (!payload.interactionId) return failure('invalid', '交互操作缺少目标标识');
    const interaction = await SessionInteraction.findOne({
      interactionId: payload.interactionId,
      userId: payload.userId,
      tenantId: payload.tenantId,
    }).lean();
    if (!interaction) {
      return failure('already_handled', '该操作已处理或不存在，请回到页面查看最新状态');
    }
    if (interaction.kind !== payload.targetKind) {
      return failure('invalid', '操作凭证与交互类型不匹配');
    }
    const session = await Session.findById(interaction.sessionId).lean();
    const link = sessionDeepLink(
      interaction.sessionId ? String(interaction.sessionId) : null,
      payload.interactionId,
    );
    if (
      !session ||
      String(session.userId) !== String(payload.userId) ||
      (session.tenantId && String(session.tenantId) !== String(payload.tenantId)) ||
      String(session.workspaceId ?? '') !== String(payload.workspaceId)
    ) {
      return failure('invalid', '操作凭证与目标上下文不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_WORKSPACE_MISMATCH,
      });
    }
    if (interaction.status === 'EXPIRED') {
      return failure('expired', '该操作已过期，请回到页面查看最新状态', { deepLink: link });
    }
    if (interaction.status !== 'PENDING') {
      return failure('already_handled', '该操作已处理，请回到页面查看最新状态', { deepLink: link });
    }
    if (interaction.expiresAt && new Date(interaction.expiresAt).getTime() <= Date.now()) {
      return failure('expired', '该操作已过期，请回到页面查看最新状态', {
        deepLink: link,
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_INTERACTION_EXPIRED,
      });
    }
    let actor;
    try {
      actor = await resolveImActorWorkspace(payload.userId, payload.workspaceId, payload.tenantId);
    } catch {
      return failure('denied', '无权操作该内容，请确认工作区访问权限');
    }

    if (payload.targetKind === 'PERMISSION') {
      const options = Array.isArray(interaction.options)
        ? (interaction.options as Array<Record<string, unknown>>)
        : [];
      const optionId = this.resolvePermissionOption(payload, options);
      if (optionId === null && context.optionId) {
        return failure('invalid', '所选选项不在该审批允许的范围内');
      }
      const outcome = this.resolvePermissionOutcome(payload.action, optionId);
      const result = await runWithImUserWorkspace(actor, () =>
        sessionInteractionResponseService.respondPermission({
          userId: payload.userId,
          interactionId: payload.interactionId as string,
          outcome,
          optionId: optionId ?? undefined,
        }),
      );
      if (!result.ok) {
        return failure(
          result.reason === 'expired' ? 'expired' : 'already_handled',
          result.reason === 'expired'
            ? '该操作已过期，请回到页面查看最新状态'
            : '该操作已处理，请回到页面查看最新状态',
          { deepLink: link },
        );
      }
      return {
        result: 'handled',
        targetKind: payload.targetKind,
        message: '权限审批已处理',
        deepLink: link,
      };
    }

    const elicitation = this.resolveElicitationAction(payload, interaction, context);
    if (!elicitation.ok) {
      return failure(elicitation.result, elicitation.message, { deepLink: link });
    }
    const result = await runWithImUserWorkspace(actor, () =>
      sessionInteractionResponseService.respondElicitation({
        userId: payload.userId,
        interactionId: payload.interactionId as string,
        action: elicitation.action,
        values: elicitation.values,
      }),
    );
    if (!result.ok) {
      return failure(
        result.reason === 'expired' ? 'expired' : 'already_handled',
        result.reason === 'expired'
          ? '该操作已过期，请回到页面查看最新状态'
          : '该操作已处理，请回到页面查看最新状态',
        { deepLink: link },
      );
    }
    return {
      result: 'handled',
      targetKind: payload.targetKind,
      message: '输入请求已处理',
      deepLink: link,
    };
  }

  private resolvePermissionOption(
    payload: ImActionTokenPayload,
    options: Array<Record<string, unknown>>,
  ): string | null {
    const requested = payload.optionId ?? undefined;
    if (requested && options.length > 0) {
      const found = options.find(
        (opt) => String(opt.optionId ?? '') === requested || String(opt.kind ?? '') === requested,
      );
      if (!found) return null;
      return String(found.optionId ?? found.kind ?? requested);
    }
    if (requested) return requested;
    const action = payload.action.toLowerCase();
    const pickBy = (predicate: (opt: Record<string, unknown>) => boolean): string | null => {
      const found = options.find(predicate);
      if (!found) return null;
      return String(found.optionId ?? found.kind ?? '');
    };
    if (action === 'always' || action === 'allow_always') {
      return (
        pickBy((o) => String(o.kind ?? o.optionId ?? '') === 'allow_always') ??
        pickBy((o) => String(o.kind ?? o.optionId ?? '').startsWith('allow'))
      );
    }
    if (action === 'allow' || action === 'allow_once' || action === 'approve' || action === 'selected') {
      return pickBy((o) => String(o.kind ?? o.optionId ?? '').startsWith('allow'));
    }
    if (action === 'deny' || action === 'reject' || action === 'reject_once') {
      return pickBy((o) => String(o.kind ?? o.optionId ?? '').startsWith('reject'));
    }
    return null;
  }

  private resolvePermissionOutcome(action: string, optionId: string | null): string {
    const normalized = action.toLowerCase();
    if (normalized === 'deny' || normalized === 'reject') {
      return optionId ? 'selected' : 'cancelled';
    }
    if (normalized === 'always' || normalized === 'allow_always' || normalized === 'allow' || normalized === 'allow_once' || normalized === 'approve' || normalized === 'selected') {
      return 'selected';
    }
    return optionId ? 'selected' : 'cancelled';
  }

  private resolveElicitationAction(
    payload: ImActionTokenPayload,
    interaction: Record<string, unknown>,
    context: ImPlatformActionContext,
  ): { ok: true; action: 'accept' | 'decline' | 'cancel'; values?: Record<string, unknown> } | { ok: false; result: ImActionResultSemantic; message: string } {
    const action = payload.action.toLowerCase();
    if (action === 'accept' || action === 'approve') {
      return {
        ok: true,
        action: 'accept',
        values: context.input ? { input: context.input } : undefined,
      };
    }
    if (action === 'decline' || action === 'deny') return { ok: true, action: 'decline' };
    if (action === 'cancel') return { ok: true, action: 'cancel' };
    if (action === 'pick' || action === 'select') {
      const requested = payload.optionId ?? context.optionId;
      const schema = (interaction.requestedSchema ?? {}) as Record<string, unknown>;
      const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      const firstKey = Object.keys(properties)[0];
      const options =
        (Array.isArray(interaction.options) && interaction.options) ||
        (firstKey && Array.isArray(properties[firstKey]?.enum) ? properties[firstKey].enum : null) ||
        (firstKey && Array.isArray(properties[firstKey]?.oneOf)
          ? (properties[firstKey].oneOf as Array<Record<string, unknown>>).map((o) => o.const ?? o.value)
          : null);
      const index = Number(String(requested ?? '').trim());
      if (!Number.isInteger(index) || index < 1) {
        return { ok: false, result: 'invalid', message: '请选择有效的选项编号' };
      }
      if (Array.isArray(options)) {
        const value = options[index - 1];
        if (value === undefined) {
          return { ok: false, result: 'invalid', message: '所选选项编号超出范围' };
        }
        const picked =
          value && typeof value === 'object'
            ? ((value as Record<string, unknown>).const ??
              (value as Record<string, unknown>).optionId ??
              (value as Record<string, unknown>).value ??
              value)
            : value;
        return {
          ok: true,
          action: 'accept',
          values: firstKey ? { [firstKey]: picked } : { choice: picked },
        };
      }
      return { ok: true, action: 'accept', values: { choice: index } };
    }
    return { ok: false, result: 'invalid', message: '不支持的操作动作' };
  }

  private decorateResult(result: ImActionResult, platform: string | null | undefined): ImActionResult {
    if (result.updatedCard) return result;
    const text = result.deepLink ? `${result.message}\n${result.deepLink}` : result.message;
    const normalizedPlatform = String(platform ?? '').toUpperCase();
    if (normalizedPlatform === 'SLACK') {
      return {
        ...result,
        updatedCard: {
          blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }],
        },
      };
    }
    if (normalizedPlatform === 'FEISHU') {
      return {
        ...result,
        updatedCard: {
          config: { wide_screen_mode: true },
          elements: [{ tag: 'div', text: { tag: 'lark_md', content: text } }],
        },
      };
    }
    if (normalizedPlatform === 'WECOM') {
      return {
        ...result,
        updatedCard: {
          card_type: 'text_notice',
          main_title: { title: '审批状态', desc: result.message },
          sub_title_text: result.deepLink ?? '',
        },
      };
    }
    if (normalizedPlatform === 'QQ') {
      return { ...result, updatedCard: { text } };
    }
    return { ...result, updatedCard: { text } };
  }

  private async executeWorkflowHumanAction(
    payload: ImActionTokenPayload,
    context: ImPlatformActionContext,
  ): Promise<ImActionResult> {
    const instanceId = payload.workflowInstanceId;
    const nodeId = payload.nodeId;
    if (!instanceId || !nodeId) {
      return failure('invalid', '工作流审批缺少目标节点信息');
    }
    const instance = await WorkflowInstance.findOne({
      _id: instanceId,
      tenantId: payload.tenantId,
      deletedAt: null,
    }).lean();
    if (!instance) {
      return failure(
        'unavailable',
        '工作流实例暂不可用（控制器离线或已删除），请先接续后再操作',
        {
          deepLink: workflowDeepLink(instanceId),
          targetKind: 'WORKFLOW_HUMAN',
          errorCode: IM_INTERNAL_REASONS.IM_WORKFLOW_INSTANCE_UNAVAILABLE,
        },
      );
    }
    const workspaceId = String(instance.resourceWorkspaceId ?? '');
    const deepLink = workflowDeepLink(instanceId);
    if (!workspaceId || workspaceId !== String(payload.workspaceId)) {
      return failure('invalid', '操作凭证与工作流上下文不匹配', {
        errorCode: IM_INTERNAL_REASONS.IM_ACTION_WORKSPACE_MISMATCH,
      });
    }
    const node = (instance.nodes as unknown as Array<Record<string, unknown>> | undefined)?.find(
      (n) => String(n.nodeId) === String(nodeId),
    );
    if (!node) return failure('already_handled', '该审批已处理或节点已不存在', { deepLink });
    if (node.type !== 'HUMAN') {
      return failure('already_handled', '该审批已处理', {
        deepLink,
        errorCode: IM_INTERNAL_REASONS.IM_WORKFLOW_NODE_NOT_PENDING,
      });
    }
    const action = payload.action.toLowerCase();
    const isReject = action === 'reject' || action === 'deny';
    const status = String(node.status ?? '');
    if (status !== 'READY' && status !== 'RUNNING') {
      return failure('already_handled', '该审批已处理，请回到页面查看最新状态', {
        deepLink,
        errorCode:
          status === 'REWORK'
            ? IM_INTERNAL_REASONS.IM_WORKFLOW_NODE_NOT_PENDING
            : IM_INTERNAL_REASONS.IM_ACTION_ALREADY_HANDLED,
      });
    }
    if (isReject) {
      const dependsOn = Array.isArray(node.dependsOn) ? (node.dependsOn as unknown[]) : [];
      if (dependsOn.length === 0) {
        return failure('invalid', '首节点没有上游节点可打回，请先在页面完成或取消该节点', {
          deepLink,
          targetKind: 'WORKFLOW_HUMAN',
          errorCode: IM_INTERNAL_REASONS.IM_WORKFLOW_FIRST_NODE_NO_REJECT,
        });
      }
      const reason = (context.reason ?? '').trim();
      if (!reason) {
        return failure('needs_reason', '请填写打回原因，例如 /reject <短码> <原因>', {
          deepLink,
          targetKind: 'WORKFLOW_HUMAN',
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_REJECT_REASON_REQUIRED,
        });
      }
    }

    let actor;
    try {
      actor = await resolveImActorWorkspace(payload.userId, workspaceId, payload.tenantId);
    } catch {
      return failure('denied', '无权操作该内容，请确认工作区访问权限');
    }

    try {
      if (isReject) {
        const reason = (context.reason ?? '').trim();
        await runWithImUserWorkspace(actor, () =>
          workflowInstanceService.rejectNode(payload.userId, instanceId, nodeId, reason),
        );
      } else {
        const input = context.input ?? null;
        await runWithImUserWorkspace(actor, () =>
          workflowInstanceService.completeHumanNode(payload.userId, instanceId, nodeId, input),
        );
      }
      return {
        result: 'handled',
        targetKind: 'WORKFLOW_HUMAN',
        message: isReject ? '已打回该工作流节点' : '已批准该工作流节点',
        deepLink,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('工作流实例不可用')) {
        return failure(
          'unavailable',
          '工作流实例暂不可用（控制器离线或已删除），请先接续后再操作',
          {
            deepLink,
            targetKind: 'WORKFLOW_HUMAN',
            errorCode: IM_INTERNAL_REASONS.IM_WORKFLOW_INSTANCE_UNAVAILABLE,
          },
        );
      }
      if (message.includes('首节点')) {
        return failure('invalid', '首节点没有上游节点可打回', {
          deepLink,
          targetKind: 'WORKFLOW_HUMAN',
          errorCode: IM_INTERNAL_REASONS.IM_WORKFLOW_FIRST_NODE_NO_REJECT,
        });
      }
      const fresh = await WorkflowInstance.findById(instanceId).select('nodes').lean();
      const freshNode = (fresh?.nodes as Array<Record<string, unknown>> | undefined)?.find(
        (n) => String(n.nodeId) === String(nodeId),
      );
      if (!freshNode || (String(freshNode.status) !== 'READY' && String(freshNode.status) !== 'RUNNING')) {
        return failure('already_handled', '该审批已处理，请回到页面查看最新状态', {
          deepLink,
          targetKind: 'WORKFLOW_HUMAN',
          errorCode: IM_INTERNAL_REASONS.IM_ACTION_ALREADY_HANDLED,
        });
      }
      if (message.includes('不存在或无权限')) {
        return failure('denied', '无权操作该内容，请确认工作区访问权限');
      }
      log.warn({ err, workflowInstanceId: instanceId, nodeId }, 'im workflow action failed');
      return failure('unavailable', '工作流操作暂不可用，请稍后重试或前往页面处理', {
        deepLink,
        targetKind: 'WORKFLOW_HUMAN',
      });
    }
  }
}

export const imActionService = new ImActionService();
