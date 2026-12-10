import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CreatePersonalAccessTokenDialog from '../CreatePersonalAccessTokenDialog';
import type { WorkspaceData, WorkspaceTenantData } from '@/graphql/types';

const mocks = vi.hoisted(() => ({
  createToken: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [mocks.createToken, { loading: false }],
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

const TENANT: WorkspaceTenantData = { id: 't1', name: '团队一', type: 'team', memberCount: 2 };

function makeWorkspace(id: string, name: string): WorkspaceData {
  return {
    id,
    name,
    type: 'normal',
    tenant: TENANT,
    memberCount: 1,
    myRole: 'admin',
    readOnly: false,
    createdAt: '',
  };
}

const WORKSPACES = [makeWorkspace('ws-1', '项目 A'), makeWorkspace('ws-2', '项目 B')];

function renderDialog(onCreated = vi.fn()) {
  render(
    <CreatePersonalAccessTokenDialog
      open
      onOpenChange={vi.fn()}
      workspaces={WORKSPACES}
      onCreated={onCreated}
    />,
  );
  return onCreated;
}

describe('T-WEBPAT6 创建令牌弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createToken.mockResolvedValue({
      data: {
        createPersonalAccessToken: {
          rawToken: 'zag_pat_1_rawsecret',
          token: {
            id: 'pat-1',
            name: 'Claude Code',
            tokenPrefix: 'zag_pat_1_abcd1234',
            workspaceIds: ['ws-1'],
            scopes: ['SESSIONS_READ', 'WORKFLOWS_READ'],
            status: 'ACTIVE',
            expiresAt: '2026-12-17T08:00:00.000Z',
            revokedAt: null,
            lastUsedAt: null,
            createdAt: '2026-12-10T08:00:00.000Z',
          },
        },
      },
    });
  });

  it('展示工作区多选与授权摘要，默认最小权限「查看」', () => {
    renderDialog();
    expect(screen.getByRole('heading', { name: '创建访问令牌' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '项目 A' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '项目 B' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /查看/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('pat-authorization-summary')).toHaveTextContent('权限范围：查看');
    expect(screen.getByTestId('pat-authorization-summary')).toHaveTextContent('允许工作区：未选择');
  });

  it('提交 payload 逐字：名称 trim、工作区 allowlist、调度 scope 全集、7 天到期', async () => {
    const onCreated = renderDialog();
    const before = Date.now();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '  Claude Code  ' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '项目 A' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '项目 B' }));
    fireEvent.click(screen.getByRole('radio', { name: /调度/ }));
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));

    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(1));
    const { input } = (mocks.createToken.mock.calls[0][0] as { variables: { input: { name: string; workspaceIds: string[]; scopes: string[]; expiresAt: string } } }).variables as {
      input: { name: string; workspaceIds: string[]; scopes: string[]; expiresAt: string };
    };
    expect(input.name).toBe('Claude Code');
    expect(input.workspaceIds).toEqual(['ws-1', 'ws-2']);
    expect(input.scopes).toEqual([
      'SESSIONS_READ',
      'SESSIONS_WRITE',
      'WORKFLOWS_READ',
      'WORKFLOWS_TRIGGER',
      'WORKGROUPS_DISPATCH',
    ]);
    const expires = new Date(input.expiresAt).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60 * 1000 - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 7 * 24 * 60 * 60 * 1000 + 1000);

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({ rawToken: 'zag_pat_1_rawsecret' }),
    ));
    expect(mocks.toastSuccess).toHaveBeenCalledWith('令牌已创建');
  });

  it('30/90 天与自定义日期四态生效，自定义按当日 23:59:59', async () => {
    renderDialog();
    const select = screen.getByLabelText('有效期');

    fireEvent.change(select, { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'T' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '项目 A' }));
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));

    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(1));
    const first = (mocks.createToken.mock.calls[0][0] as { variables: { input: { expiresAt: string } } }).variables;
    const firstDays = (new Date(first.input.expiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(firstDays).toBeGreaterThan(29.9);
    expect(firstDays).toBeLessThan(30.1);

    mocks.createToken.mockClear();
    fireEvent.change(select, { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('自定义到期日期'), { target: { value: '2027-01-15' } });
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));

    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(1));
    const second = (mocks.createToken.mock.calls[0][0] as { variables: { input: { expiresAt: string } } }).variables;
    expect(second.input.expiresAt).toBe(new Date(2027, 0, 15, 23, 59, 59).toISOString());
  });

  it('未选工作区 / 名称非法 / 自定义日期过期时本地拦截且不发请求', () => {
    renderDialog();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'Claude' } });
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));
    expect(screen.getByRole('alert')).toHaveTextContent('请至少选择一个工作区');

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '项目 A' }));
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));
    expect(screen.getByRole('alert')).toHaveTextContent('令牌名称需为 1-64 个字符');

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('有效期'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('自定义到期日期'), { target: { value: '2020-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));
    expect(screen.getByRole('alert')).toHaveTextContent('到期时间必须晚于当前时间');

    expect(mocks.createToken).not.toHaveBeenCalled();
  });

  it('服务端错误按契约白名单映射为中文并保持弹窗打开', async () => {
    mocks.createToken.mockRejectedValueOnce(new Error('at least one workspace is required'));
    renderDialog();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'Claude' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '项目 A' }));
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('请至少选择一个工作区');
    expect(screen.getByRole('heading', { name: '创建访问令牌' })).toBeInTheDocument();
  });

  it('T-WEBPAT6 权限预设支持方向键切换（roving tabindex）', () => {
    renderDialog();
    const readRadio = screen.getByRole('radio', { name: /查看/ });
    expect(readRadio).toHaveAttribute('tabindex', '0');
    readRadio.focus();

    fireEvent.keyDown(readRadio, { key: 'ArrowDown' });

    const dispatchRadio = screen.getByRole('radio', { name: /调度/ });
    expect(dispatchRadio).toHaveAttribute('aria-checked', 'true');
    expect(dispatchRadio).toHaveAttribute('tabindex', '0');
    expect(readRadio).toHaveAttribute('tabindex', '-1');
  });
});
