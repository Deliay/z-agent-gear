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
): string {
  const canonical = normalized(input.workingDirectoryId);
  const legacy = normalized(input.legacyId);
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
): string | null {
  const canonical = normalized(input.workingDirectoryId);
  const legacy = normalized(input.legacyId);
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
): string {
  try {
    return resolveRequiredWorkingDirectoryId(input, legacyName);
  } catch (err) {
    return toGraphQLAliasError(err);
  }
}

export function resolveOptionalGraphQL(
  input: AliasInput,
  legacyName = 'workspaceId',
): string | null {
  try {
    return resolveOptionalWorkingDirectoryId(input, legacyName);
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

/** 旧 GraphQL 别名路径错误文案兼容翻译：保留旧文案与稳定 extensions.code。 */
export function withLegacyErrorTranslation<T>(
  fn: () => T | Promise<T>,
  legacyMessages: Record<string, string> = {},
): Promise<T> {
  return Promise.resolve()
    .then(fn)
    .catch((err: unknown) => {
      if (err instanceof GraphQLError) {
        const msg = err.message;
        const translated = legacyMessages[msg] ?? legacyMessageFor(msg);
        if (translated && translated !== msg) {
          throw new GraphQLError(translated, { extensions: err.extensions });
        }
      }
      throw err;
    });
}

function legacyMessageFor(message: string): string | undefined {
  switch (message) {
    case 'Working directory not found':
      return 'Workspace not found';
    case 'Working directory already exists':
      return 'Workspace already exists';
    case 'Maximum working directories reached':
      return 'Maximum workspaces reached';
    case 'worktree path is not managed by this working directory':
      return 'worktree path is not managed by this workspace';
    default:
      return undefined;
  }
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
