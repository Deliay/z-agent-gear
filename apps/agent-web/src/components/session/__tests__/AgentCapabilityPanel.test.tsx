import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AgentCapabilityPanel } from '../AgentCapabilityPanel';
import type { SessionData } from '../../../graphql/types';
import { AGENT_FEATURE_ORDER } from '../../../constants/agentFeatures';

function makeSession(
  features: SessionData['features'],
  agentInfo: SessionData['agentInfo'] = null,
  overrides: Partial<SessionData> = {},
): SessionData {
  return {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'dev',
    acpServerType: 'opencode',
    status: 'idling',
    title: null,
    externalSessionId: null,
    cwd: null,
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: '2026-10-21T00:00:00.000Z',
    updatedAt: '2026-10-21T00:00:00.000Z',
    endedAt: null,
    // 旧会话（无快照）必须 agentCapabilities=null，与后端 features=[] / agentCapabilities=null 同口径
    agentCapabilities: features
      ? {
          protocolVersion: 1,
          agentInfo: { name: 'OpenCode', version: '2.0.31' },
          features,
        }
      : null,
    features,
    agentInfo,
    ...overrides,
  };
}

const featureIds = AGENT_FEATURE_ORDER;

function supportedFeatures() {
  return featureIds.map((id) => ({
    id,
    status: 'supported' as const,
    detail: null,
  }));
}

