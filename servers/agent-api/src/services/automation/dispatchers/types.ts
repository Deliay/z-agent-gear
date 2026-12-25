import type {
  AutomationRunSource,
  AutomationTargetKind,
} from '../../../models/automation-trigger.js';
import type { AutomationCreatedResourceType } from '../../../models/automation-run.js';
import type { NormalizedTargetConfig } from '../target-config.js';

export interface AutomationTriggerDispatchLike {
  id: string;
  tenantId: string;
  workspaceId: string;
  name: string;
  kind: 'CRON' | 'WEBHOOK';
  targetKind: AutomationTargetKind;
  targetConfig: NormalizedTargetConfig;
  createdByUserId: string;
  payloadTemplate?: string | null;
  dedupeKeyExpr?: string | null;
  dedupeWindowSec?: number;
  cooldownSec?: number;
  cronExpr?: string | null;
  timezone?: string | null;
  lastTriggeredAt?: Date | string | null;
  lastRunStatus?: string | null;
}

export interface AutomationDispatchInput {
  userId: string;
  tenantId: string;
  workspaceId: string;
  trigger: AutomationTriggerDispatchLike;
  source: AutomationRunSource;
  sourceSummary: string;
  renderedPrompt: string;
  /** 渲染目标模板（instanceNameTemplate / titleTemplate / subjectTemplate）。 */
  renderTemplate: (template: string | null | undefined) => Promise<string>;
}

export interface AutomationDispatchResult {
  createdResourceType: AutomationCreatedResourceType;
  createdResourceId: string;
}

export interface AutomationTargetDispatcher {
  dispatch(input: AutomationDispatchInput): Promise<AutomationDispatchResult>;
}
