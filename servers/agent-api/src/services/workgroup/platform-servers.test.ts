import { describe, expect, it } from 'vitest';
import {
  WORKGROUP_TOOL_DEFINITIONS,
  WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS,
  type WorkgroupToolDefinition,
} from './platform-servers.js';

/** T-WGFB10：长文本上限单一来源在服务层；MCP 工具描述只写文案，不写 JSON Schema maxLength */
function findTool(
  definitions: WorkgroupToolDefinition[],
  name: string,
): WorkgroupToolDefinition {
  const tool = definitions.find((entry) => entry.name === name);
  if (!tool) throw new Error(`tool ${name} not found`);
  return tool;
}

describe('workgroup 平台 MCP 工具描述（T-WGFB10）', () => {
  it('workgroup_create.goal 描述含 32,000 上限且无 maxLength', () => {
    const tool = findTool(WORKGROUP_TOOL_DEFINITIONS, 'workgroup_create');
    expect(tool.description).toContain('32000');
    const properties = tool.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(properties.goal.description).toContain('32000');
    expect(properties.goal.maxLength).toBeUndefined();
    expect(tool.inputSchema.required).toEqual(['name', 'goal']);
    expect(Object.keys(properties).sort()).toEqual(['goal', 'name', 'worktree_mode']);
  });

  it('role_create.initial_prompt 描述含 32,000 上限且无 maxLength', () => {
    const tool = findTool(WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS, 'role_create');
    const properties = tool.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(properties.initial_prompt.description).toContain('32000');
    expect(properties.initial_prompt.maxLength).toBeUndefined();
    expect(tool.inputSchema.required).toEqual(['slug', 'subject', 'initial_prompt']);
    // 不新增参数（Issue #765 仅放宽长度上限）
    expect(Object.keys(properties).sort()).toEqual([
      'acp_server_type',
      'initial_prompt',
      'mode_id',
      'model_id',
      'slug',
      'subject',
      'worktree_mode',
    ]);
  });
});
