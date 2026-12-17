import type { GitErrorCode } from '../graphql/generated/schema';

/**
 * Git 交付闭环错误码文案单一来源（提案 §3.5 逐字，与服务端
 * `GitChangesService.ERROR_MESSAGES` 保持一致）。
 */
export const GIT_ERROR_MESSAGES: Record<GitErrorCode, string> = {
  GIT_NOT_A_REPO: '当前会话不在 Git 仓库中',
  PATH_OUT_OF_BOUNDS: '文件路径不在当前会话运行目录内',
  CHECKPOINT_NOT_FOUND: '所选轮次快照不可用',
  BASE_REF_NOT_FOUND: '基准分支不存在，无法对比',
  DIFF_UNAVAILABLE: '差异获取失败，请稍后重试',
  NOTHING_TO_COMMIT: '没有可提交的变更',
  NOTHING_TO_PUSH: '没有可推送的新提交',
  PUSH_REJECTED_NON_FAST_FORWARD: '远端有新提交，请先拉取整合后重试',
  PUSH_DEFAULT_BRANCH_BLOCKED: '默认分支禁止强推',
  PR_HEAD_EQUALS_BASE: '当前分支与目标分支相同，无法创建 PR',
  PR_DETACHED_HEAD: '当前处于分离头状态，请先切换到分支',
  PR_HEAD_NOT_PUSHED: '当前分支尚未推送到远端，请先推送后再创建 PR',
  GITHUB_NOT_BOUND: '未绑定 GitHub，无法创建 PR',
  GH_UNAVAILABLE: '当前环境不支持创建/查看 PR',
  WORKSPACE_SHARED: '当前工作目录正被其他活跃会话共享，无法执行写操作',
  MODEL_UNAVAILABLE: 'AI 生成失败，请手写提交说明',
  INSUFFICIENT_BALANCE: '模型余额不足，无法生成提交说明',
  CONTROLLER_UNAVAILABLE: '执行环境离线或超时，请稍后重试',
  VALIDATION_ERROR: '参数校验失败',
  UNKNOWN: '操作失败，请稍后重试',
};

const KNOWN_CODES = new Set<string>(Object.keys(GIT_ERROR_MESSAGES));

/** 错误码 → 用户可读文案；未知/缺省回退服务端 error 或通用文案。 */
export function gitErrorMessage(code?: string | null, fallback?: string | null): string {
  if (code && KNOWN_CODES.has(code)) return GIT_ERROR_MESSAGES[code as GitErrorCode];
  return fallback || GIT_ERROR_MESSAGES.UNKNOWN;
}

/** 从 GraphQL 错误中提取 `extensions.code`（守卫类错误走抛错通道）。 */
export function extractGitErrorCode(error: unknown): string | null {
  const code = (error as { graphQLErrors?: Array<{ extensions?: { code?: unknown } }> })
    ?.graphQLErrors?.[0]?.extensions?.code;
  return typeof code === 'string' ? code : null;
}

/** GraphQL 错误 → 用户可读文案（透明白名单外的错误统一归一为通用文案）。 */
export function gitGraphQLErrorMessage(error: unknown): string {
  const code = extractGitErrorCode(error);
  if (code && KNOWN_CODES.has(code)) return gitErrorMessage(code);
  const message = (error as { message?: unknown })?.message;
  if (typeof message === 'string' && message && message !== 'internal error') return message;
  return GIT_ERROR_MESSAGES.UNKNOWN;
}
