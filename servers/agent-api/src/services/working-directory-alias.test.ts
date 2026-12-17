import { beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../observability/logger.js', () => ({
  logger: { child: () => log, info: log.info, warn: log.warn, error: log.error, debug: log.debug },
}));

import {
  WorkingDirectoryAliasError,
  logLegacyAliasUse,
  mapWorkingDirectoryError,
  normalizeMemberWorktreeMode,
  resolveOptionalWorkingDirectoryId,
  resolveRequiredWorkingDirectoryId,
} from './working-directory-alias.js';
import { GraphQLError } from 'graphql';

describe('working-directory-alias', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Required: new only / legacy only / same value pass; conflict/missing throw BAD_USER_INPUT', () => {
    expect(resolveRequiredWorkingDirectoryId({ workingDirectoryId: 'w1' })).toBe('w1');
    expect(resolveRequiredWorkingDirectoryId({ legacyId: 'w1' })).toBe('w1');
    expect(resolveRequiredWorkingDirectoryId({ workingDirectoryId: 'w1', legacyId: 'w1' })).toBe('w1');
    expect(() =>
      resolveRequiredWorkingDirectoryId({ workingDirectoryId: 'w1', legacyId: 'w2' }),
    ).toThrowError(WorkingDirectoryAliasError);
    try {
      resolveRequiredWorkingDirectoryId({});
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkingDirectoryAliasError);
      expect((err as WorkingDirectoryAliasError).code).toBe('BAD_USER_INPUT');
      expect((err as Error).message).not.toContain('w1');
    }
  });

  it('Optional: both missing => null; conflict throws', () => {
    expect(resolveOptionalWorkingDirectoryId({})).toBeNull();
    expect(resolveOptionalWorkingDirectoryId({ workingDirectoryId: 'w1' })).toBe('w1');
    expect(resolveOptionalWorkingDirectoryId({ legacyId: 'w1' })).toBe('w1');
    expect(() =>
      resolveOptionalWorkingDirectoryId({ workingDirectoryId: 'w1', legacyId: 'w2' }),
    ).toThrowError(WorkingDirectoryAliasError);
  });

  it('logs compat.working_directory.legacy_alias_used with surface/legacyName/canonicalName and no sensitive values', () => {
    logLegacyAliasUse('mcp', 'projectWorkspaceId', 'workingDirectoryId');
    expect(log.info).toHaveBeenCalledWith(
      {
        event: 'compat.working_directory.legacy_alias_used',
        surface: 'mcp',
        legacyName: 'projectWorkspaceId',
        canonicalName: 'workingDirectoryId',
      },
      'legacy working directory alias used',
    );
    expect(JSON.stringify(log.info.mock.calls)).not.toMatch(/token|secret/i);
  });

  it('required resolver logs legacy alias use on legacy-only/same input', () => {
    resolveRequiredWorkingDirectoryId({ legacyId: 'w1' }, 'workspaceId', {
      surface: 'graphql',
      legacyName: 'workspaceId',
      canonicalName: 'workingDirectoryId',
    });
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'graphql', legacyName: 'workspaceId' }),
      'legacy working directory alias used',
    );
  });

  it('normalizes member worktreeMode WORKSPACE to WORKING_DIRECTORY', () => {
    expect(normalizeMemberWorktreeMode('WORKSPACE')).toBe('WORKING_DIRECTORY');
    expect(normalizeMemberWorktreeMode('WORKING_DIRECTORY')).toBe('WORKING_DIRECTORY');
    expect(normalizeMemberWorktreeMode('INHERIT')).toBe('INHERIT');
    expect(normalizeMemberWorktreeMode('ISOLATED')).toBe('ISOLATED');
    expect(normalizeMemberWorktreeMode('BAD')).toBeNull();
  });

  it('maps canonical/legacy errors with stable codes and legacy messages', () => {
    expect(mapWorkingDirectoryError(new Error('Working directory not found'), false)).toMatchObject({
      message: 'Working directory not found',
      extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
    });
    expect(mapWorkingDirectoryError(new Error('Working directory not found'), true)).toMatchObject({
      message: 'Workspace not found',
      extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
    });
    expect(mapWorkingDirectoryError(new Error('Working directory already exists'), false)).toMatchObject({
      message: 'Working directory already exists',
      extensions: { code: 'WORKING_DIRECTORY_ALREADY_EXISTS' },
    });
    expect(mapWorkingDirectoryError(new Error('Working directory already exists'), true)).toMatchObject({
      message: 'Workspace already exists',
      extensions: { code: 'WORKING_DIRECTORY_ALREADY_EXISTS' },
    });
    expect(mapWorkingDirectoryError(new Error('Maximum working directories reached'), false)).toMatchObject({
      message: 'Maximum working directories reached',
      extensions: { code: 'WORKING_DIRECTORY_LIMIT_REACHED' },
    });
    expect(mapWorkingDirectoryError(new Error('Maximum working directories reached'), true)).toMatchObject({
      message: 'Maximum workspaces reached',
      extensions: { code: 'WORKING_DIRECTORY_LIMIT_REACHED' },
    });
    const legacyWorktree = mapWorkingDirectoryError(
      new GraphQLError('worktree path is not managed by this working directory'),
      true,
    );
    expect(legacyWorktree.message).toBe('worktree path is not managed by this workspace');
    expect(legacyWorktree.extensions.code).toBe('BAD_USER_INPUT');
    expect(mapWorkingDirectoryError(new Error('global workspace is read-only'), false).message).toBe(
      'global workspace is read-only',
    );
  });
});
