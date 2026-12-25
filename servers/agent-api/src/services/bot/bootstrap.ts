import { botService } from './bot-service.js';
import { projectBotRuntime } from './project-bot-runtime.js';
import { botDistillService } from './bot-distill-service.js';
import { hostedRunner } from './hosted-runner.js';
import { sessionMessageService } from '../session-message-service.js';

let wired = false;

/**
 * 一次性装配 Bot 运行时跨模块端口，避免循环 import。
 */
export function ensureBotRuntimeWired(): void {
  if (wired) return;
  wired = true;
  botService.setProjectFilePort({
    writeInitialFiles: (params) => projectBotRuntime.writeInitialFiles(params),
    writeSoulFile: (params) => projectBotRuntime.writeSoulFile(params),
  });
  botDistillService.setProjectMemoryPort({
    readProjectMemory: (userId, botId) => projectBotRuntime.readProjectMemory(userId, botId),
    writeProjectMemory: (userId, botId, content, expectedSha256) =>
      projectBotRuntime.writeProjectMemory(userId, botId, content, expectedSha256),
  });
  hostedRunner.setAutoDistillHandler((params) => botDistillService.autoDistill(params));
  sessionMessageService.setControllerReadyChecker((botId, userId) =>
    projectBotRuntime.ensureControllerReady(botId, userId),
  );
}