describe('AgentCapabilityPanel', () => {
  it('T-W4: 渲染固定顺序的能力行、状态徽标、detail 与 Agent 版本', () => {
    // 唯一事实源（agent-controller FEATURE_IDS）集合断言：长度自适应防基线腐化
    expect(new Set(AGENT_FEATURE_ORDER).size).toBe(AGENT_FEATURE_ORDER.length);
    const features = featureIds.map((id) => ({
      id,
      status: id === 'prompt.audio' ? 'unsupported' as const : 'supported' as const,
      detail: id === 'prompt.audio' ? '未声明 agentCapabilities.promptCapabilities.audio' : null,
    }));

    render(
      <AgentCapabilityPanel open onOpenChange={vi.fn()} session={makeSession(features)} />,
    );

    const rows = screen.getAllByTestId(/agent-capability-row-/);
    expect(rows).toHaveLength(AGENT_FEATURE_ORDER.length);
    // 顺序断言（名实相符）：DOM 顺序必须与唯一事实源 FEATURE_IDS 一致
    expect(rows.map((row) => row.getAttribute('data-testid')?.replace('agent-capability-row-', '')))
      .toEqual(featureIds);
    expect(screen.getByTestId('agent-capability-row-session.load')).toBeDefined();
    expect(screen.getByTestId('agent-capability-row-session.setTitle').textContent).toContain('会话标题同步');
    expect(screen.getByTestId('agent-capability-row-session.systemPrompt').textContent).toContain('系统提示词注入');
    expect(screen.getByTestId('agent-capability-row-session.additionalDirectories').textContent).toContain('附加运行目录');
    expect(screen.getByText('Agent：OpenCode 2.0.31')).toBeDefined();
    expect(screen.getByTestId('agent-capability-row-prompt.audio').textContent).toContain('不支持');
    expect(screen.getByTestId('agent-capability-row-prompt.audio').textContent).toContain('未声明');
  });

  it('T-PRVW1: providers.manage 行展示中文标签「模型供应商管理」', () => {
    render(
      <AgentCapabilityPanel
        open
        onOpenChange={vi.fn()}
        session={makeSession(supportedFeatures())}
      />,
    );

    const row = screen.getByTestId('agent-capability-row-providers.manage');
    expect(row.textContent).toContain('模型供应商管理');
    expect(row.textContent).toContain('providers.manage');
  });

  it('T-PRVW2a: 标准协议接入三态之 PROTOCOL —— 词面逐字 + 说明 + 协议支持状态', () => {
    render(
      <AgentCapabilityPanel
        open
        onOpenChange={vi.fn()}
        session={makeSession(supportedFeatures(), null, { modelAccessMode: 'PROTOCOL' })}
      />,
    );

    const block = screen.getByTestId('session-model-access-mode');
    expect(block.textContent).toContain('标准协议接入');
    expect(block.textContent).toContain('标准协议');
    // Agent 协议支持状态引用 providers.manage 行
    const support = screen.getByTestId('session-model-access-mode-provider-support');
    expect(support.textContent).toContain('模型供应商管理');
    expect(support.textContent).toContain('支持');
  });

  it('T-PRVW2b: 传统配置同步（FILE_SYNC）为中性文案，不归因 Agent 能力', () => {
    render(
      <AgentCapabilityPanel
        open
        onOpenChange={vi.fn()}
        session={makeSession(supportedFeatures(), null, { modelAccessMode: 'FILE_SYNC' })}
      />,
    );

    const block = screen.getByTestId('session-model-access-mode');
    expect(block.textContent).toContain('传统配置同步');
    // 灰度关闭 / 凭证铸造失败也会落到 FILE_SYNC，此时 Agent 实际支持 providers.manage：
    // 说明文案不得写死「暂不支持」，避免与协议支持状态自相矛盾。
    expect(block.textContent).toContain('当前通过本地配置文件同步平台模型（未使用标准协议注入）');
    expect(block.textContent).not.toContain('暂不支持');
  });

  it('T-PRVW2d: FILE_SYNC + providers.manage 支持时，说明与协议支持状态不矛盾', () => {
    render(
      <AgentCapabilityPanel
        open
        onOpenChange={vi.fn()}
        session={makeSession(supportedFeatures(), null, { modelAccessMode: 'FILE_SYNC' })}
      />,
    );

    const support = screen.getByTestId('session-model-access-mode-provider-support');
    expect(support.textContent).toContain('模型供应商管理');
    expect(support.textContent).toContain('支持');
    expect(screen.getByTestId('session-model-access-mode').textContent).not.toContain('暂不支持');
  });

  it('T-PRVW2c: 已回退（FALLBACK）词面逐字并提示会话仍可用', () => {
    render(
      <AgentCapabilityPanel
        open
        onOpenChange={vi.fn()}
        session={makeSession(supportedFeatures(), null, { modelAccessMode: 'FALLBACK' })}
      />,
    );

    const block = screen.getByTestId('session-model-access-mode');
    expect(block.textContent).toContain('已回退');
    expect(block.textContent).toContain('回退');
  });

  it('T-PRVW3: 接入方式为空（旧会话）时展示空态，不渲染三态标识', () => {
    render(
      <AgentCapabilityPanel
        open
        onOpenChange={vi.fn()}
        session={makeSession(supportedFeatures(), null, { modelAccessMode: null })}
      />,
    );

    const block = screen.getByTestId('session-model-access-mode');
    expect(block.textContent).toContain('暂无接入方式记录');
    expect(block.textContent).not.toContain('标准协议接入');
    expect(block.textContent).not.toContain('传统配置同步');
    expect(block.textContent).not.toContain('已回退');
  });

  it('T-W5: 无快照时显示旧会话提示，不渲染状态列表', () => {
    render(
      <AgentCapabilityPanel open onOpenChange={vi.fn()} session={makeSession(undefined)} />,
    );

    expect(screen.getByTestId('agent-capability-empty').textContent).toContain('创建于能力快照上线前');
    expect(screen.queryByTestId('agent-capability-list')).toBeNull();
  });

  it('renders 25 features cleanly when protocolVersion is 2', () => {
    const features = featureIds.map((id) => ({
      id,
      status: 'supported' as const,
      detail: null,
    }));
    const v2Session = makeSession(features);
    v2Session.agentCapabilities!.protocolVersion = 2;

    render(
      <AgentCapabilityPanel open onOpenChange={vi.fn()} session={v2Session} />,
    );

    expect(screen.getAllByTestId(/agent-capability-row-/)).toHaveLength(AGENT_FEATURE_ORDER.length);
    expect(screen.getByText('Agent：OpenCode 2.0.31')).toBeDefined();
  });
});
