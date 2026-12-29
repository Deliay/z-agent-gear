import type { AutomationTargetDispatcher } from './types.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from '../errors.js';
import { WorkingDirectory } from '../../../models/working-directory.js';
import { Controller } from '../../../models/controller.js';
import { sessionService } from '../../session.js';
import { sessionQueueService } from '../../session-queue.js';
import { sessionQueueDispatcher } from '../../session-queue-dispatcher.js';
import { getAvailableServerTypes } from '../../workflow/capability.js';
import type {
  AutomationDispatchInput,
  AutomationDispatchResult,
} from './types.js';

const SESSION_TITLE_MAX = 100;

export class SessionTargetDispatcher implements AutomationTargetDispatcher {
  async dispatch(input: AutomationDispatchInput): Promise<AutomationDispatchResult> {
    const config = input.trigger.targetConfig.session;
    if (!config) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig);

    const controller = await Controller.findOne({ _id: config.controllerId })
      .select('status name')
      .lean();
    if (!controller || (controller as { status?: string }).status !== 'online') {
      throw new AutomationError(AUTOMATION_ERROR_CODES.controllerOffline);
    }
    const directory = await WorkingDirectory.findOne({
      _id: config.workingDirectoryId,
      controllerId: config.controllerId,
      tenantId: input.tenantId,
    }).lean();
    if (!directory) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.targetResourceNotFound, 'working directory not found');
    }
    let availableTypes: string[] = [];
    try {
      availableTypes = await getAvailableServerTypes(config.controllerId, input.userId);
    } catch {
      availableTypes = [];
    }
    if (!availableTypes.includes(config.acpServerType)) {
      throw new AutomationError(
        AUTOMATION_ERROR_CODES.targetResourceNotFound,
        `acp server type unavailable: ${config.acpServerType}`,
      );
    }

    const renderedTitle = (await input.renderTemplate(config.titleTemplate)).trim();
    const title = (renderedTitle || input.trigger.name).slice(0, SESSION_TITLE_MAX);
    const session = await sessionService.create(input.userId, {
      controllerId: config.controllerId,
      workingDirectoryId: config.workingDirectoryId,
      acpServerType: config.acpServerType,
      modelId: config.modelId ?? undefined,
      modeId: config.modeId ?? undefined,
      enableWorktree: config.initNewWorktree,
      systemPrompt: config.systemPrompt ?? undefined,
      title,
    });
    const sessionId = String((session as { id?: unknown }).id ?? (session as { _id?: unknown })._id ?? '');
    if (!sessionId) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.dispatchFailed, 'session id missing');
    }

    const prompt = input.renderedPrompt.trim();
    if (prompt) {
      // 入队仅写 PENDING；自动化必须等待会话进入 idling 后显式派发，
      // 确保首条指令真正写入 AcpMessage（而非长期滞留队列）。
      await sessionQueueService.enqueue(sessionId, input.userId, { content: prompt, mode: 'QUEUE' });
      const idleState = await sessionService.awaitSessionIdle(sessionId);
      if (idleState !== 'idling') {
        throw new AutomationError(
          AUTOMATION_ERROR_CODES.dispatchFailed,
          `session not ready for automated dispatch: ${idleState}`,
        );
      }
      let dispatched = await sessionQueueDispatcher.tryDispatch(sessionId, 'explicit');
      if (!dispatched) {
        // 极小概率竞态：await 后会话离开 idling；再等待一次空闲并重试
        const retryState = await sessionService.awaitSessionIdle(sessionId);
        if (retryState !== 'idling') {
          throw new AutomationError(
            AUTOMATION_ERROR_CODES.dispatchFailed,
            `session not ready for automated dispatch: ${retryState}`,
          );
        }
        dispatched = await sessionQueueDispatcher.tryDispatch(sessionId, 'explicit');
      }
      if (!dispatched) {
        throw new AutomationError(AUTOMATION_ERROR_CODES.dispatchFailed, 'queued prompt dispatch failed');
      }
    }
    return { createdResourceType: 'SESSION', createdResourceId: sessionId };
  }
}

export const sessionTargetDispatcher = new SessionTargetDispatcher();
