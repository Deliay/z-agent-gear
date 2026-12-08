import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import QueuedPromptEditDialog from './QueuedPromptEditDialog';
import { GET_QUEUED_PROMPT } from '../../graphql/queries';
import type { QueuedPromptData, QueuedPromptPartData } from '../../graphql/types';

function fullPart(overrides: Partial<QueuedPromptPartData> & { type: string }): QueuedPromptPartData {
  return {
    text: null,
    data: null,
    mimeType: null,
    name: null,
    uri: null,
    description: null,
    size: null,
    title: null,
    ...overrides,
  };
}

function makePrompt(overrides: Partial<QueuedPromptData> = {}): QueuedPromptData {
  return {
    id: 'qp-1',
    sessionId: 'session-1',
    content: '原始内容',
    parts: [fullPart({ type: 'text', text: '原始内容' })],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('QueuedPromptEditDialog（browser）', () => {
  it('T-PQW5: 按需加载全量内容，默认保存仅提交 content（保留附件）', async () => {
    const prompt = makePrompt({
      content: '调整后的文本',
      parts: [
        fullPart({ type: 'text', text: '原始内容' }),
        fullPart({ type: 'image', data: 'BASE64DATA', mimeType: 'image/png', name: 'shot.png', size: 2048 }),
      ],
    });
    const mocks = [
      {
        request: { query: GET_QUEUED_PROMPT, variables: { sessionId: 'session-1', queuedPromptId: 'qp-1' } },
        result: { data: { queuedPrompt: prompt } },
      },
    ];
    const onSave = vi.fn().mockResolvedValue(true);
    await setViewport('MOBILE');
    await renderWithProviders(
      <QueuedPromptEditDialog
        open
        sessionId="session-1"
        prompt={makePrompt()}
        onOpenChange={vi.fn()}
        onSave={onSave}
      />,
      { mocks },
    );

    await expect.element(page.getByTestId('queued-prompt-edit-content')).toHaveValue('调整后的文本');
    await expect.element(page.getByTestId('queued-prompt-edit-attachment')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    await page.getByTestId('queued-prompt-edit-content').fill('更新后的文本');
    await page.getByTestId('queued-prompt-edit-save').click();
    expect(onSave).toHaveBeenCalledWith('更新后的文本', undefined);
  });

  it('T-PQW5: 勾选移除全部附件时显式提交 parts: []', async () => {
    const prompt = makePrompt({
      parts: [
        fullPart({ type: 'text', text: '原始内容' }),
        fullPart({ type: 'image', data: 'BASE64DATA', mimeType: 'image/png', name: 'shot.png', size: 2048 }),
      ],
    });
    const onSave = vi.fn().mockResolvedValue(true);
    await renderWithProviders(
      <QueuedPromptEditDialog
        open
        sessionId="session-1"
        prompt={makePrompt()}
        onOpenChange={vi.fn()}
        onSave={onSave}
      />,
      {
        mocks: [
          {
            request: { query: GET_QUEUED_PROMPT, variables: { sessionId: 'session-1', queuedPromptId: 'qp-1' } },
            result: { data: { queuedPrompt: prompt } },
          },
        ],
      },
    );

    await expect.element(page.getByTestId('queued-prompt-edit-remove-attachments')).toBeVisible();
    await page.getByTestId('queued-prompt-edit-remove-attachments').click();
    await page.getByTestId('queued-prompt-edit-save').click();
    expect(onSave).toHaveBeenCalledWith('原始内容', []);
  });

  it('T-PQW5: 空内容禁用保存', async () => {
    await renderWithProviders(
      <QueuedPromptEditDialog
        open
        sessionId="session-1"
        prompt={makePrompt()}
        onOpenChange={vi.fn()}
        onSave={vi.fn().mockResolvedValue(true)}
      />,
      {
        mocks: [
          {
            request: { query: GET_QUEUED_PROMPT, variables: { sessionId: 'session-1', queuedPromptId: 'qp-1' } },
            result: { data: { queuedPrompt: makePrompt() } },
          },
        ],
      },
    );
    await page.getByTestId('queued-prompt-edit-content').fill('   ');
    await expect.element(page.getByTestId('queued-prompt-edit-save')).toBeDisabled();
  });

  it('T-PQW5: 仅附件项允许文本留空保存（parts 缺省保留附件）', async () => {
    const prompt = makePrompt({
      content: '',
      parts: [fullPart({ type: 'image', data: 'BASE64DATA', mimeType: 'image/png', name: 'shot.png', size: 2048 })],
    });
    const onSave = vi.fn().mockResolvedValue(true);
    await renderWithProviders(
      <QueuedPromptEditDialog
        open
        sessionId="session-1"
        prompt={makePrompt({ content: '', parts: prompt.parts })}
        onOpenChange={vi.fn()}
        onSave={onSave}
      />,
      {
        mocks: [
          {
            request: { query: GET_QUEUED_PROMPT, variables: { sessionId: 'session-1', queuedPromptId: 'qp-1' } },
            result: { data: { queuedPrompt: prompt } },
          },
        ],
      },
    );

    await expect.element(page.getByTestId('queued-prompt-edit-save')).toBeEnabled();
    await page.getByTestId('queued-prompt-edit-save').click();
    expect(onSave).toHaveBeenCalledWith('', undefined);
  });
});
