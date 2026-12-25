import { describe, it, expect, vi } from 'vitest';
import {
  BotTargetDispatcher,
  UnavailableBotRuntimePort,
  type AutomationBotRuntimePort,
} from './bot-dispatcher.js';
import type { AutomationDispatchInput } from './types.js';

const baseInput = (targetConfigOverrides: Record<string, unknown> = {}): AutomationDispatchInput => ({
  userId: 'u1',
  tenantId: 't1',
  workspaceId: 'w1',
  trigger: {
    id: 'trig1',
    tenantId: 't1',
    workspaceId: 'w1',
    name: '唤醒 Bot',
    kind: 'WEBHOOK',
    targetKind: 'BOT',
    targetConfig: {
      workflow: null,
      session: null,
      workgroup: null,
      bot: {
        botId: '507f1f77bcf86cd799439011',
        botName: null,
        sessionStrategy: 'ALWAYS_NEW',
        ...targetConfigOverrides,
      },
    },
    createdByUserId: 'u1',
  },
  source: 'WEBHOOK',
  sourceSummary: 'Webhook push',
  renderedPrompt: '',
  renderTemplate: async () => '',
});

describe('BotTargetDispatcher', () => {
  it('默认端口降级返回 BOT_RUNTIME_UNAVAILABLE 并记录脱敏中文错误', async () => {
    const dispatcher = new BotTargetDispatcher(new UnavailableBotRuntimePort());
    await expect(dispatcher.dispatch(baseInput())).rejects.toMatchObject({
      code: 'BOT_RUNTIME_UNAVAILABLE',
    });
  });

  it('端口注入：空模板兜底非空 prompt，透传 sessionStrategy', async () => {
    const wakeAndSend = vi.fn().mockResolvedValue({ sessionId: '507f1f77bcf86cd799439012' });
    const port = {
      validateBot: vi.fn().mockResolvedValue(true),
      wakeAndSend,
    } as unknown as AutomationBotRuntimePort;
    const dispatcher = new BotTargetDispatcher(port);
    const result = await dispatcher.dispatch(baseInput({ sessionStrategy: 'REUSE_LATEST' }));
    expect(result).toEqual({
      createdResourceType: 'BOT_SESSION',
      createdResourceId: '507f1f77bcf86cd799439012',
    });
    expect(wakeAndSend).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: '507f1f77bcf86cd799439011',
        sessionStrategy: 'REUSE_LATEST',
        prompt: expect.stringContaining('由自动化触发器「唤醒 Bot」唤醒'),
      }),
    );
  });
});
