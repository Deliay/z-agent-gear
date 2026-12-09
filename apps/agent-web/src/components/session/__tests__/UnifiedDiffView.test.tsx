import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import UnifiedDiffView from '../UnifiedDiffView';

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,3 @@',
  ' context',
  '-old',
  '+new',
  '+added',
].join('\n');

describe('UnifiedDiffView（T-GDCW3）', () => {
  it('渲染 hunk 头与新增/删除行，双栏行号可见', () => {
    const { container } = render(<UnifiedDiffView patch={PATCH} filePath="src/a.ts" additions={2} deletions={1} />);

    expect(screen.getByTestId('unified-diff-hunk').textContent).toContain('@@ -1,2 +1,3 @@');
    expect(screen.getByTestId('unified-diff-view').className).toContain('bg-code');
    expect(container.querySelectorAll('[data-diff-line-type="add"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-diff-line-type="del"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-diff-line-type="context"]')).toHaveLength(1);
    expect(screen.getAllByTestId('diff-old-line-number').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('diff-new-line-number').length).toBeGreaterThan(0);
  });

  it('新增/删除行使用共享语义色（与 DiffView 同源）', () => {
    const { container } = render(<UnifiedDiffView patch={PATCH} filePath="src/a.ts" />);
    const added = container.querySelector('[data-diff-line-type="add"]') as HTMLElement;
    const removed = container.querySelector('[data-diff-line-type="del"]') as HTMLElement;
    expect(added.className).toContain('bg-diff-add-bg');
    expect(removed.className).toContain('bg-diff-del-bg');
  });

  it('截断时展示「内容已截断」与原始大小', () => {
    render(<UnifiedDiffView patch={PATCH} filePath="src/a.ts" truncated sizeBytes={1024 * 600} />);
    const notice = screen.getByTestId('unified-diff-truncated');
    expect(notice.textContent).toContain('内容已截断');
    expect(notice.textContent).toContain('600.0 KB');
  });

  it('二进制文件提示「二进制文件，不展示差异」', () => {
    render(<UnifiedDiffView patch="" filePath="assets/logo.png" binary />);
    expect(screen.getByTestId('unified-diff-binary').textContent).toContain('二进制文件，不展示差异');
  });

  it('空 patch 展示无差异内容', () => {
    render(<UnifiedDiffView patch="" filePath="src/a.ts" />);
    expect(screen.getByTestId('unified-diff-empty').textContent).toContain('无差异内容');
  });

  it('超长路径与长行不撑破容器（break-all）', () => {
    const longPath = `src/${'very-long-directory/'.repeat(12)}file.ts`;
    const longLine = `+${'x'.repeat(400)}`;
    render(<UnifiedDiffView patch={`@@ -1 +1 @@\n${longLine}`} filePath={longPath} />);
    expect(screen.getByText(longPath).className).toContain('break-all');
    const line = screen.getByText('x'.repeat(400));
    const row = line.closest('[data-diff-line-type]') as HTMLElement;
    expect(row.querySelector('.break-all')).not.toBeNull();
  });
});
