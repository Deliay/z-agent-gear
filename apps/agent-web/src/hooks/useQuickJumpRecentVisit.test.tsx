import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useQuickJumpRecentVisit } from './useQuickJumpRecentVisit';
import {
  readRecentVisits,
  quickJumpRecentsKey,
} from '../lib/quick-jump-recents';
import {
  resetWorkspaceStore,
  selectWorkspace,
  syncWorkspaceContext,
} from '../stores/workspace';
import type { WorkspaceData } from '../graphql/types';

const workspace = (id: string): WorkspaceData => ({
  id,
  name: id,
  type: 'normal',
  tenant: { id: 't1', name: 'T', type: 'team', memberCount: 2 },
  memberCount: 2,
  myRole: 'admin',
  readOnly: false,
  createdAt: '',
});

describe('useQuickJumpRecentVisit（P1-13 路由补记）', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkspaceStore();
    window.history.replaceState({}, '', '/sessions/s1');
    syncWorkspaceContext({
      userId: 'u1',
      workspaces: [workspace('w1'), workspace('w2')],
      tenants: [{ tenant: { id: 't1', name: 'T', type: 'team', memberCount: 2 }, role: 'admin' }],
    });
    selectWorkspace('w1');
  });

  it('已知标题按用户+工作区补记并取当前 pathname 路由；未知标题/空标题不记录', async () => {
    const { rerender } = renderHook(
      ({ title }: { title?: string | null }) =>
        useQuickJumpRecentVisit(
          { kind: 'SESSION', id: 's1', title, subtitle: '主机 A' },
          { userId: 'u1' },
        ),
      { initialProps: { title: '   ' } },
    );
    await waitFor(() => expect(localStorage.getItem(quickJumpRecentsKey('u1', 'w1'))).toBeNull());
    expect(readRecentVisits('u1', 'w1')).toEqual([]);

    rerender({ title: '会话标题' });
    await waitFor(() => expect(readRecentVisits('u1', 'w1')).toHaveLength(1));
    expect(readRecentVisits('u1', 'w1')[0]).toMatchObject({
      kind: 'SESSION',
      id: 's1',
      title: '会话标题',
      subtitle: '主机 A',
      route: '/sessions/s1',
    });
    expect(readRecentVisits('u1', 'w2')).toEqual([]);
  });

  it('切换工作区后写入隔离 key，不污染旧工作区最近访问', async () => {
    window.history.replaceState({}, '', '/workflows/w1');
    const { rerender } = renderHook(
      ({ id, title }: { id: string; title: string }) =>
        useQuickJumpRecentVisit(
          { kind: 'WORKFLOW_INSTANCE', id, title, route: '/workflows/w1' },
          { userId: 'u1' },
        ),
      { initialProps: { id: 'w1', title: '工作流一' } },
    );
    await waitFor(() => expect(readRecentVisits('u1', 'w1')[0]?.title).toBe('工作流一'));
    selectWorkspace('w2');
    rerender({ id: 'w2', title: '工作流二' });
    await waitFor(() => expect(readRecentVisits('u1', 'w2')[0]?.title).toBe('工作流二'));
    expect(readRecentVisits('u1', 'w1').map((item) => item.id)).toEqual(['w1']);
  });

  it('未知 kind/非法 route 不写入；无用户/无工作区不写入', async () => {
    window.history.replaceState({}, '', '/sessions/s1');
    renderHook(() =>
      useQuickJumpRecentVisit(
        { kind: 'SESSION', id: 'bad', title: '坏路由', route: 'https://evil.example' },
        { userId: 'u1' },
      ),
    );
    await waitFor(() => expect(readRecentVisits('u1', 'w1')).toEqual([]));
    localStorage.removeItem('auth_user');
    renderHook(() =>
      useQuickJumpRecentVisit({ kind: 'SESSION', id: 's2', title: '无用户' }),
    );
    await waitFor(() => expect(readRecentVisits('u1', 'w1')).toEqual([]));
  });
});
