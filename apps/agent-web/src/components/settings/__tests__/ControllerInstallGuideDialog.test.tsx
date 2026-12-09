import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ControllerInstallGuideDialog from '../ControllerInstallGuideDialog';

const mockUseControllerOnlineStatus = vi.fn();

vi.mock('@/hooks/useControllerOnlineStatus', () => ({
  useControllerOnlineStatus: (...args: unknown[]) => mockUseControllerOnlineStatus(...args),
}));

const RAW_KEY = 'zag_k_1_secretvalue';
const KEY_ID = 'key-1';

function renderDialog(overrides: Partial<React.ComponentProps<typeof ControllerInstallGuideDialog>> = {}) {
  return render(
    <ControllerInstallGuideDialog
      open
      onOpenChange={vi.fn()}
      rawKey={RAW_KEY}
      keyId={KEY_ID}
      {...overrides}
    />,
  );
}

async function copyCommand() {
  fireEvent.click(screen.getByRole('button', { name: '复制命令' }));
  await waitFor(() => {
    expect(navigator.clipboard.writeText).toHaveBeenCalled();
  });
}

describe('ControllerInstallGuideDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseControllerOnlineStatus.mockReturnValue({ state: 'waiting' });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it('T-WEB1 renders both command modes and the platform switches', () => {
    renderDialog();

    expect(screen.getByText('接入控制器')).toBeDefined();
    expect(screen.getByRole('button', { name: '在目标机本机执行' })).toBeDefined();
    expect(screen.getByRole('button', { name: '从本机 SSH 远程部署' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Linux · macOS' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'PowerShell' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'CMD' })).toBeDefined();

    expect(screen.getByTestId('install-command').textContent).toBe(
      `npx -y agent-gear@latest service install --server https://ctrl.zag.fffdan.com --key ${RAW_KEY}`,
    );
  });

  it('T-WEB1 switches the command between local install and SSH bootstrap without bash-only syntax', () => {
    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '从本机 SSH 远程部署' }));
    fireEvent.change(screen.getByLabelText('SSH 目标主机'), {
      target: { value: 'deploy@192.168.1.10' },
    });

    expect(screen.getByTestId('install-command').textContent).toBe(
      `npx -y agent-gear@latest ssh-bootstrap 'deploy@192.168.1.10' --server https://ctrl.zag.fffdan.com --key ${RAW_KEY}`,
    );
    expect(screen.getByTestId('install-command').textContent).not.toContain('$(');
  });

  it('T-WEB1 quotes IPv6 targets for each terminal so zsh does not glob-expand them', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '从本机 SSH 远程部署' }));
    fireEvent.change(screen.getByLabelText('SSH 目标主机'), {
      target: { value: 'user@[2001:db8::1]' },
    });

    expect(screen.getByTestId('install-command').textContent).toContain(
      "ssh-bootstrap 'user@[2001:db8::1]' ",
    );

    fireEvent.click(screen.getByRole('button', { name: 'CMD' }));
    expect(screen.getByTestId('install-command').textContent).toContain(
      'ssh-bootstrap "user@[2001:db8::1]" ',
    );
  });

  it('T-WEB2 copies the full command and masks the key in the display afterwards', async () => {
    renderDialog();

    expect(screen.getByTestId('install-command').textContent).toContain(RAW_KEY);
    await copyCommand();

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      `npx -y agent-gear@latest service install --server https://ctrl.zag.fffdan.com --key ${RAW_KEY}`,
    );
    await waitFor(() => {
      expect(screen.getByTestId('install-command').textContent).toContain('zag_k_1_****');
    });
    expect(screen.getByTestId('install-command').textContent).not.toContain(RAW_KEY);
    expect(screen.getByText('命令已复制到剪贴板')).toBeDefined();
  });

  it('T-WEB2 still copies the full command after the display is masked', async () => {
    renderDialog();

    await copyCommand();
    await waitFor(() => {
      expect(screen.getByTestId('install-command').textContent).toContain('****');
    });

    fireEvent.click(screen.getByRole('button', { name: '已复制' }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2);
    });
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(
      `npx -y agent-gear@latest service install --server https://ctrl.zag.fffdan.com --key ${RAW_KEY}`,
    );
  });

  it('T-WEB3 rejects unsafe SSH targets instead of copying an injectable command', () => {
    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '从本机 SSH 远程部署' }));
    fireEvent.change(screen.getByLabelText('SSH 目标主机'), {
      target: { value: 'host;rm -rf /' },
    });

    expect((screen.getByRole('button', { name: '复制命令' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('请输入合法的 user@host、SSH 别名或 IPv6 地址')).toBeDefined();
    expect(screen.getByLabelText('SSH 目标主机').getAttribute('aria-describedby')).toBe(
      'controller-ssh-target-error',
    );
  });

  it('T-WEB2 reports a clipboard failure instead of failing silently', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '复制命令' }));

    await waitFor(() => {
      expect(screen.getByText('复制失败，请手动选择命令复制')).toBeDefined();
    });
    expect(screen.getByTestId('install-command').textContent).toContain(RAW_KEY);
  });

  it('T-WEB4 shows the platform prerequisites and the waiting → online status', () => {
    const { rerender } = renderDialog();

    expect(screen.getByTestId('install-prerequisites').textContent).toContain('Node.js ≥ 20');
    expect(screen.getByTestId('install-prerequisites').textContent).toContain('OpenSSH Server');
    const status = screen.getByTestId('controller-online-status');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toContain('等待控制器连接');

    mockUseControllerOnlineStatus.mockReturnValue({ state: 'online' });
    rerender(
      <ControllerInstallGuideDialog
        open
        onOpenChange={vi.fn()}
        rawKey={RAW_KEY}
        keyId={KEY_ID}
      />,
    );

    expect(screen.getByTestId('controller-online-status').textContent).toContain('已上线');
  });

  it('T-WEB4 only enables online polling while the dialog is open with a key id', () => {
    renderDialog();
    expect(mockUseControllerOnlineStatus).toHaveBeenLastCalledWith({
      keyId: KEY_ID,
      enabled: true,
    });
  });
});
