import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import ControllerListSection from '../ControllerListSection';

const mockUseQuery = vi.fn();
const mockUseMutation = vi.fn();
const mockSettings = vi.fn();
const mockHome = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('@/hooks/useControllerOnlineStatus', () => ({
  useControllerOnlineStatus: () => ({ state: 'waiting' }),
}));

vi.mock('@/stores/settingsOverview', () => ({
  useSettingsOverview: () => mockSettings(),
}));

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => mockHome(),
}));

interface CloudHostFixture {
  id: string;
  name: string;
  status: string;
  activeSessionCount: number;
  spec?: { hourlyCredits: number } | null;
  deletedAt?: string | null;
}

interface SessionFixture {
  id: string;
  controllerId: string;
}

interface ControllerFixture {
  id: string;
  name: string;
  hostname: string;
  type: string;
  status: string;
  keyId: string;
  version: string;
  lastHeartbeatAt: string | null;
  createdAt: string;
  updatedAt: string;
  cloudHost?: CloudHostFixture | null;
}

function controller(overrides: Partial<ControllerFixture> & { id: string }): ControllerFixture {
  return {
    name: overrides.id,
    hostname: overrides.id,
    type: 'local',
    status: 'online',
    keyId: `key-${overrides.id}`,
    version: '2.0.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function mockQueries(controllers: ControllerFixture[], sessions: SessionFixture[] = []) {
  mockHome.mockReturnValue({ data: { controllers, sessions }, loading: false, refetch: vi.fn() });
  mockSettings.mockReturnValue({ data: { controllerKeys: [] }, loading: false, refetch: vi.fn() });
}

/** 按控制器名称定位卡片容器（rounded-[10px]）。 */
function controllerRow(name: string): HTMLElement {
  let el: HTMLElement | null = screen.getByText(name).parentElement;
  while (el && !el.dataset.testid?.startsWith('controller-card-')) el = el.parentElement;
  if (!el) throw new Error(`controller row for "${name}" not found`);
  return el;
}

describe('ControllerListSection cloud controller operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseMutation.mockReturnValue([vi.fn()]);
  });

  it('T-CCOP-WEB1: hides rename/regenerate/unbind for cloud controllers and keeps them for local ones', () => {
    mockQueries([
      controller({ id: 'cloud-1', name: 'Cloud Host', type: 'cloud', status: 'online' }),
      controller({ id: 'local-1', name: 'Local Host', type: 'local', status: 'online' }),
    ]);

    render(<ControllerListSection />);

    const cloudRow = controllerRow('Cloud Host');
    expect(within(cloudRow).getByRole('button', { name: '配置' })).toBeDefined();
    expect(within(cloudRow).queryByRole('button', { name: '重命名' })).toBeNull();
    expect(within(cloudRow).queryByRole('button', { name: '重新生成Key' })).toBeNull();
    expect(within(cloudRow).queryByRole('button', { name: '解绑' })).toBeNull();

    const localRow = controllerRow('Local Host');
    expect(within(localRow).getByRole('button', { name: '配置' })).toBeDefined();
    expect(within(localRow).getByRole('button', { name: '重命名' })).toBeDefined();
    expect(within(localRow).getByRole('button', { name: '重新生成Key' })).toBeDefined();
    expect(within(localRow).getByRole('button', { name: '解绑' })).toBeDefined();
  });

  it('T-CCOP-WEB2: hides regenerate/delete for cloud controllers in the unbound group', () => {
    mockQueries([
      controller({ id: 'cloud-2', name: 'Unbound Cloud', type: 'cloud', status: 'unbound' }),
      controller({ id: 'local-2', name: 'Unbound Local', type: 'local', status: 'unbound' }),
    ]);

    render(<ControllerListSection />);

    const cloudRow = controllerRow('Unbound Cloud');
    expect(within(cloudRow).queryByRole('button', { name: '重新生成Key' })).toBeNull();
    expect(within(cloudRow).queryByRole('button', { name: '删除' })).toBeNull();

    const localRow = controllerRow('Unbound Local');
    expect(within(localRow).getByRole('button', { name: '重新生成Key' })).toBeDefined();
    expect(within(localRow).getByRole('button', { name: '删除' })).toBeDefined();
  });

  it('T-CLS-FIELDS: 控制器卡统一展示 活跃执行会话 / 算力计费 / IP / 延迟，缺失字段降级 — 并带 tooltip', () => {
    mockQueries(
      [
        controller({
          id: 'cloud-1',
          name: 'Cloud Host',
          type: 'cloud',
          status: 'online',
          cloudHost: {
            id: 'ch-1',
            name: 'Cloud Host',
            status: 'RUNNING',
            activeSessionCount: 3,
            spec: { hourlyCredits: 12 },
          },
        }),
        controller({ id: 'local-1', name: 'Local Host', type: 'local', status: 'online' }),
      ],
      [
        { id: 's1', controllerId: 'local-1' },
        { id: 's2', controllerId: 'local-1' },
      ],
    );

    render(<ControllerListSection />);

    const cloudRow = controllerRow('Cloud Host');
    expect(within(cloudRow).getByText('活跃执行会话')).toBeDefined();
    expect(within(cloudRow).getByText('3 个活跃会话')).toBeDefined();
    expect(within(cloudRow).getByText('算力计费')).toBeDefined();
    expect(within(cloudRow).getByText('12 Credits / 时')).toBeDefined();
    expect(within(cloudRow).getByText('IP')).toBeDefined();
    expect(within(cloudRow).getByText('延迟')).toBeDefined();
    // 契约未提供 IP / 延迟字段：降级为 — 且带说明 tooltip
    expect(within(cloudRow).getAllByTitle('当前接口未提供控制器 IP 信息')).toHaveLength(1);
    expect(within(cloudRow).getAllByTitle('当前接口未提供延迟数据')).toHaveLength(1);

    const localRow = controllerRow('Local Host');
    expect(within(localRow).getByText('2 个活跃会话')).toBeDefined();
    expect(within(localRow).getByTitle('本地控制器不计费')).toBeDefined();

    // 旧字段（最后心跳 / 通道类型）不再出现在卡片字段区
    expect(within(cloudRow).queryByText('最后心跳')).toBeNull();
    expect(within(cloudRow).queryByText('通道类型')).toBeNull();
  });

  it('T-CLS-EMPTY: 空态解释「新建云电脑」与「生成 Key」两个入口', () => {
    mockQueries([]);
    render(<ControllerListSection cloudHostEnabled />);

    expect(
      screen.getByText(/暂无控制器.*\+ 新建云电脑.*生成 Key/),
    ).toBeInTheDocument();
  });

  it('T-WEB3 生成 Key 后打开接入引导弹窗并展示新 Key 命令', async () => {
    mockQueries([]);
    const createKey = vi.fn().mockResolvedValue({
      data: {
        createControllerKey: {
          key: { id: 'key-new' },
          rawKey: 'zag_k_1_newsecret',
        },
      },
    });
    mockUseMutation.mockReturnValue([createKey]);

    render(<ControllerListSection />);
    fireEvent.click(screen.getByRole('button', { name: '生成 Key' }));

    await waitFor(() => {
      expect(screen.getByText('接入控制器')).toBeDefined();
    });
    expect(screen.getByTestId('install-command').textContent).toContain('zag_k_1_newsecret');
  });

  it('T-WEB3 未绑定 Key 卡片通过「查看安装命令」打开接入引导弹窗', () => {
    mockHome.mockReturnValue({ data: { controllers: [], sessions: [] }, loading: false, refetch: vi.fn() });
    mockSettings.mockReturnValue({
      data: {
        controllerKeys: [
          {
            id: 'key-1',
            name: '等待接入的 Key',
            type: 'local',
            keyPrefix: 'zag_k_1_',
            rawKey: 'zag_k_1_rawsecret',
            status: 'active',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
      loading: false,
      refetch: vi.fn(),
    });

    render(<ControllerListSection />);
    fireEvent.click(screen.getByRole('button', { name: '查看安装命令' }));

    expect(screen.getByText('接入控制器')).toBeDefined();
    expect(screen.getByTestId('install-command').textContent).toContain('zag_k_1_rawsecret');
  });
});
