import { describe, expect, it } from 'vitest';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import {
  AUTH_MODE_LABELS,
  AUTOMATION_ERROR_MESSAGES,
  COMMON_TIMEZONES,
  CRON_PRESETS,
  RUN_SOURCE_LABELS,
  SIGNATURE_FORMAT_LABELS,
  TARGET_KIND_LABELS,
  TRIGGER_KIND_LABELS,
  authModeLabel,
  automationErrorMessage,
  automationResourceLink,
  automationTargetSummary,
  cronPreviewErrorMessage,
  detectBrowserTimezone,
  formatDateTimeInTimeZone,
  runSourceLabel,
  signatureFormatLabel,
  targetKindLabel,
  triggerKindLabel,
} from '../automation-utils';

describe('automation-utils', () => {
  it('T-AUTOUTIL-1: 提供 5 个标准 5 段 Cron 快捷预设', () => {
    expect(CRON_PRESETS).toHaveLength(5);
    for (const preset of CRON_PRESETS) {
      expect(preset.label).toBeTruthy();
      expect(preset.expression.trim().split(/\s+/)).toHaveLength(5);
    }
    expect(CRON_PRESETS.map((p) => p.expression)).toEqual([
      '*/15 * * * *',
      '0 * * * *',
      '0 9 * * *',
      '0 9 * * 1-5',
      '0 9 * * 1',
    ]);
  });

  it('T-AUTOUTIL-2: 产出资源深链映射覆盖四类资源并带编码', () => {
    expect(automationResourceLink('WORKFLOW_INSTANCE', 'wf-1')).toBe('/workflows/wf-1');
    expect(automationResourceLink('SESSION', 's-1')).toBe('/sessions/s-1');
    expect(automationResourceLink('BOT_SESSION', 'bot s/1')).toBe('/sessions/bot%20s%2F1');
    expect(automationResourceLink('WORKGROUP', 'wg-1')).toBe('/workgroups/wg-1');
    expect(automationResourceLink('SESSION', null)).toBeNull();
    expect(automationResourceLink('UNKNOWN', 'x')).toBeNull();
    expect(automationResourceLink(null, 'x')).toBeNull();
  });

  it('T-AUTOUTIL-3: 错误码映射全部规范错误码并识别只读纯文本错误', () => {
    expect(Object.keys(AUTOMATION_ERROR_MESSAGES)).toEqual(
      expect.arrayContaining([
        'WORKSPACE_READ_ONLY',
        'AUTOMATION_TRIGGER_NOT_FOUND',
        'AUTOMATION_INVALID_CRON',
        'AUTOMATION_INVALID_TIMEZONE',
        'AUTOMATION_CRON_INTERVAL_TOO_SHORT',
        'AUTOMATION_INVALID_HEADER_NAME',
        'AUTOMATION_INVALID_TEMPLATE',
        'AUTOMATION_INVALID_TARGET_CONFIG',
        'AUTOMATION_WEBHOOK_ONLY',
        'AUTOMATION_ACTOR_PERMISSION_DENIED',
        'TARGET_CONTROLLER_OFFLINE',
        'TARGET_RESOURCE_NOT_FOUND',
        'BOT_RUNTIME_UNAVAILABLE',
        'WEBHOOK_INVALID_JSON',
        'AUTOMATION_DISPATCH_FAILED',
      ]),
    );

    expect(
      automationErrorMessage({
        graphQLErrors: [{ extensions: { code: 'AUTOMATION_CRON_INTERVAL_TOO_SHORT' } }],
      }),
    ).toBe('定时触发最小周期不能短于 5 分钟');
    expect(automationErrorMessage({ message: 'global workspace is read-only' })).toBe(
      AUTOMATION_ERROR_MESSAGES.WORKSPACE_READ_ONLY,
    );
    expect(
      automationErrorMessage({
        graphQLErrors: [{ message: 'boom', extensions: { code: 'SOME_OTHER' } }],
      }, '回退文案'),
    ).toBe('回退文案');
    expect(automationErrorMessage(null, '回退文案')).toBe('回退文案');
    expect(automationErrorMessage({ message: 'network' }, '回退文案')).toBe('回退文案');
  });

  it('T-AUTOUTIL-3b: 识别 Apollo Client v4 CombinedGraphQLErrors 真实错误形状（仅 .errors，无 .graphQLErrors）', () => {
    const makeV4Error = (code: string, message = 'backend detail') =>
      new CombinedGraphQLErrors({
        errors: [{ message, extensions: { code } }],
      } as never);

    const intervalError = makeV4Error('AUTOMATION_CRON_INTERVAL_TOO_SHORT');
    expect(
      (intervalError as unknown as { graphQLErrors?: unknown }).graphQLErrors,
    ).toBeUndefined();
    expect(automationErrorMessage(intervalError)).toBe('定时触发最小周期不能短于 5 分钟');
    expect(automationErrorMessage(makeV4Error('AUTOMATION_INVALID_CRON'))).toBe(
      '定时表达式不合法，请输入标准 5 段 Cron（分 时 日 月 周）',
    );
    expect(automationErrorMessage(makeV4Error('WORKSPACE_READ_ONLY'))).toBe(
      '当前工作区为只读状态，无法执行该操作',
    );
    expect(automationErrorMessage(makeV4Error('AUTOMATION_INVALID_TEMPLATE'))).toBe(
      '任务模板语法不合法或包含受禁用的字段路径',
    );
    expect(automationErrorMessage(makeV4Error('AUTOMATION_INVALID_TIMEZONE'))).toBe(
      '时区不合法，请输入合法的 IANA 时区（如 Asia/Shanghai）',
    );
    expect(automationErrorMessage(makeV4Error('AUTOMATION_WEBHOOK_ONLY'))).toBe(
      '仅 Webhook 触发器支持轮换密钥',
    );
    expect(automationErrorMessage(makeV4Error('SOME_UNKNOWN_CODE'), '回退文案')).toBe(
      '回退文案',
    );
    // 直接 .errors 兜底形状（无 CombinedGraphQLErrors 实例）
    expect(
      automationErrorMessage({
        errors: [{ message: 'deep', extensions: { code: 'AUTOMATION_ACTOR_PERMISSION_DENIED' } }],
      }),
    ).toBe('创建者已失去工作区写权限，无法执行');
  });

  it('T-AUTOUTIL-4: 文案标签映射与未知值兜底', () => {
    expect(TRIGGER_KIND_LABELS.CRON).toBe('定时');
    expect(TARGET_KIND_LABELS.BOT).toBe('常驻 Bot');
    expect(RUN_SOURCE_LABELS.MANUAL_TEST).toBe('手动测试');
    expect(AUTH_MODE_LABELS.BEARER_TOKEN).toBe('令牌校验');
    expect(SIGNATURE_FORMAT_LABELS.SHA256_HEX_PREFIXED).toBe('sha256=<hex>');
    expect(triggerKindLabel('WEBHOOK')).toBe('Webhook');
    expect(targetKindLabel('WORKFLOW')).toBe('已配置工作流');
    expect(runSourceLabel('CRON')).toBe('定时');
    expect(authModeLabel('HMAC_SHA256')).toBe('HMAC-SHA256 签名');
    expect(signatureFormatLabel('HEX')).toBe('<hex>');
    expect(triggerKindLabel('CUSTOM_KIND')).toBe('CUSTOM_KIND');
    expect(triggerKindLabel(null)).toBe('');
  });

  it('T-AUTOUTIL-5: 时区探测与常用列表', () => {
    expect(COMMON_TIMEZONES).toContain('Asia/Shanghai');
    expect(COMMON_TIMEZONES).toContain('UTC');
    const timezone = detectBrowserTimezone();
    expect(timezone).toBeTruthy();
    expect(() => new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format()).not.toThrow();
  });

  it('T-AUTOUTIL-6: 触发目标可读摘要按目标类型取派生名并回退 ID', () => {
    expect(
      automationTargetSummary({
        targetKind: 'WORKFLOW',
        targetConfig: {
          workflow: {
            configuredWorkflowId: 'wf-1',
            workingDirectoryId: 'wd-1',
            configuredWorkflowName: '发布流水线',
            workingDirectoryName: '主仓库',
            instanceNameTemplate: null,
            createWorkflowWorktree: false,
            autoCompleteFirstHumanNode: true,
          },
        },
      }),
    ).toBe('发布流水线 · 主仓库');

    expect(
      automationTargetSummary({
        targetKind: 'SESSION',
        targetConfig: {
          session: {
            controllerId: 'c-1',
            workingDirectoryId: 'wd-2',
            controllerName: null,
            workingDirectoryName: null,
            acpServerType: 'opencode',
            modelId: null,
            modeId: null,
            titleTemplate: null,
            initNewWorktree: false,
            systemPrompt: null,
          },
        },
      }),
    ).toBe('c-1 · wd-2');

    expect(
      automationTargetSummary({
        targetKind: 'WORKGROUP',
        targetConfig: {
          workgroup: {
            workgroupId: 'wg-1',
            workgroupName: null,
            subjectTemplate: null,
            receiverSlugs: null,
            delivery: 'QUEUE',
          },
        },
      }),
    ).toBe('wg-1');

    expect(automationTargetSummary({
        targetKind: 'BOT',
        targetConfig: {
          bot: { botId: 'bot-1', botName: '值班助手', sessionStrategy: 'ALWAYS_NEW' },
        },
      }),
    ).toBe('值班助手');
  });

  it('T-AUTOUTIL-7: 后端 Cron 预览英文错误归一为中文友好文案', () => {
    expect(cronPreviewErrorMessage('invalid cron expression: minute must be numeric')).toBe(
      AUTOMATION_ERROR_MESSAGES.AUTOMATION_INVALID_CRON,
    );
    expect(cronPreviewErrorMessage('invalid cron expression')).toBe(
      AUTOMATION_ERROR_MESSAGES.AUTOMATION_INVALID_CRON,
    );
    expect(cronPreviewErrorMessage('invalid timezone')).toBe(
      AUTOMATION_ERROR_MESSAGES.AUTOMATION_INVALID_TIMEZONE,
    );
    expect(cronPreviewErrorMessage('cron interval must be at least 5 minutes')).toBe(
      AUTOMATION_ERROR_MESSAGES.AUTOMATION_CRON_INTERVAL_TOO_SHORT,
    );
    expect(cronPreviewErrorMessage('AUTOMATION_INVALID_TIMEZONE')).toBe(
      AUTOMATION_ERROR_MESSAGES.AUTOMATION_INVALID_TIMEZONE,
    );
    expect(cronPreviewErrorMessage('')).toBe('定时表达式或时区不合法，请检查后重试');
    expect(cronPreviewErrorMessage('unexpected internal detail')).toBe(
      '定时表达式或时区不合法，请检查后重试',
    );
  });

  it('T-AUTOUTIL-8: 按目标 IANA 时区格式化运行时间（不受浏览器本地时区影响）并带偏移说明', () => {
    expect(
      formatDateTimeInTimeZone('2026-12-26T01:00:00Z', 'Asia/Shanghai'),
    ).toBe('2026-12-26 09:00:00 (GMT+8)');
    expect(
      formatDateTimeInTimeZone('2026-12-26T09:00:00+08:00', 'Asia/Shanghai'),
    ).toBe('2026-12-26 09:00:00 (GMT+8)');
    expect(
      formatDateTimeInTimeZone('2026-12-26T01:00:00Z', 'Asia/Tokyo'),
    ).toBe('2026-12-26 10:00:00 (GMT+9)');
    expect(
      formatDateTimeInTimeZone('2026-12-26T01:00:00Z', 'America/New_York'),
    ).toBe('2026-12-25 20:00:00 (GMT-5)');
    expect(formatDateTimeInTimeZone('2026-12-26T01:00:00Z', 'UTC')).toBe(
      '2026-12-26 01:00:00 (GMT+0)',
    );
    // 非法时区 / 非法时间回退不抛错
    expect(formatDateTimeInTimeZone('2026-12-26T01:00:00Z', 'Bad/Zone')).toBeTruthy();
    expect(formatDateTimeInTimeZone(null, 'Asia/Shanghai')).toBe('-');
    expect(formatDateTimeInTimeZone('not-a-date', 'Asia/Shanghai')).toBe('not-a-date');
  });
});
