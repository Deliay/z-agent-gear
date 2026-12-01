import { describe, it, expect, afterEach } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import TenantMembersPage from './TenantMembersPage';
import { GET_TENANT_MEMBERS, SEARCH_ACCOUNTS } from '@/graphql/queries';
import { ADD_TENANT_MEMBER, REMOVE_TENANT_MEMBER } from '@/graphql/mutations';
import { resetWorkspaceStore, syncWorkspaceContext } from '@/stores/workspace';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

const TEAM_TENANT = {
  id: 'tenant-team-1',
  name: '核心研发团队',
  type: 'team' as const,
  memberCount: 2,
};

function seedTeamAdminWorkspace() {
  syncWorkspaceContext({
    userId: 'u-admin',
    workspaces: [
      {
        id: 'ws-1',
        name: '团队全局',
        type: 'global',
        myRole: 'admin',
        readOnly: false,
        memberCount: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        tenant: TEAM_TENANT,
      },
    ],
    tenants: [
      {
        role: 'admin',
        tenant: TEAM_TENANT,
      },
    ],
  });
}

describe('TenantMembersPage (real Chromium browser)', () => {
  afterEach(() => {
    resetWorkspaceStore();
  });

  it('Mock 数据下完成成员列表渲染、搜索并添加成员，且在桌面/移动端无横向溢出', async () => {
    await setViewport('DESKTOP');
    seedTeamAdminWorkspace();

    const initialMembers = [
      {
        id: 'u-admin',
        username: 'alice',
        name: 'Alice',
        role: 'admin',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'u-dev',
        username: 'bob',
        name: 'Bob',
        role: 'developer',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ];
    const updatedMembers = [
      ...initialMembers,
      {
        id: 'u-new',
        username: 'charlie',
        name: 'Charlie',
        role: 'developer',
        createdAt: '2026-01-03T00:00:00.000Z',
      },
    ];

    const screen = await renderWithProviders(
      <Routes>
        <Route path="/tenants/:tenantId/members" element={<TenantMembersPage />} />
      </Routes>,
      {
        initialEntries: ['/tenants/tenant-team-1/members'],
        mocks: [
          {
            request: {
              query: GET_TENANT_MEMBERS,
              variables: { tenantId: 'tenant-team-1' },
            },
            result: { data: { tenantMembers: initialMembers } },
          },
          {
            request: {
              query: SEARCH_ACCOUNTS,
              variables: { keyword: 'charlie' },
            },
            result: {
              data: {
                searchAccounts: [
                  { userId: 'u-new', username: 'charlie', name: 'Charlie' },
                ],
              },
            },
          },
          {
            request: {
              query: ADD_TENANT_MEMBER,
              variables: {
                tenantId: 'tenant-team-1',
                username: 'charlie',
                role: 'developer',
              },
            },
            result: {
              data: {
                addTenantMember: {
                  id: 'u-new',
                  username: 'charlie',
                  name: 'Charlie',
                  role: 'developer',
                  createdAt: '2026-01-03T00:00:00.000Z',
                },
              },
            },
          },
          {
            request: {
              query: GET_TENANT_MEMBERS,
              variables: { tenantId: 'tenant-team-1' },
            },
            result: { data: { tenantMembers: updatedMembers } },
          },
        ],
      },
    );

    await expect.element(screen.getByTestId('tenant-member-row-u-admin')).toBeVisible();
    await expect.element(screen.getByTestId('tenant-member-row-u-dev')).toBeVisible();
    expectNoHorizontalOverflow();

    // 搜索并添加新成员
    await screen.getByLabelText('搜索帐号').fill('charlie');
    await screen.getByRole('button', { name: '搜索' }).click();
    await expect.element(screen.getByText('@charlie')).toBeVisible();

    await screen.getByRole('button', { name: '添加' }).click();
    await expect.element(screen.getByTestId('tenant-member-row-u-new')).toBeVisible();

    // 切换至移动端验证布局无横向溢出
    await setViewport('MOBILE');
    expectNoHorizontalOverflow();
  });

  it('移除最后一名管理员时通过 ConfirmDialog 确认并展示中文业务错误告警', async () => {
    await setViewport('DESKTOP');
    seedTeamAdminWorkspace();

    const screen = await renderWithProviders(
      <Routes>
        <Route path="/tenants/:tenantId/members" element={<TenantMembersPage />} />
      </Routes>,
      {
        initialEntries: ['/tenants/tenant-team-1/members'],
        mocks: [
          {
            request: {
              query: GET_TENANT_MEMBERS,
              variables: { tenantId: 'tenant-team-1' },
            },
            result: {
              data: {
                tenantMembers: [
                  {
                    id: 'u-admin',
                    username: 'alice',
                    name: 'Alice',
                    role: 'admin',
                    createdAt: '2026-01-01T00:00:00.000Z',
                  },
                ],
              },
            },
          },
          {
            request: {
              query: REMOVE_TENANT_MEMBER,
              variables: { tenantId: 'tenant-team-1', userId: 'u-admin' },
            },
            error: new Error('last admin cannot be removed'),
          },
        ],
      },
    );

    const row = screen.getByTestId('tenant-member-row-u-admin');
    await expect.element(row).toBeVisible();
    await row.getByRole('button', { name: '移除' }).click();

    // ConfirmDialog 真实弹出并确认移除
    const dialog = screen.getByRole('dialog');
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '移除' }).click();

    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('至少保留一名管理员，不能移除最后一名管理员');
  });
});
