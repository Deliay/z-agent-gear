import { describe, it, expect } from 'vitest';
import {
  PAT_SCOPE_PRESETS,
  buildScopes,
  scopeSummary,
  presetFromScopes,
  expiryFromDays,
  expiryFromCustomDate,
  isExpiryInFuture,
  maskToken,
  buildMcpConfig,
  controlPlaneEndpoint,
  patStatusLabel,
  patErrorMessage,
} from '../pat';

describe('T-WEBPAT1 PAT 纯函数', () => {
  it('「查看」预设仅含只读 scope，「调度」预设包含查看与全部写 scope', () => {
    expect(buildScopes('read')).toEqual(['SESSIONS_READ', 'WORKFLOWS_READ']);
    expect(buildScopes('dispatch')).toEqual([
      'SESSIONS_READ',
      'SESSIONS_WRITE',
      'WORKFLOWS_READ',
      'WORKFLOWS_TRIGGER',
      'WORKGROUPS_DISPATCH',
    ]);
    expect(PAT_SCOPE_PRESETS.read).toHaveLength(2);
    expect(PAT_SCOPE_PRESETS.dispatch).toHaveLength(5);
  });

  it('buildScopes 返回副本，调用方修改不影响预设常量', () => {
    const scopes = buildScopes('read');
    scopes.push('SESSIONS_WRITE');
    expect(PAT_SCOPE_PRESETS.read).toEqual(['SESSIONS_READ', 'WORKFLOWS_READ']);
  });

  it('scopeSummary / presetFromScopes 依据写权限收敛为「查看 / 调度」两档', () => {
    expect(scopeSummary(buildScopes('read'))).toBe('查看');
    expect(scopeSummary(buildScopes('dispatch'))).toBe('调度');
    expect(scopeSummary(['SESSIONS_READ', 'WORKGROUPS_DISPATCH'])).toBe('调度');
    expect(presetFromScopes(buildScopes('read'))).toBe('read');
    expect(presetFromScopes(buildScopes('dispatch'))).toBe('dispatch');
  });

  it('7/30/90 天按创建时刻 + N×24h 计算 ISO', () => {
    const now = new Date('2026-12-10T08:00:00.000Z');
    expect(expiryFromDays(7, now)).toBe('2026-12-17T08:00:00.000Z');
    expect(expiryFromDays(30, now)).toBe('2027-01-09T08:00:00.000Z');
    expect(expiryFromDays(90, now)).toBe('2027-03-10T08:00:00.000Z');
  });

  it('自定义日期按本地时区 23:59:59 转 ISO', () => {
    const iso = expiryFromCustomDate('2026-12-31');
    expect(iso).toBe(new Date(2026, 11, 31, 23, 59, 59).toISOString());
    expect(new Date(iso).getHours()).toBe(23);
  });

  it('isExpiryInFuture 拒绝过期与非法日期', () => {
    const now = new Date('2026-12-10T08:00:00.000Z');
    expect(isExpiryInFuture('2026-12-10T08:00:01.000Z', now)).toBe(true);
    expect(isExpiryInFuture('2026-12-10T07:59:59.000Z', now)).toBe(false);
    expect(isExpiryInFuture('not-a-date', now)).toBe(false);
  });

  it('maskToken 仅保留前缀并补省略号', () => {
    expect(maskToken('zag_pat_1_abcd1234')).toBe('zag_pat_1_abcd1234…');
    expect(maskToken('zag_pat_1_abcd1234…')).toBe('zag_pat_1_abcd1234…');
    expect(maskToken('')).toBe('-');
    expect(maskToken(null)).toBe('-');
  });

  it('MCP 配置片段为通用 mcpServers JSON，令牌为占位符', () => {
    const endpoint = 'https://agent.example.com/mcp/control-plane';
    const snippet = buildMcpConfig(endpoint);
    const parsed = JSON.parse(snippet) as {
      mcpServers: Record<string, { type: string; url: string; headers: { Authorization: string } }>;
    };
    const server = parsed.mcpServers['agent-gear'];
    expect(server.type).toBe('http');
    expect(server.url).toBe(endpoint);
    expect(server.headers.Authorization).toBe('Bearer <你的令牌>');
    // 红线：配置片段不回填真实令牌
    expect(snippet).not.toMatch(/zag_pat_1_[0-9a-f]{8,}/);
  });

  it('controlPlaneEndpoint 以 /mcp/control-plane 结尾', () => {
    expect(controlPlaneEndpoint()).toMatch(/\/mcp\/control-plane$/);
  });

  it('patStatusLabel 覆盖三态', () => {
    expect(patStatusLabel('ACTIVE')).toBe('有效');
    expect(patStatusLabel('EXPIRED')).toBe('已过期');
    expect(patStatusLabel('REVOKED')).toBe('已撤销');
  });

  it('patErrorMessage 将契约白名单映射为中文，未知错误回退原文', () => {
    expect(patErrorMessage(new Error('at least one workspace is required'))).toBe(
      '请至少选择一个工作区',
    );
    expect(patErrorMessage(new Error('personal access token limit reached'))).toBe(
      '令牌数量已达上限，请先撤销不再使用的令牌',
    );
    expect(patErrorMessage(new Error('something else'))).toBe('something else');
  });
});
