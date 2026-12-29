import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { GET_GITHUB_ACCOUNTS } from '../../../../graphql/queries';
import { PreviewPane } from '../PreviewPane';
import { destroyPreviewStore, getPreviewStore } from '../../../../stores/preview';

describe('PreviewPane 托管会话评审可见性（L2 browser）', () => {
  beforeEach(async () => {
    destroyPreviewStore('hosted-sess');
    await setViewport('DESKTOP');
  });

  it('桌面托管会话仅展示评审标签：引导条打开后 ReviewPanel 可见且无横向溢出', async () => {
    const store = getPreviewStore('hosted-sess');
    store.openFile({ filePath: 'src/secret-controller-only.ts', pinned: true });
    store.openGit();
    store.openReview('rev-hosted');
    await renderWithProviders(
      <div className="h-[600px] w-full min-w-0">
        <PreviewPane
          sessionId="hosted-sess"
          onAnnotation={vi.fn()}
          hosted
          renderReview={() => <div data-testid="hosted-review-panel">评审面板可见</div>}
        />
      </div>,
      {
        withToaster: false,
        mocks: [
          {
            request: { query: GET_GITHUB_ACCOUNTS },
            result: { data: { githubAccounts: [] } },
            maxUsageCount: 5,
          },
        ],
      },
    );
    await expect.element(page.getByTestId('hosted-review-panel')).toBeVisible();
    await expect.element(page.getByTestId('preview-review-tab')).toBeVisible();
    expect(document.querySelector('[data-testid="preview-terminal-tab"]')).toBeNull();
    expect(document.querySelector('[data-testid="preview-git-tab"]')).toBeNull();
    const tabBar = document.querySelector('[data-testid="preview-tab-bar"]') as HTMLElement;
    expect(tabBar.textContent).not.toContain('终端');
    expect(tabBar.textContent).not.toContain('Git');
    expectNoHorizontalOverflow(document.documentElement);
  });
});
