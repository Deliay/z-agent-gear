import type {
  AutomationBotSessionStrategy,
  AutomationTargetKind,
  AutomationWorkgroupDelivery,
} from '../../models/automation-trigger.js';

export interface NormalizedWorkflowTargetConfig {
  configuredWorkflowId: string;
  workingDirectoryId: string;
  configuredWorkflowName: string | null;
  workingDirectoryName: string | null;
  instanceNameTemplate: string | null;
  createWorkflowWorktree: boolean;
  autoCompleteFirstHumanNode: boolean;
}

export interface NormalizedSessionTargetConfig {
  controllerId: string;
  workingDirectoryId: string;
  controllerName: string | null;
  workingDirectoryName: string | null;
  acpServerType: string;
  modelId: string | null;
  modeId: string | null;
  titleTemplate: string | null;
  initNewWorktree: boolean;
  systemPrompt: string | null;
}

export interface NormalizedWorkgroupTargetConfig {
  workgroupId: string;
  workgroupName: string | null;
  subjectTemplate: string | null;
  receiverSlugs: string[] | null;
  delivery: AutomationWorkgroupDelivery;
}

export interface NormalizedBotTargetConfig {
  botId: string;
  botName: string | null;
  sessionStrategy: AutomationBotSessionStrategy;
}

export interface NormalizedTargetConfig {
  workflow: NormalizedWorkflowTargetConfig | null;
  session: NormalizedSessionTargetConfig | null;
  workgroup: NormalizedWorkgroupTargetConfig | null;
  bot: NormalizedBotTargetConfig | null;
}

function idString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && value !== null && 'toString' in value) {
    return String((value as { toString(): string }).toString());
  }
  return String(value);
}

function optionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.trim() === '' ? null : text;
}

/**
 * 读侧 `targetConfig` 单分支归一化：仅保留与 `targetKind` 对应的分支，
 * 其余 3 个分支恒为 null（防止 Mongoose 空子文档物化为 `{}`）。
 */
export function normalizeTargetConfig(
  targetKind: AutomationTargetKind,
  raw: unknown,
): NormalizedTargetConfig {
  const config = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const result: NormalizedTargetConfig = { workflow: null, session: null, workgroup: null, bot: null };

  if (targetKind === 'WORKFLOW') {
    const branch = config.workflow && typeof config.workflow === 'object' ? config.workflow : {};
    result.workflow = {
      configuredWorkflowId: idString(branch.configuredWorkflowId),
      workingDirectoryId: idString(branch.workingDirectoryId),
      configuredWorkflowName: null,
      workingDirectoryName: null,
      instanceNameTemplate: optionalString(branch.instanceNameTemplate),
      createWorkflowWorktree: branch.createWorkflowWorktree === true,
      autoCompleteFirstHumanNode: branch.autoCompleteFirstHumanNode !== false,
    };
  } else if (targetKind === 'SESSION') {
    const branch = config.session && typeof config.session === 'object' ? config.session : {};
    result.session = {
      controllerId: idString(branch.controllerId),
      workingDirectoryId: idString(branch.workingDirectoryId),
      controllerName: null,
      workingDirectoryName: null,
      acpServerType: String(branch.acpServerType ?? ''),
      modelId: optionalString(branch.modelId),
      modeId: optionalString(branch.modeId),
      titleTemplate: optionalString(branch.titleTemplate),
      initNewWorktree: branch.initNewWorktree === true,
      systemPrompt: optionalString(branch.systemPrompt),
    };
  } else if (targetKind === 'WORKGROUP') {
    const branch = config.workgroup && typeof config.workgroup === 'object' ? config.workgroup : {};
    result.workgroup = {
      workgroupId: idString(branch.workgroupId),
      workgroupName: null,
      subjectTemplate: optionalString(branch.subjectTemplate),
      receiverSlugs: Array.isArray(branch.receiverSlugs)
        ? branch.receiverSlugs.map(String)
        : null,
      delivery: branch.delivery === 'INTERRUPT' ? 'INTERRUPT' : 'QUEUE',
    };
  } else if (targetKind === 'BOT') {
    const branch = config.bot && typeof config.bot === 'object' ? config.bot : {};
    result.bot = {
      botId: idString(branch.botId),
      botName: null,
      sessionStrategy: branch.sessionStrategy === 'REUSE_LATEST' ? 'REUSE_LATEST' : 'ALWAYS_NEW',
    };
  }
  return result;
}

export function rawTargetBranch(
  targetKind: AutomationTargetKind,
  raw: unknown,
): Record<string, any> | null {
  const config = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const branch = config[targetKind.toLowerCase()];
  return branch && typeof branch === 'object' ? (branch as Record<string, any>) : null;
}
