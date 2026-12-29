import { beforeEach, describe, expect, it, vi } from 'vitest';

const findOneMock = vi.fn();
const sendMessageByHumanMock = vi.fn();

vi.mock('../../../models/workgroup.js', () => ({
  Workgroup: { findOne: (...args: unknown[]) => ({ lean: async () => findOneMock(...args) }) },
}));
vi.mock('../../workgroup/service.js', () => ({
  workgroupService: {
    sendMessageByHuman: (...args: unknown[]) => sendMessageByHumanMock(...args),
  },
}));

const { WorkgroupTargetDispatcher } = await import('./workgroup-dispatcher.js');
const dispatcher = new WorkgroupTargetDispatcher();

function input(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u1',
    tenantId: 't1',
    workspaceId: 'w1',
    trigger: {
      id: 'trig1',
      tenantId: 't1',
      workspaceId: 'w1',
      name: '派发任务',
      kind: 'WEBHOOK' as const,
      targetKind: 'WORKGROUP' as const,
      targetConfig: {
        workflow: null,
        session: null,
        workgroup: {
          workgroupId: 'wg1',
          workgroupName: null,
          subjectTemplate: null,
          receiverSlugs: ['orchestrator'],
          delivery: 'QUEUE' as const,
        },
        bot: null,
      },
      createdByUserId: 'u1',
    },
    source: 'WEBHOOK' as const,
    sourceSummary: 'Webhook push',
    renderedPrompt: '',
    renderTemplate: async () => '',
    ...overrides,
  };
}

describe('WorkgroupTargetDispatcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findOneMock.mockResolvedValue({ _id: 'wg1', status: 'ACTIVE' });
    sendMessageByHumanMock.mockResolvedValue({ workgroupId: 'wg1' });
  });

  it('映射 receiverSlugs -> receivers、delivery；空模板兜底非空 body', async () => {
    const result = await dispatcher.dispatch(input());
    expect(result).toEqual({ createdResourceType: 'WORKGROUP', createdResourceId: 'wg1' });
    expect(sendMessageByHumanMock).toHaveBeenCalledWith(
      'u1',
      'wg1',
      expect.objectContaining({
        receivers: ['orchestrator'],
        delivery: 'QUEUE',
        body: expect.stringContaining('由自动化触发器「派发任务」派发任务'),
      }),
    );
  });

  it('已归档/不存在工作组 → TARGET_RESOURCE_NOT_FOUND', async () => {
    findOneMock.mockResolvedValue({ _id: 'wg1', status: 'ARCHIVED' });
    await expect(dispatcher.dispatch(input())).rejects.toMatchObject({
      code: 'TARGET_RESOURCE_NOT_FOUND',
    });
    expect(sendMessageByHumanMock).not.toHaveBeenCalled();
  });
});
