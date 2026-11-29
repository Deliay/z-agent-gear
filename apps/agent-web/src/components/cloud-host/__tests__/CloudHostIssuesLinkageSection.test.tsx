import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: () => h.useQuery(),
  useMutation: () => [h.remove],
}));

import CloudHostIssuesLinkageSection from '../CloudHostIssuesLinkageSection';

const linkages = [
  {
    id: 'link-1',
    controllerId: 'ctrl-1',
    controllerWorkspaceId: null,
    configuredWorkflowId: 'wf-1',
    configuredWorkflowName: '开发流程',
    labelName: 'start-开发',
    repoFullNames: ['a/b', 'c/d'],
    createdAt: '',
    updatedAt: '',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.useQuery.mockReturnValue({
    data: { cloudHostIssuesLinkages: linkages },
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  });
  h.remove.mockResolvedValue({ data: { deleteCloudHostIssuesLinkage: true } });
});

describe('CloudHostIssuesLinkageSection', () => {
  it('展示工作流名、标签与仓库 chips', () => {
    render(<CloudHostIssuesLinkageSection controllerId="ctrl-1" />);
    expect(screen.getByText('开发流程')).toBeInTheDocument();
    expect(screen.getByText('start-开发')).toBeInTheDocument();
    expect(screen.getByText('a/b')).toBeInTheDocument();
    expect(screen.getByText('c/d')).toBeInTheDocument();
  });

  it('删除需二次确认后调用 mutation', async () => {
    render(<CloudHostIssuesLinkageSection controllerId="ctrl-1" />);
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.getByText(/确认删除？/)).toBeInTheDocument();
    // 云电脑：仅解除触发关系，标签保留
    expect(screen.getByText('删除后该配置不再触发，仓库标签保留，确认删除？')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认删除 start-开发' }));
    await waitFor(() => {
      expect(h.remove).toHaveBeenCalledWith({ variables: { id: 'link-1' } });
    });
  });

  it('T-LIL-WEB4 本地删除确认文案：同步清理仓库标签', () => {
    render(<CloudHostIssuesLinkageSection controllerId="ctrl-1" controllerType="local" />);
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.getByText('删除后将同步清理仓库标签，确认删除？')).toBeInTheDocument();
  });

  it('空列表展示引导文案', () => {
    h.useQuery.mockReturnValue({
      data: { cloudHostIssuesLinkages: [] },
      loading: false,
      refetch: vi.fn(),
    });
    render(<CloudHostIssuesLinkageSection controllerId="ctrl-1" />);
    expect(screen.getByText('暂无 Issue 联动配置。')).toBeInTheDocument();
  });

  it('T-LIL-WEB1 本地控制器列表展示绑定项目工作区', () => {
    h.useQuery.mockReturnValue({
      data: {
        cloudHostIssuesLinkages: [
          { ...linkages[0], controllerWorkspaceId: 'ws-1' },
        ],
        controllerWorkspaces: [],
      },
      loading: false,
      refetch: vi.fn(),
    });
    render(<CloudHostIssuesLinkageSection controllerId="ctrl-1" controllerType="local" />);
    expect(screen.getByText(/项目工作区：ws-1/)).toBeInTheDocument();
  });
});
