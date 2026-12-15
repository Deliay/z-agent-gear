import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import InheritedScopeBadge from '../InheritedScopeBadge';
import type { ResourceScopeData } from '@/graphql/workflow';

function makeScope(overrides: Partial<ResourceScopeData> = {}): ResourceScopeData {
  return {
    id: 'scope-1',
    rootKind: 'WORKFLOW',
    rootId: 'root-1',
    rootName: '根流程最新名称',
    controllerId: 'ctrl-1',
    isolationMode: 'SUB_WORKER',
    status: 'ACTIVE',
    degradeReason: null,
    releaseError: null,
    activeSessionCount: 1,
    children: [],
    gateways: [],
    staleBindings: [],
    canRelease: true,
    canRetryRelease: false,
    resourceUnreleased: true,
    runtime: null,
    releasedAt: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

function renderBadge(scope: ResourceScopeData | null) {
  return render(
    <MemoryRouter>
      <InheritedScopeBadge scope={scope} />
    </MemoryRouter>,
  );
}

describe('InheritedScopeBadge（T-WFRS-WEB6）', () => {
  it('展示「继承自根流程进程域」+ 根流程最新名称与链接', () => {
    renderBadge(makeScope());

    const badge = screen.getByTestId('inherited-scope-badge');
    expect(badge).toHaveTextContent('继承自根流程进程域');
    expect(badge).toHaveTextContent('工作流：根流程最新名称');
    expect(screen.getByTestId('inherited-scope-root-link')).toHaveAttribute(
      'href',
      '/workflows/root-1',
    );
  });

  it('子工作组根链接指向 /workgroups/:id', () => {
    renderBadge(makeScope({ rootKind: 'WORKGROUP', rootId: 'wg-root', rootName: '根工作组' }));
    expect(screen.getByTestId('inherited-scope-root-link')).toHaveTextContent(
      '工作组：根工作组',
    );
    expect(screen.getByTestId('inherited-scope-root-link')).toHaveAttribute(
      'href',
      '/workgroups/wg-root',
    );
  });

  it('不提供任何独立释放/销毁按钮', () => {
    renderBadge(makeScope());
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/立即释放资源|重试释放|重试清理旧控制器残留/)).not.toBeInTheDocument();
  });

  it('scope 为空时不渲染（共享模式无降级误报）', () => {
    const { container } = renderBadge(null);
    expect(container).toBeEmptyDOMElement();
  });
});
