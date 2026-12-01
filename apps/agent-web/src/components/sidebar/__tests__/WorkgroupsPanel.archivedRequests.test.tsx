import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { MockLink } from '@apollo/client/testing';
import { GET_WORKGROUPS } from '@/graphql/workgroup';

const { default: WorkgroupsPanel } = await import('../WorkgroupsPanel');

function member(typename: string, id: string, slug: string, kind: string) {
  return {
    __typename: typename,
    id,
    slug,
    kind,
    subject: slug,
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: null,
    agentConfig: null,
    createdAt: '2026-11-30T00:00:00.000Z',
    destroyedAt: null,
  };
}

function workgroup(overrides: Record<string, unknown>) {
  return {
    __typename: 'Workgroup',
    id: 'wg-1',
    name: 'Alpha',
    status: 'ACTIVE',
    controllerId: 'c-1',
    workspaceId: 'w-1',
    createdAt: '2026-11-30T00:00:00.000Z',
    unreadForHuman: 0,
    members: [member('WorkgroupMember', 'm-1', 'orchestrator', 'ORCHESTRATOR')],
    messages: [],
    ...overrides,
  };
}

/**
 * 用真实 Apollo（MockLink）渲染，统计发往 `workgroups(archived:true)` 的网络请求次数。
 * 覆盖 PRD §4.1 / 前端方案 §3.1 第 2 条「展开后收起再展开不重复请求」。
 */
function createClient(archivedRequests: boolean[]) {
  const active = workgroup({ id: 'wg-active', name: '活跃组' });
  const archived = workgroup({
    id: 'wg-archived',
    name: '已归档组',
    status: 'ARCHIVED',
  });

  const counterLink = new ApolloLink((operation, forward) => {
    if ((operation.variables as { archived?: boolean }).archived === true) {
      archivedRequests.push(true);
    }
    return forward(operation);
  });

  const mockLink = new MockLink([
    { request: { query: GET_WORKGROUPS, variables: { archived: false } }, result: { data: { workgroups: [active] } } },
    { request: { query: GET_WORKGROUPS, variables: { archived: true } }, result: { data: { workgroups: [archived] } } },
    { request: { query: GET_WORKGROUPS, variables: { archived: true } }, result: { data: { workgroups: [archived] } } },
    { request: { query: GET_WORKGROUPS, variables: { archived: true } }, result: { data: { workgroups: [archived] } } },
  ]);

  return new ApolloClient({
    link: counterLink.concat(mockLink),
    cache: new InMemoryCache(),
  });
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

describe('WorkgroupsPanel 已归档请求次数守卫（T-WGAR-WEB4）', () => {
  it('首屏不请求归档；展开 1 次；收起再展开不重复请求', async () => {
    const archivedRequests: boolean[] = [];
    const client = createClient(archivedRequests);

    renderPanel(client);

    // 首屏：只请求活跃列表
    await waitFor(() => expect(screen.getByText('活跃组')).toBeInTheDocument());
    expect(archivedRequests).toHaveLength(0);

    // 首次展开：1 次归档请求
    fireEvent.click(archivedToggle());
    await waitFor(() =>
      expect(screen.getByTestId('sidebar-archived-workgroup-list')).toBeInTheDocument(),
    );
    expect(archivedRequests).toHaveLength(1);

    // 收起：查询保持订阅，仅隐藏渲染，不发请求
    fireEvent.click(archivedToggle());
    expect(screen.queryByTestId('sidebar-archived-workgroup-list')).not.toBeInTheDocument();
    expect(archivedRequests).toHaveLength(1);

    // 再次展开：走 Apollo 缓存，不重复请求
    fireEvent.click(archivedToggle());
    await waitFor(() =>
      expect(screen.getByTestId('sidebar-archived-workgroup-list')).toBeInTheDocument(),
    );
    expect(archivedRequests).toHaveLength(1);

    await client.clearStore();
  });
});
