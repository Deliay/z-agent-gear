import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import BotForm from '../BotForm';
import type { BotToolGroupMetaData } from '@/graphql/types';

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({ data: undefined, loading: false }),
}));

const TOOL_GROUPS: BotToolGroupMetaData[] = [
  { key: 'control_plane', label: '平台控制面', description: '查询/管理工作区、控制器、会话与工作流等控制面能力', defaultEnabled: true, reserved: false },
  { key: 'knowledge_base', label: '工作区知识库', description: '检索与维护工作区平台知识库文档', defaultEnabled: true, reserved: false },
  { key: 'bot_memory', label: 'Bot 长期记忆', description: '读写工作区托管 Bot 的独立长期记忆', defaultEnabled: false, reserved: false },
  { key: 'browser', label: '浏览器工具（预留）', description: '预留扩展位，当前版本暂未提供实际工具', defaultEnabled: false, reserved: true },
];

describe('BotForm 真实浏览器布局（L2 browser）', () => {
  beforeEach(async () => {
    localStorage.clear();
    await setViewport('MOBILE_NARROW');
  });

  it('窄视口 + 项目 Bot 强提示长文本无横向溢出，聚焦输入框保持草稿', async () => {
    render(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <BotForm
          mode="create"
          toolGroups={TOOL_GROUPS}
          controllers={[]}
          workingDirectories={[]}
          initialValues={{ scope: 'PROJECT' }}
          draftKey="browser-draft"
          onSubmit={vi.fn()}
        />
      </div>,
    );

    await expect.element(page.getByTestId('project-bot-warning')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    const nameInput = page.getByTestId('bot-name-input');
    await nameInput.click();
    await nameInput.fill('超长名称'.repeat(10));
    expect(document.activeElement).toBe(nameInput.element());
    expect((nameInput.element() as HTMLInputElement).value).toBe('超长名称'.repeat(10));
  });

  it('超长无空格内容与长 slug 场景：grid-cols-1 + min-w-0 无横向溢出', async () => {
    const longSlug = 'a'.repeat(64);
    render(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <BotForm
          mode="edit"
          toolGroups={TOOL_GROUPS}
          initialValues={{
            id: 'bot-long',
            scope: 'WORKSPACE',
            slug: longSlug,
            name: 'N'.repeat(64),
            soulMarkdown: 'x'.repeat(500) + 'https://example.com/' + 'segment/'.repeat(20),
            runtimeMode: 'HOSTED',
          }}
          draftKey="browser-draft-long"
          onSubmit={vi.fn()}
        />
      </div>,
    );

    await expect.element(page.getByTestId('bot-soul-preview-toggle')).toBeVisible();
    await page.getByTestId('bot-soul-preview-toggle').click();
    await expect.element(page.getByTestId('bot-soul-preview')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('窄视口编辑态旧默认模型不可用提示无横向溢出', async () => {
    render(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <BotForm
          mode="edit"
          toolGroups={TOOL_GROUPS}
          models={[
            {
              id: 'cand-1',
              providerId: null,
              provider: { id: 'provider-1', name: '平台供应商', type: 'OpenAI', isEnabled: true },
              name: '可用模型',
              isCustom: false,
              isEnabled: true,
              sortOrder: 0,
              contextLength: null,
              scope: 'global',
              workspaceId: null,
              createdAt: '2026-12-29T00:00:00Z',
              updatedAt: '2026-12-29T00:00:00Z',
            },
          ]}
          modelsLoading={false}
          modelsReady
          initialValues={{
            id: 'bot-1',
            scope: 'WORKSPACE',
            slug: 'legacy-bot',
            name: '旧 Bot',
            runtimeMode: 'HOSTED',
            defaultModelId: 'legacy-model',
          }}
          draftKey="browser-model-unavailable"
          onSubmit={vi.fn()}
        />
      </div>,
    );

    await expect.element(page.getByTestId('bot-model-unavailable-notice')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
