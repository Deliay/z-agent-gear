import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { WorkgroupData } from '@/graphql/workgroup';

const { mockUseQuery, mockUseMutation, mockUseIsMobile } = vi.hoisted(() => ({
  mockUseQuery: vi.fn(),
  mockUseMutation: vi.fn(),
  mockUseIsMobile: vi.fn(() => false),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
  useLazyQuery: () => [vi.fn(), { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

vi.mock('@/components/session/SessionView', () => ({
  default: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="session-view-mock">{sessionId}</div>
  ),
}));

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    ReactFlow: () => <div data-testid="react-flow-mock" />,
    Background: () => null,
    Controls: () => null,
  };
});

import WorkgroupPage from '../WorkgroupPage';

function makeWorkgroup(): WorkgroupData {
  return {
    id: 'wg-1',
    name: '发布协作组',
    controllerId: 'ctrl-1',
    workspaceId: 'ws-1',
    status: 'ACTIVE',
    unreadForHuman: 0,
    createdAt: '2026-11-30T00:00:00.000Z',
    members: [
      {
        id: 'm-1',
        slug: 'orchestrator',
        kind: 'ORCHESTRATOR',
        subject: '编排者',
        statusSubject: '拆解任务',
        statusDescription: '正在协调',
        state: 'ACTIVE',
        sessionId: 'sess-1',
        createdAt: '2026-11-30T00:00:00.000Z',
        destroyedAt: null,
      },
      {
        id: 'm-2',
        slug: 'human',
        kind: 'HUMAN',
        subject: '人工审核',
        statusSubject: null,
        statusDescription: null,
        state: 'ACTIVE',
        sessionId: null,
        createdAt: '2026-11-30T00:00:00.000Z',
        destroyedAt: null,
      },
    ],
    messages: [],
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/workgroups/wg-1']}>
      <Routes>
        <Route path="/workgroups/:id" element={<WorkgroupPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('WorkgroupPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseIsMobile.mockReturnValue(false);
    mockUseMutation.mockReturnValue([vi.fn(async () => ({ data: {} })), { loading: false }]);
  });

  it('渲染简体中文页签（成员概览 / 群消息 / 协作拓扑）并在桌面端全部可见', () => {
    mockUseQuery.mockReturnValue({
      data: { workgroup: makeWorkgroup() },
      loading: false,
      refetch: vi.fn(),
    });

    renderPage();

    expect(screen.getByTestId('workgroup-tab-dashboard')).toHaveTextContent('成员概览');
    expect(screen.getByTestId('workgroup-tab-messages')).toHaveTextContent('群消息');
    expect(screen.getByTestId('workgroup-tab-graph')).toHaveTextContent('协作拓扑');

    fireEvent.click(screen.getByTestId('workgroup-tab-graph'));
    expect(screen.getByTestId('workgroup-graph')).toBeInTheDocument();
  });

  it('移动端（<768px）隐藏协作拓扑页签，保留成员概览与群消息', () => {
    mockUseIsMobile.mockReturnValue(true);
    mockUseQuery.mockReturnValue({
      data: { workgroup: makeWorkgroup() },
      loading: false,
      refetch: vi.fn(),
    });

    renderPage();

    expect(screen.getByTestId('workgroup-tab-dashboard')).toHaveTextContent('成员概览');
    expect(screen.getByTestId('workgroup-tab-messages')).toHaveTextContent('群消息');
    expect(screen.queryByTestId('workgroup-tab-graph')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('workgroup-tab-messages'));
    expect(screen.getByTestId('workgroup-message-composer')).toBeInTheDocument();
  });

  it('Apollo 轮询保活：loading && !workgroup 时展示加载态；已有数据时不卸载页面', () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: true,
      refetch: vi.fn(),
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={['/workgroups/wg-1']}>
        <Routes>
          <Route path="/workgroups/:id" element={<WorkgroupPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('status', { name: '加载中' })).toBeInTheDocument();

    mockUseQuery.mockReturnValue({
      data: { workgroup: makeWorkgroup() },
      loading: true,
      refetch: vi.fn(),
    });
    rerender(
      <MemoryRouter initialEntries={['/workgroups/wg-1']}>
        <Routes>
          <Route path="/workgroups/:id" element={<WorkgroupPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('workgroup-page')).toBeInTheDocument();
  });
});
