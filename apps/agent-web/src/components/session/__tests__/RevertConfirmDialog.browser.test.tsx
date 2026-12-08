import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import RevertConfirmDialog from '../RevertConfirmDialog';
import { PREVIEW_CHECKPOINT_REVERT } from '../../../graphql/queries';

const longPath = `src/${'very-long-directory-name/'.repeat(12)}ReallyLongFileNameWithoutSpaces.tsx`;

function makePreview() {
  return {
    files: [
      { path: longPath, changeType: 'modified' },
      { path: 'src/components/session/RevertedBlock.tsx', changeType: 'added' },
    ],
    modifiedCount: 1,
    addedCount: 1,
    deletedCount: 0,
    partial: true,
    skippedPaths: [`assets/${'nested/'.repeat(10)}huge-demo.mp4`],
    headAdvanced: true,
    commitsSince: 3,
  };
}

describe('RevertConfirmDialog（browser）', () => {
  it('T-CKWB1 真实交互：预览分组、模式切换与确认回调', async () => {
    const onConfirm = vi.fn();
    const mocks = [
      {
        request: {
          query: PREVIEW_CHECKPOINT_REVERT,
          variables: { sessionId: 'session-1', checkpointId: 'ck-1' },
        },
        result: { data: { previewCheckpointRevert: makePreview() } },
      },
    ];

    await setViewport('MOBILE');
    await renderWithProviders(
      <RevertConfirmDialog
        open
        onOpenChange={vi.fn()}
        sessionId="session-1"
        checkpointId="ck-1"
        onConfirm={onConfirm}
      />,
      { mocks },
    );

    await expect.element(page.getByTestId('revert-preview')).toBeVisible();
    await expect.element(page.getByTestId('revert-preview-partial')).toBeVisible();

    const dialog = document.querySelector('[data-testid="revert-confirm-dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expectNoHorizontalOverflow(dialog);

    await page.getByTestId('revert-mode-code-and-conversation').click();
    await expect
      .element(page.getByTestId('revert-confirm-button'))
      .toHaveTextContent('确认回滚代码与对话');

    await page.getByTestId('revert-confirm-button').click();
    expect(onConfirm).toHaveBeenCalledWith('CODE_AND_CONVERSATION');
  });

  it('T-CKWB2 超长路径 + 窄视口无横向溢出', async () => {
    const mocks = [
      {
        request: {
          query: PREVIEW_CHECKPOINT_REVERT,
          variables: { sessionId: 'session-2', checkpointId: 'ck-2' },
        },
        result: {
          data: {
            previewCheckpointRevert: {
              ...makePreview(),
              files: [{ path: longPath, changeType: 'deleted' }],
              modifiedCount: 0,
              addedCount: 0,
              deletedCount: 1,
            },
          },
        },
      },
    ];

    await setViewport('MOBILE_NARROW');
    await renderWithProviders(
      <RevertConfirmDialog
        open
        onOpenChange={vi.fn()}
        sessionId="session-2"
        checkpointId="ck-2"
        onConfirm={vi.fn()}
      />,
      { mocks },
    );

    await expect.element(page.getByTestId('revert-preview')).toBeVisible();
    const dialog = document.querySelector('[data-testid="revert-confirm-dialog"]') as HTMLElement;
    expectNoHorizontalOverflow(dialog);
  });
});
