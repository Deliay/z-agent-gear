import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import PersonalAccessTokenSection from '../PersonalAccessTokenSection';
import type {
  PersonalAccessTokenData,
  WorkspaceData,
  WorkspaceTenantData,
} from '@/graphql/types';
import { resetWorkspaceStore, selectWorkspace, syncWorkspaceContext } from '@/stores/workspace';

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const name = doc?.definitions?.[0]?.name?.value;
    if (name === 'CreatePersonalAccessToken') return [mocks.createToken, { loading: false }];
    if (name === 'RevokePersonalAccessToken') return [mocks.revokeToken, { loading: false }];
    return [vi.fn(), { loading: false }];
  },
}));

vi.mock('@/stores/settingsOverview', () => ({
  useSettingsOverview: () => mocks.settings(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

const TENANT: WorkspaceTenantData = { id: 't1', name: '团队一', type: 'team', memberCount: 2 };

const WS_A: WorkspaceData = {
  id: 'ws-1',
  name: '项目 A',
  type: 'normal',
  tenant: TENANT,
  memberCount: 1,
  myRole: 'admin',
  readOnly: false,
  createdAt: '',
};

const WS_OTHER_TENANT: WorkspaceData = {
  id: 'ws-x',
  name: '其它租户项目',
  type: 'normal',
  tenant: { ...TENANT, id: 't2', name: '团队二' },
  memberCount: 1,
  myRole: 'admin',
  readOnly: false,
  createdAt: '',
};

function makeToken(overrides: Partial<PersonalAccessTokenData> = {}): PersonalAccessTokenData {
  return {
    id: 'pat-1',
    name: 'Claude Code',
    tokenPrefix: 'zag_pat_1_abcd1234',
    workspaceIds: ['ws-1'],
    scopes: ['SESSIONS_READ', 'WORKFLOWS_READ'],
    status: 'ACTIVE',
    expiresAt: '2026-12-31T23:59:59.000Z',
    revokedAt: null,
    lastUsedAt: null,
    createdAt: '2026-12-10T08:00:00.000Z',
    ...overrides,
  };
}

const ACTIVE = makeToken();
const DISPATCH = makeToken({
  id: 'pat-2',
  name: 'Cursor',
  tokenPrefix: 'zag_pat_1_efgh5678',
  scopes: ['SESSIONS_READ', 'SESSIONS_WRITE', 'WORKFLOWS_READ', 'WORKFLOWS_TRIGGER'],
  status: 'EXPIRED',
  lastUsedAt: '2026-12-11T09:30:00.000Z',
});
const REVOKED = makeToken({
  id: 'pat-3',
  name: 'Codex',
  status: 'REVOKED',
  revokedAt: '2026-12-12T00:00:00.000Z',
});

function mockSettings(tokens: PersonalAccessTokenData[] = [ACTIVE, DISPATCH, REVOKED], extra = {}) {
  mocks.settings.mockReturnValue({
    data: { personalAccessTokens: tokens },
    loading: false,
    error: undefined,
    refetch: vi.fn(),
    ...extra,
  });
}

describe('T-WEBPAT2~5 访问令牌设置分区', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetWorkspaceStore();
    syncWorkspaceContext({
      workspaces: [WS_A, WS_OTHER_TENANT],
      tenants: [
        { tenant: TENANT, role: 'admin' },
        { tenant: WS_OTHER_TENANT.tenant, role: 'admin' },
      ],
      userId: 'u1',
    });
    selectWorkspace(WS_A.id);
    mockSettings();
    mocks.revokeToken.mockResolvedValue({
      data: { revokePersonalAccessToken: makeToken({ status: 'REVOKED' }) },
    });
    mocks.createToken.mockResolvedValue({
      data: {
        createPersonalAccessToken: {
          rawToken: 'zag_pat_1_rawsecretvalue',
          token: makeToken(),
        },
      },
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it('列表展示名称、前缀、状态、权限、工作区与时间，且不出现令牌原文', () => {
    render(<PersonalAccessTokenSection />);

    expect(screen.getByRole('heading', { name: '访问令牌' })).toBeInTheDocument();

    const activeRow = screen.getByTestId('pat-item-pat-1');
    expect(activeRow).toHaveTextContent('Claude Code');
    expect(activeRow).toHaveTextContent('zag_pat_1_abcd1234…');
    expect(activeRow).toHaveTextContent('有效');
    expect(activeRow).toHaveTextContent('查看');
    expect(activeRow).toHaveTextContent('项目 A');
    expect(activeRow).toHaveTextContent('从未使用');
    expect(activeRow).not.toHaveTextContent(/rawsecret/);

    const expiredRow = screen.getByTestId('pat-item-pat-2');
    expect(expiredRow).toHaveTextContent('已过期');
    expect(expiredRow).toHaveTextContent('调度');
    expect(expiredRow).not.toHaveTextContent('从未使用');

    const revokedRow = screen.getByTestId('pat-item-pat-3');
    expect(revokedRow).toHaveTextContent('已撤销');
    expect(within(revokedRow).queryByRole('button', { name: /撤销/ })).not.toBeInTheDocument();
    expect(within(revokedRow).queryByRole('button', { name: /接入配置/ })).not.toBeInTheDocument();
  });

  it('空态与内联错误重试', () => {
    mockSettings([]);
    const { unmount } = render(<PersonalAccessTokenSection />);
    expect(
      screen.getByText('暂无访问令牌，创建后即可在本地 MCP 客户端接入'),
    ).toBeInTheDocument();
    unmount();

    const refetch = vi.fn();
    mocks.settings.mockReturnValue({ data: null, loading: false, error: new Error('boom'), refetch });
    render(<PersonalAccessTokenSection />);
    expect(screen.getByRole('alert')).toHaveTextContent('访问令牌加载失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('撤销二次确认后调用 mutation 并即时置「已撤销」', async () => {
    render(<PersonalAccessTokenSection />);

    fireEvent.click(screen.getByRole('button', { name: '撤销 Claude Code' }));
    const confirm = await screen.findByRole('dialog');
    expect(within(confirm).getByText('撤销访问令牌')).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole('button', { name: '撤销令牌' }));

    await waitFor(() =>
      expect(mocks.revokeToken).toHaveBeenCalledWith({ variables: { id: 'pat-1' } }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('pat-item-pat-1')).toHaveTextContent('已撤销'),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith('令牌已撤销');
  });

  it('创建成功后一次性展示原文，关闭后不可恢复，仅保留前缀预览', async () => {
    render(<PersonalAccessTokenSection />);

    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));
    const createDialog = await screen.findByRole('dialog');
    fireEvent.change(within(createDialog).getByLabelText('名称'), {
      target: { value: 'Claude Code' },
    });
    fireEvent.click(within(createDialog).getByRole('checkbox', { name: '项目 A' }));
    fireEvent.click(within(createDialog).getByRole('button', { name: '创建令牌' }));

    await waitFor(() =>
      expect(screen.getByTestId('pat-raw-token')).toHaveTextContent('zag_pat_1_rawsecretvalue'),
    );
    expect(screen.getByText(/仅此一次展示/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    await waitFor(() => expect(screen.queryByTestId('pat-raw-token')).not.toBeInTheDocument());
    expect(screen.queryByText('zag_pat_1_rawsecretvalue')).not.toBeInTheDocument();
    expect(screen.getByTestId('pat-item-pat-1')).toHaveTextContent('zag_pat_1_abcd1234…');
  });

  it('创建弹窗工作区选项仅含当前租户', async () => {
    render(<PersonalAccessTokenSection />);
    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: '项目 A' })).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('checkbox', { name: '其它租户项目' }),
    ).not.toBeInTheDocument();
  });

  it('行内「接入配置」打开通用 MCP 配置片段弹窗', async () => {
    render(<PersonalAccessTokenSection />);

    fireEvent.click(screen.getByRole('button', { name: '接入配置 Claude Code' }));

    expect(await screen.findByRole('heading', { name: 'MCP 接入配置' })).toBeInTheDocument();
    expect(screen.getByTestId('mcp-config-snippet')).toHaveTextContent('Bearer <你的令牌>');
  });

  it('撤销失败走 Toast 且不残留确认弹窗', async () => {
    mocks.revokeToken.mockRejectedValueOnce(new Error('personal access token not found'));
    render(<PersonalAccessTokenSection />);

    fireEvent.click(screen.getByRole('button', { name: '撤销 Claude Code' }));
    const confirm = await screen.findByRole('dialog');
    fireEvent.click(within(confirm).getByRole('button', { name: '撤销令牌' }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('访问令牌不存在或已被删除'),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('从一次性原文弹窗点「接入配置」保留 rawToken，关闭引导后仍可复制', async () => {
    render(<PersonalAccessTokenSection />);

    fireEvent.click(screen.getByRole('button', { name: '创建令牌' }));
    const createDialog = await screen.findByRole('dialog');
    fireEvent.change(within(createDialog).getByLabelText('名称'), {
      target: { value: 'Claude Code' },
    });
    fireEvent.click(within(createDialog).getByRole('checkbox', { name: '项目 A' }));
    fireEvent.click(within(createDialog).getByRole('button', { name: '创建令牌' }));

    await waitFor(() =>
      expect(screen.getByTestId('pat-raw-token')).toHaveTextContent('zag_pat_1_rawsecretvalue'),
    );

    fireEvent.click(screen.getByRole('button', { name: '接入配置' }));
    const guide = await screen.findByTestId('mcp-access-guide');
    // reveal 与 rawToken 均未被丢弃
    expect(screen.getByTestId('pat-reveal-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('pat-raw-token')).toHaveTextContent('zag_pat_1_rawsecretvalue');

    fireEvent.click(within(guide).getAllByRole('button', { name: '关闭' })[0]);
    await waitFor(() => expect(screen.queryByTestId('mcp-access-guide')).not.toBeInTheDocument());
    expect(screen.getByTestId('pat-reveal-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '复制令牌' }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('zag_pat_1_rawsecretvalue'),
    );
  });

  it('无当前工作区时禁用创建且不展示跨租户工作区', () => {
    resetWorkspaceStore();
    render(<PersonalAccessTokenSection />);

    expect(screen.getByRole('button', { name: '创建令牌' })).toBeDisabled();
    expect(screen.getByText('请先选择有权限的工作区')).toBeInTheDocument();
  });
});
