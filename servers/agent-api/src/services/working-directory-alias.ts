import { GraphQLError } from 'graphql';
import { logger } from '../observability/logger.js';

export type WorkingDirectoryAliasSurface = 'graphql' | 'mcp';

export class WorkingDirectoryAliasError extends Error {
  constructor(
    message: string,
    public readonly code: 'BAD_USER_INPUT' | 'VALIDATION_ERROR' = 'BAD_USER_INPUT',
  ) {
    super(message);
    this.name = 'WorkingDirectoryAliasError';
  }
}

export interface AliasInput {
  workingDirectoryId?: string | null;
  legacyId?: string | null;
}

export interface AliasLogOptions {
  surface?: WorkingDirectoryAliasSurface;
  legacyName?: string;
  canonicalName?: string;
}

function logAliasIfUsed(legacy: string | undefined, legacyName: string, options?: AliasLogOptions): void {
  if (!legacy) return;
  logLegacyAliasUse(
    options?.surface ?? 'graphql',
    options?.legacyName ?? legacyName,
    options?.canonicalName ?? 'workingDirectoryId',
  );
}

function hasValue(v: string | null | undefined): v is string {
  return typeof v === 'string' ? v.trim().length > 0 : v !== null && v !== undefined;
}

function normalized(v: string | null | undefined): string | undefined {
  return hasValue(v) ? String(v) : undefined;
}

/** Required 组：恰好提供其一；同值幂等；冲突或都缺失抛错（不泄露 id 存在性）。 */
export function resolveRequiredWorkingDirectoryId(
  input: AliasInput,
  legacyName = 'workspaceId',
  options?: AliasLogOptions,
): string {
  const canonical = normalized(input.workingDirectoryId);
  const legacy = normalized(input.legacyId);
  logAliasIfUsed(legacy, legacyName, options);
  if (canonical && legacy) {
    if (canonical === legacy) return canonical;
    throw new WorkingDirectoryAliasError(
      `Provide either workingDirectoryId or ${legacyName}, not both with different values`,
    );
  }
  if (canonical) return canonical;
  if (legacy) return legacy;
  throw new WorkingDirectoryAliasError(`Provide workingDirectoryId or ${legacyName}`);
}

/** Optional 组：都缺失返回 null；仅一或同值返回 canonical；冲突抛错。 */
export function resolveOptionalWorkingDirectoryId(
  input: AliasInput,
  legacyName = 'workspaceId',
  options?: AliasLogOptions,
): string | null {
  const canonical = normalized(input.workingDirectoryId);
  const legacy = normalized(input.legacyId);
  logAliasIfUsed(legacy, legacyName, options);
  if (canonical && legacy) {
    if (canonical === legacy) return canonical;
    throw new WorkingDirectoryAliasError(
      `Provide either workingDirectoryId or ${legacyName}, not both with different values`,
    );
  }
  return canonical ?? legacy ?? null;
}

export function toGraphQLAliasError(err: unknown): never {
  if (err instanceof WorkingDirectoryAliasError) {
    throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
  }
  throw err;
}

/** 解析别名入参并统一转换为 GraphQL BAD_USER_INPUT。 */
export function resolveRequiredGraphQL(
  input: AliasInput,
  legacyName = 'workspaceId',
  options?: AliasLogOptions,
): string {
  try {
    return resolveRequiredWorkingDirectoryId(input, legacyName, options);
  } catch (err) {
    return toGraphQLAliasError(err);
  }
}

export function resolveOptionalGraphQL(
  input: AliasInput,
  legacyName = 'workspaceId',
  options?: AliasLogOptions,
): string | null {
  try {
    return resolveOptionalWorkingDirectoryId(input, legacyName, options);
  } catch (err) {
    return toGraphQLAliasError(err);
  }
}

const CANONICAL = 'WORKING_DIRECTORY' as const;
export type CanonicalMemberWorktreeMode = 'INHERIT' | 'ISOLATED' | 'WORKING_DIRECTORY';

/** 成员 worktreeMode 归一：WORKSPACE（旧）→ WORKING_DIRECTORY；其余合法值原样。 */
export function normalizeMemberWorktreeMode(value: unknown): CanonicalMemberWorktreeMode | null {
  if (value === 'INHERIT' || value === 'ISOLATED' || value === 'WORKING_DIRECTORY') return value;
  if (value === 'WORKSPACE') return CANONICAL;
  return null;
}

/** 统一工作目录错误映射：canonical/旧别名路径文案与稳定 extensions.code（含旧路径翻译）。 */
export function mapWorkingDirectoryError(
  err: unknown,
  legacy: boolean,
): GraphQLError {
  if (err instanceof GraphQLError) {
    const raw = err.message;
    if (raw === 'Working directory not found' || raw === 'Workspace not found') {
      return new GraphQLError(legacy ? 'Workspace not found' : 'Working directory not found', {
        extensions: { ...err.extensions, code: 'WORKING_DIRECTORY_NOT_FOUND' },
      });
    }
    if (raw === 'Working directory already exists' || raw === 'Workspace already exists') {
      return new GraphQLError(legacy ? 'Workspace already exists' : 'Working directory already exists', {
        extensions: { ...err.extensions, code: 'WORKING_DIRECTORY_ALREADY_EXISTS' },
      });
    }
    if (raw === 'Maximum working directories reached' || raw === 'Maximum workspaces reached') {
      return new GraphQLError(
        legacy ? 'Maximum workspaces reached' : 'Maximum working directories reached',
        { extensions: { ...err.extensions, code: 'WORKING_DIRECTORY_LIMIT_REACHED' } },
      );
    }
    if (
      raw === 'worktree path is not managed by this working directory' ||
      raw === 'worktreePath is not managed by this workspace'
    ) {
      return new GraphQLError(
        legacy
          ? 'worktree path is not managed by this workspace'
          : 'worktree path is not managed by this working directory',
        { extensions: { ...err.extensions, code: 'BAD_USER_INPUT' } },
      );
    }
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message === 'global workspace is read-only') {
    return new GraphQLError(message);
  }
  return mapWorkingDirectoryError(new GraphQLError(message), legacy);
}

const compatLogger = logger.child({ component: 'compat-working-directory' });

export function logLegacyAliasUse(
  surface: WorkingDirectoryAliasSurface,
  legacyName: string,
  canonicalName: string,
): void {
  compatLogger.info(
    {
      event: 'compat.working_directory.legacy_alias_used',
      surface,
      legacyName,
      canonicalName,
    },
    'legacy working directory alias used',
  );
}
