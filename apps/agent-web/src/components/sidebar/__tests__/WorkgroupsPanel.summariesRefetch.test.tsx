import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { MockLink } from '@apollo/client/testing';
import {
  CREATE_WORKGROUP,
  DELETE_WORKGROUP,
  GET_WORKGROUP_SUMMARIES,
} from '@/graphql/workgroup';

const { default: WorkgroupsPanel } = await import('../WorkgroupsPanel');

/**
 * T-WGSTB-WEB4/WEB5（真实 Apollo 行为）：
 * 用 MockLink + 计数 ApolloLink 验证 DocumentNode 形式 `refetchQueries`
 * 真正触发「活跃段 + 已展开归档段」请求，而不是只断言配置常量。
 */

interface Counters {
  active: number;
  archived: number;
  fullList: number;
}

function createClient(counters: Counters) {
  const summary = (id: string, name: string, status: 'ACTIVE' | 'ARCHIVED') => ({
    __typename: 'WorkgroupSummary',
    id,
    name,
    status,
    createdAt: '2026-12-13T00:00:00.000Z',
    unreadForHuman: 0,
    memberCount: 1,
  });

  const counterLink = new ApolloLink((operation, forward) => {
    if (operation.operationName === 'GetWorkgroupSummaries') {
      const archived = (operation.variables as { archived?: boolean }).archived;
      if (archived === true) counters.archived += 1;
      else counters.active += 1;
    }
    if (operation.operationName === 'GetWorkgroups') counters.fullList += 1;
    return forward(operation);
  });

  const activeSummary = summary('wg-active', '活跃组', 'ACTIVE');
  const archivedSummary = summary('wg-archived', '已归档组', 'ARCHIVED');

  const repeated = <T,>(value: T, count = 8) => Array.from({ length: count }, () => value);

  const mockLink = new MockLink([
    ...repeated({
      request: { query: GET_WORKGROUP_SUMMARIES, variables: { archived: false } },
      result: { data: { workgroupSummaries: [activeSummary] } },
    }),
    ...repeated({
      request: { query: GET_WORKGROUP_SUMMARIES, variables: { archived: true } },
      result: { data: { workgroupSummaries: [archivedSummary] } },
    }),
    ...repeated({
      request: { query: DELETE_WORKGROUP, variables: { id: 'wg-active' } },
      result: { data: { deleteWorkgroup: true } },
    }),
    ...repeated({
      request: {
        query: CREATE_WORKGROUP,
        variables: {
          input: {
            name: '新建组',
            goal: '验证摘要刷新',
            controllerId: 'c-1',
            acpServerType: 'opencode',
            controllerWorkspaceId: 'ws-1',
            modeId: null,
            modelId: null,
            worktreeMode: 'PER_MEMBER',
          },
        },
      },
      result: {
        data: {
          createWorkgroup: {
            __typename: 'Workgroup',
            id: 'wg-new',
            name: '新建组',
            status: 'ACTIVE',
            controllerId: 'c-1',
            workspaceId: 'ws-1',
            worktreeMode: 'PER_MEMBER',
            initNewWorktree: true,
            worktreePath: null,
            worktreeBranch: null,
            worktreeCleanupState: 'NONE',
            worktreeCleanupError: null,
            worktreeCleanupAttemptedAt: null,
            worktreeRemovedAt: null,
            createdAt: '2026-12-13T00:00:00.000Z',
            unreadForHuman: 0,
            members: [],
            messages: [],
          },
        },
      },
    }),
  ]);

  const client = new ApolloClient({
    link: counterLink.concat(mockLink),
    cache: new InMemoryCache(),
  });

  return client;
}

function renderPanel(client: ApolloClient) {
  return render(
    <ApolloProvider client={client}>
      <MemoryRouter initialEntries={['/workgroups/wg-active']}>
        <WorkgroupsPanel />
      </MemoryRouter>
    </ApolloProvider>,
  );
}

