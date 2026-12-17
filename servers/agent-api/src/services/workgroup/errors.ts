/**
 * Workgroup 领域错误（code + 面向 LLM 的中文 message，对齐 workflow tool-handlers 范式）。
 *
 * 独立成叶子模块：`harness-capability` / `worktree-cleanup` 与 `service` 共同引用，
 * 避免 `service → 新模块 → service` 的循环依赖导致 `WorkgroupError` 求值期未初始化。
 */
export class WorkgroupError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** 可选附带字段（如 availableHarnesses），由 MCP 错误文本展开 */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'WorkgroupError';
  }
}

/** Worktree 路径越界/未登记的统一文案（GraphQL 与 MCP message 同文，D-C2 单一来源） */
export const WORKTREE_PATH_INVALID_MESSAGE = 'worktree path is not managed by this working directory';
