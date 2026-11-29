import { ensureCloudHostToolsServer } from './cloud-host-tools.js';
import { ensureSessionPreviewToolsServer } from './session-preview-tools.js';
import { ensureValutToolsServer } from './valut-tools.js';
import { ensureCustomToolsServer } from './custom-tools-mcp.js';
import { ensureKnowledgeBaseToolsServer } from './knowledge-base-tools.js';
import { ensureGatewayToolsServer } from './gateway-tools.js';
import {
  ensureWorkgroupToolsServer,
  ensureMemberToolsServer,
  ensureOrchestratorToolsServer,
} from './workgroup/platform-servers.js';

/**
 * 名单内平台服务的幂等 upsert 装配函数（顺序与
 * `PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES` 一致，便于核对）。
 *
 * 单独成文件（而非并入叶子名单模块）的原因：该模块需要 import 各服务模块，而服务模块
 * 反向依赖 `session.ts`；叶子名单模块必须零 import 才能被 `session.ts` 安全引用。
 */
const PLATFORM_MCP_ENSURE_LIST: ReadonlyArray<(userId: string) => Promise<string>> = [
  ensureCloudHostToolsServer,
  ensureSessionPreviewToolsServer,
  ensureValutToolsServer,
  ensureCustomToolsServer,
  ensureKnowledgeBaseToolsServer,
  ensureGatewayToolsServer,
  ensureWorkgroupToolsServer,
  ensureMemberToolsServer,
  ensureOrchestratorToolsServer,
];

/**
 * 读路径幂等装配：确保名单内全部平台服务已注册（`{userId, name}` 唯一键 upsert）。
 *
 * 此前这些行只在 `sessionService.create` 建会话时惰性注册，从未建过会话的用户在
 * MCP 目录 / 设置页看不到它们（#615 现象一）。读路径 ensure 后前端即可只读展示
 * 「系统自动注入」，而不必依赖「是否建过会话」。
 */
export async function ensurePlatformMcpServers(userId: string): Promise<void> {
  await Promise.all(PLATFORM_MCP_ENSURE_LIST.map((ensure) => ensure(userId)));
}
