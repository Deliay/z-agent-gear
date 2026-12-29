/**
 * 平台内置 MCP 服务名与「系统自动注入」名单（**叶子模块：零 import**）。
 *
 * 为什么独立成叶子模块：`session.ts` 需要引用这些服务名，但 `cloud-host-tools.ts` 经
 * `cloud-host-workload-service → cloud-host-service` 反向依赖 `session.ts`——若名单模块
 * 直接 import 各服务模块会形成循环依赖，导致服务名常量在求值期为 `undefined`（#615 修复实测）。
 *
 * 各服务模块从此处 re-export 自己的服务名，保证「自动装配口径（session.create）=
 * 不可选校验口径（controller.setDefaultMcp）= 读出参派生口径（McpServer.systemAutoInjected）」
 * 共用同一份名单，不会三处漂移。
 */

export const CLOUD_HOST_TOOLS_SERVER_NAME = 'agent-cloud-host-tools';
export const SESSION_PREVIEW_TOOLS_SERVER_NAME = 'agent-session-preview-tools';
export const VALUT_TOOLS_SERVER_NAME = 'agent-valut-tools';
export const CUSTOM_TOOLS_SERVER_NAME = 'agent-custom-tools';
export const KNOWLEDGE_BASE_TOOLS_SERVER_NAME = 'agent-knowledge-base-tools';
export const GATEWAY_TOOLS_SERVER_NAME = 'agent-gateway-tools';
export const WORKGROUP_TOOLS_SERVER_NAME = 'agent-workgroup-tools';
export const WORKGROUP_MEMBER_TOOLS_SERVER_NAME = 'agent-workgroup-member-tools';
export const WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME = 'agent-workgroup-orchestrator-tools';
// 常驻控制器 Bot 按需装配（不在 PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES 内）
export const BOT_CONTROL_PLANE_TOOLS_SERVER_NAME = 'agent-bot-control-plane-tools';

/**
 * 由服务端按会话类型自动注入、**禁止用户手动勾选**的平台内置 MCP 服务名单。
 *
 * 注意 `agent-workflow-admin-tools` **不在**名单内：它属于用户可按需勾选装配的平台工具集。
 */
export const PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES = [
  CLOUD_HOST_TOOLS_SERVER_NAME,
  SESSION_PREVIEW_TOOLS_SERVER_NAME,
  VALUT_TOOLS_SERVER_NAME,
  CUSTOM_TOOLS_SERVER_NAME,
  KNOWLEDGE_BASE_TOOLS_SERVER_NAME,
  GATEWAY_TOOLS_SERVER_NAME,
  WORKGROUP_TOOLS_SERVER_NAME,
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
] as const;

/** 名单内服务名判定（读出参派生与写入路径校验共用）。 */
export function isPlatformAutoInjectedMcpServer(name: string): boolean {
  return (PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES as readonly string[]).includes(name);
}
