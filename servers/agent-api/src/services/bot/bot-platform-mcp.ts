import { ensureBotControlPlaneToolsServer } from './bot-control-plane-tools.js';
import { ensureKnowledgeBaseToolsServer } from '../knowledge-base-tools.js';
import { ensureAdminToolsServer } from '../workflow/admin-tools.js';
import { ensureWorkgroupToolsServer } from '../workgroup/platform-servers.js';
import { ensureCloudHostToolsServer } from '../cloud-host-tools.js';
import { ensureValutToolsServer } from '../valut-tools.js';
import { ensureCustomToolsServer } from '../custom-tools-mcp.js';
import { ensureSessionPreviewToolsServer } from '../session-preview-tools.js';
import { ensureGatewayToolsServer } from '../gateway-tools.js';

/**
 * 控制器 Bot `enabledToolGroups` → 平台 MCP server ensure 映射。
 * 注意：`bot_memory` 与 `browser` 不装配到控制器 Bot（不注入 `agent-bot-memory-tools`）。
 */
const GROUP_TO_ENSURER: Readonly<Record<string, (userId: string) => Promise<string>>> = {
  control_plane: ensureBotControlPlaneToolsServer,
  knowledge_base: ensureKnowledgeBaseToolsServer,
  workflow_admin: ensureAdminToolsServer,
  workgroup: ensureWorkgroupToolsServer,
  cloud_host: ensureCloudHostToolsServer,
  valut: ensureValutToolsServer,
  custom_tools: ensureCustomToolsServer,
};

/**
 * 非可配置公共平台能力：始终为控制器会话保留（review 与 gateway）。
 */
export async function resolveBotControllerMcpServerIds(
  userId: string,
  enabledToolGroups: readonly string[],
  opts?: { includeCloudHost?: boolean },
): Promise<string[]> {
  const uniqueGroups = new Set(enabledToolGroups);
  const ensurers: Array<(uid: string) => Promise<string>> = [];

  for (const [group, ensurer] of Object.entries(GROUP_TO_ENSURER)) {
    if (!uniqueGroups.has(group)) continue;
    if (group === 'cloud_host' && opts?.includeCloudHost === false) continue;
    ensurers.push(ensurer);
  }

  // 非可配置公共能力保留
  ensurers.push(ensureSessionPreviewToolsServer);
  ensurers.push(ensureGatewayToolsServer);

  const ids = await Promise.all(ensurers.map((fn) => fn(userId)));
  return Array.from(new Set(ids));
}
