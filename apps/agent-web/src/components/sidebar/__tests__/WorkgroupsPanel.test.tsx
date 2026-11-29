import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({
    data: {
      workgroups: [
        {
          id: 'wg-1',
          name: 'Alpha',
          status: 'ACTIVE',
          controllerId: 'c-1',
          workspaceId: 'w-1',
          createdAt: '2026-11-29T00:00:00.000Z',
          unreadForHuman: 2,
          members: [
            { id: 'm1', slug: 'orchestrator', kind: 'ORCHESTRATOR' },
            { id: 'm2', slug: 'dev', kind: 'MEMBER' },
            { id: 'm3', slug: 'human', kind: 'HUMAN' },
          ],
          messages: [],
        },
      ],
    },
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
  useMutation: () => [vi.fn(), { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

const { default: WorkgroupsPanel } = await import('../WorkgroupsPanel');

describe('WorkgroupsPanel（T-WGOW2）', () => {
  it('提供新建入口、未读徽标，成员数排除 @人类', () => {
    render(
      <MemoryRouter>
        <WorkgroupsPanel />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText('新建工作组')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-unread-wg-1')).toHaveTextContent('2');
    expect(screen.getByText('2 名成员')).toBeInTheDocument();
  });
});
