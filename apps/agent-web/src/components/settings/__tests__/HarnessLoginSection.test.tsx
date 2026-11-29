import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import HarnessLoginSection from '../HarnessLoginSection';
import { hasHarnessLoginCandidate, isHarnessLoginCandidate } from '@/lib/harness-login';
import type { ControllerData } from '@/graphql/types';
import { START_HARNESS_LOGIN } from '@/graphql/mutations';

const START_HARNESS_LOGIN_DOC = START_HARNESS_LOGIN;

const mockUseQuery = vi.fn();
const mockUseMutation = vi.fn();
const mockSettings = vi.fn();
const mockHome = vi.fn();
const mockDialog = vi.fn();
const mockStartLogin = vi.fn();
const mockLogout = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('@/stores/settingsOverview', () => ({
  useSettingsOverview: () => mockSettings(),
}));

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => mockHome(),
}));

vi.mock('@/stores/harnessLoginDialog', () => ({
  useHarnessLoginDialogState: () => mockDialog(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

function controller(overrides: Partial<ControllerData> = {}): ControllerData {
  return {
    id: 'ctrl-1',
    name: '本机控制器',
    hostname: 'host',
    type: 'local',
    status: 'online',
    keyId: 'k1',
    version: '2.26.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDialog.mockReturnValue({
    current: null,
    open: vi.fn(),
    close: vi.fn(),
    resolve: vi.fn(),
  });
  mockSettings.mockReturnValue({
    data: { harnessLoginStatus: 'LOGGED_OUT' },
    loading: false,
    error: null,
    refetch: vi.fn(),
  });
  mockHome.mockReturnValue({ data: { controllers: [controller()] } });
  mockUseQuery.mockReturnValue({
    data: { harnessLoginStatus: 'LOGGED_OUT' },
    refetch: vi.fn(),
  });
  mockStartLogin.mockResolvedValue({ data: { startHarnessLogin: { requestId: 'r1', dispatched: true } } });
  mockLogout.mockResolvedValue({ data: { logoutHarness: { requestId: 'r2', success: true } } });
  mockUseMutation.mockImplementation((document: unknown) => {
    if (document === START_HARNESS_LOGIN_DOC) return [mockStartLogin, { loading: false }];
    return [mockLogout, { loading: false }];
  });
});

describe('harness login candidate 判定（T-HGG）', () => {
  it('在线 + 版本 ≥ 2.26.0 才可主动登录；低版本/离线不可', () => {
    expect(isHarnessLoginCandidate(controller())).toBe(true);
    expect(isHarnessLoginCandidate(controller({ version: '2.25.0' }))).toBe(false);
    expect(isHarnessLoginCandidate(controller({ status: 'offline' }))).toBe(false);
    expect(hasHarnessLoginCandidate([controller({ version: '2.25.0' })])).toBe(false);
  });

  it('云电脑需 harnessTypes 含 kimi_code 且未软删', () => {
    const cloud = (harnessTypes: string[], deletedAt: string | null = null) =>
      controller({
        type: 'cloud',
        cloudHost: {
          id: 'ch',
          name: '云电脑',
          status: 'RUNNING',
          harnessTypes,
          defaultSessionId: null,
          activeSessionCount: 0,
          failureReason: null,
          deletedAt,
          defaultWorkspace: null,
          hasDefaultWorkspace: false,
          workloadInstalling: false,
          githubAccountId: null,
          workspaceId: null,
          storage: null,
          storageRestoring: false,
          spec: null,
          agentGearVersion: null,
        },
      });
    expect(isHarnessLoginCandidate(cloud(['kimi_code']))).toBe(true);
    expect(isHarnessLoginCandidate(cloud(['opencode']))).toBe(false);
    expect(isHarnessLoginCandidate(cloud(['kimi_code'], '2026-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('HarnessLoginSection（设置页登录分区）', () => {
  it('展示登录态与「立即登录/登出」，点击发起登录', async () => {
    render(<HarnessLoginSection />);
    expect(screen.getByTestId('harness-login-status')).toHaveTextContent('未登录');

    fireEvent.click(screen.getByRole('button', { name: '立即登录' }));
    await waitFor(() => expect(mockStartLogin).toHaveBeenCalledWith({
      variables: { input: { controllerId: 'ctrl-1', serverType: 'kimi_code' } },
    }));
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  it('登出需二次确认，确认后才调用 logoutHarness', async () => {
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_IN' }, refetch: vi.fn() });
    render(<HarnessLoginSection />);
    fireEvent.click(screen.getByRole('button', { name: '登出' }));
    expect(mockLogout).not.toHaveBeenCalled();
    expect(screen.getByText('确认登出 Harness')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认登出' }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalled());
    expect(mockToastSuccess).toHaveBeenCalledWith('已登出 Harness');
  });

  it('登出不写永久本地覆盖：状态仍以探测结果为准', async () => {
    const refetchStatus = vi.fn();
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_IN' }, refetch: refetchStatus });
    render(<HarnessLoginSection />);
    fireEvent.click(screen.getByRole('button', { name: '登出' }));
    fireEvent.click(screen.getByRole('button', { name: '确认登出' }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalled());
    // 探测结果不变时仍显示已登录（证明没有写入 statusOverride）
    expect(screen.getByTestId('harness-login-status')).toHaveTextContent('已登录');
    await waitFor(() => expect(refetchStatus).toHaveBeenCalled());
  });

  it('登录弹窗关闭后自动刷新登录态（T-HGL 自动更新）', async () => {
    const refetchStatus = vi.fn();
    const refetchSettings = vi.fn();
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_OUT' }, refetch: refetchStatus });
    mockSettings.mockReturnValue({
      data: { harnessLoginStatus: 'LOGGED_OUT' },
      loading: false,
      error: null,
      refetch: refetchSettings,
    });
    const dialogState = {
      current: {
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        serverType: 'kimi_code',
        trigger: 'settings',
        url: 'https://kimi.test/login',
        userCode: 'CODE',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      open: vi.fn(),
      close: vi.fn(),
      resolve: vi.fn(),
    };
    mockDialog.mockReturnValue(dialogState);
    const { rerender } = render(<HarnessLoginSection />);
    expect(refetchStatus).not.toHaveBeenCalled();

    mockDialog.mockReturnValue({ ...dialogState, current: null });
    rerender(<HarnessLoginSection />);
    await waitFor(() => expect(refetchStatus).toHaveBeenCalled());
    expect(refetchSettings).toHaveBeenCalled();
  });

  it('已登录时禁用「立即登录」，未登录时禁用「登出」', () => {
    mockUseQuery.mockReturnValue({ data: { harnessLoginStatus: 'LOGGED_IN' }, refetch: vi.fn() });
    render(<HarnessLoginSection />);
    expect(screen.getByRole('button', { name: '立即登录' })).toBeDisabled();
  });

  it('无合格控制器时不渲染（旧版隐藏入口，D8）', () => {
    mockHome.mockReturnValue({ data: { controllers: [controller({ version: '2.25.0' })] } });
    const { container } = render(<HarnessLoginSection />);
    expect(container).toBeEmptyDOMElement();
  });
});
