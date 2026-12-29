import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import HandoffSessionDialog from './HandoffSessionDialog';
import { GET_ACP_CAPABILITIES, GET_ACP_SERVER_OPTIONS } from '../../graphql/queries';
import type { AcpCapabilityData, AcpServerOptionsData } from '../../graphql/types';

const mockUseQuery = vi.fn();
const mockRefetchCapabilities = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

const capabilities: AcpCapabilityData[] = [
  { type: 'opencode', available: true, version: '1.0.0', checkedAt: null, protocolMode: 'ACP', displayName: 'OpenCode', tuiAttachAvailable: false },
  { type: 'claude_code', available: true, version: '2.0.0', checkedAt: null, protocolMode: 'ACP', displayName: 'Claude Code', tuiAttachAvailable: true },
  { type: 'gemini_cli', available: false, version: null, checkedAt: null, protocolMode: 'ACP', displayName: 'Gemini CLI', tuiAttachAvailable: false },
  { type: 'codex', available: true, version: null, checkedAt: null, protocolMode: 'ACP', displayName: 'Codex', tuiAttachAvailable: true },
];

function optionsFor(type: string): AcpServerOptionsData {
  return {
    modes: [
      { id: 'build', name: '构建', description: null },
      { id: 'review', name: '审查', description: null },
    ],
    models: [
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
      { id: 'gpt-5-mini', name: 'GPT-5 mini', provider: 'openai' },
    ],
    currentModeId: type === 'opencode' ? 'build' : null,
    currentModelId: type === 'opencode' ? 'gpt-5' : null,
    probedAt: null,
  };
}

function mockQueries() {
  mockUseQuery.mockImplementation((query: unknown, queryOptions?: { variables?: { acpServerType?: string } }) => {
    if (query === GET_ACP_CAPABILITIES) {
      return {
        data: { acpCapabilities: capabilities },
        loading: false,
        refetch: mockRefetchCapabilities,
      };
    }
    if (query === GET_ACP_SERVER_OPTIONS) {
      return {
        data: { acpServerOptions: optionsFor(queryOptions?.variables?.acpServerType ?? '') },
        loading: false,
      };
    }
    return { data: undefined, loading: false };
  });
}

function renderDialog(overrides: Partial<React.ComponentProps<typeof HandoffSessionDialog>> = {}) {
  return render(
    <HandoffSessionDialog
      controllerId="ctrl-1"
      sourceSessionId="session-1"
      sourceAcpServerType="opencode"
      sourceModeId="build"
      sourceModelId="gpt-5"
      onClose={vi.fn()}
      onHandoff={vi.fn().mockResolvedValue(undefined)}
      {...overrides}
    />,
  );
}

describe('HandoffSessionDialog（T-HOFW1）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueries();
  });

  it('目标下拉仅列 available=true 项，默认选中第一个非源 Harness', async () => {
    renderDialog();

    await waitFor(() => expect(screen.getByTestId('handoff-target')).toHaveValue('claude_code'));
    expect(screen.getByRole('option', { name: /Claude Code/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Gemini/ })).not.toBeInTheDocument();
  });

  it('跨 Harness 默认模式/模型为空，切回同 Harness 沿用源会话当前值', async () => {
    renderDialog();

    await waitFor(() => expect(screen.getByTestId('handoff-target')).toHaveValue('claude_code'));
    expect(screen.getByTestId('handoff-mode')).toHaveValue('');
    expect(screen.getByTestId('handoff-model')).toHaveValue('');

    fireEvent.change(screen.getByTestId('handoff-target'), { target: { value: 'opencode' } });

    await waitFor(() => expect(screen.getByTestId('handoff-mode')).toHaveValue('build'));
    expect(screen.getByTestId('handoff-model')).toHaveValue('gpt-5');
  });

  it('默认策略为混合、默认附带代码变更摘要', async () => {
    renderDialog();

    await waitFor(() => expect(screen.getByTestId('handoff-target')).toHaveValue('claude_code'));
    expect(screen.getByTestId('handoff-strategy-hybrid')).toBeChecked();
    expect(screen.getByTestId('handoff-include-git')).toBeChecked();
  });

  it('提交携带目标、策略、Git 开关与裁剪后的备注', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    renderDialog({ onHandoff, onClose });

    await waitFor(() => expect(screen.getByTestId('handoff-target')).toHaveValue('claude_code'));
    fireEvent.click(screen.getByTestId('handoff-strategy-recent_turns'));
    fireEvent.click(screen.getByTestId('handoff-include-git'));
    fireEvent.change(screen.getByTestId('handoff-note'), { target: { value: '  优先完成迁移脚本  ' } });
    expect(screen.getByTestId('handoff-note-counter')).toHaveTextContent('12 / 2,000');

    fireEvent.click(screen.getByTestId('handoff-submit'));

    await waitFor(() => expect(onHandoff).toHaveBeenCalledWith({
      sourceSessionId: 'session-1',
      targetAcpServerType: 'claude_code',
      targetModeId: undefined,
      targetModelId: undefined,
      strategy: 'RECENT_TURNS',
      includeGitDiff: false,
      customNote: '优先完成迁移脚本',
    }));
    expect(onClose).toHaveBeenCalled();
  });

  it('提交中禁用防重复提交', async () => {
    let resolveHandoff: (() => void) | undefined;
    const onHandoff = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveHandoff = resolve;
    }));
    renderDialog({ onHandoff });

    await waitFor(() => expect(screen.getByTestId('handoff-target')).toHaveValue('claude_code'));
    fireEvent.click(screen.getByTestId('handoff-submit'));
    fireEvent.click(screen.getByTestId('handoff-submit'));

    expect(onHandoff).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('handoff-submit')).toBeDisabled();
    expect(screen.getByTestId('handoff-submit')).toHaveTextContent('交接中...');

    resolveHandoff?.();
    await waitFor(() => expect(screen.getByTestId('handoff-submit')).not.toBeDisabled());
  });

  it('可用目标为空时给出提示且提交禁用', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_ACP_CAPABILITIES) {
        return {
          data: { acpCapabilities: capabilities.map((item) => ({ ...item, available: false })) },
          loading: false,
          refetch: mockRefetchCapabilities,
        };
      }
      return { data: undefined, loading: false };
    });
    renderDialog();

    expect(screen.getByText('当前控制器没有可用的 Agent，暂无法交接。')).toBeInTheDocument();
    expect(screen.getByTestId('handoff-submit')).toBeDisabled();
  });

  it('acpCapabilities 同时含 ACP 与 PTY_CLI 时仅展示 ACP 目标', async () => {
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_ACP_CAPABILITIES) {
        return {
          data: {
            acpCapabilities: [
              ...capabilities,
              { type: 'aider_cli', available: true, version: null, checkedAt: null, protocolMode: 'PTY_CLI', displayName: 'Aider CLI', tuiAttachAvailable: false },
            ],
          },
          loading: false,
          refetch: mockRefetchCapabilities,
        };
      }
      if (query === GET_ACP_SERVER_OPTIONS) {
        return { data: { acpServerOptions: optionsFor('claude_code') }, loading: false };
      }
      return { data: undefined, loading: false };
    });
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('handoff-target')).toHaveValue('claude_code'));
    expect(screen.queryByRole('option', { name: /Aider CLI/ })).not.toBeInTheDocument();
  });
});
