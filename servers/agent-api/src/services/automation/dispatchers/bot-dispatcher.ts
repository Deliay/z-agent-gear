import type { AutomationBotSessionStrategy } from '../../../models/automation-trigger.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from '../errors.js';
import type {
  AutomationDispatchInput,
  AutomationDispatchResult,
  AutomationTargetDispatcher,
} from './types.js';

export interface AutomationBotWakeInput {
  userId: string;
  tenantId: string;
  workspaceId: string;
  botId: string;
  sessionStrategy: AutomationBotSessionStrategy;
  prompt: string;
}

export interface AutomationBotRuntimePort {
  validateBot(input: {
    tenantId: string;
    workspaceId: string;
    botId: string;
  }): Promise<boolean>;
  wakeAndSend(input: AutomationBotWakeInput): Promise<{ sessionId: string }>;
}

/** 默认降级端口：#889 常驻 Bot 运行时未挂载时优雅返回 BOT_RUNTIME_UNAVAILABLE。 */
export class UnavailableBotRuntimePort implements AutomationBotRuntimePort {
  async validateBot(input: { tenantId: string; workspaceId: string; botId: string }): Promise<boolean> {
    // 默认环境仅放行合法 ObjectId 格式（真实存在性校验由 #889 适配器负责，待其挂载后接管）
    return /^[a-f\d]{24}$/i.test(input.botId);
  }

  async wakeAndSend(_input: AutomationBotWakeInput): Promise<{ sessionId: string }> {
    throw new AutomationError(AUTOMATION_ERROR_CODES.botRuntimeUnavailable);
  }
}

export class BotTargetDispatcher implements AutomationTargetDispatcher {
  constructor(
    private readonly port: AutomationBotRuntimePort = new UnavailableBotRuntimePort(),
  ) {}

  async dispatch(input: AutomationDispatchInput): Promise<AutomationDispatchResult> {
    const config = input.trigger.targetConfig.bot;
    if (!config) throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTargetConfig);

    const prompt =
      input.renderedPrompt.trim() ||
      `由自动化触发器「${input.trigger.name}」唤醒（${input.sourceSummary}）`;
    const result = await this.port.wakeAndSend({
      userId: input.userId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      botId: config.botId,
      sessionStrategy: config.sessionStrategy,
      prompt,
    });
    if (!result?.sessionId) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.dispatchFailed, 'bot session id missing');
    }
    return { createdResourceType: 'BOT_SESSION', createdResourceId: result.sessionId };
  }
}

export const botTargetDispatcher = new BotTargetDispatcher();