function archivedToggle() {
  return screen.getByRole('button', { name: /已归档/ });
}

async function waitForActive() {
  await waitFor(() => expect(screen.getByText('活跃组')).toBeInTheDocument(), {
    timeout: 5000,
  });
}

describe('WorkgroupsPanel 主动刷新真实请求（T-WGSTB-WEB4）', () => {
  it('refetchQueries(include) 刷新活跃段与已展开的归档段，未展开归档段不请求', async () => {
    const counters: Counters = { active: 0, archived: 0, fullList: 0 };
    const client = createClient(counters);
    const view = renderPanel(client);

    await waitForActive();
    expect(counters).toEqual({ active: 1, archived: 0, fullList: 0 });

    fireEvent.click(archivedToggle());
    await waitFor(
      () => expect(screen.getByTestId('sidebar-archived-workgroup-list')).toBeInTheDocument(),
      { timeout: 5000 },
    );
    expect(counters).toEqual({ active: 1, archived: 1, fullList: 0 });

    // 收起后查询保持挂载：仍属于「已展开过」的归档段，刷新必须命中
    fireEvent.click(archivedToggle());
    expect(screen.queryByTestId('sidebar-archived-workgroup-list')).not.toBeInTheDocument();

    await client.refetchQueries({ include: [GET_WORKGROUP_SUMMARIES] });

    await waitFor(() => expect(counters.active).toBe(2), { timeout: 5000 });
    await waitFor(() => expect(counters.archived).toBe(2), { timeout: 5000 });
    expect(counters.fullList).toBe(0);

    view.unmount();
  });

  it('从未展开归档段时只刷新活跃段，不产生归档请求', async () => {
    const counters: Counters = { active: 0, archived: 0, fullList: 0 };
    const client = createClient(counters);
    const view = renderPanel(client);

    await waitForActive();
    expect(counters).toEqual({ active: 1, archived: 0, fullList: 0 });

    await client.refetchQueries({ include: [GET_WORKGROUP_SUMMARIES] });

    await waitFor(() => expect(counters.active).toBe(2), { timeout: 5000 });
    expect(counters.archived).toBe(0);
    expect(counters.fullList).toBe(0);

    view.unmount();
  });

  it('删除链路以同一 DocumentNode 配置触发真实摘要请求，且不请求全量列表', async () => {
    const counters: Counters = { active: 0, archived: 0, fullList: 0 };
    const client = createClient(counters);
    const view = renderPanel(client);

    await waitForActive();
    expect(counters.active).toBe(1);

    await client.mutate({
      mutation: DELETE_WORKGROUP,
      variables: { id: 'wg-active' },
      refetchQueries: [GET_WORKGROUP_SUMMARIES],
    });
    await waitFor(() => expect(counters.active).toBe(2), { timeout: 5000 });
    expect(counters.archived).toBe(0);
    expect(counters.fullList).toBe(0);

    view.unmount();
  }, 15000);

  it('新建链路以同一 DocumentNode 配置触发真实摘要请求，且不请求全量列表', async () => {
    const counters: Counters = { active: 0, archived: 0, fullList: 0 };
    const client = createClient(counters);
    const view = renderPanel(client);

    await waitForActive();
    expect(counters.active).toBe(1);

    await client.mutate({
      mutation: CREATE_WORKGROUP,
      variables: {
        input: {
          name: '新建组',
          goal: '验证摘要刷新',
          controllerId: 'c-1',
          acpServerType: 'opencode',
          controllerWorkspaceId: 'ws-1',
          modeId: null,
          modelId: null,
          worktreeMode: 'PER_MEMBER',
        },
      },
      refetchQueries: [GET_WORKGROUP_SUMMARIES],
    });
    await waitFor(() => expect(counters.active).toBe(2), { timeout: 5000 });
    // 归档段未展开 → 始终不请求；全量 workgroups 查询从未发生
    expect(counters.archived).toBe(0);
    expect(counters.fullList).toBe(0);

    view.unmount();
  }, 15000);
});
