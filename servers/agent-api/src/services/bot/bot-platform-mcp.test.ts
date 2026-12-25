import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./bot-control-plane-tools.js', () => ({
  ensureBotControlPlaneToolsServer: vi.fn().mockResolvedValue('id-control-plane'),
}));
vi.mock('../knowledge-base-tools.js', () => ({
  ensureKnowledgeBaseToolsServer: vi.fn().mockResolvedValue('id-kb'),
}));
vi.mock('../workflow/admin-tools.js', () => ({
  ensureAdminToolsServer: vi.fn().mockResolvedValue('id-workflow-admin'),
}));
vi.mock('../workgroup/platform-servers.js', () => ({
  ensureWorkgroupToolsServer: vi.fn().mockResolvedValue('id-workgroup'),
}));
vi.mock('../cloud-host-tools.js', () => ({
  ensureCloudHostToolsServer: vi.fn().mockResolvedValue('id-cloud-host'),
}));
vi.mock('../valut-tools.js', () => ({
  ensureValutToolsServer: vi.fn().mockResolvedValue('id-valut'),
}));
vi.mock('../custom-tools-mcp.js', () => ({
  ensureCustomToolsServer: vi.fn().mockResolvedValue('id-custom-tools'),
}));
vi.mock('../session-preview-tools.js', () => ({
  ensureSessionPreviewToolsServer: vi.fn().mockResolvedValue('id-preview'),
}));
vi.mock('../gateway-tools.js', () => ({
  ensureGatewayToolsServer: vi.fn().mockResolvedValue('id-gateway'),
}));

import { resolveBotControllerMcpServerIds } from './bot-platform-mcp.js';
import { ensureBotControlPlaneToolsServer } from './bot-control-plane-tools.js';
import { ensureAdminToolsServer } from '../workflow/admin-tools.js';
import { ensureKnowledgeBaseToolsServer } from '../knowledge-base-tools.js';
import { ensureValutToolsServer } from '../valut-tools.js';
import { ensureCloudHostToolsServer } from '../cloud-host-tools.js';

describe('resolveBotControllerMcpServerIds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps only enabled groups plus preserved public servers and never injects bot_memory', async () => {
    const ids = await resolveBotControllerMcpServerIds('user-1', [
      'workflow_admin',
      'valut',
      'control_plane',
      'bot_memory',
      'browser',
    ]);
    expect(ids).toEqual(
      expect.arrayContaining([
        'id-workflow-admin',
        'id-valut',
        'id-control-plane',
        'id-preview',
        'id-gateway',
      ]),
    );
    expect(ids).not.toContain('id-kb');
    expect(ensureBotControlPlaneToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureAdminToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureValutToolsServer).toHaveBeenCalledWith('user-1');
    expect(ensureKnowledgeBaseToolsServer).not.toHaveBeenCalled();
  });

  it('assembles agent-cloud-host-tools for enabled cloud_host group even on local controllers', async () => {
    const ids = await resolveBotControllerMcpServerIds('user-1', ['cloud_host']);
    expect(ids).toContain('id-cloud-host');
    expect(ensureCloudHostToolsServer).toHaveBeenCalledWith('user-1');
  });
});
