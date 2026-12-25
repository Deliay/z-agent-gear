import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import BotDistillDialog from '../BotDistillDialog';
import type { BotData } from '@/graphql/types';

const mutationState = { fn: vi.fn(), loading: false };
vi.mock('@apollo/client/react', () => ({
  useMutation: () => [mutationState.fn, { loading: mutationState.loading }],
}));

function bot(): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'PROJECT',
    slug: 'ops-bot',
    name: '运维助手',
    description: null,
    avatar: null,
    soulMarkdown: '',
    runtimeMode: 'CONTROLLER',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'wd-1',
    controllerName: '开发机',
    workingDirectoryName: '主仓库',
    controllerOnline: true,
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
  };
}

describe('BotDistillDialog 真实浏览器布局（L2 browser）', () => {
  it('窄视口长 diff 无横向溢出且预览/确认/取消可交互', async () => {
    await setViewport('MOBILE_NARROW');
    const longLine = `新增约定：${'非常长的无空格内容'.repeat(20)}https://example.com/${'p/'.repeat(30)}`;
    mutationState.fn.mockResolvedValue({
      data: {
        distillBotMemory: {
          proposalId: 'p1',
          previewOnly: true,
          applied: false,
          target: 'PROJECT',
          baseVersion: 2,
          proposedContentMarkdown: longLine,
          diff: `@@ -1,1 +1,2 @@\n 旧内容\n+${longLine}`,
          notice: null,
        },
      },
    });
    render(
      <BotDistillDialog open onOpenChange={vi.fn()} sessionId="sess-1" bot={bot()} />,
    );
    await expect.element(page.getByTestId('bot-distill-preview')).toBeVisible();
    await expect.element(page.getByTestId('unified-diff-view')).toBeVisible();
    const dialog = document.querySelector('[data-testid="bot-distill-dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expectNoHorizontalOverflow(dialog);
    await page.getByTestId('bot-distill-cancel').click();
  });
});
