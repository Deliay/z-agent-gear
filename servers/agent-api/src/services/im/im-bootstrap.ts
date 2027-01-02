import { logger as rootLogger } from '../../observability/logger.js';
import { imGatewaySupervisor } from './im-gateway-supervisor.js';
import { imInboundWorker } from './im-inbound-worker.js';
import { imConversationProjector } from './im-conversation-projector.js';
import { wechatQrAuthService } from './wechat-qr-auth-service.js';

const log = rootLogger.child({ component: 'im-gateway' });

let started = false;

export async function startImRuntime(): Promise<void> {
  if (started) return;
  started = true;
  await Promise.all([
    imInboundWorker.start().catch((err) => log.warn({ err }, 'im inbound worker start failed')),
    imGatewaySupervisor.start().catch((err) => log.warn({ err }, 'im gateway supervisor start failed')),
  ]);
  imConversationProjector.start();
}

export async function stopImRuntime(): Promise<void> {
  started = false;
  await Promise.allSettled([
    imInboundWorker.stop(),
    imGatewaySupervisor.stop(),
    imConversationProjector.stop(),
    wechatQrAuthService.stopAllPollers().catch((err) =>
      log.warn({ err }, 'wechat qr pollers stop failed'),
    ),
  ]);
}

export async function stopImConnectionRuntime(connectionId: string): Promise<void> {
  await imGatewaySupervisor.stopConnection(connectionId);
}

export async function reconcileImRuntime(): Promise<void> {
  await imGatewaySupervisor.reconcile();
}

export async function stopImWechatConnectionRuntime(connectionId: string): Promise<void> {
  await imGatewaySupervisor.stopWechatBindingsForConnection(connectionId);
}

export async function stopImWechatQrPollers(connectionId: string): Promise<void> {
  await wechatQrAuthService.stopPollersForConnection(connectionId);
}

export async function startImWechatRuntime(bindingId: string): Promise<void> {
  await imGatewaySupervisor.startWechatBinding(bindingId);
}

export async function stopImWechatRuntime(bindingId: string): Promise<void> {
  await imGatewaySupervisor.stopWechatBinding(bindingId);
}

export async function resetImRuntimeForTests(): Promise<void> {
  await stopImRuntime();
}
