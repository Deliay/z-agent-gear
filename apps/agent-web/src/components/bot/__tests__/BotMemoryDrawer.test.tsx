import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import BotMemoryDrawer from '../BotMemoryDrawer';
import type { BotData } from '@/graphql/types';

vi.mock('../WorkspaceBotMemoryPanel', () => ({
  default: ({ bot, readOnly }: { bot: BotData; readOnly?: boolean }) => (
    <div data-testid="workspace-panel-stub">
      {bot.slug}:{String(readOnly)}
    </div>
  ),
}));

vi.mock('../ProjectBotMemoryPanel', () => ({
  default: ({ bot, readOnly }: { bot: BotData; readOnly?: boolean }) => (
    <div data-testid="project-panel-stub">
      {bot.slug}:{String(readOnly)}
    </div>
  ),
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

describe('BotMemoryDrawer', () => {
  it('工作区 Bot 渲染独立记忆面板；关闭时不挂载内容', () => {
    const { rerender } = render(
      <BotMemoryDrawer open onOpenChange={vi.fn()} bot={bot()} readOnly={false} />,
    );
    expect(screen.getByTestId('bot-memory-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-panel-stub')).toHaveTextContent('ops-bot:false');
    expect(screen.getByTestId('workspace-panel-stub')).toBeInTheDocument();

    rerender(
      <BotMemoryDrawer open={false} onOpenChange={vi.fn()} bot={bot()} readOnly={false} />,
    );
    expect(screen.queryByTestId('bot-memory-drawer')).toBeNull();
  });

  it('项目 Bot 渲染仓库记忆面板并透传只读态', () => {
    render(
      <BotMemoryDrawer
        open
        onOpenChange={vi.fn()}
        bot={bot({ scope: 'PROJECT', runtimeMode: 'CONTROLLER', slug: 'proj-bot' })}
        readOnly
      />,
    );
    expect(screen.getByTestId('project-panel-stub')).toHaveTextContent('proj-bot:true');
    expect(screen.getByText(/仓库 \.zag\/bots\//)).toBeInTheDocument();
  });
});
