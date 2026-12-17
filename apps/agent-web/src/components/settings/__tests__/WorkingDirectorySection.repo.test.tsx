import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CREATE_WORKING_DIRECTORY } from '../../../graphql/mutations';

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  createWorkingDirectory: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
  useMutation: (...args: unknown[]) => h.useMutation(...args),
}));

vi.mock('../AddWorkingDirectoryDialog', () => ({
  default: ({ open, onSelect }: { open: boolean; onSelect: (path: string) => void }) =>
    open ? (
      <button type="button" onClick={() => onSelect('/home/worker/new-project')}>
        mock-select-dir
      </button>
    ) : null,
}));

import WorkingDirectorySection from '../WorkingDirectorySection';

function setup() {
  const refetch = vi.fn().mockResolvedValue({ data: { workingDirectories: [] } });
  h.useQuery.mockReturnValue({
    data: { workingDirectories: [], acpCapabilities: [] },
    loading: false,
    refetch,
  });
  h.useMutation.mockImplementation((doc: unknown) => {
    if (doc === CREATE_WORKING_DIRECTORY) return [h.createWorkingDirectory];
    return [h.noop];
  });
  h.createWorkingDirectory.mockResolvedValue({ data: { createWorkingDirectory: { id: 'ws-new' } } });
  return { refetch };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('WorkingDirectorySection onWorkingDirectoryCreated（T-RW-WEB5）', () => {
  it('新增工作目录成功且 refetch 完成后回调工作目录 id', async () => {
    setup();
    const onWorkingDirectoryCreated = vi.fn();

    render(<WorkingDirectorySection controllerId="ctrl-1" onWorkingDirectoryCreated={onWorkingDirectoryCreated} />);

    fireEvent.click(screen.getByRole('button', { name: '添加' }));
    fireEvent.click(screen.getByRole('button', { name: 'mock-select-dir' }));

    await waitFor(() => {
      expect(h.createWorkingDirectory).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: { input: { controllerId: 'ctrl-1', path: '/home/worker/new-project' } },
        }),
      );
    });
    await waitFor(() => {
      expect(onWorkingDirectoryCreated).toHaveBeenCalledWith({ id: 'ws-new' });
    });
  });

  it('未传 onWorkingDirectoryCreated 时新增流程零行为变化（不抛错）', async () => {
    setup();

    render(<WorkingDirectorySection controllerId="ctrl-1" />);

    fireEvent.click(screen.getByRole('button', { name: '添加' }));
    fireEvent.click(screen.getByRole('button', { name: 'mock-select-dir' }));

    await waitFor(() => {
      expect(h.createWorkingDirectory).toHaveBeenCalled();
    });
  });
});
