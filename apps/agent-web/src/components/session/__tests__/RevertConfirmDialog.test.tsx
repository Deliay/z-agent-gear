import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import RevertConfirmDialog from '../RevertConfirmDialog';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

const preview = {
  files: [
    { path: 'src/components/session/SessionView.tsx', changeType: 'modified' },
    { path: 'src/components/session/RevertedBlock.tsx', changeType: 'added' },
    { path: 'src/legacy/OldView.tsx', changeType: 'deleted' },
  ],
  modifiedCount: 1,
  addedCount: 1,
  deletedCount: 1,
  partial: true,
  skippedPaths: ['assets/videos/huge-demo.mp4'],
  headAdvanced: true,
  commitsSince: 2,
};

function renderDialog(overrides: Partial<Parameters<typeof RevertConfirmDialog>[0]> = {}) {
  const onConfirm = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <RevertConfirmDialog
      open
      onOpenChange={onOpenChange}
      sessionId="session-1"
      checkpointId="ck-1"
      onConfirm={onConfirm}
      {...overrides}
    />,
  );
  return { onConfirm, onOpenChange };
}

describe('RevertConfirmDialog（回滚影响预览与模式选择）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-CKW4 展示修改/新增/删除分组与数量统计，partial 与 HEAD 已推进提示', () => {
    mockUseQuery.mockReturnValue({ data: { previewCheckpointRevert: preview }, loading: false, error: undefined });
    renderDialog();

    expect(screen.getByTestId('revert-count-modified').textContent).toContain('1');
    expect(screen.getByTestId('revert-count-added').textContent).toContain('1');
    expect(screen.getByTestId('revert-count-deleted').textContent).toContain('1');
    expect(screen.getByText('src/components/session/SessionView.tsx')).toBeDefined();
    expect(screen.getByText('src/components/session/RevertedBlock.tsx')).toBeDefined();
    expect(screen.getByText('src/legacy/OldView.tsx')).toBeDefined();

    expect(screen.getByTestId('revert-preview-partial').textContent).toContain('不会被删除或覆盖');
    expect(screen.getByText('assets/videos/huge-demo.mp4')).toBeDefined();
    expect(screen.getByTestId('revert-preview-head-advanced').textContent).toContain('2');
    expect(screen.getByTestId('revert-preview-head-advanced').textContent).toContain('不回退提交历史');
    // PRD 3.5：破坏性操作明确告知暂存区/未提交改动会被覆盖
    expect(screen.getByTestId('revert-destructive-notice').textContent).toContain('未提交的改动');
    expect(screen.getByTestId('revert-destructive-notice').textContent).toContain('已暂存内容也会被一并覆盖');
    expect(screen.getByTestId('revert-destructive-notice').textContent).toContain('当前运行目录');
  });

  it('无文件差异时使用「当前运行目录」文案', () => {
    mockUseQuery.mockReturnValue({
      data: {
        previewCheckpointRevert: {
          ...preview,
          files: [],
          modifiedCount: 0,
          addedCount: 0,
          deletedCount: 0,
        },
      },
      loading: false,
      error: undefined,
    });
    renderDialog();

    expect(screen.getByTestId('revert-preview-empty').textContent).toContain('当前运行目录与该轮快照无文件差异');
  });

  it('T-CKW4 默认仅回滚代码，切换模式后确认文案与回调随之变化', () => {
    mockUseQuery.mockReturnValue({ data: { previewCheckpointRevert: preview }, loading: false, error: undefined });
    const { onConfirm, onOpenChange } = renderDialog();

    expect(screen.getByTestId('revert-confirm-button').textContent).toContain('确认回滚代码');
    fireEvent.click(screen.getByTestId('revert-mode-code-and-conversation'));
    expect(screen.getByTestId('revert-confirm-button').textContent).toContain('确认回滚代码与对话');

    fireEvent.click(screen.getByTestId('revert-confirm-button'));
    expect(onConfirm).toHaveBeenCalledWith('CODE_AND_CONVERSATION');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('T-CKW5 预览不可用（CHECKPOINT_PREVIEW_UNAVAILABLE）时禁止确认', () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: {
        graphQLErrors: [{ extensions: { code: 'CHECKPOINT_PREVIEW_UNAVAILABLE' } }],
      },
    });
    renderDialog();

    expect(screen.getByTestId('revert-preview-unavailable').textContent).toContain('预览不可用');
    expect(screen.getByTestId('revert-confirm-button')).toBeDisabled();
  });

  it('T-CKW5 预览加载中与提交中均禁止确认（防重复触发）', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: true, error: undefined });
    const { rerender } = render(
      <RevertConfirmDialog
        open
        onOpenChange={vi.fn()}
        sessionId="session-1"
        checkpointId="ck-1"
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByTestId('revert-preview-loading')).toBeDefined();
    expect(screen.getByTestId('revert-confirm-button')).toBeDisabled();

    mockUseQuery.mockReturnValue({ data: { previewCheckpointRevert: preview }, loading: false, error: undefined });
    rerender(
      <RevertConfirmDialog
        open
        onOpenChange={vi.fn()}
        sessionId="session-1"
        checkpointId="ck-1"
        onConfirm={vi.fn()}
        submitting
      />,
    );
    expect(screen.getByTestId('revert-confirm-button').textContent).toContain('回滚中');
    expect(screen.getByTestId('revert-confirm-button')).toBeDisabled();
  });
});
