import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { notificationTypeDefs } from './notification.js';
import { NOTIFICATION_CATEGORIES } from '../../models/notification-preferences.js';

/**
 * 契约 ↔ 手写 schema 双写守卫（T-NTSEQ1）。
 *
 * `contracts/*.graphql` 运行时不加载，agent-api 使用手写模板；本测试是唯一漂移防线：
 * 逐定义 `print` 比对（描述、字段、参数、非空修饰符全部逐字），并做
 * Mongoose 枚举三方比对（契约 / schema / 模型常量）。
 */

const CONTRACT_PATH = resolve(process.cwd(), '../../contracts/notification.graphql');

const COMPARED_DEFINITIONS = [
  'NotificationCategory',
  'NotificationChannelKind',
  'WebhookScope',
  'WebhookDeliveryStatus',
  'SuppressionMode',
  'NotificationCategorySetting',
  'QuietHours',
  'WebActiveSuppression',
  'NotificationPreferences',
  'PushSubscriptionInfo',
  'PushStatus',
  'WebhookEndpoint',
  'WebhookTestResult',
  'NotificationSettings',
  'PushSubscriptionKeysInput',
  'RegisterPushSubscriptionInput',
  'NotificationCategorySettingInput',
  'QuietHoursInput',
  'WebActiveSuppressionInput',
  'NotificationPreferencesInput',
  'CreateWebhookEndpointInput',
  'UpdateWebhookEndpointInput',
  'Query',
  'Mutation',
] as const;

const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
];

function definitionPrint(documentSource: string, name: string): string {
  const document = parse(documentSource);
  const definition = document.definitions.find(
    (entry) =>
      DEFINITION_KINDS.includes(entry.kind) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) throw new Error(`${name} not found`);
  return print(definition);
}

describe('notification schema 契约对齐（T-NTSEQ1）', () => {
  const contract = readFileSync(CONTRACT_PATH, 'utf-8');

  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字一致', (name) => {
    expect(definitionPrint(notificationTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('NotificationCategory 枚举三方一致（契约 / schema / Mongoose 常量）', () => {
    const contractDocument = parse(contract);
    const enumDefinition = contractDocument.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === 'NotificationCategory',
    ) as { values?: Array<{ name: { value: string } }> } | undefined;
    const contractValues = (enumDefinition?.values ?? []).map((value) => value.name.value);
    expect(contractValues).toEqual([...NOTIFICATION_CATEGORIES]);
    expect(enumDefinition).toBeTruthy();
    // schema 与契约已在逐字比对中覆盖；此处锁死模型常量即第三份
    expect(new Set(NOTIFICATION_CATEGORIES).size).toBe(10);
    expect(contractValues).toContain('WORKGROUP_INTERVENTION');
  });

  it('NotificationChannelKind 7 值与契约逐字一致（含 5 个 IM 渠道）', () => {
    const contractDocument = parse(contract);
    const enumDefinition = contractDocument.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === 'NotificationChannelKind',
    ) as { values?: Array<{ name: { value: string } }> } | undefined;
    expect((enumDefinition?.values ?? []).map((value) => value.name.value)).toEqual([
      'WEB_PUSH',
      'WEBHOOK',
      'SLACK',
      'FEISHU',
      'QQ',
      'WECHAT',
      'WECOM',
    ]);
    expect(contract).toContain('六类事件类型');
    expect(contract).toContain('workflow.human.pending');
  });

  it('PR #738 评审项：PushStatus.vapidPublicKey 与 QuietHours.timezone 同时存在', () => {
    const schemaDocument = parse(notificationTypeDefs);
    const findField = (typeName: string, fieldName: string): boolean => {
      const definition = schemaDocument.definitions.find(
        (entry) =>
          entry.kind === Kind.OBJECT_TYPE_DEFINITION &&
          (entry as { name?: { value: string } }).name?.value === typeName,
      ) as { fields?: Array<{ name: { value: string } }> } | undefined;
      return Boolean(definition?.fields?.some((field) => field.name.value === fieldName));
    };
    expect(findField('PushStatus', 'vapidPublicKey')).toBe(true);
    expect(findField('QuietHours', 'timezone')).toBe(true);
  });
});
