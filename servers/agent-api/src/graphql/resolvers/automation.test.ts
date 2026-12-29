import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphQLError } from 'graphql';

const serviceMock = {
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  rotateSecret: vi.fn(),
  test: vi.fn(),
  runs: vi.fn(),
  webhookPresets: vi.fn(),
  previewCron: vi.fn(),
};

vi.mock('../../services/automation/trigger-service.js', () => ({
  automationTriggerService: serviceMock,
}));

const { automationResolvers } = await import('./automation.js');
const { toGraphQLError, AutomationError } = await import('../../services/automation/errors.js');

const context = { currentUser: { id: 'u1', tenantId: 't1' } } as never;

describe('automation GraphQL resolvers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未认证统一 Not authenticated', async () => {
    await expect(
      automationResolvers.Query.automationTriggers({}, {}, { currentUser: null } as never),
    ).rejects.toThrow('Not authenticated');
  });

  it('WORKSPACE_READ_ONLY 普通 Error 显式转为 GraphQLError(code=WORKSPACE_READ_ONLY)', async () => {
    expect(toGraphQLError(new Error('global workspace is read-only'))).toMatchObject({
      message: 'global workspace is read-only',
      extensions: { code: 'WORKSPACE_READ_ONLY' },
    });
    serviceMock.create.mockRejectedValueOnce(new Error('global workspace is read-only'));
    const err = await automationResolvers.Mutation.createAutomationTrigger(
      {},
      { input: { name: 'x' } as never },
      context,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(GraphQLError);
    expect(err.extensions).toEqual({ code: 'WORKSPACE_READ_ONLY' });
  });

  it('薄 resolver 委托 service 并透传 AutomationError 错误码', async () => {
    serviceMock.list.mockResolvedValueOnce([{ id: 't1' }]);
    const list = await automationResolvers.Query.automationTriggers({}, { kind: 'CRON' }, context);
    expect(list).toEqual([{ id: 't1' }]);
    expect(serviceMock.list).toHaveBeenCalledWith('u1', { kind: 'CRON' });

    serviceMock.get.mockResolvedValueOnce(null);
    expect(await automationResolvers.Query.automationTrigger({}, { id: 'bad' }, context)).toBeNull();

    serviceMock.create.mockRejectedValueOnce(new AutomationError('AUTOMATION_INVALID_CRON'));
    await expect(
      automationResolvers.Mutation.createAutomationTrigger({}, { input: {} as never }, context),
    ).rejects.toMatchObject({
      message: 'invalid cron expression',
      extensions: { code: 'AUTOMATION_INVALID_CRON' },
    });
  });

  it('previewCronSchedule / webhookPresets 委托查询', async () => {
    serviceMock.previewCron.mockReturnValueOnce({
      valid: true,
      error: null,
      nextRuns: ['2026-12-25T09:00:00+08:00'],
      minIntervalSeconds: 900,
    });
    const preview = await automationResolvers.Query.previewCronSchedule(
      {},
      { cronExpr: '*/15 * * * *', timezone: 'Asia/Shanghai', count: 5 },
      context,
    );
    expect(preview.valid).toBe(true);
    expect(serviceMock.previewCron).toHaveBeenCalledWith('*/15 * * * *', 'Asia/Shanghai', 5);

    serviceMock.webhookPresets.mockReturnValueOnce([{ key: 'gitlab-mr-issue' }]);
    expect(
      await automationResolvers.Query.automationWebhookPresets({}, {}, context),
    ).toHaveLength(1);
  });
});
