import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./cloud-host-tools.js', () => ({
  CLOUD_HOST_TOOLS_SERVER_NAME: 'agent-cloud-host-tools',
  ensureCloudHostToolsServer: vi.fn().mockResolvedValue('mcp-cloud'),
}));

vi.mock('./session-preview-tools.js', () => ({
  SESSION_PREVIEW_TOOLS_SERVER_NAME: 'agent-session-preview-tools',
  ensureSessionPreviewToolsServer: vi.fn().mockResolvedValue('mcp-preview'),
}));

vi.mock('./valut-tools.js', () => ({
  VALUT_TOOLS_SERVER_NAME: 'agent-valut-tools',
  ensureValutToolsServer: vi.fn().mockResolvedValue('mcp-valut'),
}));

vi.mock('./custom-tools-mcp.js', () => ({
  CUSTOM_TOOLS_SERVER_NAME: 'agent-custom-tools',
  ensureCustomToolsServer: vi.fn().mockResolvedValue('mcp-custom'),
}));

vi.mock('./knowledge-base-tools.js', () => ({
  KNOWLEDGE_BASE_TOOLS_SERVER_NAME: 'agent-knowledge-base-tools',
  ensureKnowledgeBaseToolsServer: vi.fn().mockResolvedValue('mcp-kb'),
}));

vi.mock('./gateway-tools.js', () => ({
  GATEWAY_TOOLS_SERVER_NAME: 'agent-gateway-tools',
  ensureGatewayToolsServer: vi.fn().mockResolvedValue('mcp-gateway'),
}));

vi.mock('./workgroup/platform-servers.js', () => ({
  WORKGROUP_TOOLS_SERVER_NAME: 'agent-workgroup-tools',
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME: 'agent-workgroup-member-tools',
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME: 'agent-workgroup-orchestrator-tools',
  ensureWorkgroupToolsServer: vi.fn().mockResolvedValue('mcp-wg'),
  ensureMemberToolsServer: vi.fn().mockResolvedValue('mcp-wg-member'),
  ensureOrchestratorToolsServer: vi.fn().mockResolvedValue('mcp-wg-orchestrator'),
}));

import {
  PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES,
  isPlatformAutoInjectedMcpServer,
} from './platform-mcp-servers.js';
import { ensurePlatformMcpServers } from './platform-mcp-ensure.js';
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

beforeEach(() => {
  vi.clearAllMocks();
});

describe('平台自动注入 MCP 服务名单（单一来源）', () => {
  it('T-PAS1: 名单与后端装配/拒绝口径逐字一致（9 个系统自动注入服务）', () => {
    expect([...PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES]).toEqual([
      'agent-cloud-host-tools',
      'agent-session-preview-tools',
      'agent-valut-tools',
      'agent-custom-tools',
      'agent-knowledge-base-tools',
      'agent-gateway-tools',
      'agent-workgroup-tools',
      'agent-workgroup-member-tools',
      'agent-workgroup-orchestrator-tools',
    ]);
  });

  it('T-PAS2: 名单内服务判定为系统自动注入，可勾选服务不误判', () => {
    for (const name of PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES) {
      expect(isPlatformAutoInjectedMcpServer(name)).toBe(true);
    }
    // agent-workflow-admin-tools 属于用户可按需勾选装配的平台工具集（PRD 功能点 4）
    expect(isPlatformAutoInjectedMcpServer('agent-workflow-admin-tools')).toBe(false);
    expect(isPlatformAutoInjectedMcpServer('agent-workflow-tools')).toBe(false);
    expect(isPlatformAutoInjectedMcpServer('github-mcp')).toBe(false);
    expect(isPlatformAutoInjectedMcpServer('')).toBe(false);
  });

  it('T-PAS3: 读路径幂等装配全部 9 个平台服务（同一 userId）', async () => {
    await ensurePlatformMcpServers('user-1');

    expect(ensureCloudHostToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureSessionPreviewToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureValutToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureCustomToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureKnowledgeBaseToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureGatewayToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureWorkgroupToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureMemberToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureOrchestratorToolsServer).toHaveBeenCalledWith('user-1');
  });
});
