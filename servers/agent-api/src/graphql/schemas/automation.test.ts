import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { automationTypeDefs } from './automation.js';

const CONTRACT_PATH = resolve(process.cwd(), '../../contracts/automation.graphql');

const DEFINITIONS = [
  'AutomationTriggerKind',
  'AutomationTargetKind',
  'AutomationWebhookAuthMode',
  'AutomationSignatureFormat',
  'AutomationRunStatus',
  'AutomationRunSource',
  'AutomationCreatedResourceType',
  'AutomationBotSessionStrategy',
  'AutomationWorkgroupDelivery',
  'AutomationWorkflowTargetConfig',
  'AutomationSessionTargetConfig',
  'AutomationWorkgroupTargetConfig',
  'AutomationBotTargetConfig',
  'AutomationTargetConfig',
  'AutomationTrigger',
  'AutomationRun',
  'AutomationRunConnection',
  'AutomationWebhookPreset',
  'CronSchedulePreview',
  'CreateAutomationTriggerPayload',
  'RotateAutomationWebhookSecretPayload',
  'TestAutomationTriggerPayload',
  'AutomationWorkflowTargetConfigInput',
  'AutomationSessionTargetConfigInput',
  'AutomationWorkgroupTargetConfigInput',
  'AutomationBotTargetConfigInput',
  'AutomationTargetConfigInput',
  'CreateAutomationTriggerInput',
  'UpdateAutomationTriggerInput',
  'TestAutomationTriggerInput',
  'Query',
  'Mutation',
] as const;

const KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
];

function definitionPrint(source: string, name: string): string {
  const document = parse(source);
  const definition = document.definitions.find(
    (entry) => KINDS.includes(entry.kind) && (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) throw new Error(`${name} not found`);
  return print(definition);
}

describe('automation schema 与契约逐字对齐', () => {
  const contract = readFileSync(CONTRACT_PATH, 'utf-8');

  it.each(DEFINITIONS)('%s', (name) => {
    expect(definitionPrint(automationTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('不重复声明 scalar JSON（复用全局声明，D5）', () => {
    expect(automationTypeDefs).not.toContain('scalar JSON');
    expect(contract).not.toContain('scalar JSON');
  });
});
