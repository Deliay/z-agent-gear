import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../../services/working-directory.js', () => ({
  workingDirectoryService: {
    findAllByController: vi.fn(),
    findAllByUser: vi.fn(),
    findById: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    clear: vi.fn(),
    toggle: vi.fn(),
    setDefaultBranch: vi.fn(),
    detectGitRepo: vi.fn(),
    initGitRepo: vi.fn(),
    createFolder: vi.fn(),
  },
}));
vi.mock('../../services/folder-browser.js', () => ({
  folderBrowserService: { browse: vi.fn(), getHomeDirectory: vi.fn() },
}));
vi.mock('../../services/worktree.js', () => ({
  worktreeService: { list: vi.fn(), deleteWorktree: vi.fn() },
}));
vi.mock('../../services/session.js', () => ({
  sessionService: { matchWorkspaceSessions: vi.fn() },
}));

import { workingDirectoryResolvers } from './working-directory.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { folderBrowserService } from '../../services/folder-browser.js';
import { worktreeService } from '../../services/worktree.js';

const context = {
  currentUser: { id: 'user-1' },
  workspaceAccess: { id: 'ws', tenantId: 't1', type: 'global', role: 'admin', readOnly: false },
} as never;
const readOnlyContext = {
  currentUser: { id: 'user-1' },
  workspaceAccess: { id: 'ws', tenantId: 't1', type: 'global', role: 'developer', readOnly: true },
} as never;

