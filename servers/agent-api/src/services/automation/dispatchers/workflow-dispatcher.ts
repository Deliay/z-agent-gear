import { ConfiguredWorkflow } from '../../../models/configured-workflow.js';
import { Controller } from '../../../models/controller.js';
import { WorkingDirectory } from '../../../models/working-directory.js';
import { logger as rootLogger } from '../../../observability/logger.js';
import { mapConfiguredNodes } from '../../workflow/issues-event-handler.js';
import { workflowInstanceService } from '../../workflow/instance.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from '../errors.js';
import type {
  AutomationDispatchInput,
  AutomationDispatchResult,
  AutomationTargetDispatcher,
} from './types.js';

const log = rootLogger.child({ component: 'automation-workflow-dispatcher' });

const WORKFLOW_NAME_MAX = 64;

function formatStamp(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 16).replace(':', '')}`;
}

export class WorkflowTargetDispatcher implements AutomationTargetDispatcher {
  async dispatch(input: AutomationDispatchInput): Promise<AutomationDispatchResult> {
    const config = input.trigger.targetConfig.workflow;
    if (!config) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig);
    }
    const configured = await ConfiguredWorkflow.findOne({
      _id: config.configuredWorkflowId,
    }).lean();
    if (!configured) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.targetResourceNotFound, 'configured workflow not found');
    }
    const controllerId = String((configured as { controllerId?: unknown }).controllerId ?? '');
    const controller = controllerId
      ? await Controller.findOne({ _id: controllerId }).select('status').lean()
      : null;
    if (!controller) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.controllerOffline, 'target controller not found');
    }
    if ((controller as { status?: string }).status !== 'online') {
      throw new AutomationError(AUTOMATION_ERROR_CODES.controllerOffline);
    }
    const directory = await WorkingDirectory.findOne({
      _id: config.workingDirectoryId,
      controllerId,
      tenantId: input.tenantId,
    }).lean();
    if (!directory) {
      throw new AutomationError(
        AUTOMATION_ERROR_CODES.targetResourceNotFound,
        'working directory not found or does not belong to controller',
      );
    }

    const nodes = mapConfiguredNodes((configured as unknown as { nodes?: never }).nodes);
    const renderedName = (await input.renderTemplate(config.instanceNameTemplate))
      .replace(/\s+/g, ' ')
      .trim();
    const fallbackName = `${input.trigger.name} · ${formatStamp(new Date())}`;
    const name = (renderedName || fallbackName).slice(0, WORKFLOW_NAME_MAX);

    const prompt =
      input.renderedPrompt.trim() ||
      `由自动化触发器「${input.trigger.name}」触发（${input.sourceSummary}）`;

    const instance = await workflowInstanceService.instantiate(input.userId, {
      source: 'CONFIGURED',
      configuredWorkflowId: config.configuredWorkflowId,
      controllerId,
      workingDirectoryId: config.workingDirectoryId,
      workspaceId: config.workingDirectoryId,
      name,
      nodes,
      createWorkflowWorktree: config.createWorkflowWorktree,
      creationOrigin: 'AUTOMATION',
    });
    const instanceLike = instance as unknown as {
      id?: string;
      _id?: unknown;
      nodes?: Array<{ nodeId?: string; type?: string; dependsOn?: unknown[] }>;
    };
    const instanceId = String(instanceLike.id ?? instanceLike._id ?? '');
    if (!instanceId) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.dispatchFailed, 'workflow instance id missing');
    }

    if (config.autoCompleteFirstHumanNode) {
      const instanceNodes = instanceLike.nodes ?? [];
      const entryNodes = instanceNodes.filter((node) => (node.dependsOn ?? []).length === 0);
      const entryHuman = entryNodes.length === 1 && entryNodes[0]?.type === 'HUMAN' ? entryNodes[0] : null;
      if (entryHuman?.nodeId) {
        await workflowInstanceService.completeHumanNode(
          input.userId,
          instanceId,
          entryHuman.nodeId,
          prompt,
        );
      } else {
        log.warn(
          {
            triggerId: input.trigger.id,
            workflowInstanceId: instanceId,
            entryNodeCount: entryNodes.length,
          },
          'automation.workflow.auto_complete_skipped',
        );
      }
    }

    return { createdResourceType: 'WORKFLOW_INSTANCE', createdResourceId: instanceId };
  }
}

export const workflowTargetDispatcher = new WorkflowTargetDispatcher();
