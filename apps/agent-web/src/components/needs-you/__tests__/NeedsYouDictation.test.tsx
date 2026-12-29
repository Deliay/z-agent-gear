import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NeedsYouItemData } from '../../../graphql/types';
import { ElicitationCard } from '../ElicitationCard';
import { SessionReviewCard } from '../SessionReviewCard';

type DictationOptions = {
  value: string;
  getCaret?: () => number;
  getElement?: () => HTMLElement | null;
  onValueChange: (value: string, caret: number) => void;
  disabled?: boolean;
};

const dict = vi.hoisted(() => ({
  options: null as DictationOptions | null,
  status: 'idle' as 'idle' | 'recording' | 'requesting',
  stop: vi.fn(),
  cancel: vi.fn(),
  start: vi.fn(),
  reset: vi.fn(),
  handleManualChange: vi.fn(),
  handleSelectionChange: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} }), { loading: false }],
  useQuery: () => ({ data: undefined, loading: false, error: undefined }),
}));

vi.mock('../../../hooks/useDictation', () => ({
  useDictation: (options: DictationOptions) => {
    dict.options = options;
    return {
      supported: true,
      status: dict.status,
      start: dict.start,
      stop: dict.stop,
      cancel: dict.cancel,
      reset: dict.reset,
      handleManualChange: dict.handleManualChange,
      handleSelectionChange: dict.handleSelectionChange,
    };
  },
}));

const base = (overrides: Partial<NeedsYouItemData>): NeedsYouItemData => ({
  key: 'elicitation:e1',
  kind: 'ELICITATION',
  sourceId: 'e1',
  title: '问询',
  subtitle: null,
  route: '/sessions/s1',
  createdAt: '2026-12-25T00:00:00Z',
  expiresAt: null,
  sessionId: 's1',
  permission: null,
  elicitation: {
    requestId: 'e1',
    mode: 'form',
    message: '填写',
    requestedSchema: {
      type: 'object',
      properties: { first: { type: 'string', title: '第一项' }, second: { type: 'string', title: '第二项' } },
      required: [],
    },
    url: null,
  },
  review: null,
  workflowHumanNode: null,
  workgroupStalled: null,
  ...overrides,
});

describe('Needs You 卡片语音听写接线（P1-24）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    dict.options = null;
    dict.status = 'idle';
  });

  it('ElicitationCard：手动编辑调用 handleManualChange；onValueChange 写回并按 caret 恢复光标；作用域字段元素查找', async () => {
    const { container } = render(<ElicitationCard item={base({})} onResolved={vi.fn()} />);
    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('[data-elicitation-field]'));
    expect(inputs).toHaveLength(2);
    expect(dict.options).toBeTruthy();
    fireEvent.change(inputs[0], { target: { value: '手动输入', selectionStart: 2 } });
    expect(dict.handleManualChange).toHaveBeenCalledWith('', '手动输入', expect.any(Number));
    expect(dict.options?.getElement?.()).toBe(inputs[0]);

    await act(async () => {
      dict.options?.onValueChange('语音写回', 3);
      await Promise.resolve();
    });
    await waitFor(() => expect(inputs[0]).toHaveValue('语音写回'));
    await waitFor(() => expect(inputs[0]).toHaveFocus());
    expect(inputs[0].selectionStart).toBe(3);
    expect(inputs[1]).toHaveValue('');
  });

  it('ElicitationCard：录音中聚焦切换字段停止录音；过期 disabled 传给 Hook', () => {
    const { container, rerender } = render(<ElicitationCard item={base({})} onResolved={vi.fn()} />);
    dict.status = 'recording';
    rerender(<ElicitationCard item={base({})} onResolved={vi.fn()} />);
    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('[data-elicitation-field]'));
    fireEvent.focus(inputs[1]);
    expect(dict.stop).toHaveBeenCalled();
    cleanup();

    render(
      <ElicitationCard
        item={base({ expiresAt: '2020-01-01T00:00:00Z', elicitation: { ...base({}).elicitation!, requestedSchema: { type: 'object', properties: { first: { type: 'string', title: '第一项' } }, required: [] } } })}
        onResolved={vi.fn()}
      />,
    );
    expect(dict.options?.disabled).toBe(true);
  });

  it('SessionReviewCard：onValueChange 写回意见并恢复 caret；手动编辑迁移听写区间；过期传入 disabled', async () => {
    const item = base({
      key: 'review:r1',
      kind: 'SESSION_REVIEW',
      permission: null,
      elicitation: null,
      review: { reviewId: 'r1', files: [], summary: '请审查' },
    });
    render(<SessionReviewCard item={item} onResolved={vi.fn()} />);
    const textarea = screen.getByTestId('needs-you-review-comment') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '手改', selectionStart: 1 } });
    expect(dict.handleManualChange).toHaveBeenCalledWith('', '手改', 1);
    await act(async () => {
      dict.options?.onValueChange('听写结果', 2);
      await Promise.resolve();
    });
    await waitFor(() => expect(textarea).toHaveValue('听写结果'));
    expect(textarea.selectionStart).toBe(2);
    cleanup();

    render(
      <SessionReviewCard
        item={{ ...item, expiresAt: '2020-01-01T00:00:00Z' }}
        onResolved={vi.fn()}
      />,
    );
    expect(dict.options?.disabled).toBe(true);
  });
});
