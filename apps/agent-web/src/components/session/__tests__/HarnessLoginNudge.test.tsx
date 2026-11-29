import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import HarnessLoginNudge from '../HarnessLoginNudge';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function renderNudge(controllerId = 'ctrl-1', acpServerType = 'kimi_code') {
  return render(
    <MemoryRouter>
      <HarnessLoginNudge controllerId={controllerId} acpServerType={acpServerType} />
    </MemoryRouter>,
  );
}

describe('HarnessLoginNudge（T-HNUDGE 温和提示）', () => {
  it('未登录时展示「请到设置页登录」，不阻断（无弹窗）', () => {
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_OUT' } });
    renderNudge();
    const nudge = screen.getByTestId('harness-login-nudge');
    expect(nudge).toHaveTextContent('尚未登录 Harness');
    expect(nudge).toHaveAttribute('role', 'status');
    expect(screen.getByRole('link', { name: '前往设置页登录' })).toHaveAttribute(
      'href',
      '/settings?section=harness-login',
    );
  });

  it('已登录 / UNKNOWN 不渲染提示', () => {
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_IN' } });
    const { container } = renderNudge();
    expect(container).toBeEmptyDOMElement();

    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'UNKNOWN' } });
    const second = renderNudge();
    expect(second.container).toBeEmptyDOMElement();
  });

  it('非 kimi_code 会话不发起探测也不渲染', () => {
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_OUT' } });
    const { container } = renderNudge('ctrl-1', 'opencode');
    expect(container).toBeEmptyDOMElement();
    expect(mockUseQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: true }),
    );
  });
});
