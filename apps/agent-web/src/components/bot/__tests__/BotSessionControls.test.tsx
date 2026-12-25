import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import BotSessionControls from '../BotSessionControls';
import type { BotData } from '@/graphql/types';

vi.mock('../BotMemoryDrawer', () => ({
  default: ({
    open,
    onOpenChange,
    bot,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    bot: BotData;
  }) =>
    open ? (
      <div data-testid="drawer-stub">
        <span>{bot.slug}</span>
        <button type="button" onClick={() => onOpenChange(false)}>
          关闭抽屉
        </button>
      </div>
    ) : null,
}));

vi.mock('../BotDistillDialog', () => ({
  default: ({
    open,
    onOpenChange,
    sessionId,
    bot,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    sessionId: string;
    bot: BotData;
  }) =>
    open ? (
      <div data-testid="distill-stub">
        <span>
          {bot.id}@{sessionId}
        </span>
        <button type="button" onClick={() => onOpenChange(false)}>
          关闭沉淀
        </button>
      </div>
    ) : null,
}));

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot',
    name: '运维助手',
    description: null,
    avatar: null,
    soulMarkdown: '',
    runtimeMode: 'HOSTED',
    controllerId: null,
    workingDirectoryId: null,
    controllerName: null,
    workingDirectoryName: null,
    controllerOnline: null,
    soulSyncedAt: null,
    memorySyncedAt: null,
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: [],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BotSessionControls', () => {
  it('展示 Bot 身份/形态/运行方式徽标，支持打开记忆抽屉与沉淀弹窗、新建会话', () => {
    const onNewSession = vi.fn();
    render(
      <BotSessionControls
        bot={bot()}
        sessionId="sess-1"
        onNewSession={onNewSession}
      />,
    );

    expect(screen.getByTestId('bot-session-name')).toHaveTextContent('运维助手');
    expect(screen.getByTestId('bot-scope-badge')).toHaveTextContent('工作区 Bot');
    expect(screen.getByTestId('bot-runtime-badge')).toHaveTextContent('服务端托管');

    fireEvent.click(screen.getByTestId('bot-new-session-button'));
    expect(onNewSession).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('bot-memory-button'));
    expect(screen.getByTestId('drawer-stub')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));
    expect(screen.queryByTestId('drawer-stub')).toBeNull();

    fireEvent.click(screen.getByTestId('bot-distill-button'));
    expect(screen.getByTestId('distill-stub')).toHaveTextContent('bot-1@sess-1');
  });

  it('项目 Bot 折叠展示绑定信息；离线禁用沉淀并提示', () => {
    render(
      <BotSessionControls
        bot={bot({
          scope: 'PROJECT',
          runtimeMode: 'CONTROLLER',
          slug: 'proj-bot',
          controllerName: '开发机',
          workingDirectoryName: '主仓库',
          controllerOnline: false,
        })}
        sessionId="sess-2"
      />,
    );
    const details = screen.getByTestId('bot-binding-details');
    expect(details).toHaveTextContent('开发机');
    expect(details).toHaveTextContent('主仓库');
    expect(details).toHaveTextContent('控制器离线');
    expect(screen.getByTestId('bot-scope-badge')).toHaveTextContent('项目 Bot');
    expect(screen.getByTestId('bot-runtime-badge')).toHaveTextContent('控制器运行');
    expect(screen.getByTestId('bot-distill-button')).toBeDisabled();
  });

  it('只读态（全局 developer）禁用沉淀写入但可查看记忆', () => {
    render(<BotSessionControls bot={bot()} sessionId="sess-3" readOnly />);
    expect(screen.getByTestId('bot-distill-button')).toBeDisabled();
    fireEvent.click(screen.getByTestId('bot-memory-button'));
    expect(screen.getByTestId('drawer-stub')).toBeInTheDocument();
  });

  it('发送前唤醒/准备进度在 Bot 顶栏展示，并禁用新建会话', () => {
    render(
      <BotSessionControls
        bot={bot()}
        sessionId="sess-4"
        preparingLabel="正在唤醒云电脑…"
        newSessionStarting
        onNewSession={vi.fn()}
      />,
    );
    expect(screen.getByTestId('bot-controls-preparing')).toHaveTextContent('正在唤醒云电脑…');
    expect(screen.getByTestId('bot-new-session-button')).toBeDisabled();
  });
});
