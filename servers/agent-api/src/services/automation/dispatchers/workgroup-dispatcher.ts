import { Workgroup } from '../../../models/workgroup.js';
import { workgroupService } from '../../workgroup/service.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from '../errors.js';
import type {
  AutomationDispatchInput,
  AutomationDispatchResult,
  AutomationTargetDispatcher,
} from './types.js';

export class WorkgroupTargetDispatcher implements AutomationTargetDispatcher {
  async dispatch(input: AutomationDispatchInput): Promise<AutomationDispatchResult> {
    const config = input.trigger.targetConfig.workgroup;
    if (!config) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig);

    const group = await Workgroup.findOne({ _id: config.workgroupId, deletedAt: null }).lean();
    if (!group || (group as { status?: string }).status !== 'ACTIVE') {
      throw new AutomationError(
        AUTOMATION_ERROR_CODES.targetResourceNotFound,
        'workgroup not found or archived',
      );
    }

    const prompt =
      input.renderedPrompt.trim() ||
      `由自动化触发器「${input.trigger.name}」派发任务（${input.sourceSummary}）`;
    const renderedSubject = (await input.renderTemplate(config.subjectTemplate)).trim();
    const message = await workgroupService.sendMessageByHuman(input.userId, config.workgroupId, {
      body: prompt,
      subject: renderedSubject || undefined,
      ...(config.receiverSlugs !== null ? { receivers: config.receiverSlugs } : {}),
      delivery: config.delivery,
    });
    const workgroupId = String(
      (message as { workgroupId?: unknown }).workgroupId ?? config.workgroupId,
    );
    return { createdResourceType: 'WORKGROUP', createdResourceId: workgroupId };
  }
}

export const workgroupTargetDispatcher = new WorkgroupTargetDispatcher();
