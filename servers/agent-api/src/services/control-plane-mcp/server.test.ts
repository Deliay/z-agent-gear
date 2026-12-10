import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  CONTROL_PLANE_SERVER_NAME,
  SESSION_IDLE_TTL_MS,
  SESSION_MAX,
  SESSION_SWEEP_INTERVAL_MS,
  cleanupExpiredFrom,
  cleanupExpiredSessions,
  createControlPlaneServer,
  evictOverflowSessions,
  resetSessions,
  sessionCount,
  type SessionLifecycleEntry,
} from './server.js';
import { MCP_TOOL_DEFINITIONS, MCP_TOOL_NAMES, isKnownTool } from './tools.js';
import type { ControlPlaneAuth } from './types.js';

const auth: ControlPlaneAuth = {
  patId: 'p1',
  userId: 'u1',
  tenantId: 't1',
  workspaceIds: ['w1'],
  scopes: ['SESSIONS_READ'],
};

const contract = fs.readFileSync(
  path.resolve(process.cwd(), '../../contracts/control-plane-mcp.md'),
  'utf8',
);

function registry(
  entries: Array<[string, number]>,
): { map: Map<string, SessionLifecycleEntry>; closes: Map<string, ReturnType<typeof vi.fn>> } {
  const map = new Map<string, SessionLifecycleEntry>();
  const closes = new Map<string, ReturnType<typeof vi.fn>>();
  for (const [id, lastActiveAt] of entries) {
    const close = vi.fn();
    closes.set(id, close);
    map.set(id, { lastActiveAt, close });
  }
  return { map, closes };
}

describe('T-CPMCP7 MCP server/会话生命周期（D13）', () => {
  it('注册 10 个工具且名称与契约表格逐字一致（读契约文件防漂移）', () => {
    const server = createControlPlaneServer(auth);
    const registered = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    expect(registered.sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(registered).toHaveLength(10);

    const contractToolNames = [...contract.matchAll(/^\| `([a-z_]+)` \|/gm)].map(
      (match) => match[1],
    );
    expect(contractToolNames.sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it('工具注册表顺序与契约一致，未知工具可识别', () => {
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      'list_workspaces',
      'list_controllers',
      'list_sessions',
      'get_session_summary',
      'list_workflows',
      'get_workflow_run',
      'create_session',
      'send_session_message',
      'trigger_workflow',
      'dispatch_workgroup_task',
    ]);
    expect(isKnownTool('not_exists')).toBe(false);
  });

  it('空闲 30min 过期：清理最旧条目并 close transport', () => {
    const now = Date.now();
    const { map, closes } = registry([
      ['expired-1', now - SESSION_IDLE_TTL_MS - 1],
      ['expired-2', now - SESSION_IDLE_TTL_MS - 60_000],
      ['fresh', now - 1000],
    ]);
    expect(cleanupExpiredFrom(map, now)).toBe(2);
    expect([...map.keys()]).toEqual(['fresh']);
    expect(closes.get('expired-1')).toHaveBeenCalledTimes(1);
    expect(closes.get('expired-2')).toHaveBeenCalledTimes(1);
    expect(closes.get('fresh')).not.toHaveBeenCalled();
  });

  it('清扫周期 60s；默认空表清理为 0', () => {
    expect(SESSION_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(SESSION_IDLE_TTL_MS).toBe(30 * 60_000);
    expect(cleanupExpiredSessions()).toBe(0);
  });

  it('单进程上限 500：插入 501 条淘汰最旧 lastActiveAt（且保留 500）', () => {
    const entries: Array<[string, number]> = [];
    for (let i = 0; i < SESSION_MAX + 1; i += 1) entries.push([`s${i}`, i]);
    const { map, closes } = registry(entries);
    expect(evictOverflowSessions(map)).toBe(1);
    expect(map.size).toBe(SESSION_MAX);
    expect(map.has('s0')).toBe(false);
    expect(closes.get('s0')).toHaveBeenCalledTimes(1);
    // 恰好 500 时不得误删（off-by-one 回归）
    expect(evictOverflowSessions(map)).toBe(0);
    expect(map.size).toBe(500);
  });

  it('reset 幂等，server 名称稳定', () => {
    expect(CONTROL_PLANE_SERVER_NAME).toBe('agent-gear-control-plane');
    resetSessions();
    expect(sessionCount()).toBe(0);
    resetSessions();
    expect(sessionCount()).toBe(0);
  });
});