describe('working-directory resolvers', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocks all write mutations and folder-browser in read-only workspace', async () => {
    const cases: Array<() => Promise<unknown>> = [
      () => workingDirectoryResolvers.Mutation.createWorkingDirectory({}, { input: { controllerId: 'c', path: '/x' } }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.createWorkspace({}, { input: { controllerId: 'c', path: '/x' } }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.deleteWorkingDirectory({}, { id: 'w' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.deleteWorkspace({}, { id: 'w' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.clearWorkingDirectories({}, { controllerId: 'c' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.clearWorkspaces({}, { controllerId: 'c' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.toggleWorkingDirectory({}, { id: 'w' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.toggleWorkspace({}, { id: 'w' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.setWorkingDirectoryDefaultBranch({}, { id: 'w', defaultBranch: 'main' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.setWorkspaceDefaultBranch({}, { id: 'w', defaultBranch: 'main' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.initGitRepo({}, { controllerId: 'c', workingDirectoryId: 'w' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.createFolder({}, { controllerId: 'c', parentPath: '/', folderName: 'a' }, readOnlyContext),
      () => workingDirectoryResolvers.Mutation.deleteWorktree({}, { controllerId: 'c', workingDirectoryId: 'w', worktreePath: '/x' }, readOnlyContext),
      () => workingDirectoryResolvers.Query.detectGitRepo({}, { controllerId: 'c', workingDirectoryId: 'w' }, readOnlyContext),
      () => workingDirectoryResolvers.Query.browseFolder({}, { controllerId: 'c' }, readOnlyContext),
      () => workingDirectoryResolvers.Query.getHomeDirectory({}, { controllerId: 'c' }, readOnlyContext),
    ];
    for (const fn of cases) {
      await expect(fn()).rejects.toThrow('global workspace is read-only');
    }
    expect(workingDirectoryService.create).not.toHaveBeenCalled();
    expect(folderBrowserService.browse).not.toHaveBeenCalled();
    expect(worktreeService.deleteWorktree).not.toHaveBeenCalled();
  });

  it('maps canonical and legacy errors with stable extensions.code', async () => {
    vi.mocked(workingDirectoryService.create).mockRejectedValueOnce(new Error('Working directory already exists'));
    await expect(
      workingDirectoryResolvers.Mutation.createWorkingDirectory({}, { input: { controllerId: 'c', path: '/x' } }, context),
    ).rejects.toMatchObject({
      message: 'Working directory already exists',
      extensions: { code: 'WORKING_DIRECTORY_ALREADY_EXISTS' },
    });
    vi.mocked(workingDirectoryService.create).mockRejectedValueOnce(new Error('Working directory already exists'));
    await expect(
      workingDirectoryResolvers.Mutation.createWorkspace({}, { input: { controllerId: 'c', path: '/x' } }, context),
    ).rejects.toMatchObject({
      message: 'Workspace already exists',
      extensions: { code: 'WORKING_DIRECTORY_ALREADY_EXISTS' },
    });
    vi.mocked(workingDirectoryService.create).mockRejectedValueOnce(new Error('Maximum working directories reached'));
    await expect(
      workingDirectoryResolvers.Mutation.createWorkingDirectory({}, { input: { controllerId: 'c', path: '/x' } }, context),
    ).rejects.toMatchObject({ message: 'Maximum working directories reached', extensions: { code: 'WORKING_DIRECTORY_LIMIT_REACHED' } });
    vi.mocked(workingDirectoryService.setDefaultBranch).mockRejectedValueOnce(new Error('Working directory not found'));
    await expect(
      workingDirectoryResolvers.Mutation.setWorkingDirectoryDefaultBranch({}, { id: 'w', defaultBranch: 'main' }, context),
    ).rejects.toMatchObject({ message: 'Working directory not found', extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' } });
    vi.mocked(workingDirectoryService.setDefaultBranch).mockRejectedValueOnce(new Error('Working directory not found'));
    await expect(
      workingDirectoryResolvers.Mutation.setWorkspaceDefaultBranch({}, { id: 'w', defaultBranch: 'main' }, context),
    ).rejects.toMatchObject({ message: 'Workspace not found', extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' } });
  });

  it('deleteWorktree legacy workspaceId translates canonical GraphQLError worktree message to old message', async () => {
    vi.mocked(worktreeService.deleteWorktree).mockRejectedValueOnce(
      new GraphQLError('worktree path is not managed by this working directory', {
        extensions: { code: 'BAD_USER_INPUT' },
      }),
    );
    await expect(
      workingDirectoryResolvers.Mutation.deleteWorktree(
        {},
        { controllerId: 'c', workspaceId: 'w', worktreePath: '/wt' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'worktree path is not managed by this workspace' });

    vi.mocked(worktreeService.deleteWorktree).mockRejectedValueOnce(
      new GraphQLError('worktree path is not managed by this working directory', {
        extensions: { code: 'BAD_USER_INPUT' },
      }),
    );
    await expect(
      workingDirectoryResolvers.Mutation.deleteWorktree(
        {},
        { controllerId: 'c', workingDirectoryId: 'w', worktreePath: '/wt' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'worktree path is not managed by this working directory' });
  });

  it('detectGitRepo / initGitRepo alias normalization rejects missing or conflicting id with BAD_USER_INPUT', async () => {
    await expect(
      workingDirectoryResolvers.Query.detectGitRepo({}, { controllerId: 'c' }, context),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(
      workingDirectoryResolvers.Query.detectGitRepo(
        {},
        { controllerId: 'c', workingDirectoryId: 'w1', workspaceId: 'w2' },
        context,
      ),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(
      workingDirectoryResolvers.Mutation.initGitRepo(
        {},
        { controllerId: 'c', workingDirectoryId: 'w1', workspaceId: 'w2' },
        context,
      ),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    expect(workingDirectoryService.detectGitRepo).not.toHaveBeenCalled();
    expect(workingDirectoryService.initGitRepo).not.toHaveBeenCalled();
  });

  it('workingDirectoryArchiveImpact canonical and legacy share same service/match implementation', async () => {
    vi.mocked(workingDirectoryService.findById).mockResolvedValue({
      id: 'w1', controllerId: 'c1', path: '/p', name: 'p',
    } as never);
    const sessionModule = await import('../../services/session.js');
    vi.mocked(sessionModule.sessionService.matchWorkspaceSessions).mockResolvedValue([
      { _id: 's1', archivedAt: null }, { _id: 's2', archivedAt: new Date() },
    ] as never);
    await expect(
      workingDirectoryResolvers.Mutation.workingDirectoryArchiveImpact({}, { id: 'w1' }, context),
    ).resolves.toEqual({ sessionCount: 1 });
    await expect(
      workingDirectoryResolvers.Mutation.workspaceArchiveImpact({}, { id: 'w1' }, context),
    ).resolves.toEqual({ sessionCount: 1 });
  });
});
