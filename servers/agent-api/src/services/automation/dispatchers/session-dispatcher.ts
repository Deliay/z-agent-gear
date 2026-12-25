import { Controller } from '../../../models/controller.js';
import { WorkingDirectory } from '../../../models/working-directory.js';
import { sessionService } from '../../session.js';
import { sessionQueueService } from '../../session-queue.js';
import { getAvailableServerTypes } from '../../workflow/capability.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from '../errors.js';
import type {
  AutomationDispatchInput,
  AutomationDispatchResult,
  AutomationTargetDispatcher,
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
      await sessionQueueService.enqueue(sessionId, input.userId, { content: prompt, mode: 'QUEUE' });
    }
    return { createdResourceType: 'SESSION', createdResourceId: sessionId };
  }
}

export const sessionTargetDispatcher = new SessionTargetDispatcher();
