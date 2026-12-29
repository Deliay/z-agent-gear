import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import SessionHeader from '../SessionHeader';

const baseSession = {
  id: 'sess-hosted',
  userId: 'user-1',
  controllerId: null,
  controllerName: null,
  acpServerType: null,
  runtimeKind: 'HOSTED_TOOL_LOOP' as const,
  botId: 'bot-1',
  status: 'idling',
  externalSessionId: null,
  cwd: null,
  createdAt: '2026-12-24T10:00:00.000Z',
  updatedAt: '2026-12-24T10:00:00.000Z',
  endedAt: null,
};

describe('SessionHeader Bot / 托管会话差异', () => {
  it('托管会话渲染 Bot 顶栏扩展槽，隐藏控制器专属入口但保留导出/评审/删除等通用操作', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onContinue={vi.fn()}
        controllerOnline={false}
        onFork={vi.fn()}
        onHandoff={vi.fn()}
        ptyAvailable
        onOpenTerminal={vi.fn()}
        gitChanges={{ isGitRepo: true, totalCount: 3 }}
        onOpenGitChanges={vi.fn()}
        reviewRecords={{ pending: 0, hasAny: true }}
        onOpenReviewRecords={vi.fn()}
        onExport={vi.fn()}
        onArchiveToggle={vi.fn()}
        botHeader={<div data-testid="bot-slot">运维助手</div>}
        modelLabel="默认模型"
      />,
    );

    expect(screen.getByTestId('session-bot-header')).toHaveTextContent('运维助手');
    expect(screen.getByTestId('session-model-badge')).toHaveTextContent('默认模型');
    expect(screen.getByTestId('session-title')).toHaveTextContent('会话');
    // 控制器专属入口全部隐藏
    expect(screen.queryByTestId('session-terminal')).toBeNull();
    expect(screen.queryByTestId('session-git-changes')).toBeNull();
    expect(screen.queryByTestId('session-fork')).toBeNull();
    expect(screen.queryByTestId('session-handoff')).toBeNull();
    expect(screen.queryByRole('button', { name: '继续' })).toBeNull();
    expect(screen.queryByTestId('session-env-capsule')).toBeNull();
    // 通用能力保留
    expect(screen.getByTestId('session-review-records')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导出对话' })).toBeInTheDocument();
  });

  it('hosted prop 即使 session 未携带 runtimeKind 也按托管口径隐藏', () => {
    render(
      <SessionHeader
        session={{ ...baseSession, runtimeKind: null }}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        hosted
        onFork={vi.fn()}
        onOpenTerminal={vi.fn()}
        ptyAvailable
      />,
    );
    expect(screen.queryByTestId('session-fork')).toBeNull();
    expect(screen.queryByTestId('session-terminal')).toBeNull();
  });
});
