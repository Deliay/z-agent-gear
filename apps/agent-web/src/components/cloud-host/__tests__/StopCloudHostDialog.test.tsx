import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import StopCloudHostDialog from '../StopCloudHostDialog';

const mockUseQuery = vi.fn();
const mockStopCloudHost = vi.fn();
const mockRefetch = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [mockStopCloudHost],
}));

const cloudHost = { id: 'cloud-1', name: '云容器 A' };

function mockImpact(
  activeSessionCount: number,
  sessions: Array<{ id: string; title: string; status: string; acpServerType: string }> = [],
  storage?: { id: string; name: string; sizeGi: number; status: string; usageBytes: number | null; hourlyCredits: number },
) {
  mockUseQuery.mockReturnValue({
    data: {
      cloudHostStopImpact: {
        activeSessionCount,
        sessionsWillBeLost: activeSessionCount > 0,
        sessions,
        storage: storage ?? null,
      },
    },
    loading: false,
    error: undefined,
    refetch: mockRefetch,
  });
}

describe('StopCloudHostDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStopCloudHost.mockResolvedValue({
      data: {
        stopCloudHost: {
          id: 'cloud-1',
          name: '云容器 A',
          status: 'STOPPED',
          harnessTypes: ['OPENCODE'],
          activeSessionCount: 0,
          failureReason: null,
          deletedAt: null,
        },
      },
    });
  });

  it('T-CH-STOP: 影响范围列示（活动会话 + 归档勾选 + 二次确认）', async () => {
    mockImpact(
      2,
      [
        { id: 's1', title: '会话一', status: 'running', acpServerType: 'opencode' },
        { id: 's2', title: '会话二', status: 'idling', acpServerType: 'opencode' },
      ],
      { id: 'st1', name: '存储一', sizeGi: 10, status: 'ATTACHED', usageBytes: null, hourlyCredits: 1 },
    );
    const onStopped = vi.fn();
    render(<StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={onStopped} />);

    expect(screen.getByTestId('cloud-host-stop-impact-title')).toHaveTextContent('影响范围');
    const list = screen.getByTestId('cloud-host-stop-sessions');
    expect(list).toHaveTextContent('会话一');
    expect(list).toHaveTextContent('会话二');
    expect(screen.getByLabelText('归档云存储')).toBeChecked();
    expect(screen.getByTestId('cloud-host-stop-storage-impact')).toHaveTextContent('归档（半价计费）');

    // 取消勾选后影响文案切换
    fireEvent.click(screen.getByLabelText('归档云存储'));
    expect(screen.getByTestId('cloud-host-stop-storage-impact')).toHaveTextContent('不归档（保持全价计费）');

    // 二次确认后才停止
    expect(mockStopCloudHost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '继续停止' }));
    await waitFor(() => expect(mockStopCloudHost).toHaveBeenCalled());
    expect(onStopped).toHaveBeenCalled();
  });

  it('T-AW7 无活动会话时直接 stopCloudHost(force:false)，不展示告警', async () => {
    mockImpact(0);
    const onStopped = vi.fn();
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={onStopped} />,
    );

    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: false },
      });
    });
    expect(screen.queryByText('停止云容器会导致所有会话永久丢失，是否继续')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(onStopped).toHaveBeenCalledWith(expect.objectContaining({ status: 'STOPPED' }));
    });
  });

  it('T-AW8 有活动会话时展示逐字告警，取消不调用', async () => {
    mockImpact(2, [
      { id: 's1', title: '会话一', status: 'idling', acpServerType: 'opencode' },
      { id: 's2', title: '会话二', status: 'running', acpServerType: 'opencode' },
    ]);
    const onClose = vi.fn();

    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={onClose} onStopped={vi.fn()} />,
    );

    expect(await screen.findByText('停止云容器会导致所有会话永久丢失，是否继续')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    expect(mockStopCloudHost).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('T-AW8 确认停止传 force:true', async () => {
    mockImpact(1, [
      { id: 's1', title: '会话一', status: 'idling', acpServerType: 'opencode' },
    ]);

    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    fireEvent.click(await screen.findByRole('button', { name: '继续停止' }));

    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: true },
      });
    });
  });

  it('查询停止影响期间展示加载态', () => {
    mockUseQuery.mockReturnValue({ data: null, loading: true, error: undefined, refetch: vi.fn() });

    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    expect(screen.getByText('正在检查活动会话...')).toBeInTheDocument();
    expect(mockStopCloudHost).not.toHaveBeenCalled();
  });

  it('D-8 有活动会话时渲染会话摘要（标题 + 状态），文本按普通字符转义', async () => {
    mockImpact(2, [
      { id: 's1', title: '会话一', status: 'idling', acpServerType: 'opencode' },
      { id: 's2', title: '<script>alert(1)</script>', status: 'running', acpServerType: 'opencode' },
    ]);

    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    const summary = await screen.findByTestId('cloud-host-stop-sessions');
    expect(summary).toHaveTextContent('会话一');
    expect(summary).toHaveTextContent('idling');
    expect(summary).toHaveTextContent('<script>alert(1)</script>');
    expect(summary).toHaveTextContent('running');
    expect(summary.querySelector('script')).toBeNull();
  });

  it('D-8 有活动会话但 sessions 明细为空时展示空列表文案', async () => {
    mockImpact(2, []);

    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    expect(await screen.findByTestId('cloud-host-stop-sessions-empty')).toHaveTextContent('暂无会话明细');
  });

  it('D-8 stopCloudHost 返回空值时退出停止中并展示可重试错误', async () => {
    mockImpact(0);
    mockStopCloudHost.mockResolvedValueOnce({ data: { stopCloudHost: null } });
    const onStopped = vi.fn();

    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={onStopped} />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('停止云容器失败，请重试');
    expect(onStopped).not.toHaveBeenCalled();
    expect(mockRefetch).toHaveBeenCalled();
    const retryButton = screen.getByRole('button', { name: '继续停止' });
    expect(retryButton).not.toBeDisabled();
    expect(screen.queryByText('停止中...')).not.toBeInTheDocument();
  });

  it('R2-12/R2-22 异常路径：catch + finally 复位，契约竞态错误映射中文', async () => {
    mockImpact(0);
    mockStopCloudHost.mockRejectedValueOnce(
      new Error('stopping this cloud host will permanently lose all active sessions'),
    );
    const onStopped = vi.fn();
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={onStopped} />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '停止云容器会导致所有会话永久丢失，是否继续',
    );
    expect(onStopped).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '继续停止' })).not.toBeDisabled();
  });

  it('T-WEB1 挂载存储：不自动停止、勾选默认 true、说明文案、提交携带 archiveStorage', async () => {
    mockImpact(0, [], {
      id: 'storage-1',
      name: '设计资料',
      sizeGi: 20,
      status: 'ATTACHED',
      usageBytes: 1024,
      hourlyCredits: 15,
    });
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    const checkbox = await screen.findByLabelText('归档云存储');
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/勾选：归档后按半价计费/)).toBeInTheDocument();
    // 挂载存储时不自动停止
    expect(mockStopCloudHost).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '继续停止' }));
    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: false, archiveStorage: true },
      });
    });
  });

  it('T-WEB1 取消勾选归档 → archiveStorage:false', async () => {
    mockImpact(0, [], {
      id: 'storage-1',
      name: '设计资料',
      sizeGi: 20,
      status: 'ATTACHED',
      usageBytes: 1024,
      hourlyCredits: 15,
    });
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    const checkbox = await screen.findByLabelText('归档云存储');
    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: '继续停止' }));
    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: false, archiveStorage: false },
      });
    });
  });

  it('T-WEB1 存储尚未挂载完成（ATTACHING）→ 勾选禁用且不下发该字段', async () => {
    mockImpact(0, [], {
      id: 'storage-1',
      name: '设计资料',
      sizeGi: 20,
      status: 'ATTACHING',
      usageBytes: null,
      hourlyCredits: 15,
    });
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    const checkbox = await screen.findByLabelText('归档云存储');
    expect(checkbox).toBeDisabled();
    expect(screen.getByText(/存储尚未挂载完成/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '继续停止' }));
    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: false },
      });
    });
  });

  function makeDeferred<T = unknown>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it('T-UIR-STOP1 首次加载期间展示加载提示且无提交入口', () => {
    mockUseQuery.mockReturnValue({
      data: null,
      loading: true,
      error: undefined,
      refetch: mockRefetch,
    });
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    expect(screen.getByText('正在检查活动会话...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '继续停止' })).not.toBeInTheDocument();
    expect(mockStopCloudHost).not.toHaveBeenCalled();
  });

  it('T-UIR-STOP2/3 自动停止返回空值触发重拉 pending 期间确认禁用且禁止重复提交', async () => {
    mockImpact(0);
    mockStopCloudHost.mockResolvedValueOnce({ data: { stopCloudHost: null } });
    const pending = makeDeferred();
    mockRefetch.mockReturnValueOnce(pending.promise);
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(1));
    const confirm = screen.getByRole('button', { name: '继续停止' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText('正在检查活动会话...')).toBeInTheDocument();

    fireEvent.click(confirm);
    expect(mockStopCloudHost).toHaveBeenCalledTimes(1);

    pending.resolve(undefined);
    await waitFor(() => expect(confirm).not.toBeDisabled());
  });

  it('T-UIR-STOP4 自动停止异常后重拉失败：展示本地错误与重试，确认保持禁用且不再次提交', async () => {
    mockImpact(0);
    mockStopCloudHost.mockRejectedValueOnce(
      new Error('stopping this cloud host will permanently lose all active sessions'),
    );
    mockRefetch.mockRejectedValueOnce(new Error('refresh down'));
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );

    expect(await screen.findByText('refresh down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: '继续停止' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mockStopCloudHost).toHaveBeenCalledTimes(1);
  });

  it('T-UIR-STOP5 重试成功后清除错误，按最新活动会话数启用并以正确 force 提交', async () => {
    mockImpact(0);
    mockStopCloudHost.mockResolvedValueOnce({ data: { stopCloudHost: null } });
    mockRefetch.mockRejectedValueOnce(new Error('refresh down'));
    const onStopped = vi.fn();
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={onStopped} />,
    );

    expect(await screen.findByText('refresh down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续停止' })).toBeDisabled();

    mockImpact(2, [
      { id: 's1', title: '会话一', status: 'running', acpServerType: 'opencode' },
      { id: 's2', title: '会话二', status: 'idling', acpServerType: 'opencode' },
    ]);
    mockRefetch.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('refresh down')).not.toBeInTheDocument());
    const confirm = screen.getByRole('button', { name: '继续停止' });
    expect(confirm).toBeEnabled();

    mockStopCloudHost.mockClear();
    mockStopCloudHost.mockResolvedValueOnce({
      data: { stopCloudHost: { id: 'cloud-1', name: '云容器 A', status: 'STOPPED' } },
    });
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: true },
      });
    });
    expect(onStopped).toHaveBeenCalledTimes(1);
  });

  it('T-UIR-STOP6 关闭重开提升代际，旧 refetch 结算不写入新弹窗', async () => {
    mockImpact(0);
    mockStopCloudHost.mockResolvedValueOnce({ data: { stopCloudHost: null } });
    const staleRefetch = makeDeferred();
    mockRefetch.mockReturnValueOnce(staleRefetch.promise);
    const { rerender } = render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );
    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(1));
    expect(screen.getByText('正在检查活动会话...')).toBeInTheDocument();

    rerender(
      <StopCloudHostDialog open={false} cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );
    mockImpact(2, [
      { id: 's1', title: '会话一', status: 'running', acpServerType: 'opencode' },
    ]);
    rerender(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );
    const confirm = screen.getByRole('button', { name: '继续停止' });
    expect(confirm).toBeEnabled();

    staleRefetch.reject(new Error('stale refresh error'));
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText('stale refresh error')).not.toBeInTheDocument();
    expect(screen.queryByText('正在检查活动会话...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续停止' })).toBeEnabled();
  });

  it('T-UIR-STOP7 重新打开且 cloudHost.id 变化重置刷新/错误状态', async () => {
    mockImpact(0);
    mockStopCloudHost.mockResolvedValueOnce({ data: { stopCloudHost: null } });
    mockRefetch.mockRejectedValueOnce(new Error('refresh down'));
    const { rerender } = render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );
    expect(await screen.findByText('refresh down')).toBeInTheDocument();

    mockImpact(1, [
      { id: 's1', title: '会话一', status: 'running', acpServerType: 'opencode' },
    ]);
    rerender(
      <StopCloudHostDialog
        open
        cloudHost={{ id: 'cloud-2', name: '云容器 B' }}
        onClose={vi.fn()}
        onStopped={vi.fn()}
      />,
    );
    expect(screen.queryByText('refresh down')).not.toBeInTheDocument();
    expect(screen.getByText('云容器 B')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: '继续停止' });
    expect(confirm).toBeEnabled();
  });

  it('T-UIR-STOP8 查询 impactError 时确认禁用并展示重试，刷新成功后恢复', async () => {
    mockUseQuery.mockReturnValue({
      data: {
        cloudHostStopImpact: {
          activeSessionCount: 2,
          sessionsWillBeLost: true,
          sessions: [{ id: 's1', title: '会话一', status: 'running', acpServerType: 'opencode' }],
          storage: null,
        },
      },
      loading: false,
      error: new Error('impact down'),
      refetch: mockRefetch,
    });
    render(
      <StopCloudHostDialog open cloudHost={cloudHost} onClose={vi.fn()} onStopped={vi.fn()} />,
    );
    expect(screen.getByText('impact down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续停止' })).toBeDisabled();

    mockUseQuery.mockReturnValue({
      data: {
        cloudHostStopImpact: {
          activeSessionCount: 1,
          sessionsWillBeLost: true,
          sessions: [{ id: 's1', title: '会话一', status: 'running', acpServerType: 'opencode' }],
          storage: null,
        },
      },
      loading: false,
      error: null,
      refetch: mockRefetch,
    });
    mockRefetch.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('impact down')).not.toBeInTheDocument());
    const confirm = screen.getByRole('button', { name: '继续停止' });
    expect(confirm).toBeEnabled();

    fireEvent.click(confirm);
    await waitFor(() => {
      expect(mockStopCloudHost).toHaveBeenCalledWith({
        variables: { id: 'cloud-1', force: true },
      });
    });
  });
});
